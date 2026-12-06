//! System notifications for an agent that needs the person or finished
//! (macOS Notification Center). One per agent, named by its address, so a new
//! one replaces the old and it can be taken away when the agent moves on.
//! A click, or its Approve / Deny buttons, comes back as an
//! `attention::Event`. Other platforms keep the in-app toast only.

use std::collections::HashMap;
use std::sync::Mutex;

/// What a posted notification was about: the question its buttons may answer.
#[derive(Clone, Debug, PartialEq)]
pub struct Posted {
    /// `blocked` or `done`.
    pub kind: String,
    pub turn: u64,
    pub since: Option<u64>,
}

pub struct Note {
    pub address: String,
    pub title: String,
    pub body: Option<String>,
    pub posted: Posted,
}

/// The notifications up now, by agent address. Clicks arrive off the UI thread.
static POSTED: Mutex<Option<HashMap<String, Posted>>> = Mutex::new(None);

fn with_posted<R>(f: impl FnOnce(&mut HashMap<String, Posted>) -> R) -> R {
    f(POSTED.lock().unwrap_or_else(|e| e.into_inner()).get_or_insert_default())
}

/// Every notification up now: (address, kind).
pub fn posted() -> Vec<(String, String)> {
    with_posted(|p| p.iter().map(|(a, n)| (a.clone(), n.kind.clone())).collect())
}

/// Takes the click handlers and clears what an earlier run left. Once; later calls do nothing.
pub fn init() {
    platform::init();
}

/// Shows it (asking for permission the first time). Runs on the UI thread.
pub fn post(note: Note) {
    if !platform::available() {
        return;
    }
    with_posted(|p| p.insert(note.address.clone(), note.posted.clone()));
    platform::post(&note);
}

/// Takes an agent's notification away, shown or still coming.
pub fn remove(address: &str) {
    if with_posted(|p| p.remove(address)).is_some() {
        platform::remove(address);
    }
}

/// What a click on a notification means. `action`: the button's name, or
/// anything else for the notification itself; `posted`: what this run knows
/// of it (nothing after a restart: then it only opens the agent).
pub fn clicked(action: &str, address: &str, posted: Option<&Posted>) -> crate::attention::Event {
    use crate::attention::Event;
    match (action, posted) {
        ("approve" | "deny", Some(p)) if p.kind == "blocked" => Event::Answer { address: address.to_owned(), approve: action == "approve", turn: p.turn, since: p.since },
        _ => Event::Open { address: address.to_owned() },
    }
}

#[cfg(target_os = "macos")]
mod platform {
    use super::{Note, with_posted};
    use block2::{DynBlock, RcBlock};
    use objc2::rc::Retained;
    use objc2::runtime::{Bool, NSObject, NSObjectProtocol, ProtocolObject};
    use objc2::{ClassType, define_class, msg_send};
    use objc2_foundation::{NSArray, NSBundle, NSError, NSSet, NSString};
    use objc2_user_notifications::{
        UNAuthorizationOptions, UNMutableNotificationContent, UNNotification, UNNotificationAction, UNNotificationActionOptions,
        UNNotificationCategory, UNNotificationCategoryOptions, UNNotificationPresentationOptions, UNNotificationRequest,
        UNNotificationResponse, UNUserNotificationCenter, UNUserNotificationCenterDelegate,
    };
    use std::sync::OnceLock;
    use std::sync::atomic::{AtomicBool, Ordering};

    /// The category whose notifications carry Approve / Deny.
    const ASKING: &str = "needs-you";
    const DISMISSED: &str = "com.apple.UNNotificationDismissActionIdentifier";

    /// Notification Center needs an app bundle: asking for it from a bare
    /// binary (`cargo run`, tests) throws. Then there are no notifications.
    pub fn available() -> bool {
        static BUNDLED: OnceLock<bool> = OnceLock::new();
        *BUNDLED.get_or_init(|| NSBundle::mainBundle().bundleIdentifier().is_some())
    }

    define_class!(
        #[unsafe(super(NSObject))]
        #[name = "SacHerdNotificationClicks"]
        struct Clicks;

        unsafe impl NSObjectProtocol for Clicks {}

        unsafe impl UNUserNotificationCenterDelegate for Clicks {
            #[unsafe(method(userNotificationCenter:didReceiveNotificationResponse:withCompletionHandler:))]
            fn did_receive(&self, _center: &UNUserNotificationCenter, response: &UNNotificationResponse, done: &DynBlock<dyn Fn()>) {
                let action = response.actionIdentifier().to_string();
                let address = response.notification().request().identifier().to_string();
                if action != DISMISSED {
                    let posted = with_posted(|p| p.remove(&address));
                    crate::mods::request(crate::mods::Request::Attention(super::clicked(&action, &address, posted.as_ref())));
                }
                done.call(());
            }

            // With the app in front the in-app toast tells; keep it in Notification Center, no banner.
            #[unsafe(method(userNotificationCenter:willPresentNotification:withCompletionHandler:))]
            fn will_present(&self, _center: &UNUserNotificationCenter, _notification: &UNNotification, done: &DynBlock<dyn Fn(UNNotificationPresentationOptions)>) {
                done.call((UNNotificationPresentationOptions::List,));
            }
        }
    );

