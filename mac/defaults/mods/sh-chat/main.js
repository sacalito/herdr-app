// The chat of the focused terminal's agent, read from the agent's own transcript and drawn like the
// phone app's chat on a Mac (src/ui/chat/ with the desktop sizes of src/ui/theme.ts, text size 100%):
// meta bar, messages (your bubbles right, the agent's words across the pane as Markdown), tool calls as
// thin rows that open, file diffs, the todo strip, the live "working" line, in-chat search.
// Read only: the message box and the prompt cards are not here yet.
//
// The chat logic is the phone app's (src/core/, unchanged), bundled into ./core/sh-chat-core.js by
// `just sh-chat` (mac/scripts/build-sh-chat.ts): do not edit that file. It reaches the agent's
// machine through `hc` (core/adapter.ts) and keeps its own timers in a queue this view pumps
// (core/clock.ts), because mods have no setTimeout. What the view works out before drawing is in
// ./lib.js (ported from src/ui/chat/, tested with bun).
//
// The list is a plain scroll area holding the newest PAGE messages; reaching the top shows a page
// more (and asks the transcript for older ones). The app's lazy lists cannot be used: `list` cannot
// be scrolled from code (no following the bottom) and `v_virtual_list` needs every row's height.
//
// Props: { terminal? } shows that terminal's chat; without it the mod follows shared("sacherd.pane")
// (set by sh-tabs in the sacherd layout), else focused().terminal.
// Commands: `sh-chat.search` opens the search of the shown chat (the bar's magnifier does the same);
// `sh-chat.expand` opens every tool call and thought, again folds them.

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, ScrollHandle, TextView, InputState, Input } from "gpui-base";
import { hc, terminals, agents, focused, props, shared, theme, settings, checking, window, nextCommand } from "herdr";
import { ChatHub, clock } from "./core/sh-chat-core.js";
import * as L from "./lib.js";

// How often the chat core's timers are looked at. Nothing is drawn or run unless one is due.
const PUMP_MS = 100;
/** messages shown at first, and added each time the top is reached */
const PAGE = 60;
/** this close to the end (px) the list follows new output */
const NEAR_END = 48;
/** this close to the top (px) earlier messages are shown */
const NEAR_TOP = 240;
/** Claude Code's own spinner, in its orange */
const CLAUDE_ORANGE = "#D77757";
const SPINNER = ["·", "✢", "✳", "✶", "✻", "✽", "✻", "✶", "✳", "✢"];
const MONO_CHAR = 0.61; // a mono character's width per px of text size

const ico = (name, size, color) => svg(`mods/sh-chat/icons/${name}.svg`).size(size).flex_none().text_color(color);

export default class ShChat extends View {
  init(_props, cx) {
    this.hub = null;
    this.address = null; // the terminal whose chat is shown
    this.last = null; // the last terminal that had the focus (a focused mod pane has none)
    this.dirty = false; // the shown chat changed: redraw at the next pump
    this.visible = true;
    this.scroll = ScrollHandle.new();
    this.follow = true; // at the end of the list: new output stays in view
    this.away = false; // scrolled up: "Jump to latest" shows
    this.fresh = false; // a new message came while scrolled up
    this.newest = null;
    this.reveal = null; // a row to bring into view at the next draw
    this.listed = false; // the list was drawn at the last render
    this.topAt = 0; // when the top was last acted on
    this.open = new Set(); // opened tool rows, tool runs, thoughts, the todo strip
    this.all = false; // `sh-chat.expand`: everything open but what was clicked
    this.ui = new Map(); // per chat: { shown, more, loadingEarlier }
    this.search = null; // { query, cursor, input } while the search bar is open
    this.copied = null; // the code block whose Copy was just pressed
    this.segs = L.memo(400);
    this.code = L.memo(200);
    this.diffs = L.memo(200);
    // herdr-app check: no hc calls, no timers
    if (checking()) return;
    this.hub = new ChatHub({ hc, terminals });
    cx.timer.every(PUMP_MS, (cx) => this.pump(cx));
    cx.spawn(async (cx) => {
      for (;;) {
        const command = await nextCommand();
        if (command === "search") this.openSearch();
        // every tool call, tool run and thought open (again: folded), e.g. to read a whole turn
        else if (command === "expand") (this.all = !this.all), this.open.clear();
        cx.notify();
      }
    });
  }

  pump(cx) {
    // a window nobody sees: the chat goes back to slow reads until it shows again
    const visible = window()?.visible !== false;
    if (visible !== this.visible) {
      this.visible = visible;
      this.watch();
    }
    clock.run();
    // the list's place is read only while the list is drawn (the handle belongs to it)
    if (this.address && this.listed) {
      try {
        if (this.place()) this.dirty = true;
      } catch (err) {
        console.log(`sh-chat: place failed: ${String(err?.message ?? err)}`);
      }
    }
    if (this.dirty) {
      this.dirty = false;
      cx.notify();
    }
  }

