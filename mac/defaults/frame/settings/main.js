// App-owned settings mod. Writes changes immediately; no Save step.

import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, Scrollbar, InputState, Input, Popup } from "gpui-base";
import { hc, exec, run, theme, themes, fonts, updates, settings, layout, layoutOptions, unavailableLayoutOptions, layouts, shared, home, appHome, readTextFile, writeTextFile, playSound, props, closeOverlay, notify, window } from "herdr";

const I = (name) => `frame/settings/${name}.svg`;

const SECTIONS = [
  { id: "look", title: "Look", icon: "palette" },
  { id: "machines", title: "Machines", icon: "server" },
  { id: "alerts", title: "Alerts", icon: "bell" },
  { id: "updates", title: "Updates", icon: "refresh" },
];

const LOOKS = { sacherd: "Sac Herd" };
const APPEARANCES = [
  [null, "System"],
  ["light", "Light"],
  ["dark", "Dark"],
];

// What the app uses when settings.json names no font (settings.rs).
const DEFAULT_FONT = "JetBrains Mono";
const DEFAULT_UI_FONT = "Geist";

export default class Settings extends View {
  init(_props, cx) {
    const asked = props()?.section;
    this.section = SECTIONS.some((s) => s.id === asked) ? asked : "look";
    this.picking = null; // "font" | "ui_font" | "wsl" while its list is open
    this.filter = "";
    this.fontInput = InputState.new({ placeholder: "Type to search fonts" });
    this.fontInput.on("change", (_e, cx) => { this.filter = this.fontInput.value(); cx.notify(); });
    this.renameInput = InputState.new();
    this.renameInput.on("focus", (_e, cx) => { this.renameFocused = true; cx.notify(); });
    this.renameInput.on("blur", (_e, cx) => { this.renameFocused = false; cx.notify(); });
    this.renameInput.on("change", (_e, cx) => {
      const edit = this.machineEdit;
      if (edit && ["rename", "rename-host", "host-name"].includes(edit.action)) { edit.name = this.renameInput.value(); edit.error = null; }
      cx.notify();
    });
    this.renameInput.on("submit", (_e, cx) => this.submitRename(cx));
    // Sac Herd: sizes typed in, like its Mac layout: the app's text as a percent (zoom), the terminal's font in px.
    this.sizeInputs = {};
    for (const key of ["zoom", "font_size"]) {
      const f = (this.sizeInputs[key] = { state: InputState.new(), focused: false, shown: null });
      f.state.on("focus", (_e, cx) => { f.focused = true; cx.notify(); });
      f.state.on("blur", (_e, cx) => { f.focused = false; this.applySize(key, cx); });
      f.state.on("submit", (_e, cx) => this.applySize(key, cx));
    }
    this.person = {};
    this.raw = null;
    this.machineList = null;
    this.machineLoading = false;
    this.machineError = null;
    this.machineBusy = {};
    this.machineResults = {};
    this.machineEdit = null;
    this.machineNotice = null;
    // Sac Herd: the host (hub.env) keeps the machine list the phone app and herdr-web use; this Mac follows it.
    this.hub = null; // { shim, raw, host, key, container, opts } once hub.env is read (never when the app runs on the host)
    this.hostList = null;
    this.hostError = null;
    this.hostLoading = false;
    this.hostAt = 0;
    this.here = {}; // host machine name -> { target, busy, error }: this Mac's own add of it, tried once per open
    this.hubNotes = { from_host: [], skip_here: [] };
    this.hubNotesRaw = null;
    this.hostForm = null; // { error } while the host form is open
    this.hostTest = null; // "busy" | { ok, message }
    this.hostAsk = null; // { name, local }: removed from the host, still on this Mac
    this.addForm = null; // { where: "host" | "mac", busy, error }
    this.fields = {};
    for (const [key, placeholder] of [
      ["hostName", "a name for it, like Office hub (empty: user@host)"], ["hostTarget", "user@host"], ["hostContainer", "none (herdr-core runs on the host itself)"], ["hostKey", "~/.ssh/id_ed25519 (empty: ssh's own keys)"],
      ["addTarget", "user@host, user@host:port or a Host from ~/.ssh/config"], ["addName", "name (empty: the host's name)"],
    ]) {
      const f = (this.fields[key] = { state: InputState.new({ placeholder }), focused: false });
      f.state.on("focus", (_e, cx) => { f.focused = true; cx.notify(); });
      f.state.on("blur", (_e, cx) => { f.focused = false; cx.notify(); });
      f.state.on("submit", (_e, cx) => (key.startsWith("host") ? this.submitHost(cx) : this.submitAdd(cx)));
    }
    this.wslDistros = [];
    this.wslListError = null;
    this.handle = cx.focus_handle();
    this.handle.focus();
    cx.spawn(async (cx) => {
      await this.load();
      cx.notify();
      if (this.section === "machines") this.refreshMachines(cx, true);
    });
    // After "Check now": follow the look (the answer comes from the app), then
    // "Up to date" for a moment.
    cx.timer.every(300, (cx) => {
      if (!this.asked) return;
      if (updates().checking) this.asked = Date.now();
      else if (Date.now() - this.asked >= 3000) this.asked = null;
      cx.notify();
    });
    cx.timer.every(3000, (cx) => {
      if (this.section !== "machines") return;
      this.refreshMachines(cx, false);
    });
  }

  file() {
    return `${appHome()}/settings.json`;
  }

  // `broken`: settings.json doesn't parse (mid-edit), or isn't an object, so
  // nothing may be written over it.
  async load() {
    this.raw = await readTextFile(this.file());
    try {
      const person = this.raw ? JSON.parse(this.raw) : {};
      this.broken = !person || typeof person !== "object" || Array.isArray(person);
      this.person = this.broken ? {} : person;
    } catch {
      this.person = {};
      this.broken = true;
    }
  }

  // Changes settings.json the way an agent would: read, change, write back
  // only if nobody changed it meanwhile (else read again and redo). Says so
  // when it couldn't.
  change(edit, cx) {
    cx.spawn(async (cx) => {
      const failed = await this.save(edit);
      if (failed) notify({ ...failed, level: "error" });
      cx.notify();
    });
  }

  // The toast saying why `edit` wasn't written, or null once it is.
  async save(edit) {
    let error;
    for (let attempt = 0; attempt < 3; attempt++) {
      let next;
      try {
        await this.load();
        if (this.broken) return { title: "settings.json has errors: fix it first" };
        next = JSON.parse(JSON.stringify(this.person));
        edit(next);
      } catch (e) {
        return { title: "Cannot read settings.json", body: String(e?.message ?? e) };
      }
      try {
        await writeTextFile(this.file(), JSON.stringify(next, null, 2) + "\n", this.raw);
        this.person = next;
        return null;
      } catch (e) {
        error = e;
      }
    }
    return { title: "Not saved to settings.json", body: String(error?.message ?? error) };
  }

  close() {
    closeOverlay(props().overlay);
  }

  // Pieces ---------------------------------------------------------------

  heading(t, text, count) {
    return h_flex().items_center().gap(6).px(2).pb(8).text_size(13).font_semibold().text_color(t.foreground)
      .child(text)
      .when(count !== undefined, (el) => el.child(div().text_color(t.muted).font_medium().child(String(count))));
  }

  caption(t, text) {
    return div().px(2).pt(8).text_size(12).line_height("17px").text_color(t.muted).child(text);
  }

  rows(t, rows) {
    return v_flex().w_full().children(rows.map((row, i) => i ? row.border_t(1).border_color(t.border) : row));
  }

  card(t, rows) {
    return this.rows(t, rows).rounded(11).border_1().border_color(t.border).bg(t.surface);
  }

  group(t, title, rows, caption) {
    return v_flex().w_full()
      .child(this.heading(t, title))
      .child(this.card(t, rows))
      .when(Boolean(caption), (el) => el.child(this.caption(t, caption)));
  }

  // One setting: what it is on the left, the control on the right.
  row(t, title, about, control) {
    return h_flex()
      .w_full()
      .min_h(52)
      .px(16)
      .py(12)
      .gap(12)
      .items_center()
      .flex_wrap()
      .child(
        v_flex()
          .flex_grow(1)
          .flex_basis(130)
          .min_w(0)
          .gap(3)
          .child(div().text_size(13.5).text_color(t.foreground).child(title))
          .when(Boolean(about), (el) => el.child(div().text_size(12).line_height("17px").text_color(t.muted).child(about))),
      )
      .child(div().flex_none().max_w_full().child(control));
  }

  button(t, id, label, onClick) {
    return div()
      .id(id)
      .px(12)
      .py(5)
      .rounded(7)
      .border_1()
      .border_color(t.border)
      .bg(t.raised)
      .cursor_pointer()
      .text_size(13)
      .text_color(t.foreground)
      .hover((s) => s.bg(t.hover))
      .on_click(onClick)
      .child(label);
  }

  // Saves a typed size: zoom as a percent (50 to 300), font_size in px (8 to 32). Anything else: the saved size shows again.
  applySize(key, cx) {
    const f = this.sizeInputs[key];
    const n = Number(f.state.value().replace(/[^0-9.]/g, ""));
    const was = f.shown;
    f.shown = null;
    if (Number.isFinite(n) && n > 0) {
      const v = key === "zoom" ? Math.max(50, Math.min(300, Math.round(n))) / 100 : Math.max(8, Math.min(32, Math.round(n)));
      if (String(key === "zoom" ? Math.round(v * 100) : v) !== was) this.change((q) => (q[key] = v), cx);
    }
    cx.notify();
  }

  // [ value ] unit: a size to type; Return or leaving the field saves it.
  sizeField(t, key, value, unit) {
    const f = this.sizeInputs[key];
    const shown = String(value);
    if (!f.focused && f.shown !== shown) {
      f.shown = shown;
      f.state.set_value(shown);
    }
    return h_flex()
      .gap(6)
      .items_center()
      .child(Input.new(f.state).w(64).h(28).px(8).rounded(7).border_1().border_color(f.focused ? t.accent : t.input).bg(t.background).text_size(13).text_color(t.foreground))
      .child(div().text_size(13).text_color(t.muted).child(unit));
  }

  // − value +
  stepper(t, id, value, onMinus, onPlus) {
    const b = (k, label, f) =>
      div()
        .id(`${id}-${k}`)
        .w(28)
        .h(28)
        .flex()
        .items_center()
        .justify_center()
        .cursor_pointer()
        .text_size(15)
        .text_color(t.muted)
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_click(f)
        .child(label);
    return h_flex()
      .items_center()
      .rounded(7)
      .border_1()
      .border_color(t.border)
      .bg(t.raised)
      .overflow_hidden()
      .child(b("minus", "\u2212", onMinus))
      .child(div().w(54).text_size(13).text_color(t.foreground).flex().justify_center().child(value))
      .child(b("plus", "+", onPlus));
  }