    pub fn init() {
        static DONE: OnceLock<()> = OnceLock::new();
        if !available() {
            return;
        }
        DONE.get_or_init(|| {
            let center = UNUserNotificationCenter::currentNotificationCenter();
            let clicks: Retained<Clicks> = unsafe { msg_send![Clicks::class(), new] };
            center.setDelegate(Some(ProtocolObject::from_ref(&*clicks)));
            // The center keeps no hold on its delegate: it lives as long as the app.
            std::mem::forget(clicks);
            let action = |id: &str, title: &str, options| {
                UNNotificationAction::actionWithIdentifier_title_options(&NSString::from_str(id), &NSString::from_str(title), options)
            };
            let actions = NSArray::from_retained_slice(&[
                action("approve", "Approve", UNNotificationActionOptions::empty()),
                action("deny", "Deny", UNNotificationActionOptions::Destructive),
            ]);
            let category = UNNotificationCategory::categoryWithIdentifier_actions_intentIdentifiers_options(
                &NSString::from_str(ASKING), &actions, &NSArray::new(), UNNotificationCategoryOptions::empty(),
            );
            center.setNotificationCategories(&NSSet::from_retained_slice(&[category]));
            // What an earlier run left in Notification Center is not news any more.
            center.removeAllDeliveredNotifications();
        });
    }

    pub fn post(note: &Note) {
        init();
        let content = UNMutableNotificationContent::new();
        content.setTitle(&NSString::from_str(&note.title));
        if let Some(body) = &note.body {
            content.setBody(&NSString::from_str(body));
        }
        if note.posted.kind == "blocked" {
            content.setCategoryIdentifier(&NSString::from_str(ASKING));
        }
        // No sound: the app plays its own (settings.json `sounds`).
        let request = UNNotificationRequest::requestWithIdentifier_content_trigger(&NSString::from_str(&note.address), &content, None);
        static ASKED: AtomicBool = AtomicBool::new(false);
        if ASKED.swap(true, Ordering::SeqCst) {
            return add(&request);
        }
        // The first one asks for permission (macOS shows its question once) and goes out when given.
        let granted = RcBlock::new(move |granted: Bool, _error: *mut NSError| {
            if granted.as_bool() {
                add(&request);
            } else {
                tracing::info!("notifications are not allowed for Sac Herd (System Settings > Notifications)");
            }
        });
        UNUserNotificationCenter::currentNotificationCenter().requestAuthorizationWithOptions_completionHandler(UNAuthorizationOptions::Alert, &granted);
    }

    fn add(request: &UNNotificationRequest) {
        UNUserNotificationCenter::currentNotificationCenter().addNotificationRequest_withCompletionHandler(request, None);
    }

    pub fn remove(address: &str) {
        let ids = NSArray::from_retained_slice(&[NSString::from_str(address)]);
        let center = UNUserNotificationCenter::currentNotificationCenter();
        center.removePendingNotificationRequestsWithIdentifiers(&ids);
        center.removeDeliveredNotificationsWithIdentifiers(&ids);
    }
}

#[cfg(not(target_os = "macos"))]
mod platform {
    pub fn available() -> bool {
        false
    }
    pub fn init() {}
    pub fn post(_note: &super::Note) {}
    pub fn remove(_address: &str) {}
}

#[cfg(test)]
mod tests {
    use super::{Posted, clicked};
    use crate::attention::Event;

    #[test]
    fn buttons_answer_only_a_question_this_run_posted() {
        let asked = Posted { kind: "blocked".into(), turn: 4, since: Some(9) };
        let done = Posted { kind: "done".into(), turn: 4, since: Some(9) };
        let open = Event::Open { address: "t1".into() };
        assert_eq!(clicked("approve", "t1", Some(&asked)), Event::Answer { address: "t1".into(), approve: true, turn: 4, since: Some(9) });
        assert_eq!(clicked("deny", "t1", Some(&asked)), Event::Answer { address: "t1".into(), approve: false, turn: 4, since: Some(9) });
        assert_eq!(clicked("com.apple.UNNotificationDefaultActionIdentifier", "t1", Some(&asked)), open);
        assert_eq!(clicked("approve", "t1", Some(&done)), open);
        assert_eq!(clicked("approve", "t1", None), open, "posted by an earlier run");
    }
}