  /** Where the list is: follows the end, shows the pill when scrolled up, shows earlier messages at the top. True = draw again. */
  place() {
    const view = this.scroll.viewport_size();
    if (!view.height) return false;
    const y = this.scroll.offset().y;
    const full = this.scroll.content_size().height;
    let changed = false;
    const atEnd = y + view.height >= full - NEAR_END;
    this.follow = atEnd;
    const away = y + view.height < full - 260;
    if (away !== this.away) {
      this.away = away;
      if (!away) this.fresh = false;
      changed = true;
    }
    if (y < NEAR_TOP && (!atEnd || full <= view.height + 1) && Date.now() - this.topAt > 400) changed = this.earlier() || changed;
    return changed;
  }

  state(address = this.address) {
    let s = this.ui.get(address);
    if (!s) this.ui.set(address, (s = { shown: PAGE, more: true, loadingEarlier: false }));
    return s;
  }

  /** The top was reached: a page more of what is loaded, else older messages from the transcript. */
  earlier() {
    const feed = this.hub.feed(this.address);
    const s = this.state();
    if (!feed || feed.loading || !feed.messages.length) return false;
    this.topAt = Date.now();
    const total = feed.messages.length;
    if (s.shown < total) {
      const first = feed.messages[total - s.shown];
      s.shown = Math.min(total, s.shown + PAGE);
      // the message that was first stays on screen, the ones before it above it
      this.reveal = first?.id ?? null;
      return true;
    }
    if (!s.more || s.loadingEarlier || feed.backfilling) return false;
    s.loadingEarlier = true;
    feed.loadEarlier().then(
      (more) => ((s.more = more), (s.loadingEarlier = false), (this.dirty = true)),
      () => ((s.more = false), (s.loadingEarlier = false), (this.dirty = true)),
    );
    return true;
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

  /** Open rows: the ones clicked, the other way round while "expand" is on. */
  opened(key) {
    return this.all !== this.open.has(key);
  }

  toggle(key, cx) {
    if (!this.open.delete(key)) this.open.add(key);
    cx.notify();
  }

  // -- search

  openSearch() {
    if (this.search || !this.address) return;
    const input = InputState.new({ placeholder: "Search this chat" });
    this.search = { query: "", cursor: 0, input };
    input.on("change", (_e, cx) => {
      this.search.query = input.value();
      this.search.cursor = 0;
      this.search.moved = true;
      cx.notify();
    });
    input.on("submit", (_e, cx) => this.step(1, cx));
    input.focus();
  }

  closeSearch(cx) {
    this.search?.input.release?.();
    this.search = null;
    cx.notify();
  }

  step(by, cx) {
    const s = this.search;
    if (!s || !s.count) return;
    s.cursor = (Math.min(s.cursor, s.count - 1) + by + s.count) % s.count;
    s.moved = true;
    cx.notify();
  }

  // -- pieces

  colors(t) {
    return { ...t, terminal_foreground: t.terminal_foreground ?? t.foreground };
  }

  spinner(size, color) {
    return ico("spinner", size, color).spin(900);
  }

  /** A code block: language, Copy, sideways scroll, light colors. Also used for what a tool took and gave. */
  codeBlock(t, id, code, { lang = "", title, maxHeight, flat } = {}) {
    const c = this.colors(t);
    const { lines, more, longest } = this.code(`${t.background}\n${lang}\n${code}`, () => L.codeLines(code, lang, c));
    const copied = this.copied === id;
    const body = v_flex()
      .flex_none()
      .min_w(longest * 12.5 * MONO_CHAR + 20)
      .p(9)
      .font_family(this.mono)
      .text_size(12.5)
      .line_height("18px")
      .children(lines.map((line) => (line.length === 1 ? div().flex_none().whitespace_nowrap().text_color(line[0].color).child(line[0].text) : h_flex().flex_none().whitespace_nowrap().min_h(18).children(line.map((sp) => div().flex_none().text_color(sp.color).child(sp.text))))))
      .when(more > 0, (el) => el.child(div().text_color(t.dim).child(`⋯ ${more} more lines`)));
    const across = div().id(`${id}-x`).w_full().overflow_x_scroll().child(body);
    return v_flex()
      .w_full()
      .overflow_hidden()
      .bg(t.chrome)
      .when(!flat, (el) => el.rounded(7).border(1).border_color(t.border))
      .child(
        h_flex()
          .flex_none()
          .h(26)
          .pl(13)
          .pr(4)
          .items_center()
          .justify_between()
          .bg(t.hover)
          .border_b(1)
          .border_color(t.border)
          .child(div().flex_1().min_w(0).truncate().font_family(this.mono).text_size(11).text_color(t.dim).child(title ?? (lang || "code")))
          .child(
            h_flex()
              .id(`${id}-copy`)
              .flex_none()
              .h(22)
              .px(9)
              .gap(6)
              .items_center()
              .rounded(8)
              .cursor_pointer()
              .hover((s) => s.bg(t.selected ?? t.hover))
              .on_click((_e, cx) => {
                cx.write_to_clipboard(code);
                this.copied = id;
                cx.timer.after(1500, (cx) => {
                  if (this.copied === id) this.copied = null;
                  cx.notify();
                });
                cx.notify();
              })
              .child(ico(copied ? "check" : "copy", 13, copied ? t.ansi2 : t.muted))
              .child(div().text_size(11.5).font_medium().text_color(copied ? t.ansi2 : t.muted).child(copied ? "Copied" : "Copy")),
          ),
      )
      .child(maxHeight ? div().id(`${id}-y`).w_full().max_h(maxHeight).overflow_y_scroll().child(across) : across);
  }

  /** Markdown: prose by the app's own Markdown element (selectable, links open), code blocks by ours. */
  markdown(t, id, text, { dim, query } = {}) {
    const segs = this.segs(text, () => L.segments(text));
    return v_flex()
      .w_full()
      .min_w(0)
      .gap(7)
      .text_size(dim ? 13 : 13.5)
      .line_height(dim ? "18.5px" : "19.5px")
      .text_color(dim ? t.muted : t.foreground)
      .children(
        segs.map((seg, i) => {
          if (seg.kind === "code") return this.codeBlock(t, `${id}-c${i}`, seg.code, { lang: seg.lang });
          let el = TextView.markdown(`${id}-p${i}`, seg.text).selectable(true);
          if (query) for (const [a, b] of L.rangesOf(seg.text, query)) el = el.highlight_range(a, b, L.alpha(t.working, 0.35));
          return div().w_full().min_w(0).child(el);
        }),
      );
  }

  thinking(t, id, text) {
    const open = this.opened(id);
    return v_flex()
      .w_full()
      .child(
        h_flex()
          .id(id)
          .flex_none()
          .items_center()
          .gap(6)
          .py(1)
          .cursor_pointer()
          .on_click((_e, cx) => this.toggle(id, cx))
          .child(ico("lightbulb", 13, t.dim))
          .child(div().text_size(12.5).font_medium().text_color(t.dim).child("Thought"))
          .child(ico(open ? "chevron-down" : "chevron-right", 14, t.dim)),
      )
      .when(open, (el) => el.child(div().mt(6).ml(6).pl(12).border_l(2).border_color(t.border).child(this.markdown(t, `${id}-md`, text, { dim: true }))));
  }

  diffLines(t, id, lines, max = 300) {
    const shown = lines.length > max ? lines.slice(0, max) : lines;
    const width = Math.max(20, ...shown.map((l) => l.text.length)) * 12 * MONO_CHAR + 44;
    const hunk = (text) => div().flex_none().w_full().px(12).whitespace_nowrap().text_size(11).line_height("18px").text_color(t.dim).bg(t.hover).child(text);
    return div()
      .id(id)
      .w_full()
      .overflow_x_scroll()
      .child(
        v_flex()
          .flex_none()
          .min_w_full()
          .w(width)
          .py(6)
          .font_family(this.mono)
          .text_size(12)
          .line_height("17.5px")
          .children(
            shown.map((l) =>
              l.kind === "@"
                ? hunk(l.text ? `⋯ ${l.text}` : "⋯")
                : div()
                    .flex_none()
                    .w_full()
                    .px(12)
                    .whitespace_nowrap()
                    .text_color(l.kind === "+" ? t.ansi2 : l.kind === "-" ? t.ansi1 : t.terminal_foreground ?? t.foreground)
                    .when(l.kind === "+", (el) => el.bg(L.alpha(t.ansi2, 0.1)))
                    .when(l.kind === "-", (el) => el.bg(L.alpha(t.ansi1, 0.1)))
                    .child(`${l.kind === " " ? "  " : `${l.kind} `}${l.text.replace(/\t/g, "  ") || " "}`),
            ),
          )
          .when(lines.length > max, (el) => el.child(hunk(`⋯ ${lines.length - max} more lines`))),
      );
  }

  /** What a tool call changes in files: per file its path, +/- counts and the line diff. */
  toolDiff(t, id, tool) {
    const files = this.diffs(id, () => L.toolDiffs(tool));
    return v_flex()
      .w_full()
      .children(
        files.map((f, i) => {
          const count = f.head ? L.diffCount(f.head) : null;
          return v_flex()
            .w_full()
            .when(Boolean(count), (el) =>
              el.child(
                h_flex()
                  .flex_none()
                  .h(26)
                  .pl(12)
                  .pr(8)
                  .gap(10)
                  .items_center()
                  .bg(t.hover)
                  .border_b(1)
                  .border_color(t.border)
                  .font_family(this.mono)
                  .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.muted).child(f.path))
                  .child(h_flex().flex_none().gap(6).text_size(11).child(div().text_color(t.ansi2).child(`+${count.added}`)).child(div().text_color(t.ansi1).child(`−${count.removed}`))),
              ),
            )
            .when(!count, (el) => el.child(div().h(1).bg(t.border)))
            .child(this.diffLines(t, `${id}-d${i}`, f.lines));
        }),
      );
  }

  todoRows(t, todos) {
    return todos.map((todo) => {
      const done = todo.status === "completed";
      return h_flex()
        .w_full()
        .items_start()
        .gap(10)
        .px(13)
        .py(5)
        .child(
          todo.status === "in_progress"
            ? h_flex().flex_none().w(17).h(19).items_center().justify_center().child(this.spinner(13, t.working))
            : h_flex()
                .flex_none()
                .size(17)
                .mt(1)
                .rounded(5)
                .items_center()
                .justify_center()
                .border(1.5)
                .border_color(done ? t.ansi2 : t.dim)
                .when(done, (el) => el.bg(t.ansi2).child(ico("check", 11, t.background))),
        )
        .child(div().flex_1().min_w(0).text_size(13).line_height("19px").text_color(done ? t.dim : t.foreground).when(done, (el) => el.line_through()).child(todo.text ?? todo.content ?? ""));
    });
  }

  toolDetail(t, id, tool) {
    const { input, result, name } = tool;
    const path = L.pathOf(tool);
    let top;
    if (name === "Bash" || name === "BashOutput") top = this.codeBlock(t, `${id}-in`, L.str(L.field(input, "command")) || tool.summary, { lang: "bash", title: "command", flat: true });
    else if (L.editsOf(tool).length || L.patchOf(tool)) top = this.toolDiff(t, `${id}-diff`, tool);
    else if (name === "TodoWrite" && Array.isArray(L.field(input, "todos"))) top = v_flex().w_full().py(8).children(this.todoRows(t, L.field(input, "todos")));
    else if (name === "Read" && path) top = div().w_full().px(13).pt(10).pb(8).font_family(this.mono).text_size(12).text_color(t.muted).child(path);
    else top = this.codeBlock(t, `${id}-in`, L.str(input), { lang: "json", title: "input", maxHeight: 220, flat: true });
    const showResult = result && result.text.trim() && name !== "TodoWrite";
    return v_flex()
      .w_full()
      .ml(20)
      .my(3)
      .rounded(7)
      .border(1)
      .border_color(t.border)
      .bg(t.canvas)
      .overflow_hidden()
      .child(top)
      .when(Boolean(showResult), (el) =>
        el.child(
          result.isError
            ? div()
                .id(`${id}-err`)
                .w_full()
                .max_h(280)
                .overflow_y_scroll()
                .border_t(1)
                .border_color(t.border)
                .bg(L.alpha(t.blocked, 0.07))
                .p(9)
                .font_family(this.mono)
                .text_size(12)
                .line_height("17.5px")
                .text_color(t.blocked)
                .children(result.text.split("\n").slice(0, 200).map((l) => div().w_full().child(l || " ")))
            : div().w_full().border_t(1).border_color(t.border).child(this.codeBlock(t, `${id}-out`, result.text, { lang: name === "Read" ? L.langOf(path) : "", title: name === "Read" ? "contents" : "output", maxHeight: 280, flat: true })),
        ),
      )
      .when(!result, (el) => el.child(div().px(13).pt(10).pb(12).text_size(11.5).font_medium().text_color(t.dim).child("RUNNING…")));
  }

  toolRow(t, id, tool) {
    const open = this.opened(id);
    const error = tool.result?.isError;
    const sub = tool.subagent;
    return v_flex()
      .w_full()
      .child(
        h_flex()
          .id(id)
          .w_full()
          .min_h(25)
          .items_center()
          .gap(7)
          .pl(2)
          .pr(4)
          .py(2)
          .rounded(5)
          .cursor_pointer()
          .hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => this.toggle(id, cx))
          .child(ico(L.TOOL_ICONS[tool.name] ?? "wrench", 13, error ? t.blocked : t.muted))
          .child(div().flex_none().text_size(12.5).font_semibold().text_color(error ? t.blocked : t.foreground).child(tool.name))
          .child(div().flex_1().min_w(0).truncate().font_family(this.mono).text_size(12).text_color(error ? L.alpha(t.blocked, 0.8) : t.muted).child(String(tool.summary ?? "").split("\n")[0]))
          .when(Boolean(sub), (el) => el.child(div().flex_none().text_size(11.5).text_color(t.dim).child(`${sub.messages} ${sub.messages === 1 ? "step" : "steps"}${!sub.done && sub.lastTool ? ` · ${sub.lastTool}` : ""}`)))
          .when(L.toolRunning(tool), (el) => el.child(this.spinner(11, t.working)))
          .when(!L.toolRunning(tool) && Boolean(error), (el) => el.child(ico("x", 12, t.blocked)))
          .child(ico(open ? "chevron-down" : "chevron-right", 12, t.dim)),
      )
      .when(open, (el) => el.child(this.toolDetail(t, id, tool)));
  }

  /** Consecutive tool calls: thin rows, no card. A finished run of FOLD_FROM or more is one line until it is clicked. */
  toolGroup(t, id, tools) {
    const running = tools.some(L.toolRunning);
    const folds = tools.length >= L.FOLD_FROM && !running;
    const open = this.opened(id);
    const errors = tools.filter((tool) => tool.result?.isError).length;
    const rows = () => tools.map((tool) => this.toolRow(t, `${id}-${tool.id}`, tool));
    if (!folds) return v_flex().w_full().children(rows());
    return v_flex()
      .w_full()
      .child(
        h_flex()
          .id(id)
          .w_full()
          .min_h(25)
          .items_center()
          .gap(7)
          .pl(2)
          .pr(4)
          .py(2)
          .rounded(5)
          .cursor_pointer()
          .hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => this.toggle(id, cx))
          .child(ico("wrench", 13, t.dim))
          .child(div().flex_1().min_w(0).truncate().text_size(12.5).font_medium().text_color(t.muted).child(L.runLabel(tools)))
          .when(errors > 0, (el) => el.child(div().flex_none().text_size(11.5).text_color(t.blocked).child(`${errors} failed`)))
          .child(ico(open ? "chevron-down" : "chevron-right", 12, t.dim)),
      )
      .when(open, (el) => el.child(v_flex().w_full().pl(12).children(rows())));
  }

  message(t, m, now, found, query) {
    if (m.role === "system") {
      const text = m.blocks.map((b) => (b.kind === "text" ? b.text : "")).join(" ").trim();
      return text ? h_flex().w_full().justify_center().py(2).child(div().text_size(11.5).font_medium().text_color(t.dim).child(text)) : null;
    }
    const picture = () => div().px(12).py(8).rounded(12).bg(t.hover).text_size(13).text_color(t.dim).child("Image");
    if (m.role === "user") {
      const text = L.messageText(m);
      const images = m.blocks.filter((b) => b.kind === "image");
      return h_flex()
        .w_full()
        .justify_end()
        .child(
          v_flex()
            .max_w("86%")
            .min_w(0)
            .items_end()
            .gap(3)
            .children(images.map(picture))
            .when(Boolean(text), (el) =>
              el.child(
                v_flex()
                  .min_w(0)
                  .max_w_full()
                  .bg(t.raised)
                  .rounded(9)
                  .rounded_br(3)
                  .px(10)
                  .py(5)
                  .text_size(13.5)
                  .line_height("19.5px")
                  .text_color(t.foreground)
                  .when(found, (b) => b.border(1.5).border_color(t.working))
                  .children(text.split("\n").slice(0, 400).map((l) => div().min_w(0).child(l || " "))),
              ),
            )
            .child(div().mr(4).text_size(10.5).text_color(t.dim).child(L.clockText(m.time, now))),
        );
    }
    const id = `sh-m-${m.id}`;
    return v_flex()
      .w_full()
      .min_w(0)
      .gap(6)
      .when(found, (el) => el.rounded(12).bg(L.alpha(t.working, 0.1)).px(8).py(6))
      .children(
        L.partsOf(m.blocks).map((p) =>
          p.kind === "tools"
            ? this.toolGroup(t, `${id}-${p.key}`, p.tools)
            : p.block.kind === "text"
              ? this.markdown(t, `${id}-${p.key}`, p.block.text, { query: found ? query : null })
              : p.block.kind === "thinking"
                ? this.thinking(t, `${id}-${p.key}`, p.block.text)
                : h_flex().child(picture()),
        ),
      );
  }

  row(t, r, now, found, query) {
    const body = this.message(t, r.message, now, found, query);
    return v_flex()
      .id(`sh-row-${r.key}`)
      .w_full()
      .flex_none()
      .pt(body ? r.gap : 0)
      .when(Boolean(r.divider), (el) => el.child(h_flex().w_full().justify_center().pb(8).child(div().text_size(11).font_medium().text_color(t.dim).child(r.divider))))
      .when(Boolean(body), (el) => el.child(body));
  }

  /** The live line while the agent works, like Claude Code's own: glyph, verb, (time · tokens); the running tool under it. */
  working(t, feed, agent, claude) {
    const activity = feed.activity;
    const color = claude ? CLAUDE_ORANGE : t.working;
    const elapsed = activity?.elapsed ?? (agent?.since ? L.elapsedText(Date.now() - agent.since) : "");
    const meta = [elapsed, activity?.detail].filter(Boolean).join(" · ");
    return v_flex()
      .max_w_full()
      .gap(2)
      .px(2)
      .py(3)
      .font_family(this.mono)
      .child(
        h_flex()
          .items_center()
          .gap(8)
          .child(div().flex_none().w(14).text_center().text_size(13).line_height("17px").text_color(color).frames(SPINNER, 120))
          .child(div().min_w(0).truncate().text_size(12.5).text_color(color).loop("opacity", { from: 0.55, to: 1, period: 1800 }).child(activity?.line || "Working…"))
          .when(Boolean(meta), (el) => el.child(div().flex_none().text_size(11.5).text_color(t.dim).child(`(${meta})`))),
      )
      .when(Boolean(activity?.tool), (el) => el.child(h_flex().items_center().gap(7).pl(6).text_size(11.5).text_color(t.dim).child(div().flex_none().child("⎿")).child(div().min_w(0).truncate().child(activity.tool))));
  }

  metaBar(t, meta) {
    const chip = () => h_flex().flex_none().h(21).px(7).gap(4).items_center().rounded(6).bg(t.hover).text_size(11.5).font_medium().text_color(t.muted);
    const claude = !meta?.model || meta.model.startsWith("claude");
    const mode = L.modeOf(meta?.mode);
    const pct = meta?.contextPct;
    const pctColor = pct === undefined ? t.dim : pct >= 85 ? t.blocked : pct >= 70 ? t.working : t.muted;
    return h_flex()
      .flex_none()
      .h(30)
      .px(14)
      .gap(5)
      .items_center()
      .bg(t.background)
      .border_b(1)
      .border_color(t.border)
      .when(Boolean(meta?.model), (el) => el.child(chip().child(L.modelName(meta.model))))
      .when(claude && Boolean(meta?.model), (el) => el.child(chip().child(ico("gauge", 12, t.dim)).child(meta.effort ? L.effortTitle(meta.effort) : "Effort")))
      .when(Boolean(mode), (el) => el.child(chip().text_color(t[mode.tone] ?? t.muted).child(ico(mode.icon, 12, t[mode.tone] ?? t.muted)).child(mode.label)))
      .child(div().flex_1())
      .child(
        h_flex()
          .id("sh-chat-search-open")
          .flex_none()
          .size(22)
          .items_center()
          .justify_center()
          .rounded(6)
          .cursor_pointer()
          .tooltip("Search this chat")
          .hover((s) => s.bg(t.hover))
          .on_click((_e, cx) => {
            if (this.search) this.closeSearch(cx);
            else this.openSearch();
            cx.notify();
          })
          .child(ico("search", 13, this.search ? t.accent : t.dim)),
      )
      .when(pct !== undefined, (el) =>
        el.child(
          h_flex()
            .flex_none()
            .h(21)
            .px(4)
            .gap(4)
            .items_center()
            .tooltip(`Context ${pct}% full`)
            .child(div().relative().flex_none().size(18).child(ico("ring-track", 18, t.hover).absolute().inset_0()).child(ico(`ring-${L.ringStep(pct)}`, 18, pctColor).absolute().inset_0()))
            .child(div().text_size(11.5).font_medium().text_color(pctColor).child(`${pct}%`)),
        ),
      );
  }

  searchBar(t, feed, s) {
    const button = (id, icon, label, enabled, action) =>
      h_flex()
        .id(id)
        .flex_none()
        .w(36)
        .h(40)
        .items_center()
        .justify_center()
        .rounded(8)
        .tooltip(label)
        .when(enabled, (el) => el.cursor_pointer().hover((st) => st.bg(t.hover)).on_click(action))
        .child(ico(icon, 17, enabled ? t.muted : L.alpha(t.dim, 0.5)));
    const q = s.query.trim();
    const many = s.count > 1;
    const ui = this.state();
    return v_flex()
      .flex_none()
      .child(
        h_flex()
          .h(46)
          .pl(14)
          .pr(4)
          .gap(6)
          .items_center()
          .bg(t.chrome)
          .border_b(1)
          .border_color(t.border)
          .child(ico("search", 16, t.dim))
          .child(Input.new(s.input).flex_1().min_w(60).h(44).ml(3).text_size(15.5).text_color(t.foreground))
          .child(div().flex_none().min_w(52).text_size(12.5).font_medium().text_color(t.dim).child(q.length < 2 ? "" : s.count ? `${Math.min(s.cursor, s.count - 1) + 1} of ${s.count}` : "None"))
          .child(button("sh-chat-search-up", "chevron-up", "Older match", many, (_e, cx) => this.step(1, cx)))
          .child(button("sh-chat-search-down", "chevron-down", "Newer match", many, (_e, cx) => this.step(-1, cx)))
          .child(button("sh-chat-search-close", "x", "Close the search", true, (_e, cx) => this.closeSearch(cx))),
      )
      .when(ui.more && q.length >= 2, (el) =>
        el.child(
          h_flex()
            .id("sh-chat-search-older")
            .min_h(34)
            .px(14)
            .gap(8)
            .items_center()
            .justify_center()
            .bg(t.hover)
            .cursor_pointer()
            .on_click((_e, cx) => {
              if (ui.loadingEarlier) return;
              ui.loadingEarlier = true;
              feed.loadEarlier().then(
                (more) => ((ui.more = more), (ui.loadingEarlier = false), (this.dirty = true)),
                () => ((ui.more = false), (ui.loadingEarlier = false), (this.dirty = true)),
              );
              cx.notify();
            })
            .when(ui.loadingEarlier, (e2) => e2.child(this.spinner(13, t.dim)))
            .child(div().text_size(12.5).font_medium().text_color(t.muted).child(ui.loadingEarlier ? "Loading older messages…" : "Only the loaded messages are searched. Load older ones")),
        ),
      );
  }

  todoStrip(t, todos, working) {
    const st = L.todoState(todos);
    if (!st) return null;
    const open = this.opened("todos");
    return v_flex()
      .w_full()
      .rounded(9)
      .border(1)
      .border_color(t.border)
      .bg(t.popover)
      .overflow_hidden()
      .child(
        h_flex()
          .id("sh-chat-todos")
          .h(30)
          .px(12)
          .gap(9)
          .items_center()
          .cursor_pointer()
          .on_click((_e, cx) => this.toggle("todos", cx))
          .child(working && st.current?.status === "in_progress" ? this.spinner(13, t.working) : ico("list-todo", 14, t.muted))
          .child(div().flex_none().text_size(12).font_semibold().text_color(t.muted).child(`${st.done} of ${st.total}`))
          .child(div().flex_1().min_w(0).truncate().text_size(12.5).text_color(t.foreground).child(open ? "Todos" : st.current?.text ?? ""))
          .child(ico(open ? "chevron-down" : "chevron-up", 15, t.dim)),
      )
      .child(div().w_full().h(2).bg(t.hover).child(div().h(2).w(`${Math.round((st.done / st.total) * 100)}%`).bg(t.ansi2)))
      .when(open, (el) => el.child(v_flex().w_full().py(7).children(this.todoRows(t, todos))));
  }

  empty(t, title, text) {
    return v_flex()
      .flex_1()
      .min_h(0)
      .items_center()
      .justify_center()
      .px(36)
      .gap(10)
      .child(h_flex().size(68).mb(8).rounded(22).items_center().justify_center().bg(t.hover).border(1).border_color(t.border).child(ico("messages-square", 28, t.muted)))
      .child(div().text_size(19).font_semibold().text_color(t.foreground).text_center().child(title))
      .child(div().max_w(520).text_size(15).line_height("22px").text_color(t.muted).text_center().child(text));
  }

  /** The chat while its first read is on the way: grey bubbles breathing where messages will be. */
  skeleton(t) {
    const line = (w) => div().h(13).w(w).rounded(7).bg(t.hover);
    const bubble = (w) => h_flex().w_full().justify_end().child(div().h(30).w(w).rounded(9).bg(t.raised));
    return v_flex()
      .flex_1()
      .min_h(0)
      .justify_end()
      .px(20)
      .pb(22)
      .gap(18)
      .loop("opacity", { from: 0.45, to: 1, period: 1500 })
      .child(bubble("62%"))
      .child(v_flex().gap(10).child(line("92%")).child(line("84%")).child(line("56%")))
      .child(div().h(25).rounded(7).bg(t.hover))
      .child(v_flex().gap(10).child(line("88%")).child(line("70%")))
      .child(bubble("44%"))
      .child(v_flex().gap(10).child(line("80%")).child(line("38%")));
  }

  render(_cx) {
    const t = theme();
    this.mono = settings()?.font_family ?? "JetBrains Mono";
    const root = v_flex().size_full().min_h(0).bg(t.background).text_size(13.5).text_color(t.foreground);
    if (!this.hub) return root.child(div().p(12).text_color(t.dim).child("Chat"));

    this.hub.sync();
    const address = this.target();
    if (address !== this.address) {
      this.address = address;
      this.follow = true;
      this.away = this.fresh = false;
      this.newest = null;
      this.reveal = null;
      if (this.search) {
        this.search.input.release?.();
        this.search = null;
      }
      this.watch();
    }
    if (!address) return root.child(this.empty(t, "No chat here", "Focus an agent's terminal to see its chat."));

    const feed = this.hub.feed(address);
    const messages = feed?.messages ?? [];
    const ui = this.state(address);
    const reading = !feed || feed.loading;
    this.listed = false;
    // no transcript at all (and not because it cannot be read right now): this pane has no chat
    if (feed && !feed.available && !reading && !feed.readError && !feed.prompt) return root.child(this.empty(t, "No chat for this pane", "Chat reads an agent's own transcript, and there is none here yet. It works with Claude Code and Codex; everything else is in the terminal."));

    const agent = agents().find((a) => a.address === address);
    const working = this.hub.status(address) === "working";
    const claude = this.hub.program(address) !== "codex";
    const meta = feed?.meta;
    const now = Date.now();

    // the search: the messages loaded so far, newest match first
    const s = this.search;
    let foundId;
    if (s) {
      const matches = L.findMatches(messages, s.query);
      s.count = matches.length;
      foundId = matches.length ? matches[Math.min(s.cursor, matches.length - 1)] : undefined;
      if (foundId && s.moved) {
        const at = messages.findIndex((m) => m.id === foundId);
        if (messages.length - at > ui.shown) ui.shown = messages.length - at + 5;
        this.reveal = foundId;
      }
      s.moved = false;
    }

    ui.shown = Math.max(PAGE, Math.min(ui.shown, Math.max(PAGE, messages.length)));
    const from = Math.max(0, messages.length - ui.shown);
    const rows = L.rowsFor(messages, from);

    // a new message at the end while scrolled up (older ones arriving at the top do not count)
    const newest = messages[messages.length - 1]?.id ?? null;
    if (newest !== this.newest) {
      if (this.newest && this.away) this.fresh = true;
      this.newest = newest;
    }

    this.listed = rows.length > 0;
    // children of the list: [top note, ...rows, the live end]
    if (this.reveal) {
      const at = rows.findIndex((r) => r.key === this.reveal);
      if (at >= 0) this.scroll.scroll_to_item(at + 1);
      this.reveal = null;
    } else if (this.follow && rows.length) this.scroll.scroll_to_item(rows.length + 1);

    const atStart = from === 0 && !ui.more && !feed.backfilling;
    const top = h_flex()
      .w_full()
      .flex_none()
      .justify_center()
      .py(atStart || ui.loadingEarlier || feed?.backfilling ? 16 : 4)
      .when(ui.loadingEarlier || Boolean(feed?.backfilling), (el) => el.child(this.spinner(15, t.dim)))
      .when(atStart, (el) => el.child(div().text_size(11.5).text_color(t.dim).child("The start of this conversation")));
    const end = v_flex()
      .w_full()
      .flex_none()
      .pb(12)
      .when(working, (el) =>
        el
          .pt(8)
          .when(Boolean(feed.partial), (e2) => e2.child(div().mb(6).pl(12).border_l(2).border_color(L.alpha(t.working, 0.45)).opacity(0.75).child(this.markdown(t, "sh-chat-partial", feed.partial, { dim: true }))))
          .child(this.working(t, feed, agent, claude)),
      );
    const strip = feed?.todos && !feed.prompt ? this.todoStrip(t, feed.todos, working) : null;

    return root
      .when(Boolean(meta && (meta.model || meta.mode || meta.contextPct !== undefined)), (el) => el.child(this.metaBar(t, meta)))
      .when(Boolean(s), (el) => el.child(this.searchBar(t, feed, s)))
      .when(Boolean(feed?.readError), (el) =>
        el.child(
          h_flex()
            .flex_none()
            .px(14)
            .py(8)
            .gap(9)
            .items_center()
            .bg(L.alpha(t.working, 0.1))
            .border_b(1)
            .border_color(L.alpha(t.working, 0.3))
            .child(this.spinner(13, t.working))
            .child(div().flex_1().min_w(0).text_size(13).line_height("18px").font_medium().text_color(t.working).child(`Can't read the transcript, retrying. ${feed.readError}`)),
        ),
      )
      .child(
        (reading || (feed.readError && !feed.available)) && !rows.length
          ? this.skeleton(t)
          : !rows.length
            ? this.empty(t, "Nothing said yet", "This agent has not been sent a message.")
            : v_flex()
                .relative()
                .flex_1()
                .min_h(0)
                .child(
                  v_flex()
                    .id("sh-chat-list")
                    .size_full()
                    .px(20)
                    .pt(6)
                    .overflow_y_scrollbar()
                    .track_scroll(this.scroll)
                    .child(top)
                    .children(rows.map((r) => this.row(t, r, now, r.key === foundId, s?.query)))
                    .child(end),
                )
                .when(this.away, (el) =>
                  el.child(
                    h_flex()
                      .absolute()
                      .bottom(10)
                      .left_0()
                      .w_full()
                      .justify_center()
                      .child(
                        h_flex()
                          .id("sh-chat-jump")
                          .h(28)
                          .px(10)
                          .gap(6)
                          .items_center()
                          .rounded(8)
                          .bg(t.raised)
                          .border(1)
                          .border_color(t.border)
                          .shadow_lg()
                          .cursor_pointer()
                          .on_click((_e, cx) => {
                            this.follow = true;
                            this.away = this.fresh = false;
                            cx.notify();
                          })
                          .when(this.fresh, (e2) => e2.child(div().size(7).rounded(4).bg(t.accent)))
                          .child(div().text_size(12).font_medium().text_color(t.foreground).child(this.fresh ? "New messages" : "Jump to latest"))
                          .child(ico("arrow-down", 14, t.foreground)),
                      ),
                  ),
                ),
      )
      .when(Boolean(strip), (el) => el.child(div().flex_none().px(20).pt(4).pb(10).child(strip)));
  }
}
