//! Crash reports (Sac Herd), like the phone app's: a panic saves one report
//! in the app home (`last-crash.json`); the next launch sends it once to
//! sacherd.sacal.dev/crashes and deletes it.
//!
//! A report holds the panic message and where it happened, the backtrace, the
//! app version, the macOS version, the Mac's architecture and the last lines
//! of the app's own log. What that means for the person is written in the
//! website's privacy page: add a field = update that page first.
//!
//! Only release builds (`HERDR_APP_RELEASE`, set by `scripts/package`) made
//! with `SACHERD_CRASH_TOKEN` in the build's environment (the release
//! workflow's secret) do any of it. A build from source has no token: it
//! saves nothing and sends nothing.

use serde_json::{Value, json};
use std::collections::VecDeque;
use std::io::Write;
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

const ENDPOINT: &str = "https://sacherd.sacal.dev/crashes";
const FILE: &str = "last-crash.json";
/// The server takes 256 KB. A report is cut well under it, even at 4 bytes a character.
const MAX_CHARS: usize = 60_000;
const MAX_TRACE_CHARS: usize = 40_000;
/// How much of the log the app keeps in memory for a report.
const LOG_BYTES: usize = 16 * 1024;

static LOG: Mutex<VecDeque<u8>> = Mutex::new(VecDeque::new());
static SAVED: AtomicBool = AtomicBool::new(false);

/// The token the server asks for, or None: this build keeps and sends no reports.
fn token() -> Option<&'static str> {
    option_env!("HERDR_APP_RELEASE")?;
    option_env!("SACHERD_CRASH_TOKEN").map(str::trim).filter(|t| !t.is_empty())
}

fn file() -> PathBuf {
    crate::mods::app_dir().join(FILE)
}

/// The log's writer: stderr as before, and the last `LOG_BYTES` kept for a report.
pub struct LogWriter;

impl Write for LogWriter {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        if let Ok(mut log) = LOG.try_lock() {
            log.extend(bytes);
            let over = log.len().saturating_sub(LOG_BYTES);
            log.drain(..over);
        }
        std::io::stderr().write(bytes)
    }

    fn flush(&mut self) -> std::io::Result<()> {
        std::io::stderr().flush()
    }
}

/// The kept log as text, without the terminal colors the log writes.
fn log_tail() -> String {
    let bytes: Vec<u8> = LOG.try_lock().map(|log| log.iter().copied().collect()).unwrap_or_default();
    let text = strip_ansi(&String::from_utf8_lossy(&bytes));
    // The first line may be cut in the middle.
    match text.split_once('\n') {
        Some((_, rest)) if bytes.len() >= LOG_BYTES => rest.to_owned(),
        _ => text,
    }
}

fn strip_ansi(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars();
    while let Some(c) = chars.next() {
        if c != '\u{1b}' {
            out.push(c);
            continue;
        }
        // CSI: ESC [ parameters, ended by a letter.
        if chars.next() == Some('[') {
            for c in chars.by_ref() {
                if ('\u{40}'..='\u{7e}').contains(&c) {
                    break;
                }
            }
        }
    }
    out
}

fn cut(text: &str, max: usize) -> String {
    match text.char_indices().nth(max) {
        Some((at, _)) => format!("{}\n[cut at {max} characters]", &text[..at]),
        None => text.to_owned(),
    }
}

/// `2026-12-06T15:04:05Z` for seconds since 1970 (UTC).
fn iso(secs: u64) -> String {
    let (days, rest) = (secs / 86_400, secs % 86_400);
    // Days to a civil date (Howard Hinnant's algorithm).
    let z = days as i64 + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    format!("{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}Z", rest / 3_600, rest % 3_600 / 60, rest % 60)
}

/// `ProductVersion` of macOS's SystemVersion.plist ("15.1"), read without starting a program.
fn os_version_in(plist: &str) -> Option<String> {
    let after = plist.split_once("<key>ProductVersion</key>")?.1;
    let value = after.split_once("<string>")?.1.split_once("</string>")?.0.trim();
    (!value.is_empty() && value.len() <= 40).then(|| value.to_owned())
}

fn os_version() -> String {
    std::fs::read_to_string("/System/Library/CoreServices/SystemVersion.plist").ok().and_then(|t| os_version_in(&t)).unwrap_or_default()
}

/// The report's text: the first line says what happened (the server lists reports by it).
fn report(message: &str, location: &str, thread: &str, trace: &str, log: &str) -> String {
    let first = message.lines().next().unwrap_or_default();
    let mut text = format!("panic: {first} ({location})\nthread: {thread}\n");
    if message.lines().count() > 1 {
        text.push_str(&format!("\n{message}\n"));
    }
    text.push_str(&format!("\nBacktrace:\n{}\n", cut(trace.trim_end(), MAX_TRACE_CHARS)));
    if !log.trim().is_empty() {
        text.push_str(&format!("\nLog (last lines):\n{}\n", log.trim_end()));
    }
    cut(&text, MAX_CHARS)
}

/// What is saved and then sent: the same JSON the phone app sends, with `platform` "macos".
fn body(report: &str, os_version: &str, at: u64) -> Value {
    json!({
        "report": report,
        "platform": "macos",
        "appVersion": env!("CARGO_PKG_VERSION"),
        "os": "macOS",
        "osVersion": os_version,
        "model": std::env::consts::ARCH,
        "crashedAt": iso(at),
    })
}

