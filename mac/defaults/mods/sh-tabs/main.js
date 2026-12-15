import { View, div, svg, image } from "gpui-kit";
import { Button, h_flex, Scrollbar, ScrollHandle } from "gpui-base";
import { spaces, panes, nextCommand, checking, run, openOverlay, theme, window, shared, setShared, layout, layoutOptions, settings, updates, focused } from "herdr";
import { SIDEBAR, DEFAULT_SIDEBAR_WIDTH, expanded, findNode, railWidth, sidebarMode, sidebarWidthKey, resizeSidebar, rememberWidth, toggleSidebar, hideSidebar, showSidebar } from "./sidebar.js";

// Sac Herd's tab row: the shipped sheet-tabs with two changes.
// 1. + (and cmd-t, bound to tab.new) opens a terminal tab at once and shows it; the agents menu
//    is on the +'s right click.
// 2. Its menus open in the middle of the window: `sh-tabs.new` (the agents menu) and
//    `sh-tabs.menu` (the shown tab's menu) open them from a key.
// 3. The Settings gear is the last button on the right, after Files / Changes (the sidebar has no
//    footer). The frame draws its "Sac Herd <v> is ready · Restart" pill left of Files: while it
//    shows (`window().update_pill`) this row keeps PILL_ROOM free there and says in shared
//    "sacherd.topbar.pill" where that room ends, so the pill lands in it.
// 4. Files can live in the left sidebar instead (the layout's "Files pane" option = left): then
//    this row has no Files button, the right panel never shows Files, and the sidebar's
//    `sidebar-files` block is shown (hidden again on the rail). This row keeps the two in step.
// 5. Tabs reorder like a browser's: the dragged tab follows the pointer over the others, which
//    slide out of its way, and it lands in the gap on release (see `dragMove`).
// 6. A tab whose agent is working is tinted with the theme's `working` color, one that needs you
//    with its `blocked` (red) color (see `WORKING_TINT`).

// Same as the agents mod: drops a status glyph, keeps a leading bracket or quote.
const clean = (s) => (s ?? "").replace(/^[^\p{L}\p{N}\p{Ps}\p{Pi}]+/u, "").replace(/^\[ [!.] \] /, "").trim();
const TAB_HEIGHT = 35;
// A press that moves this far (px) is a drag, not a click.
const DRAG_START = 4;
// How long (ms) a tab takes to slide out of a dragged tab's way.
const SLIDE = 130;
// The active tab's slot is this much wider on each side: its feet.
const FOOT = 9;
// A working / needs-you tab's tint: the theme's `working` / `blocked` color at 0x24 / 255 = 14%, as #rrggbbaa.
const WORKING_TINT = "24";
// Room for the frame's update pill (window.rs UPDATE_PILL_MAX_WIDTH) and a gap.
const PILL_ROOM = 348;
export const PILL_KEY = "sacherd.topbar.pill";
const FILES_PART = "sidebar-files";

// A tab Herdr named (unnamed, or after its program) follows its agent's live
// title, as the agents list does; a name the person gave stays.
function label(tab, lead) {
  const prog = lead?.program?.name;
  const base = tab.named ? tab.name : prog ?? "Terminal";
  if (!lead?.program?.agent) return base;
  const live = clean(lead.title);
  // clean() would strip a path's leading ~ or /: test the title with only its status glyph gone.
  const path = /^[~/]|^[A-Za-z]:\\/.test((lead.title ?? "").replace(/^[^\p{L}\p{N}~/]+/u, ""));
  const telling = live && live !== lead.terminal && live !== prog && !path && !live.includes("@") && live.toLowerCase() !== lead.program.key;
  return (tab.name === prog || !tab.named) && telling ? live : base;
}

