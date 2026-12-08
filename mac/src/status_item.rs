//! The menu bar item (macOS): how many agents need the person, and a menu of
//! every agent by state; a click shows the window on that agent. It is what
//! stays visible while the window is hidden (the red button hides the app).
//! Off by default: settings.json `menu_bar: true` (Settings > Alerts) turns it on.
//! Other platforms have none.

use crate::attention::Row;

/// Shows the item for these agents, or takes it away (`None`). Runs on the UI thread.
pub fn show(rows: Option<&[Row]>, needs: usize) {
    platform::show(rows, needs);
}

#[cfg(target_os = "macos")]
mod platform {
    use crate::attention::{Event, GROUPS, Row, group};
    use crate::mods::{Request, request};
    use objc2::rc::Retained;
    use objc2::runtime::NSObject;
    use objc2::{MainThreadMarker, MainThreadOnly, define_class, msg_send, sel};
    use objc2_app_kit::{NSCellImagePosition, NSImage, NSMenu, NSMenuItem, NSStatusBar, NSStatusItem, NSVariableStatusItemLength};
    use objc2_foundation::{NSString, ns_string};
    use std::cell::RefCell;

    /// Item tags: an agent's item carries its address instead (`representedObject`).
    const AGENT: isize = 0;
    const OPEN: isize = 1;
    const QUIT: isize = 2;

    struct Shown {
        item: Retained<NSStatusItem>,
        target: Retained<Target>,
    }

    thread_local! {
        static SHOWN: RefCell<Option<Shown>> = const { RefCell::new(None) };
    }

    define_class!(
        #[unsafe(super(NSObject))]
        #[thread_kind = MainThreadOnly]
        #[name = "SacHerdMenuBarClicks"]
        struct Target;

        impl Target {
            #[unsafe(method(pick:))]
            fn pick(&self, sender: &NSMenuItem) {
                match sender.tag() {
                    OPEN => request(Request::Attention(Event::Show)),
                    QUIT => request(Request::Run { name: "app.quit".into(), args: serde_json::Value::Null }),
                    _ => {
                        // The address travels with the item: a menu left open keeps its own rows.
                        if let Some(address) = sender.representedObject().and_then(|o| o.downcast::<NSString>().ok()) {
                            request(Request::Attention(Event::Open { address: address.to_string() }));
                        }
                    }
                }
            }
        }
    );

    pub fn show(rows: Option<&[Row]>, needs: usize) {
        let Some(mtm) = MainThreadMarker::new() else { return };
        let Some(rows) = rows else {
            if let Some(shown) = SHOWN.take() {
                NSStatusBar::systemStatusBar().removeStatusItem(&shown.item);
            }
            return;
        };
        SHOWN.with_borrow_mut(|shown| {
            let shown = shown.get_or_insert_with(|| {
                let item = NSStatusBar::systemStatusBar().statusItemWithLength(NSVariableStatusItemLength);
                if let Some(button) = item.button(mtm) {
                    let icon = NSImage::imageWithSystemSymbolName_accessibilityDescription(ns_string!("terminal"), Some(ns_string!("Sac Herd")));
                    button.setImage(icon.as_deref());
                    button.setImagePosition(NSCellImagePosition::ImageLeft);
                }
                let target: Retained<Target> = unsafe { msg_send![Target::alloc(mtm), init] };
                Shown { item, target }
            });
            if let Some(button) = shown.item.button(mtm) {
                // The count beside the icon; only the icon at zero (the name if the icon is missing).
                let title = match needs {
                    0 if button.image().is_none() => "Sac Herd".to_owned(),
                    0 => String::new(),
                    n => format!(" {n}"),
                };
                button.setTitle(&NSString::from_str(&title));
            }
            shown.item.setMenu(Some(&menu(rows, &shown.target, mtm)));
        });
    }

    fn menu(rows: &[Row], target: &Target, mtm: MainThreadMarker) -> Retained<NSMenu> {
        let menu = NSMenu::new(mtm);
        menu.setAutoenablesItems(false);
        // `tag`: None is a heading (not clickable).
        let add = |title: &str, tag: Option<isize>, address: Option<&str>| {
            let action = tag.map(|_| sel!(pick:));
            let item = unsafe { NSMenuItem::initWithTitle_action_keyEquivalent(NSMenuItem::alloc(mtm), &NSString::from_str(title), action, ns_string!("")) };
            match tag {
                Some(tag) => {
                    unsafe { item.setTarget(Some(target)) };
                    item.setTag(tag);
                }
                None => item.setEnabled(false),
            }
            if let Some(address) = address {
                unsafe { item.setRepresentedObject(Some(&NSString::from_str(address))) };
            }
            menu.addItem(&item);
        };
        for (state, heading) in GROUPS {
            let agents = group(rows, state);
            if agents.is_empty() {
                continue;
            }
            add(heading, None, None);
            for row in agents {
                add(&format!("  {}", row.label), Some(AGENT), Some(&row.address));
            }
            menu.addItem(&NSMenuItem::separatorItem(mtm));
        }
        if rows.is_empty() {
            add("No agents", None, None);
            menu.addItem(&NSMenuItem::separatorItem(mtm));
        }
        add("Open Sac Herd", Some(OPEN), None);
        add("Quit Sac Herd", Some(QUIT), None);
        menu
    }
}

#[cfg(not(target_os = "macos"))]
mod platform {
    pub fn show(_rows: Option<&[crate::attention::Row]>, _needs: usize) {}
}