/// Saves a report when the app panics. The first panic of a run is the one kept.
pub fn install() {
    if token().is_none() {
        return;
    }
    let os_version = os_version();
    let before = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        if !SAVED.swap(true, Ordering::SeqCst) {
            let payload = info.payload();
            let message = payload.downcast_ref::<&str>().map(|s| (*s).to_owned()).or_else(|| payload.downcast_ref::<String>().cloned()).unwrap_or_else(|| "panic".into());
            let location = info.location().map(|l| format!("{}:{}:{}", l.file(), l.line(), l.column())).unwrap_or_default();
            let thread = std::thread::current();
            let trace = std::backtrace::Backtrace::force_capture().to_string();
            let at = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
            let text = report(&message, &location, thread.name().unwrap_or("unnamed"), &trace, &log_tail());
            let _ = std::fs::write(file(), body(&text, &os_version, at).to_string());
        }
        before(info);
    }));
}

/// Sends the report a crash left, once, off the main thread. Sent, or refused
/// for good: the file goes. No network or a busy server: the next launch tries again.
pub fn send_last() {
    let Some(token) = token() else { return };
    let path = file();
    if !path.exists() {
        return;
    }
    std::thread::spawn(move || {
        if std::fs::metadata(&path).is_ok_and(|m| m.len() > 250 * 1024) || matches!(post(&path, token), Some(done) if done) {
            let _ = std::fs::remove_file(&path);
        }
    });
}

/// Some(true): the server took it or will never take it. Some(false): try again later.
fn post(path: &std::path::Path, token: &str) -> Option<bool> {
    // The token goes in through stdin, not the command line other programs can read.
    let config = format!("header = \"Authorization: Bearer {token}\"\nheader = \"Content-Type: application/json\"\n");
    let mut child = crate::spawn::command(crate::update::system("curl"))
        .args(["-sS", "--max-time", "30", "-X", "POST", "-K", "-", "--data-binary"])
        .arg(format!("@{}", path.display()))
        .args(["-o", "/dev/null", "-w", "%{http_code}", ENDPOINT])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    child.stdin.take()?.write_all(config.as_bytes()).ok()?;
    let out = child.wait_with_output().ok()?;
    let status: u16 = String::from_utf8_lossy(&out.stdout).trim().parse().ok()?;
    Some(final_answer(status))
}

fn final_answer(status: u16) -> bool {
    (200..300).contains(&status) || ((400..500).contains(&status) && status != 429)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_report_names_the_panic_first_and_stays_under_the_servers_cap() {
        let text = report("index out of bounds\nmore", "src/window.rs:10:5", "main", "0: herdr_app::main\n", "\u{1b}[2m12:00\u{1b}[0m WARN lost the core\n");
        assert_eq!(text.lines().next(), Some("panic: index out of bounds (src/window.rs:10:5)"));
        assert!(text.contains("thread: main") && text.contains("Backtrace:\n0: herdr_app::main") && text.contains("Log (last lines):"));
        let long = report("x", "a.rs:1:1", "main", &"frame\n".repeat(50_000), &"line\n".repeat(10_000));
        assert!(long.chars().count() <= MAX_CHARS + 40, "{}", long.chars().count());
        let sent = body(&long, "15.1", 1_796_569_445);
        assert!(sent.to_string().len() < 256 * 1024);
        assert_eq!(sent["platform"], "macos");
        assert_eq!(sent["os"], "macOS");
        assert_eq!(sent["osVersion"], "15.1");
        assert_eq!(sent["appVersion"], env!("CARGO_PKG_VERSION"));
        assert!(sent["report"].as_str().unwrap().starts_with("panic: x"));
    }

    #[test]
    fn the_log_tail_drops_colors_and_dates_are_utc() {
        assert_eq!(strip_ansi("\u{1b}[2m12:00\u{1b}[0m \u{1b}[33m WARN\u{1b}[0m lost"), "12:00  WARN lost");
        assert_eq!(iso(0), "1970-01-01T00:00:00Z");
        assert_eq!(iso(951_782_400), "2000-02-29T00:00:00Z");
        assert_eq!(iso(1_796_569_445), "2026-12-06T15:04:05Z");
        assert_eq!(cut("héllo", 2), "hé\n[cut at 2 characters]");
        assert_eq!(cut("héllo", 5), "héllo");
    }

    #[test]
    fn the_macos_version_is_read_from_the_system_plist() {
        let plist = "<dict>\n\t<key>ProductName</key>\n\t<string>macOS</string>\n\t<key>ProductVersion</key>\n\t<string>15.1</string>\n</dict>";
        assert_eq!(os_version_in(plist).as_deref(), Some("15.1"));
        assert_eq!(os_version_in("<dict></dict>"), None);
    }

    #[test]
    fn a_refused_report_is_not_sent_again_but_a_busy_server_is_tried_later() {
        assert!(final_answer(201) && final_answer(400) && final_answer(401) && final_answer(413));
        assert!(!final_answer(429) && !final_answer(500) && !final_answer(503) && !final_answer(0));
    }

    #[test]
    fn a_build_without_the_token_keeps_and_sends_nothing() {
        // Tests are never release builds with the token.
        assert!(token().is_none());
        install();
        send_last();
        assert!(!SAVED.load(Ordering::SeqCst));
    }
}