// Black or white text, whichever reads better on a program's background.
function inkOn(hex) {
  const lin = v => (v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  const [r, g, b] = [1, 3, 5].map(i => lin(parseInt(hex.slice(i, i + 2), 16)));
  const light = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return (light + 0.05) / 0.05 >= 1.05 / (light + 0.05) ? "#000000" : "#ffffff";
}

function mix(background, foreground, weight) {
  return "#" + [1, 3, 5].map(i => {
    const base = parseInt(background.slice(i, i + 2), 16);
    const ink = parseInt(foreground.slice(i, i + 2), 16);
    return Math.round(base + (ink - base) * weight).toString(16).padStart(2, "0");
  }).join("");
}

// Where a dragged tab lands among the `others` (their widths, in order, the dragged one taken
// out): the slot it holds now, moved on while its `center` is past the middle of the tab next to
// the gap. That neighbor then takes the freed place, `width` away, so going back takes as far
// again: the tabs never flicker at a boundary. Held against either end of the strip, it lands
// there: its center can never pass the middle of an end tab as narrow as it or narrower.
export function landing(others, width, center, slot) {
  slot = Math.max(0, Math.min(others.length, slot));
  const total = others.reduce((sum, w) => sum + w, 0) + width;
  if (center - width / 2 <= 0.5) return 0;
  if (center + width / 2 >= total - 0.5) return others.length;
  let gap = others.slice(0, slot).reduce((sum, w) => sum + w, 0);
  for (;;) {
    if (slot < others.length && center > gap + width + others[slot] / 2) gap += others[slot++];
    else if (slot > 0 && center < gap - others[slot - 1] / 2) gap -= others[--slot];
    else return slot;
  }
}

// Whether a pointer event is inside the element that reports it.
function inRow(e) {
  const p = e.local_position, b = e.bounds;
  return Boolean(p && b) && p.x >= 0 && p.y >= 0 && p.x <= b.width && p.y <= b.height;
}

function shownPanel(panel, body) {
  return panel && !panel.hidden ? body?.active ?? null : null;
}

function savedPanels() {
  try {
    const panels = JSON.parse(localStorage.getItem("panels") ?? "{}");
    if (panels && typeof panels === "object" && !Array.isArray(panels)) return panels;
  } catch {}
  return {};
}

export default class Tabs extends View {
  init(_props, cx) {
    if (!checking()) cx.spawn(async cx => {
      for (;;) {
        const command = await nextCommand();
        if (command === "new") this.newMenu();
        else if (command === "menu") this.tabMenu(this.selected, this.space);
        cx.notify();
      }
    });
    this.pressed = null;
    this.drag = null;
    this.widths = {};
    // Holds the keyboard during a drag, so Escape reaches this row.
    this.keys = cx.focus_handle();
    this.scroll = ScrollHandle.new();
    this.swipe = { acc: 0, steps: 0, at: 0, last: 0 };
  }

  // Menus open in the middle of the window, as in Sac Herd's Mac layout.
  newMenu() {
    openOverlay({ mod: "new-menu", kind: "dialog", width: 250, height: 512 });
  }

  tabMenu(id, space) {
    if (id && space) openOverlay({ mod: "menu", kind: "dialog", width: 220, props: { tab: "tab", target: { id, space } } });
  }

  savePanel(space, value) {
    const panels = savedPanels();
    if (checking() || panels[space] === value) return;
    localStorage.setItem("panels", JSON.stringify({ ...panels, [space]: value }));
  }

  showPanel(value, cx) {
    const pending = { want: value };
    this.pending = pending;
    // The commands and a reset can both land before the next paint.
    cx.timer.after(1000, cx => {
      if (this.pending !== pending) return;
      this.pending = null;
      cx.notify();
    });
    if (value) {
      run("layout.select", { stack: "panel-body", child: value });
      run("layout.show", { id: "panel" });
    } else {
      run("layout.hide", { id: "panel" });
    }
  }

  choosePanel(space, value, cx) {
    if (space) this.savePanel(space.id, value);
    this.showPanel(value, cx);
  }

  syncSidebar(sidebar) {
    const previous = this.sidebarMode;
    const mode = this.sidebarMode = sidebarMode();
    if (!sidebar) return;

    const width = sidebar.size?.px ?? DEFAULT_SIDEBAR_WIDTH;
    // Only on a switch from rail, or while hidden: a visible sidebar being dragged narrow is the user's.
    if (mode === "hide" && !expanded(width) && (previous === "rail" || sidebar.hidden)) {
      if (previous === "rail" && !sidebar.hidden) hideSidebar();
      const remembered = shared(sidebarWidthKey());
      resizeSidebar(expanded(remembered) ? remembered : DEFAULT_SIDEBAR_WIDTH);
    } else if (mode === "rail" && previous === "hide" && sidebar.hidden) {
      if (expanded(width)) setShared(sidebarWidthKey(), width);
      resizeSidebar(railWidth());
      showSidebar();
    }
  }

  // The sidebar's files part: there only in "left" mode, and not on the narrow rail.
  // Answers whether Files lives in the sidebar (a layout without that block keeps it on the right).
  syncFiles(root, sidebar) {
    const part = findNode(root, FILES_PART);
    const left = Boolean(part) && layoutOptions().files_pane === "left";
    if (!part) return false;
    const want = left && expanded(sidebar?.size?.px ?? DEFAULT_SIDEBAR_WIDTH);
    if (Boolean(part.hidden) === want) run(want ? "layout.show" : "layout.hide", { id: FILES_PART });
    return left;
  }

  // Reorder by drag, like a browser's tabs. `pressed` = the tab under the button, `down` = where
  // it was taken; once the pointer has moved it is a drag. All in the px a script writes, along
  // the strip's content: `drag.left` = the dragged tab's left edge (it follows the pointer, kept
  // inside what the strip shows), `drag.slot` = where it lands among the other tabs (0 = first),
  // `drag.width` = its own width, which is how far the others slide.
  press(c, inset, e) {
    const zoom = settings().zoom || 1;
    this.pressed = c.id;
    this.drag = null;
    // `left`: the slot's left edge in the window (the active tab's slot starts a foot before it).
    this.down = { x: e.position.x, y: e.position.y, left: e.bounds ? e.bounds.x / zoom - inset : null };
    if (e.click_count === 2) run("tab.rename", { id: c.id });
  }

  dragMove(e, tabs, cx) {
    if (this.pressed === null) return;
    // Let go outside the row: nothing moves.
    if (e.pressed_button !== "left") return this.dragEnd(cx);
    const zoom = settings().zoom || 1, down = this.down;
    const from = tabs.findIndex(tab => tab.id === this.pressed);
    if (from < 0) return this.dragEnd(cx);
    // Each tab's real width (its slot reports it), so tabs of any widths work.
    const widths = tabs.map(tab => (this.widths[tab.id] ?? 0) / zoom);
    const before = n => widths.slice(0, n).reduce((sum, w) => sum + w, 0);
    const all = before(tabs.length), width = widths[from];
    const scroll = this.scroll.offset().x, view = this.scroll.viewport_size().width || all;
    if (!this.drag) {
      if (!down || down.left === null || !width) return;
      if (Math.hypot(e.position.x - down.x, e.position.y - down.y) / zoom < DRAG_START) return;
      // `strip`: the window x where the strip's content starts (the press saw the tab at
      // `down.left`, scrolled as now), `grab`: the pointer inside the tab.
      this.drag = { slot: from, strip: down.left - before(from) + scroll, grab: down.x / zoom - down.left };
      this.takeKeys();
    }
    const drag = this.drag;
    drag.width = width;
    drag.scroll = scroll;
    // The tab's left edge under the pointer, kept inside the part of the strip that shows.
    drag.left = Math.max(scroll, Math.min(Math.min(all, scroll + view) - width, e.position.x / zoom - drag.strip + scroll - drag.grab));
    // Outside the row the others go back home: letting go there moves nothing.
    drag.slot = inRow(e) ? landing(widths.filter((_w, i) => i !== from), width, drag.left + width / 2, drag.slot) : from;
    cx.notify();
  }

  // Escape reaches this row only while it holds the keyboard: taken for the drag, and given back
  // to the pane that had it (`pane.focus` hands its terminal the keyboard again).
  takeKeys() {
    const f = focused();
    // A pane showing another terminal for now (`terminal.show`) would lose it: no Escape there.
    const back = f?.shown ? null : f?.pane ? { pane: f.pane } : f?.terminal ? { terminal: f.terminal } : null;
    if (!back || checking()) return;
    this.keysBack = back;
    this.keys.focus();
  }

  // The drag is over, moved or not.
  dragEnd(cx) {
    const dragging = Boolean(this.drag), back = this.keysBack;
    this.pressed = this.drag = this.down = this.keysBack = null;
    if (back) run("pane.focus", back);
    if (dragging) cx.notify();
  }

  // Button up: a drag lands in its gap, a plain click shows the tab under it (`over`: the row's
  // own handler has none and leaves a click to the tab's; after Escape there is no press left).
  release(tabs, over, cx) {
    const id = this.pressed, drag = this.drag;
    if (!drag) {
      if (!over) return;
      this.pressed = this.down = null;
      if (id !== null) run("tab.select", { id: over });
      return;
    }
    const from = tabs.findIndex(tab => tab.id === id);
    // tab.move counts from 1, with the tab already taken out of the list: `slot` + 1.
    if (from >= 0 && drag.slot !== from) run("tab.move", { id, index: drag.slot + 1 });
    this.dragEnd(cx);
  }

  // One tab per wheel notch. A touchpad or smooth-scrolling mouse sends many
  // small events per gesture: a short swipe or one smoothed notch (about
  // 25 px) switches one tab, a longer swipe keeps going a tab per 60 px, at
  // most one every 100 ms so each shows.
  wheel(e) {
    if (e.delta_lines) {
      if (e.delta_lines.y) run(e.delta_lines.y > 0 ? "tab.prev" : "tab.next");
      return;
    }
    const s = this.swipe, now = Date.now();
    // Phases often arrive only as moves (a macOS touchpad included): a pause
    // or a turn starts a new gesture.
    if (e.touch_phase === "started" || now - s.at > 250 || e.delta.y * s.acc < 0) Object.assign(s, { acc: 0, steps: 0 });
    s.at = now;
    s.acc += e.delta.y;
    const need = s.steps ? 60 : 20;
    if (Math.abs(s.acc) < need || now - s.last < 100) return;
    s.acc -= Math.sign(s.acc) * need;
    s.steps++;
    s.last = now;
    run(e.delta.y > 0 ? "tab.prev" : "tab.next");
  }

  // The first space follows the saved layout clicks. Only a space switch
  // restores a panel from the tab row's own store.
  syncPanel(space, panel, body, enabled, cx, filesLeft = false) {
    if (!space || !panel) return;
    const now = shownPanel(panel, body);
    // Files lives in the sidebar: the right panel never shows it (a saved click, a key).
    if (filesLeft && now === "files") {
      if (!this.pending) this.choosePanel(space, null, cx);
      return;
    }
    const stored = savedPanels()[space.id];
    if (space.id !== this.space) {
      const switching = this.space !== undefined;
      this.space = space.id;
      this.pending = null;
      const want = enabled.includes(stored) ? stored : null;
      if (switching && want !== now) {
        this.showPanel(want, cx);
        return;
      }
    }
    if (this.pending && this.pending.want !== now) return;
    this.pending = null;
    // Keep choices for panels available in a different composition.
    if (now !== null || typeof stored !== "string" || enabled.includes(stored)) {
      this.savePanel(space.id, now);
    }
  }

  render(cx) {
    const t = theme();
    const space = spaces().find(p => p.active);
    const shown = space?.tabs ?? [];
    const active = shown.findIndex(tab => tab.active);
    const selected = shown[active]?.id;
    const allPanes = panes();
    const root = layout(), sidebar = findNode(root, SIDEBAR.id), w = window();
    rememberWidth(root, sidebar);
    this.syncSidebar(sidebar);
    // With the sidebar gone the sheet would touch the window's edge: give it the same margin as on the right.
    const leftMargin = findNode(root, "sheet-left-margin");
    if (leftMargin && Boolean(leftMargin.hidden) === Boolean(sidebar?.hidden))
      run(sidebar?.hidden ? "layout.show" : "layout.hide", { id: "sheet-left-margin" });
    // Old saved rails and a dragged-narrow sidebar can be smaller than the window buttons.
    const lightsPadding = w?.platform === "macos" && w.titlebar === "none" && !w.fullscreen && root?.traffic_lights
      ? Math.max(0, (root.traffic_lights[0] + 64) / settings().zoom - (sidebar?.hidden ? 0 : sidebar?.size?.px ?? 0))
      : 0;
    if (selected !== this.selected || active !== this.selectedIndex) {
      this.selected = selected;
      this.selectedIndex = active;
      if (active >= 0) this.scroll.scroll_to_item(active);
    }
    const filesLeft = this.syncFiles(root, sidebar);
    const enabled = (shared("workspace.panels") ?? ["files", "changes"]).filter(panel => !filesLeft || panel !== "files");
    const windows = w?.platform === "windows";
    const rowWidth = (this.rowWidth ?? Infinity) / settings().zoom;
    const captions = w?.buttons ? 3 * (windows ? 28 : 22) + 2 * 8 + 16 : 0;
    const restore = sidebar?.hidden ? 28 : 0;
    const compact = rowWidth - Math.max(11, lightsPadding) - 12 - captions - restore - 28 < 90;
    const left = Math.max(compact ? 4 : 11, lightsPadding);
    const right = compact ? 4 : 12;
    const captionWidth = w?.buttons && compact ? 3 * 20 + 2 * 4 : captions;
    // The gear is always there; the pill's room only while the frame shows the pill.
    const gear = 28 + 2;
    // Kept only while the tabs still have room beside it; in a narrow window the pill lies over them.
    const freeRoom = rowWidth - left - right - restore - captionWidth - 28 - gear;
    const pill = w?.update_pill && freeRoom - PILL_ROOM >= 110 + 64 ? PILL_ROOM : 0;
    const tabRoom = freeRoom - pill;
    // Keep room for the active tab before giving any of it to the panels.
    const panelWidths = (enabled.includes("files") ? 64 : 0) + (enabled.includes("changes") ? 86 : 0);
    const iconWidths = enabled.filter(panel => panel === "files" || panel === "changes").length * 32;
    const panelLabels = tabRoom >= 110 + panelWidths;
    const panelIcons = panelLabels || tabRoom >= 110 + iconWidths;
    const tabWidth = tabRoom - (panelLabels ? panelWidths : panelIcons ? iconWidths : 0);
    const narrowTab = tabWidth < 145;

    const stop = (_e, cx) => cx.stop_propagation();
    const button = (id, icon, label, action, round = false, size = round ? 22 : 28) => div().id(id).size(size).flex_none().flex().items_center().justify_center()
      .rounded(round ? size / 2 : 6).when(round, el => el.bg(t.raised)).text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground))
      .cursor_pointer().accessibility_label(label).tooltip(label).on_mouse_down("left", stop).on_click(action).child(icon);
    // A full-screen program that paints its own background (black, say) fills the sheet under the
    // active tab: the tab takes that color too, so it still reads as part of the sheet.
    const onSheet = allPanes.filter(p => p.tab === selected);
    const sheetColor = (onSheet.find(p => p.zoomed) ?? (onSheet.length === 1 ? onSheet[0] : null))?.program_background ?? null;
    const sheetInk = sheetColor && inkOn(sheetColor);
    const closeInk = sheetColor && mix(sheetColor, sheetInk, 0.78);
    const foot = side => svg(`mods/sh-tabs/foot-${side}.svg`).size(9).absolute().bottom(0).text_color(sheetColor ?? t.background);
    const drag = this.drag, from = drag ? shown.findIndex(tab => tab.id === this.pressed) : -1;
    const dragged = from >= 0 ? this.pressed : null;
    const tints = { working: t.working.slice(0, 7) + WORKING_TINT, blocked: t.blocked.slice(0, 7) + WORKING_TINT };
    const dirtyRaw = shared("sh-files.dirty");
    const dirtyFiles = dirtyRaw && typeof dirtyRaw === "object" && !Array.isArray(dirtyRaw) ? dirtyRaw : {};
    // `float`: the dragged tab's copy that follows the pointer (nothing on it takes a click).
    const item = (c, i, float = false) => {
      const tabPanes = allPanes.filter(p => p.tab === c.id);
      const lead = tabPanes.find(p => p.program?.agent) ?? tabPanes[0];
      const program = lead?.program;
      const isFileTab = !program?.icon && lead?.mod === "sh-files";
      const dirtyInTab = tabPanes.filter(p => p.mod === "sh-files" && dirtyFiles[p.pane]);
      const baseName = label(c, lead);
      const name = dirtyInTab.length ? `${baseName} •` : baseName;
      const programSheet = c.active && sheetColor;
      const ink = c.active ? sheetInk ?? t.foreground : t.muted;
      const squeeze = c.active && narrowTab;
      const closeTab = (_e, cx) => {
        cx.stop_propagation();
        if (dirtyInTab.length) {
          const names = dirtyInTab.map(p => String(dirtyFiles[p.pane]).replace(/\/+$/, "").split("/").pop() || "file").join(", ");
          openOverlay({ mod: "sh-files", kind: "dialog", width: 400, props: { dialog: {
            title: "Discard your edits?",
            detail: `${names} ${dirtyInTab.length > 1 ? "have" : "has"} edits that are not saved. Closing drops them.`,
            confirm: "Discard", cancel: "Keep editing", danger: true,
            onConfirm: { command: "tab.close", args: { id: c.id } } } } });
        } else {
          run("tab.close", { id: c.id });
        }
      };
      const feet = c.active && !compact;
      const tab = h_flex().id(float ? "tab-drag-tab" : `tab-${c.id}`).relative().h(TAB_HEIGHT).px(squeeze ? 4 : 13).gap(squeeze ? 4 : 7).rounded_t(9).items_center().flex_none().text_size(12.5).cursor_pointer()
        .when(c.active, el => el.bg(sheetColor ?? t.background).font_medium()
          .when(Number.isFinite(tabWidth), tab => tab.max_w(Math.max(0, tabWidth - (compact ? 0 : 18))).when(!float, tab => tab.tooltip(name))))
        // Over the other tabs it needs a ground of its own.
        .when(float && !c.active, el => el.bg(t.raised).shadow_md())
        .when(!programSheet && !float, el => el.hover(s => s.bg(t.hover)))
        .text_color(ink)
        .when(!float, el => el
          .on_mouse_down("left", (e, cx) => { cx.stop_propagation(); this.press(c, feet ? FOOT : 0, e); })
          .on_mouse_up("left", (_e, cx) => this.release(shown, c.id, cx))
          .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); this.tabMenu(c.id, space.id); }))
        // Working / needs you: the theme's working / blocked color, lightly, under the whole tab.
        // The active tab keeps its own color around the tint, so it still reads as the sheet's.
        .when(Boolean(tints[c.status]), el => el.child(div().absolute().bg(tints[c.status])
          .when(c.active, tint => tint.inset(squeeze ? 2 : 4).rounded(6))
          .when(!c.active, tint => tint.inset_0().rounded_t(9))))
        .when(Boolean(program?.icon), el => el.child(div().flex_none().opacity(c.active ? 1 : 0.6)
          .child(program.tint ? svg(program.icon).size(14).text_color(ink) : image(program.icon).size(14))))
        .when(isFileTab, el => el.child(div().flex_none().opacity(c.active ? 1 : 0.6)
          .child(svg("mods/sh-files/file.svg").size(14).text_color(ink))))
        .child(div().min_w(0).max_w(170).truncate().child(name))
        .when(!squeeze && Boolean(c.zoomed), el => el.child(svg("mods/pane/unzoom.svg").size(12).flex_none().text_color(t.accent)))
        .when(!squeeze && c.status === "working", el => el.child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)))
        .when(!squeeze && (c.status === "blocked" || c.status === "done"), el => el.child(div().size(6).rounded(3).bg(t[c.status])))
        .when(c.active && !squeeze, el => el.child(div().id(float ? "tab-drag-close" : `close-${c.id}`).flex_none().text_color(closeInk ?? t.dim)
          .when(!float, close => close.hover(s => s.text_color(ink)).accessibility_label("Close tab").tooltip("Close tab")
            .on_mouse_down("left", stop).on_click(closeTab))
          .child(svg("mods/pane/close.svg").size(12))));
      const slot = h_flex().id(float ? "tab-drag-float" : `tab-slot-${c.id}`).h(TAB_HEIGHT).items_start().flex_none()
        .when(feet, el => el.px(FOOT))
        .child(tab)
        .when(feet, el => el.child(foot("left").left(0)))
        .when(feet, el => el.child(foot("right").right(0)));
      // Over the strip, where the pointer has it; Escape puts everything back.
      if (float) return slot.absolute().bottom(0).left(drag.left - drag.scroll)
        .track_focus(this.keys).on_key_down((e, cx) => { if (e.key === "escape") { cx.stop_propagation(); this.dragEnd(cx); } });
      // Mid-drag the tabs between the dragged one's home and its gap stand one place over, its
      // own width away. They slide there; when the drag ends they are home at once.
      const shift = !dragged || i === from ? 0 : i < from ? (i >= drag.slot ? drag.width : 0) : (i <= drag.slot ? -drag.width : 0);
      return slot.relative().left(shift).transition("left", dragged ? SLIDE : 0)
        .on_size_change(({ width }, cx) => {
          this.widths[c.id] = width;
          // A rename or status dot on this or an earlier tab can push the active one out.
          if (i <= active) { this.scroll.scroll_to_item(active); cx.notify(); }
        })
        // The dragged tab's own slot keeps its place in the row, empty: its copy is the one shown.
        .when(dragged === c.id, el => el.opacity(0));
    };
    const panel = findNode(root, "panel"), body = findNode(root, "panel-body");
    this.syncPanel(space, panel, body, enabled, cx, filesLeft);
    const panelButton = (id, label, icon) => {
      const on = panel && !panel.hidden && body?.active === id;
      return h_flex().id(`panel-${id}`).h(28).px(9).gap(6).flex_none().items_center().rounded(7)
        .accessibility_label(label).when(!panelLabels, el => el.tooltip(label))
        .cursor_pointer().text_size(12.5).when(on, el => el.bg(t.selected)).text_color(on ? t.foreground : t.muted)
        .hover(s => s.bg(t.hover)).on_mouse_down("left", stop)
        .on_click((_e, cx) => this.choosePanel(space, on ? null : id, cx)).child(svg(icon).size(14)).when(panelLabels, el => el.child(label));
    };
    const windowIcon = name => svg(`mods/tabs/win-${name}.svg`).size(windows && !compact ? 16 : 14);
    const captionSize = compact ? 20 : windows ? 28 : 22;
    return h_flex().id("sheet-tab-row").relative().size_full().min_w(0).pl(left).pr(right)
      .on_size_change(({ width }, cx) => {
        if (width === this.rowWidth) return;
        this.rowWidth = width;
        cx.notify();
      })
      .on_window_mouse_move((e, cx) => this.dragMove(e, shown, cx))
      .on_mouse_up("left", (_e, cx) => this.release(shown, null, cx))
      // Let go anywhere else in the window: the drag ends at once and nothing moves.
      .on_window_mouse_up("left", (e, cx) => { if (this.drag && !inRow(e)) this.dragEnd(cx); })
      .on_scroll_wheel(e => this.wheel(e))
      .when(Boolean(sidebar?.hidden), el => el.child(h_flex().h(TAB_HEIGHT).self_end().flex_none().items_center()
        .child(Button.new("restore-sidebar").size(28).flex_none().flex().items_center().justify_center().rounded(6)
          .text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground)).focus(s => s.bg(t.selected))
          .accessibility_label("Show sidebar").tooltip("Show sidebar").on_mouse_down("left", stop)
          .on_click(toggleSidebar).child(svg("mods/workspace-chrome/sidebar.svg").size(15)))))
      .child(div().relative().flex_initial().min_w(0).h_full()
        .child(h_flex().id("tab-scroll").h_full().items_end().overflow_x_scroll().track_scroll(this.scroll)
          .on_size_change((_size, cx) => { if (active >= 0) { this.scroll.scroll_to_item(active); cx.notify(); } })
          .children(shown.map((c, i) => item(c, i))))
        .when(shown.length > 0, el => el.child(Scrollbar.horizontal("tab-scroll").viewport_from_layout().absolute().top(6).left(0).right(0).h(9)))
        // The dragged tab itself, drawn last: over the others.
        .when(Boolean(dragged), el => el.child(item(shown[from], from, true))))
      .child(div().h(TAB_HEIGHT).self_end().flex_none().flex().items_center()
        .child(button("tab-new", svg("mods/workspace-chrome/plus.svg").size(15), "New terminal tab", () => run("tab.new", space ? { space: space.id } : {}))
          .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); this.newMenu(); })))
      .child(div().flex_1())
      // The pill's room: the tabs scroll in what is left of it (the pill is the frame's and stays on top).
      .when(pill > 0, el => el.child(div().id("update-pill-room").h(TAB_HEIGHT).self_end().w(pill).flex_none()))
      .child(h_flex().id("tab-row-right").h(TAB_HEIGHT).self_end().flex_none().items_center()
        // Where the pill ends: this group's width and the row's right padding, in window px.
        .on_size_change(({ width }) => {
          const at = Math.round(width + right * settings().zoom);
          if (!checking() && shared(PILL_KEY) !== at) setShared(PILL_KEY, at);
        })
        .when(panelIcons && enabled.includes("files"), el => el.child(panelButton("files", "Files", "mods/files/file.svg")))
        .when(panelIcons && enabled.includes("changes"), el => el.child(panelButton("changes", "Changes", "mods/changes/changes.svg")))
        // Settings: right of Files / Changes, the last button of the row (same command as the old sidebar gear).
        .child(button("top-settings", svg("mods/workspace-chrome/settings.svg").size(15), "Settings", () => run("app.settings")).ml(2).relative()
          .when(Boolean(updates()?.app?.ready), el => el.child(div().absolute().top(4).right(4).size(5).rounded_full().bg(t.accent))))
        .when(w?.buttons, el => el.child(h_flex().ml(compact ? 0 : 16).gap(compact ? 4 : 8).flex_none()
          .child(button("minimize", windowIcon("min"), "Minimize", () => run("window.minimize"), !windows, captionSize))
          .child(button("maximize", windowIcon(w.maximized ? "restore" : "max"), w.maximized ? "Restore" : "Maximize", () => run("window.maximize"), !windows, captionSize))
          .child(button("close-window", windowIcon("close"), "Close window", () => run("window.close"), !windows, captionSize)))));
  }
}
