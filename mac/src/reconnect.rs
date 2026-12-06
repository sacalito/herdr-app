//! Coming back after the connection to herdr-core is lost: how long to wait
//! between tries, what the banner says, and what cuts a wait short: the
//! banner's "retry now", the Mac waking from sleep, the network coming back.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, LazyLock};
use std::time::Duration;

const LONGEST: Duration = Duration::from_secs(30);

/// The wait before try number `failures + 1`: 1 s, 2 s, 4 s … at most 30 s.
pub fn backoff(failures: u32) -> Duration {
    Duration::from_secs(1 << failures.min(5)).min(LONGEST)
}

/// The banner while disconnected: (title, body). Nothing before the first try
/// has failed: a core that restarts (an update) is back within a second.
pub fn banner(failures: u32, waiting_for: Option<String>, reason: Option<&str>) -> Option<(String, String)> {
    let title = match waiting_for {
        Some(message) => message,
        None if failures > 0 => "Disconnected, retrying…".to_owned(),
        None => return None,
    };
    // The toast shows one line: what to do first, then why.
    let reason = reason.and_then(|r| r.lines().map(str::trim).find(|l| !l.is_empty()));
    Some((title, match reason {
        Some(reason) => format!("Click to retry now · {reason}"),
        None => "Click to retry now. Your layout is kept.".to_owned(),
    }))
}

/// One waiting "try now": more of them while one waits change nothing.
static NOW: LazyLock<(async_channel::Sender<()>, async_channel::Receiver<()>)> = LazyLock::new(|| async_channel::bounded(1));

/// Try again now, if a reconnect is waiting (else the next one starts without a wait).
pub fn now() {
    let _ = NOW.0.try_send(());
}

/// Waits `delay`, or less when `now()` is called. True when it was cut short.
pub async fn wait(executor: &gpui::BackgroundExecutor, delay: Duration) -> bool {
    let timed_out = Arc::new(AtomicBool::new(false));
    let timer = executor.spawn({
        let (timer, timed_out) = (executor.timer(delay), timed_out.clone());
        async move {
            timer.await;
            timed_out.store(true, Ordering::SeqCst);
            let _ = NOW.0.try_send(());
        }
    });
    let _ = NOW.1.recv().await;
    drop(timer);
    !timed_out.load(Ordering::SeqCst)
}

/// Starts watching for the Mac waking up and the network coming back. Once, on the UI thread.
pub fn watch_system() {
    #[cfg(target_os = "macos")]
    {
        static ONCE: std::sync::Once = std::sync::Once::new();
        ONCE.call_once(system::watch);
    }
}

#[cfg(target_os = "macos")]
mod system {
    use block2::{DynBlock, RcBlock};
    use objc2_app_kit::{NSWorkspace, NSWorkspaceDidWakeNotification};
    use objc2_foundation::NSNotification;
    use std::ffi::c_void;
    use std::ptr::NonNull;

    #[link(name = "Network", kind = "framework")]
    unsafe extern "C" {
        fn nw_path_monitor_create() -> *mut c_void;
        fn nw_path_monitor_set_queue(monitor: *mut c_void, queue: *mut c_void);
        fn nw_path_monitor_set_update_handler(monitor: *mut c_void, handler: &DynBlock<dyn Fn(*mut c_void)>);
        fn nw_path_monitor_start(monitor: *mut c_void);
        fn nw_path_get_status(path: *mut c_void) -> i32;
    }
    unsafe extern "C" {
        fn dispatch_get_global_queue(identifier: isize, flags: usize) -> *mut c_void;
    }
    /// `nw_path_status_satisfied`: there is a usable network.
    const SATISFIED: i32 = 1;

    pub fn watch() {
        let woke = RcBlock::new(|_: NonNull<NSNotification>| super::now());
        let center = NSWorkspace::sharedWorkspace().notificationCenter();
        // Both watchers live as long as the app.
        std::mem::forget(unsafe { center.addObserverForName_object_queue_usingBlock(Some(NSWorkspaceDidWakeNotification), None, None, &woke) });
        let changed = RcBlock::new(|path: *mut c_void| {
            if unsafe { nw_path_get_status(path) } == SATISFIED {
                super::now();
            }
        });
        unsafe {
            let monitor = nw_path_monitor_create();
            nw_path_monitor_set_queue(monitor, dispatch_get_global_queue(0, 0));
            nw_path_monitor_set_update_handler(monitor, &changed);
            nw_path_monitor_start(monitor);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn waits_double_up_to_thirty_seconds() {
        let secs: Vec<u64> = (0..8).map(|f| backoff(f).as_secs()).collect();
        assert_eq!(secs, [1, 2, 4, 8, 16, 30, 30, 30]);
        assert_eq!(backoff(u32::MAX), Duration::from_secs(30));
    }

    #[test]
    fn the_banner_waits_for_a_failed_try_and_gives_the_reason() {
        assert_eq!(banner(0, None, None), None);
        assert_eq!(banner(1, None, None), Some(("Disconnected, retrying…".into(), "Click to retry now. Your layout is kept.".into())));
        assert_eq!(banner(3, None, Some("\nssh: connect to host timed out\nmore")).unwrap().1, "Click to retry now · ssh: connect to host timed out");
        assert_eq!(banner(3, Some("Waiting for WSL (Ubuntu)…".into()), None).unwrap().0, "Waiting for WSL (Ubuntu)…");
    }

    #[gpui::test]
    async fn a_wait_ends_early_when_asked_to_try_now(cx: &mut gpui::TestAppContext) {
        let executor = cx.executor();
        now();
        assert!(wait(&executor, Duration::from_secs(30)).await, "cut short");
        let waiting = executor.spawn({ let executor = executor.clone(); async move { wait(&executor, Duration::from_secs(30)).await } });
        executor.advance_clock(Duration::from_secs(31));
        assert!(!waiting.await, "the full wait");
    }
}
