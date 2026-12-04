// Sac Herd's sidebar: the shipped sheet-side with one flat list of spaces, every machine's together.
// Each row names its machine and carries that machine's connection dot; the + over the list asks
// which machine a new space goes on. Rows can be put in any order (press and drag;
// `sh-side.space-up` / `sh-side.space-down` for keys; `sh-side.new-space` opens the + menu).
// Workspace spaces adapted from Herdr's shipped spaces mod. Worktrees sit under their checkout.
// After a space's name, the repo its first terminal is in now, only where unusual: branch,
// ahead/behind. Agent state lives in the agents list; here the row's machine dot pulses while a
// terminal of the space is working. Click to switch, right-click for
// its menu, drag to reorder. The x on the right (only on the row under the pointer) closes the
// space after `space.close` asks.

import { div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { spaces, machines, panes, run, openOverlay, exec, hc, shared, setShared, watchFolder, window, checking, layoutOptions, nextCommand, updates } from "herdr";

// The list's order, as dragged: space ids, kept on this computer in shared state
// ("sacherd.spaces.order"), not in any core's document: each core only knows its own spaces.
// A space never placed (a new one) follows those, in its core's order; a worktree stays under
// its checkout.
const ORDER_KEY = "sacherd.spaces.order";
const savedOrder = () => {
  const saved = shared(ORDER_KEY);
  return Array.isArray(saved) ? saved : [];
};
const stateText = state => (state ?? "asleep").replace(/_/g, " ");

// The machines a new space can go on: this computer, then every known machine by name, each
// with its connection state. `known`: the core's machines (`coreMachines()`). When the core is
// a hub's, "this computer" is the hub's own core, not this one: it isn't offered.
export function spaceTargets(known) {
  const names = [...new Set([...spaces().map(s => s.machine), ...machines().map(m => m.name), ...(known ?? []).map(m => m.name)].filter(Boolean))].sort();
  return [...(updates().hub ? [] : [null]), ...names].map(name => ({
    name, state: name ? (known ?? []).find(m => m.name === name)?.state ?? "asleep" : "connected",
  }));
}

// Where a space is now: its first terminal's live folder, else where it was made.
// `ps`: panes(), read once by the caller (each read copies every pane).
export function place(s, ps) {
  const tabs = new Set((s.tabs ?? []).map((c) => c.id));
  return ps.find((p) => tabs.has(p.tab) && p.cwd)?.cwd || s.folder;
}

function spaceLocations(sp, ps) {
  const spaceByTab = new Map();
  const cwdBySpace = new Map();
  for (const s of sp) for (const tab of s.tabs ?? []) spaceByTab.set(tab.id, s.id);
  // Pane order decides the first live folder, even for a space with multiple tabs.
  for (const pane of ps) {
    const id = spaceByTab.get(pane.tab);
    if (id && pane.cwd && !cwdBySpace.has(id)) cwdBySpace.set(id, pane.cwd);
  }
  const locations = sp.map(s => {
    const machine = s.machine ?? null;
    const cwd = cwdBySpace.get(s.id) ?? s.folder;
    return { machine, cwd, key: JSON.stringify([machine, cwd]) };
  });
  return { spaceByTab, locations };
}
const RAIL_CELL = 32;
// A space's name and its git tail never shrink below this, so a short one ("api")
// stays readable instead of turning into an ellipsis next to a long branch.
const SIDE_MIN = 48;
const railCell = (el) => h_flex().flex_none().justify_center().child(el);
const base = (path) => path.replace(/\/+$/, "").split("/").pop();
// A repo's name from its git folder: the folder holding .git, a bare repo's own
// name, or the folder holding a hidden bare repo (<project>/.bare).
const repoName = (common) => {
  if (common.endsWith("/.git")) return base(common.slice(0, -5));
  const own = base(common);
  return own === ".bare" ? base(common.slice(0, -own.length - 1)) : own.replace(/\.git$/, "");
};
// Changes made outside Herdr (an editor's save, a commit in another app): looked
// for this often, in repos the list shows, while the window is in front.
const FALLBACK = 60000;
// Places looked at together (two git runs each). All at once, a few hundred spaces
// run out of the app's open files (256 when started from the Dock on macOS) or
// past a machine core's 16 running execs, and those spaces wait for FALLBACK.
const AT_ONCE = 6;

// Both runs, finished: a place isn't done while one of its runs still holds a slot.
async function both(a, b) {
  const done = await Promise.allSettled([a, b]);
  const failed = done.find((d) => d.status === "rejected");
  if (failed) throw failed.reason;
  return done.map((d) => d.value);
}

export const PALETTE = [
  ["ansi6", "Cyan"], ["ansi3", "Yellow"], ["ansi4", "Blue"],
  ["ansi5", "Magenta"], ["ansi2", "Green"], ["ansi1", "Red"],
];
export const DEFAULT_COLOR = PALETTE[0][0];
// A colored square with the space's first letter, or its leading emoji. Theme colors can be
// too pale under a letter, so color names map to one strong color per hue, light and dark alike.
const STRONG = { ansi6: "#1b8a7e", ansi3: "#c8653a", ansi4: "#3f74d9", ansi5: "#7461e0", ansi2: "#2f8f55", ansi1: "#c24f84" };
const lettersOn = () => layoutOptions().space_marks === "letter";
// The color a space shows: the swatches in its menu use the same one.
export const markFill = (t, color) => lettersOn() && STRONG[color ?? DEFAULT_COLOR] || colorFill(t, color);
const luminance = hex => {
  const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map(c => c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const letterMark = (name, fill, size, text) => h_flex().size(size).flex_none().rounded(5).bg(fill)
  .items_center().justify_center().text_size(text).font_bold()
  // White on the strong colors; on a custom color, whichever of white or near-black reads better.
  .text_color(/^#[0-9a-f]{6}$/i.test(fill) && !Object.values(STRONG).includes(fill) && luminance(fill) > 0.18 ? "#1b1b1b" : "#ffffff")
  .child(EMOJI.exec(name)?.[0] ?? ([...name][0]?.toUpperCase() ?? "?"));

const colorFill = (t, color) => typeof color === "string" && /^#[0-9a-f]{6}$/i.test(color)
  ? color : t[color ?? DEFAULT_COLOR] ?? t[DEFAULT_COLOR];

// Keep the whole leading emoji in the avatar (same rule in spaces and picker).
// Newer pictographs such as 🖥 may be drawn as emoji without VS16. A trailing
// selector, modifier or joiner can signal that we matched only part of a glyph.
const EMOJI = /^(?:[#*0-9]\uFE0F?\u20E3|\p{Regional_Indicator}{2}|(?:\p{Emoji_Presentation}|(?=[\u{1F000}-\u{1FFFF}])\p{Extended_Pictographic}|\p{Extended_Pictographic}(?=\uFE0F)|\p{Emoji_Modifier_Base}(?=\p{Emoji_Modifier}))\uFE0F?[\p{Emoji_Modifier}\u{E0020}-\u{E007F}]*(?:\u200D\p{Extended_Pictographic}\uFE0F?\p{Emoji_Modifier}?)*)(?![\p{Grapheme_Extend}\p{Emoji_Modifier}\u200D])/u;

// A space speaks up only when something in it needs you.
function glyph(status) {
  return status === "blocked" || status === "done" ? "●" : "·";
}

function tone(t, status) {
  return t[status] ?? t.unknown;
}

export async function coreMachines() {
  const result = await hc(["machine", "ls", "--json"]);
  return result.code === 0 ? (JSON.parse(result.stdout).machines ?? []).filter(m => !m.temporary) : null;
}

export class SpaceList {
  constructor(cx) {
    this.git = {}; // location key -> { name, branch, ahead, behind, repo, linked }, null: not a repo
    this.checked = {}; // location key -> when it was last looked at
    this.unsure = new Set(); // locations git couldn't answer for (a machine away)
    this.pending = new Set(); // locations to look at next
    this.busy = {}; // pane -> an agent working or a program in front of its shell
    this.ready = {}; // machine -> its layout was readable at the last look
    this.at = {}; // space -> its location key at the last look
    this.watching = new Map(); // local repos' pending folder watches
    // Spaces made while this runs wait (at most a moment) for their git, so a
    // worktree appears under its repo instead of jumping there.
    this.shown = new Set(spaces().map((s) => s.id));
    this.born = {};
    this.pressed = null;
    this.over = null;
    this.hovered = null; // the row under the pointer: it shows its close button
    this.heads = []; // the list as last drawn: the id of each top row (a space with its worktrees under it)
    this.headOf = new Map(); // space -> the top row it is drawn under
    this.complete = false; // every machine's spaces are in: one not listed is gone
    this.activeAt = -1; // the active space's place among the list's children, -1 when not drawn
    this.machines = [];
    this.machinesLoaded = false;
    if (checking()) return;
    cx.spawn(async cx => {
      for (;;) {
        const command = await nextCommand();
        // The list as it stands now: it may not have been drawn since it changed.
        const sp = spaces();
        this.arranged(this.ordered(sp, machines()));
        const at = this.heads.indexOf(this.headOf.get(sp.find(s => s.active)?.id));
        if (at >= 0 && command === "space-up") this.placeSpace(this.heads[at], at - 1);
        else if (at >= 0 && command === "space-down") this.placeSpace(this.heads[at], at + 1);
        else if (command === "new-space") this.newSpace();
        cx.notify();
      }
    });
    this.refreshMachines(cx);
    cx.timer.every(15000, cx => { if (window()?.visible) this.refreshMachines(cx); });
    // Refresh only when the refs could have changed (see `due`).
    cx.timer.every(250, cx => { if (window()?.visible) this.checkNew(cx); });
  }

  checkNew(cx) {
    const now = Date.now();
    const sp = spaces(), ms = machines();
    for (const s of sp) if (!this.shown.has(s.id)) this.born[s.id] ??= now;
    const due = this.due(now, sp, panes(), ms);
    if (due.size) this.refreshGit(due, cx);
    if (sp.some((s) => !this.shown.has(s.id)) || this.orderingDue(now, ms)) cx.notify();
  }

  // Places whose git could have changed: new ones (a new space, a cd), where a
  // command or an agent's turn just ended (a checkout, a commit, edits), those on
  // a machine that is back, and repos in view whose fallback is due.
  due(now, sp, ps, ms) {
    // Moved there: what it knew of that place may be old.
    const { spaceByTab, locations } = spaceLocations(sp, ps);
    const at = Object.fromEntries(sp.map((s, i) => [s.id, locations[i].key]));
    const placeByKey = new Map();
    for (const loc of locations) if (loc.cwd) placeByKey.set(loc.key, loc.machine);
    const keys = new Set(placeByKey.keys());
    for (const k of Object.keys(this.git)) if (!keys.has(k)) {
      delete this.git[k];
      delete this.checked[k];
      this.unsure.delete(k);
    }
    const repos = new Set(Object.values(this.git).filter(Boolean).map((g) => g.repo));
    for (const [repo, pending] of this.watching) if (!repos.has(JSON.stringify([null, repo]))) {
      this.watching.delete(repo);
      pending.cancel();
    }
    const due = new Set([...keys].filter((k) => !(k in this.git)));
    for (const [id, k] of Object.entries(at)) if (this.at[id] && this.at[id] !== k && keys.has(k)) due.add(k);
    this.at = at;
    const busy = {};
    for (const p of ps) {
      const space = spaceByTab.get(p.tab);
      if (!p.terminal || !space) continue;
      busy[p.pane] = p.status === "working" || !(p.program?.shell || p.program?.agent);
      if (this.busy[p.pane] && !busy[p.pane]) this.sameRepo(at[space], keys).forEach((k) => due.add(k));
    }
    this.busy = busy;
    const returned = new Set();
    for (const m of ms) {
      const ready = m.layout === "ready";
      if (ready && this.ready[m.name] === false) returned.add(m.name);
      this.ready[m.name] = ready;
    }
    const active = window()?.active;
    for (const [key, machine] of placeByKey) {
      if (returned.has(machine)) due.add(key);
      if (active && (this.git[key] || this.unsure.has(key)) && now - (this.checked[key] ?? 0) > FALLBACK) due.add(key);
    }
    return due;
  }

  // `key` and the other places in its repo (a commit there moves their ahead/behind).
  sameRepo(key, keys) {
    const repo = this.git[key]?.repo;
    return [key, ...(repo ? [...keys].filter((k) => this.git[k]?.repo === repo) : [])];
  }

  refreshMachines(cx) {
    cx.spawn(async cx => {
      try {
        const known = await coreMachines();
        if (known) {
          this.machines = known;
          this.machinesLoaded = true;
        }
      } catch {}
      cx.notify();
    });
  }

  // One look at a time, each place once however often it was asked for meanwhile.
  refreshGit(keys, cx) {
    for (const k of keys) this.pending.add(k);
    if (this.refreshing) return;
    this.refreshing = true;
    cx.spawn(async (cx) => {
      while (this.pending.size) {
        const keys = [...this.pending];
        this.pending.clear();
        let next = 0;
        await Promise.all(Array.from({ length: Math.min(AT_ONCE, keys.length) }, async () => {
          while (next < keys.length) await this.check(keys[next++], cx);
        }));
      }
      this.refreshing = false;
      cx.notify();
    });
  }

  // One place's git: branch, ahead/behind, its repo.
  async check(key, cx) {
    const [on, cwd] = JSON.parse(key);
    this.checked[key] = Date.now();
    this.unsure.delete(key);
    try {
      // Ref-only reads avoid scanning the worktree or waking its index watch.
      // Two reads: a folder name may itself contain a newline.
      const [r, common] = await both(
        exec("git", ["rev-parse", "--path-format=absolute", "--show-toplevel"], { cwd, on }),
        exec("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd, on }),
      );
      if (r.code !== 0 || common.code !== 0) {
        // Only git's own "no" is remembered as no repo; anything else is asked again.
        if (!/not a git repository/i.test(r.code !== 0 ? r.stderr : common.stderr)) {
          this.unsure.add(key);
          this.git[key] ??= null;
        } else this.git[key] = null;
        return;
      }
      // The repo's own .git folder names it; a worktree's top differs from it.
      const top = r.stdout.replace(/\n$/, ""), repo = common.stdout.replace(/\n$/, "");
      const [branch, counts] = await both(
        exec("git", ["symbolic-ref", "-q", "HEAD"], { cwd, on }),
        exec("git", ["rev-list", "--left-right", "--count", "HEAD...@{upstream}"], { cwd, on }),
      );
      const name = repoName(repo);
      const [ahead, behind] = counts.code === 0 ? counts.stdout.trim().split(/\s+/).map(Number) : [0, 0];
      const info = { name, branch: branch.code === 0 ? branch.stdout.trim().replace(/^refs\/heads\//, "") : "(detached)", ahead, behind, repo: JSON.stringify([on, repo]), linked: repo !== `${top}/.git` };
      this.git[key] = info;
      if (!on) this.watch(repo, cx);
    } catch {
      // Couldn't ask (the machine is away): keep what it showed, look again later.
      this.git[key] ??= null;
      this.unsure.add(key);
    }
  }

  watch(repo, cx) {
    if (this.watching.has(repo)) return;
    const pending = watchFolder(repo);
    this.watching.set(repo, pending);
    cx.spawn(async (cx) => {
      let current = pending;
      try {
        for (;;) {
          await current;
          if (this.watching.get(repo) !== current) return;
          const mine = JSON.stringify([null, repo]);
          const keys = Object.keys(this.git).filter((k) => this.git[k]?.repo === mine);
          if (!keys.length) break;
          this.refreshGit(keys, cx);
          current = watchFolder(repo);
          this.watching.set(repo, current);
        }
      } catch {}
      if (this.watching.get(repo) === current) this.watching.delete(repo);
    });
  }

  // Puts the top row `from` (a space, its worktrees with it) at place `to` in the list and saves the order.
  placeSpace(from, to) {
    const ids = this.heads.filter(id => id !== from);
    if (ids.length === this.heads.length || to < 0 || to > ids.length) return;
    ids.splice(to, 0, from);
    if (JSON.stringify(ids) === JSON.stringify(this.heads)) return;
    // A saved space not listed now (its machine is away) keeps its place after the one it followed.
    if (!this.complete) {
      const saved = savedOrder();
      saved.forEach((id, i) => {
        if (ids.includes(id)) return;
        const after = saved.slice(0, i).reverse().find(k => ids.includes(k));
        ids.splice(after === undefined ? 0 : ids.indexOf(after) + 1, 0, id);
      });
    }
    setShared(ORDER_KEY, ids);
  }

  // The + over the list: asks which machine the new space goes on (a centered menu).
  newSpace() {
    const targets = spaceTargets(this.machines);
    if (targets.length === 1 && targets[0].name === null) run("space.new");
    else openOverlay({ mod: "sh-side", kind: "dialog", width: 250, props: { menu: "new-space", machines: this.machines.map(m => ({ name: m.name, state: m.state })) } });
  }

  menu(w) {
    openOverlay({ mod: "sh-side", kind: "popup", width: 216, height: 260, props: { menu: "space", space: w.id } });
  }

  orderingDue(now, ms) {
    return this.ordering && now - this.ordering.at >= 1000
      && this.ordering.machines.every(name => ms.some(m => m.name === name && m.layout === "ready"));
  }

  // Spaces in order, each worktree space moved under its main checkout's.
  ordered(sp, ms) {
    const { locations } = spaceLocations(sp, panes());
    const now = Date.now();
    const list = sp.map((w, i) => {
      const key = locations[i].key;
      if (!this.shown.has(w.id) && (key in this.git || now - (this.born[w.id] ??= now) > 1500))
        this.shown.add(w.id);
      return { w, i, g: this.git[key] ?? null };
    });
    const mains = new Set(list.filter((r) => r.g && !r.g.linked).map((r) => r.g.repo));
    const nested = (r) => r.g?.linked && mains.has(r.g.repo);
    const worktrees = new Map();
    for (const r of list) {
      if (!nested(r)) continue;
      if (!worktrees.has(r.g.repo)) worktrees.set(r.g.repo, []);
      worktrees.get(r.g.repo).push({ ...r, tree: true });
    }
    const out = [];
    const placed = new Set(); // repos whose worktrees are listed (under the first of its spaces)
    for (const r of list) {
      if (nested(r)) continue;
      out.push({ ...r, tree: false });
      if (!r.g || r.g.linked || placed.has(r.g.repo)) continue;
      placed.add(r.g.repo);
      for (const k of worktrees.get(r.g.repo) ?? []) out.push(k);
    }
    // Simulate the batch so later indexes include earlier moves. An attempted
    // write can lose a sync conflict: allow the echo to settle before retrying.
    const order = sp.map(w => w.id);
    const target = out.map(r => r.w.id);
    const key = JSON.stringify([order, target, ms]);
    if (order.every((id, i) => id === target[i])) {
      this.ordering = null;
    } else if (this.ordering?.key !== key || this.orderingDue(now, ms)) {
      const moved = new Set();
      this.ordering = { key, at: Date.now(), machines: [] };
      for (let i = 0; i < out.length; i++) {
        const from = order.indexOf(out[i].w.id);
        if (from === i) continue;
        run("space.move", { id: out[i].w.id, index: i + 1 });
        moved.add(out[i].w.machine ?? null);
        order.splice(i, 0, order.splice(from, 1)[0]);
      }
      this.ordering.machines = [...moved];
    }
    return out.filter(r => this.shown.has(r.w.id));
  }

  // The rows as top rows with their worktrees, in the saved order (never placed: after those).
  arranged(rows) {
    const groups = [];
    for (const r of rows) {
      const last = groups[groups.length - 1];
      if (r.tree && last?.repo === r.g.repo) last.rows.push(r);
      else groups.push({ id: r.w.id, repo: !r.tree && r.g && !r.g.linked ? r.g.repo : null, rows: [r] });
    }
    const order = savedOrder();
    const placed = id => {
      const i = order.indexOf(id);
      return i < 0 ? order.length : i;
    };
    const sorted = groups.map((g, i) => ({ g, i })).sort((a, b) => placed(a.g.id) - placed(b.g.id) || a.i - b.i).map(x => x.g);
    this.heads = sorted.map(g => g.id);
    this.headOf = new Map(sorted.flatMap(g => g.rows.map(r => [r.w.id, g.id])));
    return sorted;
  }

  // One flat list: every machine's spaces together, each row with its machine's name and dot
  // once there is more than this computer.
  flat(t, collapsed, sp, ms, colors) {
    const groups = this.arranged(this.ordered(sp, ms));
    const rows = groups.flatMap((g, at) => g.rows.map((r, k) => ({ ...r, at, head: g.id, first: k === 0, last: k === g.rows.length - 1 })));
    const remote = [...new Set([...sp.map(s => s.machine).filter(Boolean), ...this.machines.map(m => m.name)])].sort();
    const where = m => {
      if (!remote.length) return null;
      const machine = this.machines.find(k => k.name === m);
      // Until the core's machines are read, a machine whose spaces are here counts as connected.
      const connected = !m || (this.machinesLoaded ? machine?.state === "connected" : ms.some(k => k.name === m && k.layout === "ready"));
      return { name: m ?? "This computer", connected, state: connected ? "connected" : stateText(machine?.state), warn: machine?.keeps_running_after_logout === false };
    };
    const fromAt = this.pressed === null ? -1 : this.heads.indexOf(this.pressed);
    // Spaces with a working terminal, in any tab: every pane is asked, not the space's one status
    // (a blocked agent beside a working one would hide it).
    const { spaceByTab } = spaceLocations(sp, []);
    const working = new Set(panes().filter(p => p.status === "working").map(p => spaceByTab.get(p.tab)));
    for (const s of sp) if (s.status === "working" || (s.tabs ?? []).some(tab => tab.status === "working")) working.add(s.id);
    // The list scrolls by its direct children: the active space's row is one of them.
    this.activeAt = rows.findIndex(r => r.w.active);
    const loading = m => {
      const layout = ms.find(k => k.name === m)?.layout;
      return layout === "loading" || (!layout && this.machines.some(k => k.name === m && k.state === "connected"))
        || sp.some(s => (s.machine ?? null) === m && !this.shown.has(s.id));
    };
    // A machine still reading its spaces has no row yet: one line says so.
    const waiting = [null, ...remote].filter(m => loading(m) && !rows.some(r => (r.w.machine ?? null) === m))
      .map(m => h_flex().id(`machine-loading-${m ?? "local"}`).h(28).flex_none().px(collapsed ? 0 : 8).items_center()
        .when(collapsed, el => el.justify_center()).text_size(12).text_color(t.dim)
        .child(collapsed ? "…" : m ? `Loading ${m}…` : "Loading…"));
    return [...rows.map(r => {
      const fill = markFill(t, colors[r.w.id]);
      const on = where(r.w.machine ?? null);
      return collapsed ? this.compact(r, t, fill, on) : this.row(r, t, fill, fromAt, on, working.has(r.w.id));
    }), ...waiting];
  }

  // Only what's unusual, after the name: "herdr \u00b7 spike \u21912 \u21931". The repo or
  // branch goes when the name already says it (a worktree is named after its branch),
  // and master/main go: nearly every space is on one. When the row is full, it
  // and the name both start from their text's width and give way in proportion.
  gitTail(g, tree, name, t) {
    const raw = g.branch ?? "detached";
    const fullName = name.toLowerCase();
    const emoji = EMOJI.exec(name)?.[0];
    const label = emoji ? name.slice(emoji.length).trim().toLowerCase() : fullName;
    const same = (a) => {
      const text = a.toLowerCase();
      return text === fullName || text === label;
    };
    const branch = same(raw) || raw === "master" || raw === "main" ? "" : raw;
    const repo = tree || same(g.name) ? "" : g.name;
    const where = [repo, branch].filter(Boolean).join(" \u00b7 ");
    return h_flex()
      .flex_auto()
      .min_w(where ? SIDE_MIN : 0)
      .gap(5)
      .justify_end()
      .items_center()
      .text_size(11.5)
      .text_color(t.dim)
      .when(Boolean(where), (el) => el.child(div().min_w(0).max_w(110).truncate().tooltip(where).child(where)))
      .when(g.ahead > 0, (el) => el.child(div().flex_none().child(`\u2191${g.ahead}`)))
      .when(g.behind > 0, (el) => el.child(div().flex_none().child(`\u2193${g.behind}`)));
  }

  // `where`: the row's machine (its name, connection), null when this computer is the only one.
  // `busy`: a terminal in one of the space's tabs is working.
  row({ w, g, tree, at, head, first, last }, t, fill, fromAt, where, busy) {
    const on = w.active;
    const emoji = EMOJI.exec(w.name)?.[0];
    const letters = lettersOn();
    // The close button: only on the row under the pointer (the shown space's too), not mid-drag.
    const closable = this.hovered === w.id && this.pressed === null;
    return v_flex()
      .relative()
      .id(`space-${w.id}`)
      .on_hover((over, cx) => {
        if (over) this.hovered = w.id;
        else if (this.hovered === w.id) this.hovered = null;
        cx.notify();
      })
      .px(8)
      .h(tree ? 28 : 30)
      .flex_none()
      .justify_center()
      .rounded(7)
      .cursor_pointer()
      .when(on, (el) => el.bg(t.selected))
      .when(!on, (el) => el.hover((s) => s.bg(t.hover)))
      // A dragged space takes its worktrees along.
      .when((this.pressed === w.id || this.pressed === head) && this.over !== this.pressed, (el) => el.opacity(0.5))
      // Where it will land: a line over the space it moves up to, under the one (its last worktree) it moves down to.
      .when(fromAt >= 0 && this.over === head && this.pressed !== head && (fromAt < at ? last : first), (el) => el.child(
        div().absolute().left(0).right(0).h(2).bg(t.accent)
          .when(fromAt < at, line => line.bottom(0))
          .when(fromAt > at, line => line.top(0)),
      ))
      .on_mouse_down("left", () => {
        this.pressed = w.id;
        this.over = w.id;
      })
      .on_mouse_move((_e, cx) => {
        if (this.pressed === null) return;
        // A top row lands on any other top row's block; a worktree's row stays under its checkout.
        const over = this.pressed === w.id ? w.id : this.heads.includes(this.pressed) ? head : null;
        if (this.over !== over) {
          this.over = over;
          cx.notify();
        }
      })
      .on_mouse_up("left", (_e, cx) => {
        const from = this.pressed;
        const over = this.over;
        this.pressed = null;
        this.over = null;
        if (from === w.id) run("space.select", { id: w.id });
        else if (from !== null && over === head && from !== head) this.placeSpace(from, at);
        cx.notify();
      })
      .on_mouse_down("right", () => this.menu(w))
      .child(
        h_flex()
          .gap(9)
          .items_center()
          .when(Boolean(tree), el => el.pl(22).child(svg("mods/workspace-chrome/branch.svg").size(13).flex_none().text_color(t.dim)))
          .when(!tree && letters, el => el.child(letterMark(w.name, fill, 18, 10.5)))
          .when(!tree && !letters, el => el.child(h_flex().w(15).flex_none().items_center().justify_center()
            .child(emoji ? div().text_size(13).child(emoji) : div().size(9).rounded(3).bg(fill))))
          .child(div().flex_initial().min_w(SIDE_MIN).truncate().text_color(on ? t.foreground : t.muted).child(emoji && !tree ? w.name.slice(emoji.length).trimStart() : w.name))
          // The x takes the git tail's place while it shows (the row under the pointer).
          .child(g && !closable ? this.gitTail(g, tree, w.name, t) : div().flex_1())
          .when(Boolean(where), el => el
            .child(div().id(`space-machine-${w.id}`).flex_initial().max_w(96).truncate().text_size(11).text_color(t.dim)
              .tooltip(where.warn ? `${where.name} · ${where.state} · agents stop when you disconnect` : `${where.name} · ${where.state}`)
              .child(where.name))
            .when(where.warn, el => el.child(div().flex_none().text_size(11).text_color(t.blocked).child("⚠")))
            // The dot pulses while any terminal of the space is working (drawn natively: no timer).
            .child(div().id(busy ? `space-dot-${w.id}-working` : `space-dot-${w.id}`).size(6).rounded(3).flex_none().bg(where.connected ? t.ansi2 : t.dim)
              .when(busy, dot => dot.loop("opacity", { from: 0.25, to: 1, period: 1400 }))))
          // Closes the space the way its menu's Close does: `space.close` asks first. Its press
          // stops here, so it neither selects the row nor starts a drag.
          .when(closable, el => el.child(h_flex().id(`space-close-${w.id}`).size(18).flex_none().items_center().justify_center().rounded(5)
            .text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground)).cursor_pointer()
            .accessibility_label("Close space").tooltip("Close space")
            .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
            .on_click((_e, cx) => { cx.stop_propagation(); run("space.close", { id: w.id }); })
            .child(svg("mods/pane/close.svg").size(12)))),
      );
  }

  compact({ w }, t, fill, where) {
    const emoji = EMOJI.exec(w.name)?.[0];
    return railCell(h_flex()
      .id(`space-${w.id}`)
      .relative()
      .w(RAIL_CELL)
      .h(26)
      .rounded(6)
      .justify_center()
      .items_center()
      .cursor_pointer()
      .when(w.active, (el) => el.bg(t.selected))
      .when(!w.active, (el) => el.hover((s) => s.bg(t.hover)))
      .on_click(() => run("space.select", { id: w.id }))
      .on_mouse_down("right", () => this.menu(w))
      .tooltip(where ? `${w.name} · ${where.name}${where.connected ? "" : ` (${where.state})`}` : w.name)
      // The same mark as the open list (the color dot a size up), so a folded space is still recognised.
      .child(lettersOn() ? letterMark(w.name, fill, 18, 10.5)
        : emoji ? div().text_size(14).child(emoji)
        : div().size(12).rounded(4).bg(fill).opacity(w.active ? 1 : 0.75))
      .child(div().absolute().right(2).text_size(10).text_color(tone(t, w.status)).child(glyph(w.status))));
  }

  rows(t, collapsed, sp) {
    const ms = machines();
    const colors = { ...(shared("space.colors") ?? {}) };
    let changed = false;
    // Absent spaces can be on a machine whose layout has not loaded yet.
    this.complete = Boolean(sp.length && this.machinesLoaded && ms.length && ms.every(m => m.layout === "ready")
      && this.machines.every(m => m.state === "connected" && ms.some(slot => slot.name === m.name)));
    if (this.complete) {
      const ids = new Set(sp.map(p => p.id));
      for (const id of Object.keys(colors)) {
        if (ids.has(id)) continue;
        delete colors[id];
        changed = true;
      }
      // Gone spaces drop out of the saved order.
      const order = savedOrder();
      if (order.some(id => !ids.has(id))) setShared(ORDER_KEY, order.filter(id => ids.has(id)));
    }
    const counts = new Map(PALETTE.map(([token]) => [token, 0]));
    for (const color of Object.values(colors)) if (counts.has(color)) counts.set(color, counts.get(color) + 1);
    for (const p of sp) {
      if (colors[p.id] || p.name === "~") continue;
      let color = DEFAULT_COLOR;
      for (const [token, count] of counts) if (count < counts.get(color)) color = token;
      colors[p.id] = color;
      counts.set(color, counts.get(color) + 1);
      changed = true;
    }
    if (changed) setShared("space.colors", colors);
    return this.flat(t, collapsed, sp, ms, colors);
  }
}