  toggle(t, id, on, onClick) {
    return div()
      .id(id)
      .w(36)
      .h(20)
      .rounded(10)
      .p(2)
      .cursor_pointer()
      .bg(on ? t.accent : t.hover)
      .flex()
      .when(on, (el) => el.justify_end())
      .on_click(onClick)
      .child(div().w(16).h(16).rounded(8).bg(on ? t.accent_foreground : t.muted));
  }

  // Look -----------------------------------------------------------------

  pickerTile(t, selected) {
    return v_flex().gap(4).p(3).rounded(8).border_2()
      .border_color(selected ? t.accent : "#00000000")
      .cursor_pointer()
      .hover((s) => s.bg(t.hover));
  }

  layoutTitle(name) {
    return Object.hasOwn(LOOKS, name) ? LOOKS[name] : name;
  }

  // Sac Herd has one layout: no picker, only that layout's own options.
  layoutOptionsGroup(t) {
    const options = this.layoutOptionRows(t);
    return options ? this.group(t, "Layout", [options]) : null;
  }

  layoutOptionRows(t) {
    const shown = layout();
    const unavailable = unavailableLayoutOptions();
    const entries = Object.entries(shown?.options ?? {}).filter(([, option]) => option.kind === "switch" || option.kind === "choice");
    if (!entries.length) return null;

    const name = shared("layout");
    const title = shown.title?.trim() || this.layoutTitle(name);
    const active = layoutOptions();
    const change = (key, edit, cx) => this.change((p) => {
      const layouts = p.layouts;
      const previous = layouts && Object.hasOwn(layouts, name) ? layouts[name] : undefined;
      const ensureMap = (object, path) => {
        if (object !== undefined && (!object || typeof object !== "object" || Array.isArray(object)))
          throw new Error(`${path} must be an object`);
      };
      ensureMap(layouts, "layouts");
      ensureMap(previous, `layouts.${name}`);
      const saved = previous && Object.hasOwn(previous, key) ? previous[key] : undefined;
      p.layouts = { ...layouts, [name]: { ...previous, [key]: edit(saved) } };
    }, cx);

    return v_flex()
      .w_full()
      .child(h_flex().px(16).pt(10).gap(8).flex_wrap().items_center()
        .child(div().text_size(12).font_medium().text_color(t.muted).child(`${title} options`)))
      .child(this.rows(t, entries.map(([key, option]) => {
        const id = `st-opt-${key}`;
        const value = Object.hasOwn(active, key) ? active[key] : option.default;
        const availability = Object.hasOwn(unavailable, key) ? unavailable[key] : null;
        const blocked = availability?.blocked ?? {};
        const missing = [...new Set(Object.values(blocked).flat())].join(", ");
        const description = [option.description, missing && `Requires mod: ${missing}.`].filter(Boolean).join(" ");
        const isSwitch = option.kind === "switch";
        const choose = (value, cx) => change(key, () => isSwitch ? value === "on" : value, cx);
        if (isSwitch && !availability) {
          const control = this.toggle(t, id, value, (_e, cx) => change(key, (saved) => !(typeof saved === "boolean" ? saved : option.default), cx));
          return this.row(t, option.label, description, control);
        }
        const choices = isSwitch ? [{ value: "off", label: "Off" }, { value: "on", label: "On" }] : option.choices;
        const control = this.layoutOptionPicker(t, id, choices, availability ? availability.active : value, choose, blocked);
        return this.row(t, option.label, description, control);
      })));
  }

  layoutOptionPicker(t, id, choices, selected, choose, blocked) {
    return h_flex()
      .max_w(256)
      .flex_wrap()
      .p(2)
      .gap(2)
      .rounded(8)
      .border_1()
      .border_color(t.border)
      .bg(t.background)
      .children(
        choices.map(({ value, label }, index) => {
          const enabled = !Object.hasOwn(blocked, value);
          return div()
            .id(`${id}-${index}`)
            .max_w(240)
            .truncate()
            .tooltip(label)
            .px(12)
            .py(4)
            .rounded(6)
            .text_size(13)
            .when(selected === value, (el) => el.bg(t.raised).text_color(t.foreground).border_1().border_color(t.border))
            .when(selected !== value, (el) => el.text_color(enabled ? t.muted : t.dim))
            .when(enabled, (el) => el.cursor_pointer()
              .when(selected !== value, (el) => el.hover((s) => s.text_color(t.foreground)))
              .on_click((_e, cx) => choose(value, cx)))
            .child(label);
        }),
      );
  }

  appearancePicker(t, cx) {
    const now = this.person.appearance ?? null;
    return h_flex()
      .p(2)
      .gap(2)
      .rounded(8)
      .border_1()
      .border_color(t.border)
      .bg(t.background)
      .children(
        APPEARANCES.map(([value, label]) =>
          div()
            .id(`st-ap-${label}`)
            .px(12)
            .py(4)
            .rounded(6)
            .text_size(13)
            .cursor_pointer()
            .when(now === value, (el) => el.bg(t.raised).text_color(t.foreground).border_1().border_color(t.border))
            .when(now !== value, (el) => el.text_color(t.muted).hover((s) => s.text_color(t.foreground)))
            .on_click((_e, cx) =>
              this.change((p) => {
                if (value === null) delete p.appearance;
                else p.appearance = value;
              }, cx),
            )
            .child(label),
        ),
      );
  }

  themePicker(t, light) {
    const s = settings();
    const current = light ? s.theme_light : s.theme_dark;
    return h_flex()
      .max_w_full()
      .flex_wrap()
      .gap(6)
      .children(
        // A theme named like a layout (themes/win98.json) is that layout's own.
        themes()
          .filter((x) => Boolean(x.light) === light && (x.name === shared("layout") || !layouts().includes(x.name)))
          .map(({ name, colors: c }) => {
          const on = name === current;
          const label = name.replace(/[-_]+/g, " ").replace(/(^|\s)\p{L}/gu, (initial) => initial.toUpperCase());
          const dot = (color) => div().w(6).h(6).rounded(3).bg(color);
          return this.pickerTile(t, on)
            .id(`st-t-${name}`)
            .role("button")
            .accessibility_label(label)
            .aria_selected(on)
            .tooltip(label)
            .w(90)
            .on_click((_e, cx) => {
              run("app.theme", { name });
              cx.notify();
            })
            .child(
              v_flex()
                .h(30)
                .w_full()
                .p(5)
                .justify_end()
                .gap(3)
                .rounded(6)
                .border_1()
                .border_color(t.border)
                .bg(c.background)
                .child(div().h(3).w(36).rounded(2).bg(c.terminal_foreground))
                .child(h_flex().gap(4).child(dot(c.accent)).child(dot(c.ansi1)).child(dot(c.ansi2)).child(dot(c.ansi3)).child(dot(c.ansi5))),
            )
            .child(
              div().w_full().truncate().text_center().text_size(11).text_color(on ? t.foreground : t.muted).child(label),
            );
        }),
      );
  }

