// The chat of the focused terminal's agent, read from the agent's own transcript: for now a bare
// list of its messages (role + text), enough to prove the read side.
//
// The chat logic is the phone app's (src/core/, unchanged), bundled into ./core/sh-chat-core.js by
// `just sh-chat` (mac/scripts/build-sh-chat.ts): do not edit that file. It reaches the agent's
// machine through `hc` (core/adapter.ts) and keeps its own timers in a queue this view pumps
// (core/clock.ts), because mods have no setTimeout.
//
// Props: { terminal? } shows that terminal's chat; without it the mod follows shared("sacherd.pane")
// (set by sh-tabs in the sacherd layout), else focused().terminal.

import { View, div } from "gpui-kit";
import { v_flex, h_flex, ScrollHandle } from "gpui-base";
import { hc, terminals, focused, props, shared, theme, checking, window } from "herdr";
import { ChatHub, clock, rowsOf } from "./core/sh-chat-core.js";

// How often the chat core's timers are looked at. Nothing is drawn or run unless one is due.
const PUMP_MS = 100;
const MAX_ROWS = 200;
const MAX_LINES = 60;
const MAX_LINE = 2000;
const ROLE = { user: "You", assistant: "Agent", system: "System" };

export default class ShChat extends View {
  init(_props, cx) {
    this.hub = null;
    this.address = null; // the terminal whose chat is shown
    this.last = null; // the last terminal that had the focus (a focused mod pane has none)
    this.dirty = false; // the shown chat changed: redraw at the next pump
    this.visible = true;
    this.count = -1;
    this.scroll = ScrollHandle.new();
    // herdr-app check: no hc calls, no timers
    if (checking()) return;
    this.hub = new ChatHub({ hc, terminals });
    cx.timer.every(PUMP_MS, (cx) => this.pump(cx));
  }

  pump(cx) {
    // a window nobody sees: the chat goes back to slow reads until it shows again
    const visible = window()?.visible !== false;
    if (visible !== this.visible) {
      this.visible = visible;
      this.watch();
    }
    clock.run();
    if (this.dirty) {
      this.dirty = false;
      cx.notify();
    }
  }

  watch() {
    this.hub?.show(this.visible ? this.address : null, () => {
      this.dirty = true;
    });
  }

  target() {
    const fixed = props()?.terminal;
    if (typeof fixed === "string" && fixed) return this.hub.terminal(fixed) ? fixed : null;
    // the sacherd layout's tab row (sh-tabs) says which terminal its Chat | Terminal switch is on
    const pane = shared("sacherd.pane");
    if (typeof pane === "string" && pane && this.hub.terminal(pane)) return (this.last = pane);
    const f = focused();
    const now = f?.terminal ?? f?.agent ?? null;
    if (now && this.hub.terminal(now)) this.last = now;
    return this.last && this.hub.terminal(this.last) ? this.last : null;
  }

  async close() {
    this.hub?.close();
  }

  note(t, text) {
    return div().p(12).text_color(t.dim).child(text);
  }

  row(t, r, i) {
    const lines = r.text.split("\n");
    const shown = lines.slice(0, MAX_LINES).map((l) => (l.length > MAX_LINE ? l.slice(0, MAX_LINE) + "…" : l));
    if (lines.length > MAX_LINES) shown.push(`… ${lines.length - MAX_LINES} more lines`);
    return v_flex()
      .id(`sh-chat-m-${i}`)
      .w_full()
      .px(12)
      .py(6)
      .gap(2)
      .child(div().text_size(11).font_semibold().text_color(r.role === "user" ? t.accent : t.muted).child(ROLE[r.role] ?? r.role))
      .children(shown.map((l) => div().w_full().text_color(r.role === "system" ? t.muted : t.foreground).child(l || " ")));
  }

  render(_cx) {
    const t = theme();
    const root = v_flex().size_full().min_h(0).bg(t.background).text_size(13);
    if (!this.hub) return root.child(this.note(t, "Chat"));

    this.hub.sync();
    const address = this.target();
    if (address !== this.address) {
      this.address = address;
      this.count = -1;
      this.watch();
    }
    if (!address) return root.child(this.note(t, "Focus an agent's terminal to see its chat."));

    const feed = this.hub.feed(address);
    const term = this.hub.terminal(address);
    const all = feed ? rowsOf(feed.messages) : [];
    const rows = all.slice(-MAX_ROWS);
    const state = !feed || feed.loading ? "Loading…" : feed.readError ? feed.readError : !feed.available ? "No transcript" : `${all.length} messages${feed.backfilling ? ", loading earlier…" : ""}`;
    // new messages: the end of the list comes into view
    if (rows.length !== this.count) {
      this.count = rows.length;
      if (rows.length) this.scroll.scroll_to_item(rows.length - 1);
    }

    return root
      .child(
        h_flex()
          .flex_none()
          .h(30)
          .px(12)
          .gap(8)
          .items_center()
          .border_b(1)
          .border_color(t.border)
          .child(div().flex_1().min_w(0).truncate().font_semibold().text_color(t.foreground).child(term?.title || address))
          .child(div().flex_none().text_size(11).text_color(feed?.readError ? t.blocked : t.dim).child(state)),
      )
      .child(
        feed && !feed.loading && !rows.length
          ? this.note(t, feed.available ? "No messages yet." : "This terminal has no Claude Code or Codex transcript.")
          : v_flex()
              .id("sh-chat-list")
              .flex_1()
              .min_h(0)
              .py(6)
              .overflow_y_scrollbar()
              .track_scroll(this.scroll)
              .children(rows.map((r, i) => this.row(t, r, i))),
      );
  }
}
