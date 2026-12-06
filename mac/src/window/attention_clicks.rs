//! Clicks from outside the window (`attention::Event`): a system
//! notification, its Approve / Deny buttons, the menu bar item.

use super::AppWindow;
use crate::attention::{self, Event};
use gpui::{Context, Window};
use serde_json::json;

impl AppWindow {
    pub(super) fn attention_clicked(&mut self, event: Event, window: &mut Window, cx: &mut Context<Self>) {
        match event {
            Event::Show => Self::raise(window, cx),
            Event::Open { address } => self.open_agent(&address, window, cx),
            Event::Answer { address, approve, turn, since } => self.answer_agent(address, approve, turn, since, window, cx),
        }
    }

    /// Unhides the app and brings the window to the front.
    fn raise(window: &mut Window, cx: &mut Context<Self>) {
        cx.activate(true);
        window.activate_window();
    }

    fn open_agent(&mut self, address: &str, window: &mut Window, cx: &mut Context<Self>) {
        Self::raise(window, cx);
        // An agent that ended since: the window alone.
        if self.live.contains_key(address) {
            self.run("agent.focus", json!({ "terminal": address }), window, cx);
        }
    }

    fn asking(&self, address: &str, turn: u64, since: Option<u64>) -> bool {
        attention::still_asking(self.live.get(address), self.model.status(address), turn, since)
    }

    /// Approve / Deny from a notification, without showing the window: reads the
    /// agent's question off its screen and sends that option's key, only while it
    /// is still at that question. Anything else opens the agent instead.
    fn answer_agent(&mut self, address: String, approve: bool, turn: u64, since: Option<u64>, window: &mut Window, cx: &mut Context<Self>) {
        if !self.asking(&address, turn, since) {
            return self.open_agent(&address, window, cx);
        }
        let core = self.core.clone();
        cx.spawn_in(window, async move |this, cx| {
            let screen = cx.background_executor().spawn({
                let (core, address) = (core.clone(), address.clone());
                async move { core.call("terminal.read", json!({ "terminal": address, "lines": 0 })).ok().and_then(|v| v["text"].as_str().map(str::to_owned)) }
            }).await;
            let keys = screen.and_then(|s| attention::answer_keys(&s, approve));
            // It may have moved on while its screen was read.
            let keys = this.update(cx, |this, _| keys.filter(|_| this.asking(&address, turn, since))).ok().flatten();
            let sent = match keys {
                Some(keys) => cx.background_executor().spawn({
                    let address = address.clone();
                    async move { core.call("terminal.keys", json!({ "terminal": address, "keys": keys })).is_ok() }
                }).await,
                None => false,
            };
            if !sent {
                let _ = this.update_in(cx, |this, window, cx| this.open_agent(&address, window, cx));
            }
        }).detach();
    }
}