  // The font in use, written in itself; a click opens the list.
  fontButton(t, which, family, def) {
    const open = this.picking === which;
    const trigger = div()
      .id(`st-f-${which}`)
      .w(200)
      .max_w_full()
      .px(12)
      .py(6)
      .rounded(7)
      .border_1()
      .border_color(open ? t.accent : t.border)
      .bg(t.raised)
      .cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => {
        this.picking = open ? null : which;
        this.filter = "";
        this.fontInput.set_value("");
        if (this.picking) this.fontInput.focus();
        else this.handle.focus();
        cx.notify();
      })
      .child(div().font_family(family).text_size(13.5).text_color(t.foreground).child(family));
    return Popup.new(`st-fp-${which}`, trigger)
      .when(open, (el) => el.content(this.fontList(t, which, def)));
  }

  fontList(t, which, def) {
    const q = this.filter.toLowerCase();
    const matches = fonts().filter((f) => f.toLowerCase().includes(q)).slice(0, 200);
    const choose = (name, cx) => {
      this.change((p) => {
        if (name === null) delete p[which];
        else p[which] = name;
      }, cx);
      this.picking = null;
      this.handle.focus();
      cx.notify();
    };
    const item = (id, label, family, onClick) =>
      div()
        .id(id)
        .px(10)
        .py(5)
        .rounded(6)
        .cursor_pointer()
        .hover((s) => s.bg(t.hover))
        .on_click(onClick)
        .child(div().font_family(family).text_size(13.5).text_color(t.foreground).child(label));
    return v_flex()
      .id(`st-font-list-${which}`)
      .w(360)
      .on_mouse_down_out((_e, cx) => {
        this.picking = null;
        this.handle.focus();
        cx.notify();
      })
      .rounded(8)
      .border_1()
      .border_color(t.border)
      .bg(t.background)
      // Let the child's native scroll run before stopping the page's wheel event.
      .on_scroll_wheel((_e, cx) => cx.stop_propagation())
      .child(
        div()
          .px(12)
          .py(8)
          .border_b(1)
          .border_color(t.border)
          .text_size(13)
          .child(Input.new(this.fontInput).h(28).text_color(t.foreground)),
      )
      .child(
        div()
          .id(`st-fl-${which}`)
          .h(200)
          .p(4)
          .overflow_y_scrollbar()
          .when(!q, (el) => el.child(item(`st-fd-${which}`, `Default (${def})`, def, (_e, cx) => choose(null, cx))))
          .children(matches.map((f, i) => item(`st-fi-${which}-${i}`, f, f, (_e, cx) => choose(f, cx)))),
      );
  }

  look(t, cx) {
    const s = settings();
    const p = this.person;
    // Numbers come back from the host as 32-bit floats: 1.1 reads as 1.100000023841858.
    const same = (a, b) => (typeof a === "number" && typeof b === "number" ? Math.abs(a - b) < 1e-4 : a === b);
    const own = (key, composed, def) => !same(p[key] ?? def, composed);
    const size = (key, value, d, cx) => this.change((q) => (q[key] = Math.max(8, Math.min(32, (q[key] ?? value) + d))), cx);
    const step = (key, value, d, lo, hi, cx) => this.change((q) => (q[key] = Math.round(Math.max(lo, Math.min(hi, (q[key] ?? value) + d)) * 100) / 100), cx);
    const fontRow = (which, sizeKey, title, family, def, sizeNow) =>
      this.row(
        t,
        title,
        own(which, family, def) ? "This layout sets its own; yours shows in the others." : null,
        h_flex()
          .max_w_full()
          .flex_wrap()
          .gap(8)
          .items_center()
          .child(this.fontButton(t, which, family, def))
          // The panels' text follows zoom: they size their rows to it.
          .when(Boolean(sizeKey), (el) => el.child(this.stepper(t, `st-${sizeKey}`, `${Math.round(sizeNow)}`, (_e, cx) => size(sizeKey, sizeNow, -1, cx), (_e, cx) => size(sizeKey, sizeNow, 1, cx)))),
      );
    const typography = [
      this.row(
        t,
        "App text size",
        "Everything, as a percent: panels, text and the terminal's font with it.",
        h_flex()
          .gap(8)
          .items_center()
          .child(this.sizeField(t, "zoom", Math.round(s.zoom * 100), "%"))
          .child(this.button(t, "st-zoom-reset", "Reset", () => run("app.zoom_reset"))),
      ),
      this.row(t, "Terminal text size", "The terminal's font, on its own (times the app text size).", this.sizeField(t, "font_size", Math.round(s.font_size), "px")),
      fontRow("font", null, "Terminal font", s.font_family, DEFAULT_FONT),
      this.row(
        t,
        "Terminal font weight",
        own("font_weight", s.font_weight, 500) ? "This layout sets its own; yours shows in the others." : `Bold text is ${s.font_weight_bold ?? 700} (font_weight_bold in settings.json).`,
        this.stepper(t, "st-font_weight", `${s.font_weight}`, (_e, cx) => step("font_weight", s.font_weight, -100, 100, 900, cx), (_e, cx) => step("font_weight", s.font_weight, 100, 100, 900, cx)),
      ),
      ...[
        ["terminal_line_height", "Terminal line height", 0.8, 2, 0.1],
        ["terminal_cell_width", "Terminal cell width", 0.8, 2, 0.05],
        ["terminal_scroll_speed", "Terminal scroll speed", 0.1, 5, 0.1],
      ].map(([key, title, min, max, step]) => {
        const by = (d) => (_e, cx) => this.change((q) => (q[key] = Math.max(min, Math.min(max, Math.round(Math.round(((q[key] ?? s[key]) + d) / step) * step * 100) / 100))), cx);
        return this.row(
          t, title,
          own(key, s[key], 1) ? "This layout sets its own; yours shows in the others." : null,
          this.stepper(t, `st-${key}`, `${Math.round(s[key] * 100)}%`, by(-step), by(step)),
        );
      }),
      fontRow("ui_font", null, "Interface font", s.ui_font_family, DEFAULT_UI_FONT),
    ];
    return v_flex()
      .w_full()
      .gap(26)
      .when(this.layoutOptionsGroup(t), (el) => el.child(this.layoutOptionsGroup(t)))
      .child(this.group(t, "Theme", [
        this.row(t, "Appearance", "Light or dark, or as your system is now.", this.appearancePicker(t, cx)),
        this.row(t, "Dark", null, this.themePicker(t, false)),
        this.row(t, "Light", null, this.themePicker(t, true)),
      ]))
      .child(this.group(t, "Size and fonts", typography))
      .child(this.group(t, "Terminal", [this.clickLinksRow(t, s.click_links !== false)]));
  }

  // On (the default) leaves no key in settings.json.
  clickLinksRow(t, on) {
    return this.row(
      t,
      "Open links with a single click",
      `Off: only ${window()?.platform === "macos" ? "Cmd" : "Ctrl"}+click opens a link. Programs that use the mouse (tmux, vim) always get the plain click.`,
      this.toggle(t, "st-click_links", on, (_e, cx) => this.change((q) => {
        if (q.click_links === false) delete q.click_links;
        else q.click_links = false;
      }, cx)),
    );
  }

  // Machines -------------------------------------------------------------

  async loadMachines() {
    if (this.machineLoading) return;
    this.machineLoading = true;
    if (window()?.platform === "windows") {
      try {
        const w = await exec("wsl.exe", ["--list", "--quiet"]);
        if (w.code !== 0) throw new Error(w.stderr || w.stdout || `wsl.exe exited with ${w.code}`);
        this.wslListError = null;
        this.wslDistros = w.stdout
          .split(/\r?\n/)
          .map((s) => s.replace(/\0/g, "").trim())
          .filter((s, i, all) => s && !["docker-desktop", "docker-desktop-data"].includes(s.toLowerCase()) && all.findIndex((d) => d.toLowerCase() === s.toLowerCase()) === i);
      } catch (e) { this.wslListError = `Couldn't list WSL distros: ${String(e)}`; }
    }
    try {
      const r = await hc(["machine", "ls", "--json"]);
      if (r.code !== 0) throw new Error(r.stderr || r.stdout || "Couldn't read machines.");
      const list = JSON.parse(r.stdout).machines;
      if (!Array.isArray(list)) throw new Error("Couldn't read machines.");
      this.machineList = list.filter((m) => !m.temporary);
      this.machineError = null;
    } catch (e) {
      this.machineError = String(e);
    } finally {
      this.machineLoading = false;
    }
  }

  machineAction(machine, action, cx, name) {
    if (this.machineBusy[machine]) return;
    if (action === "rename") {
      const edit = this.machineEdit?.machine === machine ? this.machineEdit : null;
      if (name?.trim() === machine) { this.machineEdit = null; this.handle.focus(); cx.notify(); return; }
      const error = this.nameError(name, (this.machineList ?? []).map((m) => m.name));
      if (error) { if (edit) edit.error = error; cx.notify(); return; }
    }
    this.machineBusy[machine] = action;
    delete this.machineResults[machine];
    this.machineEdit = null;
    this.handle.focus();
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const args = ["machine", action, machine];
        if (action === "rename") args.push(name.trim(), "--json");
        const r = await hc(args);
        let payload = null;
        try { payload = JSON.parse(r.stdout || r.stderr); } catch {}
        if (r.code !== 0) throw new Error(payload?.error?.message || (r.stderr || r.stdout || "It didn't work.").trim());
        const message = action === "update"
          ? `Updated ${machine}${payload?.version ? ` to hc ${payload.version}` : ""}; its terminals kept running.`
          : action === "rename" ? `Renamed ${machine} to ${name.trim()}.` : `Removed ${machine}; its terminals keep running there.`;
        if (action === "update") this.machineResults[machine] = { message, ok: true };
        else this.machineNotice = message;
      } catch (e) {
        this.machineResults[machine] = { message: String(e), ok: false };
      } finally {
        delete this.machineBusy[machine];
      }
      await this.loadMachines();
      cx.notify();
    });
  }

  // A machine's name as hc takes it: one word of letters, digits, dots, dashes and underscores, at most
  // 32 long, not the name of another machine in that list. Null when fine, else what to tell the person.
  nameError(name, taken = []) {
    name = String(name ?? "").trim();
    if (!name) return "Type a name.";
    if (name.length > 32) return "A name is at most 32 characters.";
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name)) return "A name is letters, digits, dots, dashes and underscores (no spaces), starting with a letter or digit.";
    if (taken.includes(name)) return `${name} is already a machine there.`;
    return null;
  }

  // Opens the one rename field for `machine`: "rename" (this Mac's core), "rename-host" (the host's list,
  // then this Mac), "host-name" (the host's own display name in hub.env).
  openRename(machine, action, value, cx) {
    this.machineEdit = { machine, action, name: value, error: null };
    this.renameInput.set_value(value);
    this.renameInput.set_selected_range({ start: 0, end: encodeURIComponent(value).replace(/%[0-9A-F]{2}/g, "_").length });
    this.renameFocused = true;
    this.renameInput.focus();
    cx.notify();
  }

  submitRename(cx) {
    const edit = this.machineEdit;
    if (edit?.action === "rename") this.machineAction(edit.machine, "rename", cx, edit.name);
    else if (edit?.action === "rename-host") {
      const m = (this.hostList ?? []).find((x) => x.name === edit.machine);
      if (m) this.renameOnHost(m, edit.name, cx);
    } else if (edit?.action === "host-name") this.saveHostName(edit.name, cx);
  }

  renameField(t) {
    return Input.new(this.renameInput).flex_1().min_w(0).h(32).px(10).rounded(7).border_1().border_color(this.renameFocused ? t.accent : t.input).bg(t.background).text_size(13).text_color(t.foreground);
  }

  // Rename a host machine: on the host first (its list is the phone app's and herdr-web's too), then on
  // this Mac's own core when it has it, so the two lists keep the same name and nothing is added twice.
  renameOnHost(m, name, cx) {
    if (this.machineBusy[m.name]) return;
    const edit = this.machineEdit?.machine === m.name ? this.machineEdit : null;
    name = String(name ?? "").trim();
    if (name === m.name) { this.machineEdit = null; this.handle?.focus(); cx.notify(); return; }
    const local = this.localFor(m);
    const error = this.nameError(name, (this.hostList ?? []).map((x) => x.name))
      ?? (local && (this.machineList ?? []).some((l) => l.name === name && l !== local) ? `${name} is already another machine on this Mac.` : null);
    if (error) { if (edit) edit.error = error; cx.notify(); return; }
    this.machineBusy[m.name] = "host-rename";
    delete this.machineResults[m.name];
    this.machineEdit = null;
    this.handle?.focus();
    cx.notify();
    cx.spawn(async (cx) => {
      const r = await this.onHost(["machine", "rename", m.name, name, "--json"]);
      delete this.machineBusy[m.name];
      if (!r.ok) {
        this.machineResults[m.name] = { message: `The host didn't rename it: ${r.error}`, ok: false };
        cx.notify();
        return;
      }
      this.hostList = (this.hostList ?? []).map((x) => (x.name === m.name ? { ...x, name } : x));
      if (this.here[m.name]) { this.here[name] = this.here[m.name]; delete this.here[m.name]; }
      const swap = (list) => [...new Set(list.map((n) => (n === m.name ? name : n)))];
      await this.saveHubNotes((n) => { n.from_host = swap(n.from_host); n.skip_here = swap(n.skip_here); });
      let here = null;
      if (local && local.name !== name) {
        try {
          const l = await hc(["machine", "rename", local.name, name, "--json"]);
          if (l.code !== 0) here = this.failure(l);
        } catch (e) { here = String(e?.message ?? e); }
      }
      this.machineNotice = !local
        ? `Renamed ${m.name} to ${name} on the host.`
        : here
          ? `Renamed ${m.name} to ${name} on the host. This Mac still calls it ${local.name}: ${here}`
          : `Renamed ${m.name} to ${name} on the host and on this Mac.`;
      cx.notify();
      await this.loadMachines();
      await this.loadHost(true);
      cx.notify();
    });
  }

  // The host's own name ("Office hub"): SACHERD_HUB_NAME in hub.env, for people only. Empty removes it.
  hostNameError(name) {
    name = String(name ?? "").trim();
    if (name.length > 40) return "A name is at most 40 characters.";
    // hub.env is read by sh, the name inside single quotes: nothing in it may end them.
    if (/['"\\$`\n\r]/.test(name)) return "A name has no quotes, backslashes, $ or backticks.";
    return null;
  }

  saveHostName(name, cx) {
    const edit = this.machineEdit?.action === "host-name" ? this.machineEdit : null;
    name = String(name ?? "").trim();
    const error = this.hostNameError(name);
    if (error) { if (edit) edit.error = error; cx.notify(); return; }
    cx.spawn(async (cx) => {
      try {
        const file = this.hubEnvFile();
        const now = await readTextFile(file);
        const kept = String(now ?? "").split("\n").filter((line) => !/^\s*(?:export\s+)?SACHERD_HUB_NAME=/.test(line));
        while (kept.length && kept[kept.length - 1] === "") kept.pop();
        if (name) kept.push(`SACHERD_HUB_NAME='${name}'`);
        const text = kept.join("\n") + "\n";
        if (text !== now) await writeTextFile(file, text, now);
        this.hub = { ...this.hub, raw: text, ...this.parseHubEnv(text) };
        this.machineEdit = null;
        this.handle?.focus();
      } catch (e) {
        if (edit) edit.error = `Couldn't write hub.env: ${String(e?.message ?? e)}`;
      }
      cx.notify();
    });
  }

  // Sac Herd: the host ------------------------------------------------------
  // hub.env names a HOST whose herdr-core keeps the machine list the phone app and herdr-web use
  // (`sacherd-hub-core <args>` runs `herdr-core <args>` there, over ssh: slow, so never on the 3 s tick).
  // This Mac's own core follows that list: every host machine is added here directly, same target and name.
  // The host's list is only written when the person clicks Add or Remove "on the host".

  hubEnvFile() {
    return `${home()}/.config/sacherd/hub.env`;
  }

  hubNotesFile() {
    return `${appHome()}/hub-machines.json`;
  }

  parseHubEnv(raw) {
    const got = {};
    for (const line of String(raw ?? "").split("\n")) {
      const m = /^\s*(?:export\s+)?(SACHERD_HUB(?:_KEY|_CONTAINER|_SSH_OPTS|_NAME)?)=(.*)$/.exec(line);
      if (m) got[m[1]] = m[2].trim().replace(/^(["'])(.*)\1$/, "$2");
    }
    return { host: got.SACHERD_HUB || null, key: got.SACHERD_HUB_KEY || "", container: got.SACHERD_HUB_CONTAINER || "", opts: got.SACHERD_HUB_SSH_OPTS ?? null, name: got.SACHERD_HUB_NAME || "" };
  }

  // hub.env for these answers, or { error }. The file is read by sh: nothing in it may break out of a value.
  hubEnvText({ host, container, key, name }, opts) {
    host = String(host ?? "").trim();
    container = String(container ?? "").trim();
    key = String(key ?? "").trim();
    if (container === "-") container = "";
    if (!/^[A-Za-z0-9_][A-Za-z0-9._-]*(@[A-Za-z0-9][A-Za-z0-9._:-]*)?$/.test(host)) return { error: "The host is user@host (or a Host from ~/.ssh/config)." };
    if (container && !/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(container)) return { error: "The container is a docker container's name, like herdr-web (empty: none)." };
    if (/['"\n\\$`]/.test(key)) return { error: "The key is the path of an ssh key file." };
    if (key.startsWith("~/")) key = `${home()}/${key.slice(2)}`;
    opts = /^[A-Za-z0-9 =_.,:\/@%+-]*$/.test(opts ?? "") && opts !== null ? opts : "-o StrictHostKeyChecking=accept-new";
    const lines = [`SACHERD_HUB=${host}`];
    if (key) lines.push(`SACHERD_HUB_KEY='${key}'`);
    if (container) lines.push(`SACHERD_HUB_CONTAINER=${container}`);
    lines.push(`SACHERD_HUB_SSH_OPTS="${opts}"`);
    // The host's display name (people only; sacherd-hub-core never reads it).
    name = String(name ?? "").trim();
    if (name && !this.hostNameError(name)) lines.push(`SACHERD_HUB_NAME='${name}'`);
    return { text: lines.join("\n") + "\n", host };
  }

  // What a failed hc / shim call said, short enough for a row.
  failure(r) {
    let payload = null;
    try { payload = JSON.parse(r.stdout || r.stderr); } catch {}
    const hint = payload?.error?.message && typeof payload.error.hint === "string" ? `. Try: ${payload.error.hint}` : "";
    const text = (payload?.error?.message || String(r.stderr || r.stdout || "It didn't work.").trim()) + hint;
    return text.length > 300 ? `${text.slice(0, 300)}…` : text;
  }

  // Runs herdr-core on the host. Resolves with { ok, stdout, error }; never rejects.
  async onHost(args, timeout = 20000) {
    try {
      const r = await exec(this.hub.shim, args, { timeout });
      return r.code === 0 ? { ok: true, stdout: r.stdout } : { ok: false, error: this.failure(r) };
    } catch (e) {
      const text = String(e?.message ?? e);
      return { ok: false, error: /timed? ?out/i.test(text) ? "The host didn't answer in time." : text };
    }
  }

  // This Mac's machine for a host machine: the same name, else the same target.
  localFor(m) {
    const list = this.machineList ?? [];
    return list.find((l) => l.name === m.name) ?? list.find((l) => l.target && l.target === m.target) ?? null;
  }

  // Machines on this Mac's core that the host doesn't list.
  onlyHere() {
    const host = this.hub?.host ? this.hostList ?? [] : [];
    const taken = new Set(host.map((m) => this.localFor(m)?.name).filter(Boolean));
    return (this.machineList ?? []).filter((l) => !taken.has(l.name));
  }

  // Where a host machine stands on this Mac.
  hereState(m) {
    const local = this.localFor(m);
    const tried = this.here[m.name];
    if (local) {
      if (["connected", "online"].includes(local.state)) return { kind: "connected", text: "connected here", local };
      if (["connecting", "reconnecting"].includes(local.state)) return { kind: "connecting", text: "connecting", local };
      return { kind: "unreachable", text: "not reachable from this Mac", reason: String(local.state ?? "unknown").replace(/[_-]/g, " "), local };
    }
    if (tried?.busy) return { kind: "adding", text: "adding it here…" };
    if (tried?.error) return { kind: "unreachable", text: "not reachable from this Mac", reason: tried.error, retry: true };
    if (this.hubNotes.skip_here.includes(m.name)) return { kind: "skipped", text: "not added here (removed from this Mac)" };
    return { kind: "missing", text: "not added here" };
  }

  async loadHubNotes() {
    try {
      this.hubNotesRaw = await readTextFile(this.hubNotesFile());
      const notes = this.hubNotesRaw ? JSON.parse(this.hubNotesRaw) : {};
      const names = (v) => (Array.isArray(v) ? v.filter((n) => typeof n === "string") : []);
      this.hubNotes = { from_host: names(notes?.from_host), skip_here: names(notes?.skip_here) };
    } catch {
      this.hubNotes = { from_host: [], skip_here: [] };
    }
  }

  // hub-machines.json: which machines came from the host (to say "not on the host any more") and which the
  // person removed from this Mac on purpose (never added back by themselves). The app reads skip_here on start.
  async saveHubNotes(edit) {
    await this.loadHubNotes();
    const next = { from_host: [...this.hubNotes.from_host], skip_here: [...this.hubNotes.skip_here] };
    edit(next);
    const text = JSON.stringify(next, null, 2) + "\n";
    if (text === this.hubNotesRaw) return;
    try {
      await writeTextFile(this.hubNotesFile(), text, this.hubNotesRaw);
      this.hubNotes = next;
      this.hubNotesRaw = text;
    } catch {}
  }

  // Reads hub.env and the host's list. `force`: now; otherwise at most every 30 s.
  async loadHost(force) {
    const u = updates();
    if (!u?.hub_shim || u.hub || this.hostLoading) return;
    if (!force && this.hub && Date.now() - this.hostAt < 30000) return;
    this.hostLoading = true;
    try {
      const raw = await readTextFile(this.hubEnvFile());
      this.hub = { shim: u.hub_shim, raw, ...this.parseHubEnv(raw) };
      if (!this.hub.host) {
        this.hostList = null;
        this.hostError = null;
        return;
      }
      const r = await this.onHost(["machine", "ls", "--json"]);
      let list = null;
      try { list = r.ok ? JSON.parse(r.stdout).machines : null; } catch {}
      if (!Array.isArray(list)) {
        this.hostError = `Couldn't read the host's machines: ${r.ok ? "its answer made no sense." : r.error}`;
        return;
      }
      this.hostList = list.filter((m) => !m.temporary && m.name);
      this.hostError = null;
      const names = this.hostList.map((m) => m.name);
      const kept = new Set([...names, ...(this.machineList ?? []).map((l) => l.name)]);
      await this.saveHubNotes((n) => {
        n.from_host = [...new Set([...n.from_host, ...names])].filter((name) => kept.has(name));
        n.skip_here = n.skip_here.filter((name) => names.includes(name));
      });
    } catch (e) {
      this.hostError = String(e?.message ?? e);
    } finally {
      this.hostAt = Date.now();
      this.hostLoading = false;
    }
  }

  // `hc machine add` on this Mac's own core; null, or why it failed.
  async addLocal(target, name) {
    try {
      const r = await hc(["machine", "add", target, "--name", name, "--json"]);
      return r.code === 0 ? null : this.failure(r);
    } catch (e) {
      return String(e?.message ?? e);
    }
  }

  // A host this Mac's ssh has never seen: `machine add` takes no ssh options, so ssh itself is asked once to
  // remember the new key (accept-new: a key that CHANGED is still refused). Nothing is asked of the person.
  async acceptHostKey(target) {
    if (!target || target.startsWith("-") || /\s/.test(target)) return false;
    const port = /^(.*):(\d+)$/.exec(target);
    try {
      await exec("ssh", ["-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=accept-new", "-o", "ConnectTimeout=10", ...(port ? ["-p", port[2]] : []), "--", port ? port[1] : target, "true"], { timeout: 20000 });
      return true;
    } catch {
      return false;
    }
  }

  // Adds one host machine to this Mac's own core: same target, same name. No prompt: a failure is kept and shown.
  async addHere(m, cx) {
    this.here[m.name] = { target: m.target, busy: true };
    cx.notify();
    let error = await this.addLocal(m.target, m.name);
    if (error && /host key verification failed/i.test(error) && (await this.acceptHostKey(m.target))) error = await this.addLocal(m.target, m.name);
    this.here[m.name] = { target: m.target, error };
    await this.loadMachines();
    cx.notify();
    return error;
  }

  // The host list drives this Mac: each host machine missing here is added, one try per machine while Settings
  // is open ("Try again" asks for another). Nothing is ever removed here by itself.
  async followHost(cx) {
    if (this.following || !this.hub?.host || !this.hostList || !this.machineList) return;
    this.following = true;
    try {
      for (const m of [...this.hostList]) {
        if (!m.target || m.via || this.localFor(m) || this.hubNotes.skip_here.includes(m.name)) continue;
        const tried = this.here[m.name];
        if (tried && tried.target === m.target) continue;
        await this.addHere(m, cx);
      }
    } finally {
      this.following = false;
    }
  }

  refreshMachines(cx, force) {
    cx.spawn(async (cx) => {
      await this.loadMachines();
      cx.notify();
      await this.loadHost(force);
      cx.notify();
      await this.followHost(cx);
      cx.notify();
    });
  }

  retryHere(m, cx) {
    delete this.here[m.name];
    cx.notify();
    cx.spawn(async (cx) => {
      await this.saveHubNotes((n) => { n.skip_here = n.skip_here.filter((name) => name !== m.name); });
      await this.followHost(cx);
      cx.notify();
    });
  }

  // Remove from the host (its list is the phone app's and herdr-web's too), then ask about this Mac.
  removeFromHost(m, cx) {
    if (this.machineBusy[m.name]) return;
    this.machineBusy[m.name] = "host-rm";
    delete this.machineResults[m.name];
    this.machineEdit = null;
    this.handle?.focus();
    cx.notify();
    cx.spawn(async (cx) => {
      const local = this.localFor(m);
      const r = await this.onHost(["machine", "rm", m.name, "--json"]);
      delete this.machineBusy[m.name];
      if (r.ok) {
        this.hostList = (this.hostList ?? []).filter((x) => x.name !== m.name);
        delete this.here[m.name];
        this.hostAsk = local ? { name: m.name, local: local.name } : null;
        this.machineNotice = `Removed ${m.name} from the host; its terminals keep running there.`;
      } else {
        this.machineResults[m.name] = { message: `The host didn't remove it: ${r.error}`, ok: false };
      }
      cx.notify();
      await this.loadHost(true);
      cx.notify();
    });
  }

  // Remove a host machine from this Mac only: remembered, so the host list doesn't add it back.
  removeFromMac(m, cx) {
    const local = this.localFor(m);
    if (!local) return;
    this.machineEdit = null;
    cx.spawn(async (cx) => {
      await this.saveHubNotes((n) => { if (!n.skip_here.includes(m.name)) n.skip_here.push(m.name); });
      delete this.here[m.name];
      this.machineAction(local.name, "rm", cx);
    });
  }

  // "Add a machine": on the host (then on this Mac too, directly) or only on this Mac.
  addMachine({ target, name, where }, cx) {
    const form = this.addForm ?? (this.addForm = { where });
    if (form.busy) return;
    target = String(target ?? "").trim();
    name = String(name ?? "").trim() || target.replace(/^.*@/, "").replace(/:\d+$/, "");
    if (!target || /\s/.test(target) || target.startsWith("-")) {
      form.error = "Type how ssh reaches it: user@host, user@host:port or a Host from ~/.ssh/config.";
      cx.notify();
      return;
    }
    if (/[\s/]/.test(name) || name.startsWith("-")) {
      form.error = "A name has no spaces or slashes.";
      cx.notify();
      return;
    }
    form.error = null;
    form.busy = where === "host" ? "Adding it on the host…" : "Adding it on this Mac…";
    cx.notify();
    cx.spawn(async (cx) => {
      let error = null;
      if (where === "host") {
        const r = await this.onHost(["machine", "add", target, "--name", name, "--json"], 30000);
        if (!r.ok) error = `The host couldn't add it: ${r.error}`;
        else {
          form.busy = "Added on the host. Adding it on this Mac…";
          cx.notify();
          await this.saveHubNotes((n) => { n.skip_here = n.skip_here.filter((x) => x !== name); });
          const here = await this.addHere({ name, target }, cx);
          this.machineNotice = here
            ? `Added ${name} on the host. Not reachable from this Mac: ${here}`
            : `Added ${name} on the host and on this Mac.`;
        }
      } else {
        try {
          const r = await hc(["machine", "add", target, "--name", name, "--json"]);
          if (r.code !== 0) error = this.failure(r);
          else this.machineNotice = `Added ${name} on this Mac only.`;
        } catch (e) {
          error = String(e?.message ?? e);
        }
      }
      form.busy = null;
      form.error = error;
      if (!error && this.addForm === form) this.addForm = null;
      cx.notify();
      await this.loadMachines();
      await this.loadHost(true);
      cx.notify();
    });
  }

  submitAdd(cx) {
    if (!this.addForm) return;
    this.addMachine({ target: this.fields.addTarget.state.value(), name: this.fields.addName.state.value(), where: this.addForm.where }, cx);
  }

  // Writes hub.env (never `core` in settings.json), then asks the host for its version.
  saveHost(answers, cx) {
    const form = this.hostForm ?? (this.hostForm = {});
    const nameError = this.hostNameError(answers.name);
    const next = nameError ? { error: nameError } : this.hubEnvText(answers, this.hub?.opts ?? null);
    if (next.error) {
      form.error = next.error;
      cx.notify();
      return;
    }
    cx.spawn(async (cx) => {
      try {
        const file = this.hubEnvFile();
        const now = await readTextFile(file);
        if (now !== next.text) await writeTextFile(file, next.text, now);
        this.hostForm = null;
        this.hostList = null;
        this.hostError = null;
        this.hostAsk = null;
        this.here = {};
        this.hub = { shim: this.hub.shim, raw: next.text, ...this.parseHubEnv(next.text) };
        this.handle?.focus();
        cx.notify();
        await this.testHost(cx);
        await this.loadHost(true);
        cx.notify();
        await this.followHost(cx);
      } catch (e) {
        form.error = `Couldn't write hub.env: ${String(e?.message ?? e)}`;
      }
      cx.notify();
    });
  }

  submitHost(cx) {
    if (!this.hostForm) return;
    const f = this.fields;
    this.saveHost({ host: f.hostTarget.state.value(), container: f.hostContainer.state.value(), key: f.hostKey.state.value(), name: f.hostName.state.value() }, cx);
  }

  async testHost(cx) {
    if (this.hostTest === "busy") return;
    this.hostTest = "busy";
    cx.notify();
    const r = await this.onHost(["--version"]);
    this.hostTest = r.ok ? { ok: true, message: `The host answers: ${r.stdout.trim()}` } : { ok: false, message: `The host doesn't answer: ${r.error}` };
    cx.notify();
  }

  openHostForm(cx) {
    const f = this.fields;
    f.hostTarget.state.set_value(this.hub?.host ?? "");
    f.hostContainer.state.set_value(this.hub?.host ? this.hub.container : "herdr-web");
    f.hostKey.state.set_value(this.hub?.key ?? "");
    f.hostName.state.set_value(this.hub?.host ? this.hub.name ?? "" : "");
    this.hostForm = {};
    this.machineEdit = null;
    this.addForm = null;
    f.hostTarget.focused = true;
    f.hostTarget.state.focus();
    cx.notify();
  }

  openAddForm(cx) {
    const f = this.fields;
    f.addTarget.state.set_value("");
    f.addName.state.set_value("");
    this.addForm = { where: "host" };
    this.hostForm = null;
    f.addTarget.focused = true;
    f.addTarget.state.focus();
    cx.notify();
  }

  field(t, key) {
    const f = this.fields[key];
    return Input.new(f.state).flex_1().min_w(0).h(32).px(10).rounded(7).border_1().border_color(f.focused ? t.accent : t.input).bg(t.background).text_size(13).text_color(t.foreground);
  }

  labelled(t, label, key) {
    return h_flex().w_full().gap(10).items_center()
      .child(div().w(84).flex_none().text_size(12.5).text_color(t.muted).child(label))
      .child(this.field(t, key));
  }

  spinner(t, text) {
    return h_flex().gap(8).items_center()
      .child(svg("mods/workspace-chrome/spinner.svg").size(12).text_color(t.working).spin(900))
      .child(div().text_size(12).text_color(t.muted).child(text));
  }

  // One machine of the host's list: its state there, and its state on this Mac.
  hostRow(t, m, localVersion) {
    const here = this.hereState(m);
    const local = here.local;
    const busy = this.machineBusy[m.name] ?? (local ? this.machineBusy[local.name] : null);
    const edit = this.machineEdit?.machine === m.name ? this.machineEdit : null;
    const result = this.machineResults[m.name] ?? (local ? this.machineResults[local.name] : null);
    const state = String(m.state ?? "unknown").replace(/[_-]/g, " ");
    const color = here.kind === "connected" ? t.ansi2 : ["connecting", "adding"].includes(here.kind) ? t.working : here.kind === "unreachable" ? t.blocked : t.dim;
    const controls = h_flex().max_w_full().flex_wrap().gap(6).items_center();
    if (busy) controls.child(this.spinner(t, busy === "host-rm" ? "Removing from the host…" : busy === "host-rename" ? "Renaming on the host…" : busy === "rename" ? "Renaming…" : busy === "update" ? "Updating…" : "Removing…"));
    else if (here.kind === "adding") controls.child(this.spinner(t, "Adding here…"));
    else {
      if (here.retry) controls.child(this.button(t, `st-h-retry-${m.name}`, "Try again", (_e, cx) => this.retryHere(m, cx)));
      if (here.kind === "skipped" || here.kind === "missing") controls.child(this.button(t, `st-h-here-${m.name}`, "Add here", (_e, cx) => this.retryHere(m, cx)));
      if (local && this.olderCore(local.version, localVersion)) controls.child(this.button(t, `st-m-update-${local.name}`, "Update", (_e, cx) => this.machineAction(local.name, "update", cx)));
      controls.child(this.button(t, `st-h-rename-${m.name}`, "Rename", (_e, cx) => this.openRename(m.name, "rename-host", m.name, cx)));
      controls.child(this.button(t, `st-h-rm-${m.name}`, "Remove", (_e, cx) => { this.machineEdit = { machine: m.name, action: "rm-where" }; cx.notify(); }));
    }
    const row = v_flex().id(`st-h-${m.name}`).w_full().min_h(52).px(16).py(12).gap(8)
      .child(h_flex().gap(10).items_center().flex_wrap()
        .child(div().w(7).h(7).flex_none().rounded(4).bg(color))
        .child(v_flex().flex_grow(1).flex_basis(130).min_w(0).gap(3)
          .child(div().text_size(13.5).text_color(t.foreground).child(m.name))
          .child(div().text_size(12).line_height("17px").text_color(t.muted).child(`${m.target ?? ""} · on the host: ${state} · ${m.version ? `hc ${m.version}` : "hc version unknown"}`))
          .child(div().id(`st-h-here-state-${m.name}`).text_size(12).line_height("17px").text_color(color === t.dim ? t.muted : color)
            .when(Boolean(here.reason), (el) => el.tooltip(here.reason))
            .child(`this Mac: ${here.text}${local && local.name !== m.name ? ` (as ${local.name})` : ""}`))
          .when(Boolean(here.reason), (el) => el.child(div().id(`st-h-reason-${m.name}`).text_size(12).line_height("17px").text_color(t.dim).child(here.reason))))
        .child(controls.flex_none()));
    if (edit?.action === "rename-host" && !busy) {
      row.child(v_flex().id(`st-h-rename-form-${m.name}`).gap(6)
        .child(div().text_size(12).line_height("17px").text_color(t.dim).child(`New name, on the host${local ? " and on this Mac" : ""}: the phone app and herdr-web show it too. Addresses using the old name stop working.`))
        .child(h_flex().gap(6).items_center()
          .child(this.renameField(t))
          .child(this.button(t, `st-h-cancel-${m.name}`, "Cancel", (_e, cx) => { this.machineEdit = null; this.handle.focus(); cx.notify(); }))
          .child(this.button(t, `st-h-save-${m.name}`, "Save", (_e, cx) => this.renameOnHost(m, edit.name, cx))))
        .when(Boolean(edit.error), (el) => el.child(div().id(`st-h-rename-error-${m.name}`).text_size(12).line_height("17px").text_color(t.blocked).child(edit.error))));
    } else if (edit && !busy) {
      const cancel = this.button(t, `st-h-cancel-${m.name}`, "Cancel", (_e, cx) => { this.machineEdit = null; this.handle.focus(); cx.notify(); });
      const buttons = h_flex().gap(6).flex_wrap().child(cancel);
      if (local) buttons.child(this.button(t, `st-h-rm-mac-${m.name}`, "From this Mac", (_e, cx) => this.removeFromMac(m, cx)));
      buttons.child(this.button(t, `st-h-rm-host-${m.name}`, "From the host", (_e, cx) => this.removeFromHost(m, cx)));
      row.child(v_flex().gap(8)
        .child(div().text_size(12.5).line_height("17px").text_color(t.muted).child(`Remove ${m.name} from where? From the host, the phone app and herdr-web lose it too. Its terminals keep running there.`))
        .child(buttons));
    }
    if (result) row.child(div().text_size(12.5).text_color(result.ok ? t.ansi2 : t.blocked).child(result.message));
    return row;
  }

  // The host's group: its machines, then the host itself (test, refresh, change).
  hostGroup(t, localVersion) {
    const hub = this.hub;
    if (!hub.host && !this.hostForm) {
      return this.group(t, "Host", [
        this.row(t, "No host", "A host keeps one machine list for this Mac, the phone app and herdr-web.", this.button(t, "st-host-set", "Set a host", (_e, cx) => this.openHostForm(cx))).id("st-host-none"),
      ]);
    }
    const rows = hub.host ? (this.hostList ?? []).map((m) => this.hostRow(t, m, localVersion)) : [];
    const foot = v_flex().id("st-host-foot").w_full().min_h(52).px(16).py(12).gap(8).justify_center();
    if (hub.host) {
      if (this.hostList === null && !this.hostError) foot.child(this.spinner(t, "Reading the host's machines…"));
      else if (this.hostList?.length === 0) foot.child(div().text_size(12).text_color(t.muted).child("No machines on the host yet."));
      if (this.hostError) foot.child(div().id("st-host-error").text_size(12).line_height("17px").text_color(t.blocked).child(this.hostError));
      if (this.hostAsk) {
        const ask = this.hostAsk;
        foot.child(v_flex().id("st-host-ask").gap(8)
          .child(div().text_size(12.5).line_height("17px").text_color(t.foreground).child(`${ask.name} is off the host. Remove it from this Mac too?`))
          .child(h_flex().gap(6)
            .child(this.button(t, "st-host-ask-keep", "Keep it on this Mac", (_e, cx) => { this.hostAsk = null; cx.notify(); }))
            .child(this.button(t, "st-host-ask-rm", "Remove from this Mac", (_e, cx) => { this.hostAsk = null; this.machineAction(ask.local, "rm", cx); }))));
      }
      if (this.hostTest === "busy") foot.child(this.spinner(t, "Asking the host…"));
      else if (this.hostTest) foot.child(div().id("st-host-test-result").text_size(12).line_height("17px").text_color(this.hostTest.ok ? t.ansi2 : t.blocked).child(this.hostTest.message));
    }
    if (this.hostForm) {
      foot.child(v_flex().id("st-host-form").w_full().gap(8)
        .child(this.labelled(t, "Name", "hostName"))
        .child(this.labelled(t, "Host", "hostTarget"))
        .child(this.labelled(t, "Container", "hostContainer"))
        .child(this.labelled(t, "ssh key", "hostKey"))
        .when(Boolean(this.hostForm.error), (el) => el.child(div().text_size(12).text_color(t.blocked).child(this.hostForm.error)))
        .child(h_flex().gap(6)
          .child(this.button(t, "st-host-cancel", "Cancel", (_e, cx) => { this.hostForm = null; this.handle.focus(); cx.notify(); }))
          .child(this.button(t, "st-host-save", "Save and test", (_e, cx) => this.submitHost(cx)))));
    } else {
      foot.child(h_flex().gap(6).flex_wrap()
        .child(this.button(t, "st-host-test", "Test", (_e, cx) => cx.spawn(async (cx) => { await this.testHost(cx); })))
        .child(this.button(t, "st-host-refresh", this.hostLoading ? "Reading…" : "Refresh", (_e, cx) => this.refreshMachines(cx, true)))
        .child(this.button(t, "st-host-change", "Change host", (_e, cx) => this.openHostForm(cx))));
    }
    const caption = hub.host ? `The host's machine list${hub.container ? ` (herdr-core in ${hub.container})` : ""}: the phone app and herdr-web use it. This Mac adds each of them directly, with its own ssh keys.` : null;
    if (!hub.host) return this.group(t, "Host", [...rows, foot], caption);
    // The host's own name (hub.env SACHERD_HUB_NAME), user@host beside it; click the name or Rename to change it.
    const naming = this.machineEdit?.action === "host-name" ? this.machineEdit : null;
    const rename = (_e, cx) => this.openRename("", "host-name", hub.name ?? "", cx);
    const title = naming
      ? v_flex().id("st-host-name-form").w_full().gap(6).font_normal()
          .child(h_flex().gap(6).items_center()
            .child(this.renameField(t))
            .child(this.button(t, "st-host-name-cancel", "Cancel", (_e, cx) => { this.machineEdit = null; this.handle.focus(); cx.notify(); }))
            .child(this.button(t, "st-host-name-save", "Save", (_e, cx) => this.saveHostName(naming.name, cx))))
          .child(div().text_size(12).line_height("17px").text_color(naming.error ? t.blocked : t.dim)
            .child(naming.error ?? `A name for ${hub.host}, shown here only. Empty: no name.`))
      : h_flex().id("st-host-title").w_full().gap(8).items_center().flex_wrap()
          .child(div().id("st-host-name").cursor_pointer().tooltip("Rename the host").hover((s) => s.text_color(t.foreground)).on_click(rename)
            .child(hub.name ? hub.name : `Host ${hub.host}`))
          .when(Boolean(hub.name), (el) => el.child(div().id("st-host-target").text_size(12).font_normal().text_color(t.dim).child(`Host ${hub.host}`)))
          .child(div().flex_1())
          .child(div().id("st-host-rename").text_size(12).font_normal().text_color(t.accent).cursor_pointer().hover((s) => s.opacity(0.8)).on_click(rename)
            .child(hub.name ? "Rename" : "Name it"));
    return this.group(t, title, [...rows, foot], caption);
  }

  // "Add a machine", when there is a host: where does it go? Shown in place of the button, where it was clicked.
  addBody(t) {
    const form = this.addForm;
    const where = (id, title, about) => {
      const on = form.where === id;
      return v_flex().id(`st-add-where-${id}`).flex_1().flex_basis(180).min_w(0).gap(3).px(12).py(9).rounded(8).border_1()
        .border_color(on ? t.accent : t.border).bg(on ? t.raised : t.background).cursor_pointer().hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => { if (!form.busy) form.where = id; cx.notify(); })
        .child(h_flex().gap(8).items_center()
          .child(div().w(8).h(8).flex_none().rounded(4).border_1().border_color(on ? t.accent : t.input).bg(on ? t.accent : "#00000000"))
          .child(div().text_size(13).text_color(t.foreground).child(title)))
        .child(div().text_size(12).line_height("17px").text_color(t.muted).child(about));
    };
    return v_flex().id("st-add-form").w_full().pt(2).gap(10)
      .child(div().text_size(13.5).text_color(t.foreground).child("Add a machine"))
      .child(this.labelled(t, "Reach it with", "addTarget"))
      .child(this.labelled(t, "Name", "addName"))
      .child(h_flex().w_full().gap(8).flex_wrap().items_stretch()
        .child(where("host", "On the host", `The phone app and herdr-web see it too. ${this.hub.host} connects with its own key; this Mac adds it directly as well.`))
        .child(where("mac", "Only on this Mac", "Just here, with this Mac's ssh keys. The host's list stays as it is.")))
      .when(Boolean(form.error), (el) => el.child(div().id("st-add-error").text_size(12).line_height("17px").text_color(t.blocked).child(form.error)))
      .child(form.busy
        ? this.spinner(t, form.busy)
        : h_flex().gap(6)
            .child(this.button(t, "st-add-cancel", "Cancel", (_e, cx) => { this.addForm = null; this.handle.focus(); cx.notify(); }))
            .child(this.button(t, "st-add-go", form.where === "host" ? "Add on the host" : "Add on this Mac", (_e, cx) => this.submitAdd(cx))));
  }

  olderCore(remote, local) {
    const parse = (v) => /^(\d+)\.(\d+)\.(\d+)(?:-([^+]+))?(?:\+.*)?$/.exec(v ?? "");
    const a = parse(remote), b = parse(local);
    if (!a || !b) return false;
    for (let i = 1; i <= 3; i++) {
      if (+a[i] !== +b[i]) return +a[i] < +b[i];
    }
    if (!a[4] || !b[4]) return Boolean(a[4] && !b[4]);
    const x = a[4].split("."), y = b[4].split(".");
    for (let i = 0; i < Math.max(x.length, y.length); i++) {
      if (x[i] === y[i]) continue;
      if (x[i] === undefined || y[i] === undefined) return x[i] === undefined;
      const xn = /^\d+$/.test(x[i]), yn = /^\d+$/.test(y[i]);
      return xn && yn ? +x[i] < +y[i] : xn !== yn ? xn : x[i] < y[i];
    }
    return false;
  }

  machineRow(t, m, localVersion, note) {
    const busy = this.machineBusy[m.name];
    const edit = this.machineEdit?.machine === m.name ? this.machineEdit : null;
    const state = String(m.state ?? "unknown").replace(/[_-]/g, " ");
    const color = ["connected", "online"].includes(m.state) ? t.ansi2 : ["connecting", "reconnecting"].includes(m.state) ? t.working : t.blocked;
    const result = this.machineResults[m.name];
    const controls = h_flex().max_w_full().flex_wrap().gap(6).items_center();
    if (busy) controls.child(svg("mods/workspace-chrome/spinner.svg").size(12).text_color(t.working).spin(900)).child(div().text_size(12).text_color(t.muted).child(busy === "update" ? "Updating…" : busy === "rename" ? "Renaming…" : "Removing…"));
    else {
      if (this.olderCore(m.version, localVersion)) controls.child(this.button(t, `st-m-update-${m.name}`, "Update", (_e, cx) => this.machineAction(m.name, "update", cx)));
      for (const [action, label] of [["rename", "Rename"], ["rm", "Remove"]]) {
        controls.child(this.button(t, `st-m-${action}-${m.name}`, label, (_e, cx) => {
          if (action === "rename") return this.openRename(m.name, "rename", m.name, cx);
          this.machineEdit = { machine: m.name, action, name: m.name };
          cx.notify();
        }));
      }
    }
    const row = v_flex().w_full().min_h(52).px(16).py(12).gap(8)
      .child(h_flex().gap(10).items_center().flex_wrap()
        .child(div().w(7).h(7).flex_none().rounded(4).bg(color))
        .child(v_flex().flex_grow(1).flex_basis(130).min_w(0).gap(3)
          .child(div().text_size(13.5).text_color(t.foreground).child(m.name))
          .child(div().text_size(12).line_height("17px").text_color(t.muted).child(`${m.target ?? ""} · ${state} · ${m.version ? `hc ${m.version}` : "hc version unknown"}`)))
        .when(m.keeps_running_after_logout === false, el => el.child(div().id(`st-m-logout-${m.name}`)
          .text_color(t.blocked).cursor_pointer().tooltip("Agents stop when you disconnect. Click for the fix.")
          .on_click(() => run("mod.open", { name: "machine-add" })).child("⚠")))
        .child(controls.flex_none()));
    if (note) row.child(div().id(`st-m-note-${m.name}`).text_size(12).line_height("17px").text_color(t.working).child(note));
    if (m.state === "needs_login") {
      const command = `hc machine login ${m.name}`;
      row.child(v_flex().gap(5)
        .child(div().text_size(12.5).text_color(t.blocked).child("needs a login: run"))
        .child(h_flex().gap(8).items_center()
          .child(div().flex_1().min_w(0).text_size(12.5).text_color(t.foreground).child(command))
          .child(this.button(t, `st-m-login-copy-${m.name}`, this.copiedLogin === command ? "Copied" : "Copy", (_e, cx) => {
            cx.write_to_clipboard(command);
            this.copiedLogin = command;
            cx.notify();
          }))));
    }
    if (busy === "update") row.child(div().text_size(12.5).text_color(t.dim).child("Copying this computer's herdr-core. Its terminals keep running."));
    if (edit && !busy) {
      const cancel = this.button(t, `st-m-cancel-${m.name}`, "Cancel", (_e, cx) => { this.machineEdit = null; this.handle.focus(); cx.notify(); });
      if (edit.action === "rm") row.child(v_flex().gap(8)
        .child(div().text_size(12.5).text_color(t.muted).child(`Remove ${m.name}? Its terminals keep running there.`))
        .child(h_flex().gap(6).child(cancel).child(this.button(t, `st-m-confirm-${m.name}`, "Remove machine", (_e, cx) => this.machineAction(m.name, "rm", cx)))));
      else row.child(v_flex().gap(6)
        .child(div().text_size(12).text_color(t.dim).child("New name (addresses using the old name stop working)"))
        .child(h_flex().gap(6).items_center()
          .child(this.renameField(t))
          .child(cancel).child(this.button(t, `st-m-save-${m.name}`, "Save", (_e, cx) => this.machineAction(m.name, "rename", cx, edit.name))))
        .when(Boolean(edit.error), (el) => el.child(div().id(`st-m-rename-error-${m.name}`).text_size(12).line_height("17px").text_color(t.blocked).child(edit.error))));
    }
    if (result) row.child(div().text_size(12.5).text_color(result.ok ? t.ansi2 : t.blocked).child(result.message));
    return row;
  }

  selectWsl(value, cx) {
    const now = this.person.wsl ?? null;
    this.picking = null;
    this.handle.focus();
    if (now === value) {
      cx.notify();
      return;
    }
    // Saved at once: the next start applies it, and Setup installs hc or offers a retry there.
    this.change((p) => {
      if (value === null) delete p.wsl;
      else p.wsl = value;
    }, cx);
  }

  wslButton(t) {
    const open = this.picking === "wsl";
    const label = this.person.wsl ? `${this.person.wsl} (WSL)` : "Windows";
    const trigger = h_flex()
      .id("st-wsl-button")
      .min_w(140)
      .px(12)
      .py(5)
      .gap(8)
      .items_center()
      .justify_between()
      .rounded(7)
      .border_1()
      .border_color(open ? t.accent : t.border)
      .bg(t.raised)
      .cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .child(div().text_size(13).text_color(t.foreground).child(label))
      .child(svg("mods/workspace-chrome/chevron-down.svg").size(12).text_color(t.muted));
    trigger.on_click((_e, cx) => {
      this.picking = open ? null : "wsl";
      if (open) this.handle.focus();
      cx.notify();
    });
    return Popup.new("st-wsl-popover", trigger)
      .when(open, (el) => el.content(this.wslList(t)));
  }

  wslList(t) {
    const now = this.person.wsl ?? null;
    const distros = [...this.wslDistros];
    if (now && !distros.includes(now)) distros.unshift(now);
    const choices = [[null, "Windows"], ...distros.map((d) => [d, `${d} (WSL)`])];
    return v_flex()
      .id("st-wsl-list")
      .min_w(140)
      .mt(4)
      .p(4)
      .rounded(8)
      .border_1()
      .border_color(t.border)
      .bg(t.popover)
      .shadow_md()
      .children(
        choices.map(([value, label]) => {
          const on = now === value;
          return h_flex()
            .id(`st-wsl-${value ?? "windows"}`)
            .px(10)
            .py(6)
            .gap(12)
            .items_center()
            .justify_between()
            .rounded(6)
            .cursor_pointer()
            .hover((s) => s.bg(t.hover))
            .on_click((_e, cx) => this.selectWsl(value, cx))
            .child(div().text_size(13).text_color(on ? t.foreground : t.muted).child(label))
            .when(on, (el) => el.child(svg("mods/workspace-chrome/check.svg").size(12).text_color(t.accent)));
        }),
      );
  }

  machines(t) {
    const version = updates().core.version;
    const activeWsl = settings()?.wsl ?? null;
    const selectedWsl = this.person.wsl ?? null;
    const hasWsl = window()?.platform === "windows" && (this.wslDistros.length > 0 || Boolean(selectedWsl) || Boolean(activeWsl));
    const connected = Boolean(version);
    const pendingRestart = hasWsl && selectedWsl !== activeWsl;
    const localAbout = `${activeWsl ? `WSL (${activeWsl}) · ` : ""}${connected || !hasWsl ? "Connected · " : ""}${version ? `hc ${version}` : "hc version unknown"}${pendingRestart ? ` · Restart to switch to ${selectedWsl ?? "Windows"}` : ""}`;
    const restartBtn = div()
      .id("st-wsl-restart")
      .px(12)
      .py(5)
      .rounded(7)
      .cursor_pointer()
      .bg(t.accent)
      .text_color(t.accent_foreground)
      .text_size(13)
      .font_semibold()
      .hover((s) => s.opacity(0.9))
      .on_click(() => run("app.restart"))
      .child("Restart");
    const statusDot = div().w(7).h(7).rounded(4).bg(t.ansi2);
    const localControl = hasWsl
      ? h_flex()
          .gap(8)
          .items_center()
          .child(this.wslButton(t))
          .when(pendingRestart, (el) => el.child(restartBtn))
          .when(connected, (el) => el.child(statusDot))
      : statusDot;
    // Sac Herd: with a host (hub.env), its machines are a group of their own and this one is "This Mac".
    const hub = updates().hub ? null : this.hub;
    const known = hub?.host && this.hostList && !this.hostError;
    const mine = hub ? this.onlyHere() : this.machineList ?? [];
    const rows = [
      this.row(t, "This computer", localAbout, localControl).id("st-local-machine"),
      ...(hasWsl && this.wslListError ? [this.row(t, "WSL", this.wslListError, div())] : []),
      ...mine.map((m) => this.machineRow(t, m, version, known && this.hubNotes.from_host.includes(m.name) ? "not on the host any more" : null)),
    ];
    const footer = v_flex().w_full().min_h(52).px(16).py(12).gap(8).justify_center()
      .when(this.machineList === null && !this.machineError, (el) => el.child(h_flex().gap(8).items_center().child(svg("mods/workspace-chrome/spinner.svg").size(12).text_color(t.working).spin(900)).child(div().text_size(12).text_color(t.muted).child("Reading machines…"))))
      .when(this.machineList !== null && mine.length === 0, (el) => el.child(div().text_size(12).text_color(t.muted).child(hub?.host ? "No machines only on this Mac." : "No other machines yet.")))
      .when(Boolean(this.machineError), (el) => el.child(div().text_size(12).text_color(t.blocked).child(this.machineError)))
      .when(Boolean(this.machineNotice), (el) => el.child(div().text_size(12).text_color(t.ansi2).child(this.machineNotice)))
      .child(hub?.host && this.addForm
        ? this.addBody(t)
        : h_flex().child(this.button(t, "st-m-add", "Add a machine", (_e, cx) => (hub?.host ? this.openAddForm(cx) : run("mod.open", { name: "machine-add" })))));
    if (!hub) {
      return this.group(t, "Machines", [...rows, footer], updates().hub
        ? `${updates().hub}: this is its machine list, the one the phone app and herdr-web use. Their terminals keep running when you disconnect.`
        : "Your computers, reached over ssh. Their terminals keep running when you disconnect.");
    }
    return v_flex().w_full().gap(26)
      .child(this.hostGroup(t, version))
      .child(this.group(t, "This Mac", [...rows, footer], `"This computer" is this Mac: its own herdr-core. ${hub.host ? "Below it, the machines only this Mac has." : "Your computers, reached over ssh with this Mac's keys."} Their terminals keep running when you disconnect.`));
  }

  // Alerts ---------------------------------------------------------------

  alerts(t) {
    const sounds = this.person.sounds ?? {};
    const on = sounds.enabled !== false;
    const file = (f) => (f ? f.split(/[\\/]/).pop() : "Sac Herd's sound");
    const menuBar = window()?.platform === "macos" ? this.menuBarRow(t, this.person.menu_bar === true) : null;
    return v_flex()
      .w_full()
      .gap(26)
      .child(this.soundsGroup(t, sounds, on, file))
      .when(menuBar, (el) => el.child(this.group(t, "Menu bar", [menuBar])));
  }

  // Off (the default) leaves no key in settings.json.
  menuBarRow(t, on) {
    return this.row(
      t,
      "Menu bar icon",
      "Shows how many agents need you in the menu bar, with every agent in its menu.",
      this.toggle(t, "st-menu_bar", on, (_e, cx) => this.change((q) => {
        if (q.menu_bar === true) delete q.menu_bar;
        else q.menu_bar = true;
      }, cx)),
    );
  }

  soundsGroup(t, sounds, on, file) {
    return this.group(t, "Sounds", [
      this.row(
          t,
          "Play sounds",
          "When an agent needs you, and when one finishes while you're not looking. A note shows in the corner either way.",
          this.toggle(t, "st-sounds", on, (_e, cx) => this.change((p) => (p.sounds = { ...(p.sounds ?? {}), enabled: !on }), cx)),
      ),
      this.row(t, "An agent needs you", file(sounds.blocked), this.button(t, "st-play-blocked", "Play", () => playSound("blocked"))),
      this.row(t, "An agent finished", file(sounds.done), this.button(t, "st-play-done", "Play", () => playSound("done"))),
    ], "Want your own sounds? Ask your agent to set sounds.done and sounds.blocked in settings.json to an MP3.");
  }

  // Updates --------------------------------------------------------------

  updates(t) {
    const u = updates();
    const at = (secs) => {
      const d = new Date(secs * 1000);
      return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
    };
    const checked = u.checked ? ` Checked at ${at(u.checked)}.` : "";
    const result = u.checking ? "Checking\u2026" : u.checked
      ? `Up to date.${checked}`
      : "No successful check. Check your connection and try again.";
    // Pressed: "Checking\u2026" while it looks, then "Up to date" for a moment
    // (a find changes the row instead). One per row: an element shows once.
    const asked = this.asked && Date.now() - this.asked < 3000;
    const check = (id) =>
      !u.checks
        ? null
        : u.checking && this.asked
          ? div().px(12).py(5).text_size(13).text_color(t.dim).child("Checking\u2026")
          : asked && u.checked && !u.checking
            ? div().px(12).py(5).text_size(13).text_color(t.ansi2).child("\u2713 Up to date")
            : this.button(t, id, "Check now", (_e, cx) => {
                this.asked = Date.now();
                run("app.check_updates");
                cx.notify();
              });
    const primary = (id, label, f) =>
      div().id(id).px(12).py(5).rounded(7).cursor_pointer().bg(t.accent).text_color(t.accent_foreground).text_size(13).font_semibold().hover((s) => s.opacity(0.9)).on_click(f).child(label);
    const app = !u.app.updates
      ? ["Sac Herd doesn't update itself yet: new builds are on its releases page.", null]
      : u.app.ready
        ? [`${u.app.ready} is ready. Restart to switch now; it also switches when you quit.`, primary("st-app-update", "Restart to update", () => run("app.update"))]
        : [result, check("st-check-app")];
    const c = u.core;
    // Sac Herd: a hub's core (u.hub) is never updated from here.
    const core = u.hub
      ? [`${u.hub}: update it there.`, null]
      : c.managed
      ? [`Managed by ${c.managed}: update it there.${c.ready ? ` ${c.ready} is available.` : ""}`, u.checks ? check("st-check-core") : null]
      : c.updating
        ? ["Updating\u2026 your terminals keep running.", null]
        : c.error
          ? [`The update failed: ${c.error}`, primary("st-core-retry", "Try again", () => run("app.update_core"))]
          : c.ready
            ? [`${c.ready} is ready. Your terminals keep running through it.`, primary("st-core-update", "Update herdr-core", () => run("app.update_core"))]
            : u.checks
              ? [result, check("st-check-core")]
              : ["Not checked: a build from source looks for no updates.", null];
    return v_flex().w_full().gap(26)
      .child(this.group(t, "Sac Herd", [
        this.row(t, `Sac Herd ${u.app.version}`, app[0], h_flex().max_w_full().flex_wrap().gap(8)
          .child(this.button(t, "st-whats-new", "What's new", () => { closeOverlay(props()?.overlay); run("app.whats_new"); }))
          .when(Boolean(app[1]), (el) => el.child(app[1]))),
      ]))
      .child(this.group(t, "herdr-core", [
        this.row(t, `herdr-core ${c.version ?? ""}`, core[0], core[1] ?? div()),
      ], u.hub ? "Sac Herd never installs, updates, stops or restarts the hub's herdr-core." : "Sac Herd looks for herdr-core updates every 30 minutes and tells you in the top bar. herdr-core runs your terminals, so they keep running through its updates."));
  }


  // ----------------------------------------------------------------------

  render(cx) {
    const t = theme();
    const u = updates();
    const waiting = Boolean(u.app.ready || (u.core.ready && !u.core.managed && !u.hub));
    const viewport = globalThis.window.viewport_size();
    const zoom = settings().zoom;
    const compact = viewport.width / zoom < 700;
    const nav = v_flex()
      .min_h_full()
      .p(10)
      .gap(2)
      .child(div().px(10).pt(6).pb(12).text_size(16).font_semibold().text_color(t.foreground).child("Settings"))
      .children(
        SECTIONS.map((s) => {
          const on = s.id === this.section;
          return h_flex()
            .id(`st-s-${s.id}`)
            .gap(10)
            .px(10)
            .py(7)
            .items_center()
            .rounded(7)
            .cursor_pointer()
            .bg(on ? t.raised : "#00000000")
            .hover((st) => st.bg(t.hover))
            .on_click((_e, cx) => {
              this.section = s.id;
              this.picking = null;
              this.machineEdit = null;
              this.handle.focus();
              if (s.id === "machines") this.refreshMachines(cx, true);
              cx.notify();
            })
            .child(svg(I(s.icon)).size(15).text_color(on ? t.accent : t.dim))
            .child(div().flex_1().text_size(13.5).text_color(on ? t.foreground : t.muted).child(s.title))
            .when(s.id === "updates" && waiting, (el) => el.child(div().w(7).h(7).rounded(4).bg(t.accent)));
        }),
      );
    return h_flex()
      .id("settings")
      .track_focus(this.handle)
      .when(Boolean(this.picking), (el) => el.on_action("overlay.close", (_e, cx) => {
        this.picking = null;
        this.handle.focus();
        cx.stop_propagation();
        cx.notify();
      }))
      .w_full()
      .h(Math.max(1, Math.min(620, viewport.height * 0.85 / zoom - 2)))
      .min_h(0)
      .items_start()
      .on_key_down((e, cx) => {
        const k = e.key;
        if (this.machineEdit || this.addForm || this.hostForm) {
          if (k !== "escape") return;
          if (this.machineEdit) this.machineEdit = null;
          else if (this.addForm && !this.addForm.busy) this.addForm = null;
          else if (this.hostForm) this.hostForm = null;
          this.handle.focus();
          cx.stop_propagation();
          cx.notify();
          return;
        }
        if (k === "escape") {
          if (this.picking) this.picking = null;
          else return this.close();
          this.handle.focus();
        } else return;
        cx.stop_propagation();
        cx.notify();
      })
      .child(div()
        .id("st-nav")
        .flex_none()
        .w(compact ? 148 : 190)
        .h_full()
        .min_h(0)
        .border_r(1)
        .border_color(t.border)
        .overflow_y_scrollbar()
        .child(nav))
      .child(
        // A bar that always shows: the pages are taller than the dialog and
        // people should see that they scroll.
        div()
          .relative()
          .flex_1()
          .min_w(0)
          .h_full()
          .child(
            div()
              .id("st-body")
              .size_full()
              .overflow_y_scroll()
              // Padding inside, not on the scroll area: there it counts as
              // content and a page that fits still shows a bar.
              .child(
                div()
                  .px(compact ? 14 : 28)
                  .py(compact ? 16 : 22)
                  .child(
                    this.section === "look"
                      ? this.look(t, cx)
                      : this.section === "machines"
                        ? this.machines(t)
                      : this.section === "alerts"
                        ? this.alerts(t)
                        : this.updates(t),
                  ),
              ),
          )
          .child(Scrollbar.vertical("st-body").mode("always").absolute().inset_0())
          // Top right, clear of the scrollbar: closes Settings as Esc and a click outside do.
          .child(div().id("st-close").absolute().top(10).right(16).w(26).h(26).rounded(7).flex().items_center().justify_center()
            .text_color(t.muted).cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground))
            .accessibility_label("Close settings").tooltip("Close")
            .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
            .on_click(() => this.close())
            .child(svg("mods/workspace-chrome/x.svg").size(14))),
      );
  }
}
