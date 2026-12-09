// Sac Herd's files pane: the shipped `files` tree for the shown tab's folder on its machine, plus
// a path bar (click it to type a path), upload, download (files, and folders as an archive),
// delete, and a file viewer/editor with Save / Cancel. Works on this computer, on a machine, and on
// a hub's own computer (`where`, see logic.js). Its menu and its questions open in the middle of
// the window: this same mod, opened as a dialog with props { menu } or { dialog }.
// It is shown in the right panel, or (Settings > Look > Files pane) under the agents in the left
// sidebar: props { side: true }, the same pane drawn for a narrow column.
// A file opens in a tab (`props: { file }`, default) or in a centered pop-up (`props: { viewer }`),
// chosen in Settings > Look > Open files in (`files_open`). One tab per file per space.
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, Editor, EditorState, Input, InputState } from "gpui-base";
import {
  spaces, panes, focused, exec, watchFolder, theme, settings, window, props, updates, home, checking,
  layoutOptions, shared, setShared,
  pickFiles, pickSave, openOverlay, closeOverlay, run, nextCommand, fileRun, fileText, fileSave, fileFetch, fileSend,
} from "herdr";
import {
  PIECE, DIRTY_KEY, join, base, parent, whereOf, direct, crumbs, deletable, listArgv, parseList, goArgv, parseGo,
  claimArgv, removeArgv, said, language, opened, crumbBudget, download, fileOpenMode, findOpenFileTab, paneSpace, anchoredLocation,
} from "./logic.js";

// The panels share data in one VM, but their host tasks belong to separate copies.
const scans = globalThis[Symbol.for("herdr.repoStatus.v2")] ??= new Map();

async function repoStatus(root, on, { after, visiting, urgent, allowInactive }, cx, current) {
  const repo = JSON.stringify([on, root]), now = Date.now();
  for (const [key, scan] of scans) {
    if (scan.pollAt <= now || (!scan.pollAt && scan.task.is_done())) scans.delete(key);
  }
  while (current()) {
    let scan = scans.get(repo);
    const pending = scan && !scan.pollAt && !scan.task.is_done();
    const reusable = scan?.status?.code === 0 && Date.now() < scan.pollAt
      && (scan.started >= after || (!urgent && Date.now() < scan.watchAt));
    if (!reusable && (!pending || (visiting && scan.started !== undefined && scan.started < after))) {
      if (!allowInactive && window()?.active === false) return null;
      const next = {};
      next.task = cx.spawn(async cx => {
        await cx.sleep(25); // Let both listeners for a watch batch join before starting Git.
        if (!allowInactive && window()?.active === false) return;
        next.started = Date.now();
        try {
          next.status = await exec("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all"], { cwd: root, on });
        } catch (error) {
          next.error = error;
        } finally {
          const finished = Date.now(), duration = finished - next.started;
          const delay = duration < 500 ? 0 : Math.min(60000, 5 * duration);
          next.watchAt = finished + delay;
          next.pollAt = finished + Math.max(10000, delay);
          if (next.status?.code !== 0 && scans.get(repo) === next) scans.delete(repo);
        }
      });
      scans.set(repo, next);
      scan = next;
    }
    // Resume through our own host task, so another copy's close cannot cancel our follow-up work.
    while (current() && !scan.pollAt && !scan.task.is_done()) await cx.sleep(50);
    if (!current()) return null;
    if (!scan.pollAt) continue; // The scanning copy closed or reloaded.
    return scan;
  }
  return null;
}

function rawLocation() {
  const space = spaces().find(s => s.active), f = focused(), allPanes = panes();
  const pane = f?.pane ? allPanes.find(p => p.pane === f.pane) : null;
  const on = f?.pane === null ? (f.terminal?.includes("/") ? f.terminal.split("/")[0] : null) : space?.machine ?? null;
  const modPane = Boolean(pane?.mod && !pane?.cwd);
  return { cwd: pane?.cwd || f?.cwd || space?.folder || null, on, space: space?.id ?? null, modPane, tabs: space?.tabs ?? [], allPanes };
}
const PER_FOLDER = 500, TOTAL = 5000;
const message = e => String(e?.message ?? e).replace(/^Error: /, "").replace(/^`herdr\.\w+`: /, "");
// Where the save panel opens: the folder of the last download, else ~/Downloads.
const SAVE_DIR = "save-dir";
const SPIN = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

export default class Files extends View {
  init(_props, cx) {
    const p = props();
    if (p?.dialog || p?.menu) {
      this.handle = cx.focus_handle();
      this.handle.focus();
      return;
    }
    this.job = null; this.ask = null; this.target = null;
    this.file = null; this.doc = null; this.code = null; this.dirty = false;
    this.paneId = null;
    if (p?.viewer) {
      // The pop-up: one file of one place, loaded once.
      this.handle = cx.focus_handle();
      this.handle.focus();
      this.context = { where: p.viewer.where ?? {} };
      this.show(p.viewer.path, cx);
      cx.timer.every(500, cx => { if (this.job?.until && Date.now() > this.job.until) { this.job = null; cx.notify(); } });
    } else if (p?.file) {
      // A file tab / split pane: derive its machine from the space it belongs to.
      this.handle = cx.focus_handle();
      this.handle.focus();
      this.paneId = p.pane ?? null;
      const { pane, space } = paneSpace(spaces(), panes(), this.paneId, p.file);
      if (!this.paneId && pane) this.paneId = pane.pane;
      const machine = space?.machine ?? null;
      this.context = { where: whereOf(machine, Boolean(updates()?.hub)), on: machine, space: space?.id ?? null };
      this.show(p.file, cx);
      cx.timer.every(500, cx => { if (this.job?.until && Date.now() > this.job.until) { this.job = null; cx.notify(); } });
    } else {
      this.saved = new Map();
      this.lastPlaces = new Map();
      this.entries = new Map(); this.folders = new Set(); this.pending = new Set(); this.marks = {};
      this.root = null;
      this.refresh(cx);
      cx.timer.every(500, cx => this.tick(cx));
    }
    if (!checking()) cx.spawn(async cx => {
      for (;;) {
        const command = await nextCommand();
        this.command(command, cx);
        cx.notify();
      }
    });
  }

  close() {
    this.setDirty(false);
    this.closeFile();
  }

  place() {
    return anchoredLocation(rawLocation(), this.lastPlaces);
  }

  myPaneId() {
    if (this.paneId) return this.paneId;
    const file = props()?.file;
    if (!file) return null;
    const id = paneSpace(spaces(), panes(), null, file).pane?.pane ?? null;
    if (id) this.paneId = id;
    return id;
  }

  setDirty(dirty) {
    this.dirty = Boolean(dirty);
    const file = props()?.file;
    if (!file || checking()) return;
    const id = this.myPaneId();
    if (!id) return;
    const raw = shared(DIRTY_KEY);
    const cur = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
    if (this.dirty) {
      if (cur[id] !== file) setShared(DIRTY_KEY, { ...cur, [id]: file });
    } else if (id in cur) {
      const next = { ...cur };
      delete next[id];
      setShared(DIRTY_KEY, next);
    }
  }

  tick(cx) {
    if (this.job?.until && Date.now() > this.job.until) { this.job = null; cx.notify(); }
    this.refreshIfDue(cx);
  }

  refreshIfDue(cx) {
    const active = window()?.active !== false, context = this.context;
    const refocused = active && this.windowActive === false;
    this.windowActive = active;
    if (!context) return;
    if (refocused && (context.dirtyAt || !context.watch)) context.catchUp = true;
    if (!active || this.loading) return;
    const now = Date.now();
    if (context.catchUp || (context.dirtyAt && now >= context.watchAt) || now >= context.pollAt) this.refresh(cx);
  }

  // Changes under the folder shown, on this Mac only: machines are polled.
  watch(root, context, cx) {
    if (!direct(context.where) || context.watch?.root === root) return;
    context.watch?.pending?.cancel();
    const watch = { root };
    context.watch = watch;
    cx.spawn(async cx => {
      try {
        while (this.context === context && context.watch === watch) {
          watch.pending = watchFolder(root);
          const paths = await watch.pending;
          if (paths.length && context.watch === watch && this.context === context) {
            context.dirtyAt = Date.now() + 1;
            this.refreshIfDue(cx);
          }
        }
      } catch {
        if (context.watch === watch) context.watch = null;
      }
    });
  }

  // A listing belongs to one folder of one context: `gen` moves on when the folder shown changes.
  live(context, gen) {
    return this.context === context && context.gen === gen;
  }

  async loadFolder(path, context, gen) {
    const r = await fileRun(listArgv(path ? join(this.root, path) : this.root), context.where);
    if (r.code !== 0) throw new Error(said(r, "Cannot list this folder"));
    const entries = parseList(r.stdout);
    if (!this.live(context, gen) || (path && !this.folders.has(path))) return;
    const used = [...this.entries.entries()].filter(([p]) => p !== path).reduce((n, [, e]) => n + e.length, 0);
    this.entries.set(path, entries.slice(0, Math.max(0, Math.min(PER_FOLDER, TOTAL - used))).sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name)));
    if (entries.length > PER_FOLDER || used + entries.length > TOTAL) this.limited = true;
  }

  // Shows another folder (same machine): the tree starts over there.
  setRoot(root, folders) {
    const context = this.context;
    context.watch?.pending?.cancel();
    context.watch = null;
    context.gen = (context.gen ?? 0) + 1;
    context.dirtyAt = 0; context.lastStatus = undefined; context.catchUp = false;
    this.root = root || null;
    this.entries = new Map(); this.folders = new Set(folders); this.pending = new Set(); this.marks = {};
    this.error = null; this.limited = false; this.loading = false;
  }

  navigate(path, cx) {
    this.pathError = null;
    this.setRoot(path);
    this.refresh(cx);
    cx.notify();
  }

  refresh(cx) {
    const place = this.place(), next = JSON.stringify(place);
    const visiting = next !== this.context?.key;
    if (visiting) {
      if (this.context) {
        this.saved.set(this.context.key, { root: this.root, folders: this.folders });
        this.context.watch?.pending?.cancel();
      }
      const saved = this.saved.get(next);
      this.context = { key: next, cwd: place.cwd || null, on: place.on, space: place.space, where: whereOf(place.on, Boolean(updates()?.hub)) };
      this.setRoot(saved?.root ?? place.cwd, saved?.folders);
      this.pathEditing = false; this.pathError = null;
      // No folder known (a machine's space with none): start at that machine's home.
      if (!this.root && !checking()) this.go("~", cx);
    }
    const context = this.context, root = this.root, gen = context.gen, where = context.where;
    const now = Date.now();
    if (!root) {
      context.catchUp = false;
      context.dirtyAt = 0;
      context.pollAt = now + 10000;
      return;
    }
    if (this.loading) return;
    if (context.catchUp && !context.dirtyAt) context.dirtyAt = now + 1;
    const request = {
      after: visiting ? now + 1 : context.dirtyAt || (context.lastStatus ?? -1) + 1,
      visiting,
      urgent: visiting || context.catchUp,
      allowInactive: visiting,
    };
    context.catchUp = false;
    context.pollAt = context.watchAt = now + 10000;
    this.loading = true;
    this.limited = false;
    cx.spawn(async cx => {
      try {
        this.watch(root, context, cx);
        const dirtyAtListing = context.dirtyAt;
        for (const path of ["", ...this.folders]) {
          if (!this.live(context, gen)) return;
          try { await this.loadFolder(path, context, gen); }
          catch (e) {
            if (!path) throw e;
            // An open folder that is gone (deleted, renamed) just closes.
            if (this.live(context, gen)) { this.folders.delete(path); this.entries.delete(path); }
          }
        }
        if (!this.live(context, gen)) return;
        this.error = null;
        const marks = {};
        let covered = dirtyAtListing;
        // Git marks: where `exec` reaches the folder (not a hub's own computer).
        const top = where.core ? null : await exec("git", ["rev-parse", "--show-toplevel"], { cwd: root, on: where.on ?? null }).catch(() => null);
        if (!this.live(context, gen)) return;
        if (top?.code === 0) {
          const repo = top.stdout.trim();
          const scan = await repoStatus(repo, where.on ?? null, request, cx, () => this.live(context, gen));
          if (!scan || !this.live(context, gen)) return;
          const { status, started, pollAt, watchAt } = scan;
          context.lastStatus = started;
          context.pollAt = pollAt;
          context.watchAt = watchAt;
          covered = Math.min(dirtyAtListing, started);
          if (request.urgent && request.after > started) context.catchUp = true;
          if (status?.code === 0) for (const entry of status.stdout.split("\0").filter(Boolean).slice(0, TOTAL)) {
            const xy = entry.slice(0, 2);
            marks[join(repo, entry.slice(3))] = xy === "??" || xy.includes("A") ? "A" : xy.includes("U") ? "U" : xy.includes("D") ? "D" : "M";
          }
        } else {
          context.watchAt = Date.now();
        }
        if (context.dirtyAt <= covered) context.dirtyAt = 0;
        this.marks = marks;
      } catch (e) { if (this.live(context, gen)) this.error = message(e); }
      finally {
        if (this.live(context, gen)) this.loading = false;
        cx.notify();
      }
    });
  }

  // Lists again now, whatever the window's state (after an upload, a delete, a save).
  reload(cx) {
    const context = this.context;
    if (!context) return;
    context.dirtyAt = Date.now() + 1;
    context.catchUp = true;
    this.refresh(cx);
  }

  toggle(path, cx) {
    if (this.folders.has(path)) {
      for (const folder of [...this.folders]) if (folder === path || folder.startsWith(path + "/")) {
        this.folders.delete(folder);
        this.entries.delete(folder);
      }
    } else {
      this.folders.add(path);
      if (!this.entries.has(path) && !this.pending.has(path)) {
        const context = this.context, gen = context.gen;
        this.pending.add(path);
        cx.spawn(async cx => {
          try { await this.loadFolder(path, context, gen); }
          catch (e) { if (this.live(context, gen)) { this.error = message(e); this.folders.delete(path); } }
          finally { if (this.live(context, gen)) this.pending.delete(path); cx.notify(); }
        });
      }
    }
    cx.notify();
  }

  // ---- the path bar ----

  editPath(cx) {
    if (!this.pathInput) {
      this.pathInput = InputState.new({ placeholder: "/a/folder, ~ or a name in this folder" });
      this.pathInput.on("submit", (_e, cx) => this.go(this.pathInput.value(), cx));
      // The field is drawn after the click that opened it: a blur from that click is not the person leaving.
      this.pathInput.on("blur", (_e, cx) => { if (!this.going && !this.pathError && Date.now() - this.pathEditAt > 400) { this.pathEditing = false; cx.notify(); } });
    }
    const value = this.root ?? "";
    this.pathInput.set_value(value);
    this.pathInput.set_selected_range({ start: 0, end: value.length });
    this.pathEditing = true; this.pathError = null; this.pathEditAt = Date.now();
    this.pathInput.focus();
    cx.timer.after(150, () => { if (this.pathEditing) this.pathInput.focus(); });
    cx.notify();
  }

  stopPathEdit(cx) {
    this.pathEditing = false; this.pathError = null;
    this.pathInput?.blur();
    cx.notify();
  }

  // Enter in the path bar: go there, or say why not and keep what was typed.
  go(typed, cx) {
    const context = this.context, from = this.root;
    if (this.going) return;
    this.going = true; this.pathError = null;
    cx.spawn(async cx => {
      try {
        const r = await fileRun(goArgv(typed, from), context.where);
        if (this.context !== context) return;
        const hit = r.code === 0 ? parseGo(r.stdout) : null;
        if (!hit) { this.pathError = said(r, "Cannot open that path"); return; }
        this.pathEditing = false;
        this.navigate(hit.folder, cx);
        if (hit.file) this.open(join(hit.folder, hit.file));
      } catch (e) {
        if (this.context === context) this.pathError = message(e);
      } finally {
        this.going = false;
        cx.notify();
      }
    });
  }

  // ---- a file: tab / split pane / pop-up (view, edit, save) ----

  // From the pane: opens a file in a tab (default), split, or centered pop-up. The list stays as it is.
  open(path, mode = null) {
    const how = mode ?? fileOpenMode(layoutOptions());
    if (how === "popup") {
      openOverlay({ mod: "sh-files", kind: "window", frame: "none", width: 1, height: 1, at: { x: 0, y: 0 },
        props: { viewer: { path, where: this.context?.where ?? {}, on: this.where() } } });
      return;
    }
    if (how === "split") {
      run("pane.split", { direction: "right", mod: "sh-files", props: { file: path } });
      return;
    }
    const allSpaces = spaces(), allPanes = panes();
    const spaceId = this.context?.space ?? allSpaces.find(s => s.active)?.id ?? null;
    const existing = findOpenFileTab(allSpaces, allPanes, spaceId, path);
    if (existing) {
      run("tab.select", { id: existing.tab });
      run("pane.focus", { pane: existing.pane });
    } else {
      run("tab.new", { name: base(path), ...(spaceId ? { space: spaceId } : {}), mod: "sh-files", props: { file: path } });
    }
  }

  closeFile() {
    this.code?.release();
    this.code = null; this.file = null; this.doc = null; this.setDirty(false);
    this.fileError = null; this.saveError = null;
  }

  show(path, cx) {
    this.closeFile();
    this.file = path;
    if (!path || !cx) return;
    const context = this.context;
    cx.spawn(async cx => {
      try {
        const answer = await fileText(path, context.where);
        if (this.file !== path || this.context !== context) return;
        const doc = { path, ...opened(answer) };
        const t = theme();
        const state = readonly => EditorState.new({ language: language(base(path)), readonly, value: doc.text,
          syntax: { keyword: t.ansi5, string: t.ansi2, comment: t.dim, function: t.ansi4, type: t.ansi3, number: t.ansi1, constant: t.ansi6 } });
        let code = doc.text === null ? null : state(!doc.editable);
        // An editor that would hand back other text than the file's (its line endings, say)
        // must not save it: such a file stays read-only.
        if (code && doc.editable && code.value() !== doc.text) {
          code.release();
          code = state(true);
          doc.editable = false;
          doc.note = "Read-only here: saving would change this file's line endings.";
        }
        if (code && doc.editable) code.on("change", (_e, cx) => {
          if (this.code !== code) return;
          const dirty = code.value() !== doc.text;
          if (dirty !== this.dirty || this.saveError) { this.setDirty(dirty); if (!dirty) this.saveError = null; cx.notify(); }
        });
        this.doc = doc; this.code = code;
      } catch (e) {
        if (this.file === path && this.context === context) this.fileError = message(e);
      } finally { cx.notify(); }
    });
  }

  save(cx) {
    const doc = this.doc, code = this.code, context = this.context;
    if (!code || !doc?.editable || this.saving || !this.dirty) return;
    const text = code.value();
    this.saving = true; this.saveError = null;
    cx.spawn(async cx => {
      try {
        await fileSave(doc.path, text, doc.text, context.where);
        doc.text = text;
        if (this.code === code) this.setDirty(code.value() !== text);
        this.job = { done: `Saved ${base(doc.path)}`, until: Date.now() + 4000 };
        // The pane lists again (a new size, a git mark).
        run("sh-files.reload");
      } catch (e) {
        if (this.code === code) this.saveError = message(e);
        else this.job = { error: `Not saved: ${message(e)}`, until: Date.now() + 12000 };
      } finally {
        this.saving = false;
        cx.notify();
      }
    });
  }

  // Cancel: the file's text as it was opened (or last saved).
  cancel(cx) {
    if (!this.code || !this.doc) return;
    this.code.set_value(this.doc.text);
    this.setDirty(false); this.saveError = null;
    cx.notify();
  }

  // Closing the pop-up (×, Esc, backdrop) or a dirty file tab (Cmd+W / Ctrl+W): asks first when edited.
  requestClose(cx) {
    if (this.ask) return;
    const p = props();
    if (p?.file) {
      const pane = this.myPaneId();
      if (!this.dirty) { run("pane.close", pane ? { pane } : {}); return; }
      this.ask = { kind: "discard-pane", pane };
      openOverlay({ mod: "sh-files", kind: "dialog", width: 400, props: { dialog: {
        title: "Discard your edits?",
        detail: `${base(this.file)} has edits that are not saved. Closing drops them.`,
        confirm: "Discard", cancel: "Keep editing", danger: true } } });
      cx.notify();
      return;
    }
    if (!this.dirty) { closeOverlay(p.overlay); return; }
    this.ask = { kind: "discard" };
    openOverlay({ mod: "sh-files", kind: "dialog", width: 400, props: { dialog: {
      title: "Discard your edits?",
      detail: `${base(this.file)} has edits that are not saved. Closing drops them.`,
      confirm: "Discard", cancel: "Keep editing", danger: true } } });
    cx.notify();
  }

  // ---- upload, download, delete ----

  busy() {
    return Boolean(this.job) && !this.job.error && !this.job.done;
  }

  where() {
    const w = this.context?.where ?? {};
    return w.on ? w.on : w.core ? "the hub" : null;
  }

  upload(cx) {
    if (this.busy() || !this.root) return;
    cx.spawn(async cx => {
      let picked = null;
      try { picked = await pickFiles({ prompt: "Upload", multiple: true }); }
      catch (e) { this.job = { error: message(e), until: Date.now() + 12000 }; cx.notify(); }
      if (picked?.length) this.send(picked, cx);
    });
  }

  // Files of this Mac into the folder shown. A taken name gets -2, -3...: nothing is overwritten.
  send(paths, cx) {
    if (this.busy() || !this.root || !paths?.length) return;
    const context = this.context, dir = this.root, where = context.where;
    this.job = { label: "Uploading" };
    cx.notify();
    cx.spawn(async cx => {
      let done = 0;
      try {
        for (const src of paths) {
          const name = base(src);
          const label = `Uploading ${name}${paths.length > 1 ? ` (${done + 1} of ${paths.length})` : ""}`;
          this.job = { label, pct: 0 };
          cx.notify();
          const claim = await fileRun(claimArgv(dir, name), where);
          if (claim.code !== 0 || !claim.stdout) throw new Error(said(claim, `Cannot create ${name}`));
          const dest = claim.stdout;
          try {
            if (direct(where)) {
              const r = await exec("cp", ["--", src, dest], { timeout: 600000 });
              if (r.code !== 0) throw new Error(said(r, "cp"));
            } else {
              const sized = await exec("sh", ["-c", 'wc -c < "$1"', "sh-files-size", src]);
              const size = Number(sized.stdout.trim()) || 0;
              for (let i = 0, sent = 0; ; i++) {
                const n = await fileSend(src, dest, i, where);
                sent += n;
                this.job = { label, pct: size ? Math.min(1, sent / size) : 1 };
                cx.notify();
                if (n < PIECE) break;
              }
            }
          } catch (e) {
            await fileRun(["rm", "-f", "--", dest], where).catch(() => null);
            throw e;
          }
          done++;
        }
        this.job = { done: `Uploaded ${done === 1 ? base(paths[0]) : `${done} files`} to ${dir}`, until: Date.now() + 6000 };
      } catch (e) {
        this.job = { error: `Not uploaded: ${message(e)}`, until: Date.now() + 12000 };
      } finally {
        if (this.context === context) this.reload(cx);
        cx.notify();
      }
    });
  }

  // A file, or a folder as an archive (made in a temporary folder on its machine, removed after),
  // to where the save panel says: it asks every time. Cancel there = nothing happens.
  download(path, folder, cx) {
    if (this.busy()) return;
    const where = this.context.where, asking = { label: `Where to save ${base(path)}?`, spin: true };
    this.job = asking;
    cx.notify();
    cx.spawn(async cx => {
      const io = {
        run: (argv, at) => fileRun(argv, at),
        local: ([program, ...args], timeout) => exec(program, args, timeout ? { timeout } : {}),
        fetch: (source, dest, index, at) => fileFetch(source, dest, index, at),
        pick: options => pickSave(options),
        progress: job => { this.job = job; cx.notify(); },
      };
      try {
        const saved = await download(io, { path, folder, where, directory: localStorage.getItem(SAVE_DIR) || join(home(), "Downloads") });
        if (!saved) { if (this.job === asking) this.job = null; return; }
        const dir = parent(saved.dest);
        if (!checking()) localStorage.setItem(SAVE_DIR, dir);
        this.job = { done: `Saved ${base(saved.dest)} in ${base(dir)}`, reveal: saved.dest, until: Date.now() + 15000 };
      } catch (e) {
        this.job = { error: `Not downloaded: ${message(e)}`, until: Date.now() + 12000 };
      } finally {
        cx.notify();
      }
    });
  }

  askDelete(target) {
    const on = this.where();
    if (!deletable(target.path)) {
      this.job = { error: `Not deleted: ${target.path} is a top-level folder`, until: Date.now() + 12000 };
      return;
    }
    this.ask = { kind: "delete", ...target };
    openOverlay({ mod: "sh-files", kind: "dialog", width: 420, props: { dialog: {
      title: target.dir ? "Delete this folder?" : "Delete this file?",
      detail: `${target.dir ? `The folder ${target.path} and everything in it` : target.path}${on ? ` on ${on}` : ""} will be deleted. This cannot be undone.`,
      confirm: "Delete", cancel: "Cancel", danger: true } } });
  }

  remove(target, cx) {
    if (this.busy()) return;
    const context = this.context, name = base(target.path);
    this.job = { label: `Deleting ${name}`, spin: true };
    cx.spawn(async cx => {
      try {
        const r = await fileRun(removeArgv(target.path), { ...context.where, timeout: 300000 });
        if (r.code !== 0) throw new Error(said(r, "rm"));
        this.job = { done: `Deleted ${name}`, until: Date.now() + 4000 };
      } catch (e) {
        this.job = { error: `Not deleted: ${message(e)}`, until: Date.now() + 12000 };
      } finally {
        if (this.context === context) this.reload(cx);
        cx.notify();
      }
    });
  }

  // The row's menu, in the middle of the window.
  menu(target) {
    this.target = target;
    const items = target.dir
      ? [{ label: "Open this folder", icon: "open", command: "menu-open" }, { label: "Download as zip", icon: "download", command: "menu-download" }]
      : [
          { label: "Open in tab", icon: "file", command: "menu-open-tab" },
          { label: "Split right", icon: "open", command: "menu-open-split" },
          { label: "Open in pop-up", icon: "pencil", command: "menu-open-popup" },
          { label: "Download", icon: "download", command: "menu-download" },
        ];
    items.push({ label: "Delete", icon: "trash", command: "menu-delete", danger: true });
    openOverlay({ mod: "sh-files", kind: "dialog", width: 250, props: { menu: { title: base(target.path), items } } });
  }

  // What the dialogs and keys answer (run("sh-files.<command>")).
  command(command, cx) {
    const target = this.target, ask = this.ask, p = props();
    const viewer = Boolean(p?.viewer), tab = Boolean(p?.file);
    if (command === "focus") {
      if ((viewer || tab) && this.handle) this.handle.focus();
      return;
    }
    if (command === "confirm") {
      this.ask = null;
      if (ask?.kind === "delete") this.remove(ask, cx);
      else if (ask?.kind === "discard") closeOverlay(p.overlay);
      else if (ask?.kind === "discard-pane") { this.setDirty(false); run("pane.close", ask.pane ? { pane: ask.pane } : {}); }
    } else if (command === "dismiss") {
      this.ask = null;
      if ((viewer || tab) && ask) this.handle?.focus();
    } else if (viewer || tab) return;
    else if (command === "reload") this.reload(cx);
    else if (!target) return;
    else if (command === "menu-open") target.dir ? this.navigate(target.path, cx) : this.open(target.path);
    else if (command === "menu-open-tab") this.open(target.path, "tab");
    else if (command === "menu-open-split") this.open(target.path, "split");
    else if (command === "menu-open-popup") this.open(target.path, "popup");
    else if (command === "menu-download") this.download(target.path, target.dir, cx);
    else if (command === "menu-delete") this.askDelete(target);
  }

  // ---- drawing ----

  rows(prefix, depth, out, t) {
    if (out.length >= TOTAL || depth > 40) return out;
    for (const entry of this.entries.get(prefix) ?? []) {
      if (out.length >= TOTAL) break;
      const path = prefix ? `${prefix}/${entry.name}` : entry.name, open = this.folders.has(path);
      const full = join(this.root, path), mark = this.marks[full], target = { path: full, dir: entry.dir };
      out.push(h_flex().id(`file-${path}`).h(28).flex_none().pl(8 + depth * 18).pr(4).gap(7).items_center().rounded(7).cursor_pointer().hover(s => s.bg(t.hover))
        .on_click((_e, cx) => entry.dir ? this.toggle(path, cx) : this.open(full))
        .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); this.menu(target); })
        .child(entry.dir ? svg(`mods/sh-files/chevron-${open ? "down" : "right"}.svg`).size(12).flex_none().text_color(t.dim) : div().w(12).flex_none())
        .child(svg(`mods/sh-files/${entry.dir ? "folder" : "file"}.svg`).size(14).flex_none().text_color(t.muted))
        .child(div().flex_1().min_w(0).truncate().child(entry.name))
        .when(Boolean(mark), el => el.child(div().text_size(11).text_color(mark === "A" ? t.ansi2 : mark === "D" || mark === "U" ? t.ansi1 : t.blocked).child(mark)))
        .child(h_flex().id(`file-more-${path}`).size(22).flex_none().items_center().justify_center().rounded(6).cursor_pointer()
          .hover(s => s.bg(t.selected)).tooltip("Download, delete…")
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_click((_e, cx) => { cx.stop_propagation(); this.menu(target); })
          .child(svg("mods/sh-files/more.svg").size(14).text_color(t.dim))));
      if (entry.dir && open) this.rows(path, depth + 1, out, t);
    }
    return out;
  }

  pathBar(t) {
    const up = this.root && this.root !== "/";
    const bar = h_flex().h(30).flex_none().px(8).gap(4).items_center().text_size(12);
    const upButton = icon(t, "files-up", "arrow-up", "Up one folder", (_e, cx) => this.navigate(parent(this.root), cx), { off: !up });
    if (this.pathEditing && this.pathInput) {
      return bar.child(upButton).child(h_flex().id("files-path-edit").flex_1().min_w(0)
        .on_key_down((e, cx) => { if (e.key === "escape") { this.stopPathEdit(cx); cx.stop_propagation(); } })
        .child(Input.new(this.pathInput).flex_1().min_w(0).h(24).px(7).rounded(6).border_1().border_color(this.pathError ? t.ansi1 : t.accent).bg(t.background).text_size(12).text_color(t.foreground)));
    }
    const parts = this.root ? crumbs(this.root, crumbBudget(this.width)) : [];
    return bar.child(upButton)
      .child(h_flex().id("files-path").flex_1().min_w(0).h(24).px(4).rounded(6).items_center().overflow_hidden().cursor_pointer()
        .hover(s => s.bg(t.hover)).tooltip("Click to type a path")
        .on_click((_e, cx) => this.editPath(cx))
        .children(parts.flatMap((part, i) => {
          const last = i === parts.length - 1;
          const crumb = div().id(`files-crumb-${i}`).flex_none().px(3).rounded(4).text_color(last ? t.foreground : t.muted)
            .when(last, el => el.font_medium())
            .when(Boolean(part.path) && !last, el => el.cursor_pointer().hover(s => s.bg(t.selected).text_color(t.foreground))
              .on_click((_e, cx) => { cx.stop_propagation(); this.navigate(part.path, cx); }))
            .child(part.label);
          return i > 0 && parts[i - 1].label !== "/" ? [div().flex_none().text_color(t.dim).child("/"), crumb] : [crumb];
        }))
        .when(!this.root, el => el.child(div().px(3).text_color(t.dim).child(this.going ? "Finding the home folder…" : "No folder: click to type a path")))
        .child(div().flex_1()));
  }

  status(t) {
    const job = this.job;
    const color = job.error ? t.ansi1 : job.done ? t.ansi2 : t.muted;
    const text = job.error ?? job.done ?? `${job.label}${job.pct !== undefined ? ` · ${Math.round(job.pct * 100)}%` : ""}`;
    return h_flex().id("files-status").min_h(28).flex_none().px(10).py(5).gap(8).items_center().border_t(1).border_color(t.border).text_size(11.5).text_color(color)
      .when(Boolean(job.spin), el => el.child(div().w(12).flex_none().frames(SPIN, 90).child(SPIN[0])))
      .child(div().flex_1().min_w(0).overflow_hidden().child(text))
      .when(Boolean(job.reveal), el => el.child(textButton(t, "files-reveal", "Show", false, () => {
        if (window()?.platform === "macos") exec("open", ["-R", job.reveal]).catch(() => null);
        else exec("xdg-open", [parent(job.reveal)]).catch(() => null);
      })))
      .when(Boolean(job.error || job.done), el => el.child(div().id("files-status-x").px(4).cursor_pointer().text_color(t.dim).hover(s => s.text_color(t.foreground))
        .on_click((_e, cx) => { this.job = null; cx.notify(); }).child("✕")));
  }

  // The pop-up: a dimmed backdrop over the whole window and the file on a card in its middle.
  viewer(t, p) {
    const v = p.viewer, name = base(v.path);
    const editable = Boolean(this.code && this.doc?.editable);
    const note = this.saveError ?? this.doc?.note;
    const font = this.code ? settings() : null;
    const stop = (_e, cx) => cx.stop_propagation();
    return h_flex().id("sh-files-viewer").track_focus(this.handle).size_full().items_center().justify_center().bg("#00000066")
      // A press on the backdrop is not a drag of this overlay; a click on it closes (asking first).
      .on_mouse_down("left", stop)
      .on_click((_e, cx) => this.requestClose(cx))
      .on_key_down((e, cx) => {
        if (e.key === "escape") this.requestClose(cx);
        else if (e.key === "s" && (e.modifiers?.platform || e.modifiers?.control)) { if (editable) this.save(cx); }
        else return;
        cx.stop_propagation();
      })
      .child(v_flex().id("sh-files-viewer-card").w_4_5().h_4_5().min_w(420).max_w(1500).min_h(260).overflow_hidden()
        .rounded(10).bg(t.background).border_1().border_color(t.border).shadow_lg().text_color(t.foreground).text_size(13)
        .on_mouse_down("left", stop).on_click(stop)
        .child(h_flex().id("sh-files-viewer-title").h(46).flex_none().pl(16).pr(10).gap(8).items_center()
          .child(div().flex_none().max_w("50%").truncate().text_size(14).font_semibold().child(`${name}${this.dirty ? " •" : ""}`))
          .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.dim).child(`${v.on ? `${v.on}: ` : ""}${v.path}`))
          .when(editable && this.dirty, el => el
            .child(textButton(t, "files-cancel", "Cancel", false, (_e, cx) => this.cancel(cx), this.saving))
            .child(textButton(t, "files-save", this.saving ? "Saving…" : "Save", true, (_e, cx) => this.save(cx), this.saving)))
          .child(icon(t, "files-download", "download", "Download…", (_e, cx) => this.download(v.path, false, cx), { off: this.busy() }))
          .child(h_flex().id("files-close").size(24).flex_none().items_center().justify_center().rounded(6).tooltip("Close (Esc)")
            .cursor_pointer().hover(s => s.bg(t.hover)).on_click((_e, cx) => { cx.stop_propagation(); this.requestClose(cx); })
            .child(svg("mods/pane/close.svg").size(13).text_color(t.muted))))
        .when(Boolean(note), el => el.child(div().id("files-note").flex_none().px(16).pb(8).text_size(11.5).text_color(this.saveError ? t.ansi1 : t.dim).child(note)))
        .child(div().h(1).flex_none().bg(t.border))
        .child(this.code
          ? v_flex().id("files-editor").flex_1().min_h(0)
            .child(Editor.new(this.code).font_family(font.font_family).text_size(font.font_size).flex_1().min_h(0))
          : div().flex_1().min_h(0).p(16).text_color(this.fileError ? t.ansi1 : t.dim).child(this.fileError || (this.doc ? "" : "Loading file…")))
        .when(Boolean(this.job), el => el.child(this.status(t))));
  }

  // A file open in its own tab or split pane (full bleed; sheet-pane draws the header).
  tabViewer(t, p, cx) {
    const path = p.file, on = this.where();
    const editable = Boolean(this.code && this.doc?.editable);
    const note = this.saveError ?? this.doc?.note;
    const font = this.code ? settings() : null;
    return v_flex().id("sh-files-tab").track_focus(this.handle).size_full().min_h(0).overflow_hidden()
      .bg(t.background).text_color(t.foreground).text_size(13)
      .on_key_down((e, cx) => {
        const mod = e.modifiers?.platform || e.modifiers?.control;
        if (mod && e.key === "s") { if (editable) this.save(cx); }
        else if (mod && e.key === "w" && this.dirty) this.requestClose(cx);
        else return;
        cx.stop_propagation();
      })
      .child(h_flex().id("sh-files-tab-bar").h(34).flex_none().pl(14).pr(10).gap(8).items_center().border_b(1).border_color(t.border)
        .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.dim).child(`${on ? `${on}: ` : ""}${path}`))
        .when(editable && this.dirty, el => el
          .child(textButton(t, "files-cancel", "Cancel", false, (_e, cx) => this.cancel(cx), this.saving))
          .child(textButton(t, "files-save", this.saving ? "Saving…" : "Save", true, (_e, cx) => this.save(cx), this.saving)))
        .child(icon(t, "files-reload", "refresh", this.dirty ? "Save or cancel edits first" : "Reload from disk", (_e, cx) => this.show(path, cx), { off: this.dirty || this.saving }))
        .child(icon(t, "files-download", "download", "Download…", (_e, cx) => this.download(path, false, cx), { off: this.busy() })))
      .when(Boolean(note), el => el.child(div().id("files-note").flex_none().px(14).py(6).text_size(11.5).text_color(this.saveError ? t.ansi1 : t.dim).child(note)))
      .child(this.code
        ? v_flex().id("files-editor").flex_1().min_h(0)
          .child(Editor.new(this.code).font_family(font.font_family).text_size(font.font_size).flex_1().min_h(0))
        : div().flex_1().min_h(0).p(16).text_color(this.fileError ? t.ansi1 : t.dim).child(this.fileError || (this.doc ? "" : "Loading file…")))
      .when(Boolean(this.job), el => el.child(this.status(t)));
  }

  dialog(t, p) {
    const close = () => closeOverlay(props().overlay);
    const answer = command => { close(); run(`sh-files.${command}`); };
    if (p.menu) {
      return v_flex().id("sh-files-menu").track_focus(this.handle)
        .on_key_down((e, cx) => { if (e.key === "escape") { close(); cx.stop_propagation(); } })
        .w_full().p(6).bg(t.popover).text_size(13).text_color(t.foreground)
        .child(div().h(26).px(8).flex_none().truncate().text_size(11.5).font_medium().text_color(t.dim).child(p.menu.title ?? ""))
        .children(p.menu.items.map((item, i) => h_flex().id(`sh-files-menu-${i}`).h(31).px(8).gap(9).rounded(7).items_center().flex_none()
          .cursor_pointer().hover(s => s.bg(t.hover)).text_color(item.danger ? t.ansi1 : t.foreground)
          .on_click(() => answer(item.command))
          .child(svg(`mods/sh-files/${item.icon}.svg`).size(14).flex_none().text_color(item.danger ? t.ansi1 : t.muted))
          .child(div().flex_1().truncate().child(item.label))));
    }
    const d = p.dialog;
    const confirm = () => {
      if (d.onConfirm) { close(); run(d.onConfirm.command, d.onConfirm.args ?? {}); }
      else answer("confirm");
    };
    const dismiss = () => {
      if (d.onConfirm) close();
      else answer("dismiss");
    };
    return v_flex().id("sh-files-dialog").track_focus(this.handle)
      .on_key_down((e, cx) => {
        if (e.key === "enter") confirm();
        else if (e.key === "escape") dismiss();
        else return;
        cx.stop_propagation();
      })
      .w_full().p(18).gap(12).bg(t.popover).text_size(13)
      .child(h_flex().items_center().child(div().flex_1().text_size(15).font_semibold().text_color(t.foreground).child(d.title))
        .child(div().text_size(11).text_color(t.dim).child("Esc")))
      .child(div().text_color(t.muted).child(d.detail ?? ""))
      .child(h_flex().pt(4).justify_end().gap(8)
        .child(textButton(t, "sh-files-no", d.cancel ?? "Cancel", false, dismiss))
        .child(textButton(t, "sh-files-yes", d.confirm ?? "Confirm", d.danger ? "danger" : true, confirm)));
  }

  render(cx) {
    const t = theme(), p = props();
    if (p?.dialog || p?.menu) return this.dialog(t, p);
    if (p?.viewer) return this.viewer(t, p);
    if (p?.file) return this.tabViewer(t, p, cx);
    const pinned = JSON.stringify(this.place()) !== this.context?.key;
    if (pinned) this.refresh(cx);
    else this.refreshIfDue(cx);
    const bare = p?.bare === true, side = p?.side === true;
    const on = this.where();
    return v_flex().id("files").size_full().min_h(0).overflow_hidden().text_color(t.foreground).text_size(13)
      .when(!bare, el => el.rounded(10).bg(t.background).border_1().border_color(t.border))
      .on_size_change(({ width }, cx) => {
        const w = Math.round(width / (settings().zoom || 1));
        if (w !== this.width) { this.width = w; cx.notify(); }
      })
      .on_drop((e, cx) => { if (e.paths?.length) this.send(e.paths, cx); })
      .child(v_flex().flex_1().min_h(0)
        .child(h_flex().h(side ? 30 : bare ? 32 : 42).flex_none().pl(side ? 16 : 14).pr(8).gap(4).items_center()
          .when(bare, el => el.text_size(side ? 11.5 : 12.5))
          .when(side, el => el.mt(6))
          .child((bare ? div().font_medium() : div().font_semibold()).flex_none().when(side, el => el.text_color(t.dim)).child("Files"))
          .child(div().flex_1().min_w(0).truncate().pl(4).text_size(11.5).text_color(t.dim).child(on ?? ""))
          .when(Boolean(this.context?.cwd) && this.root !== this.context.cwd, el => el.child(icon(t, "files-locate", "locate", "Back to the tab's folder", (_e, cx) => this.navigate(this.context.cwd, cx))))
          .child(icon(t, "files-upload", "upload", this.root ? `Upload files to ${this.root}` : "Upload files", (_e, cx) => this.upload(cx), { off: !this.root || this.busy() }))
          .child(icon(t, "files-refresh", "refresh", "Refresh", (_e, cx) => this.reload(cx))))
        .child(this.pathBar(t))
        .when(Boolean(this.pathError), el => el.child(div().id("files-path-error").flex_none().px(12).pb(6).text_size(11.5).text_color(t.ansi1).child(this.pathError)))
        .child(div().h(1).flex_none().bg(t.border))
        .child(v_flex().id("files-tree").flex_1().min_h(0).overflow_y_scrollbar().p(6).when(side, el => el.px(8)).children(this.root ? this.rows("", 0, [], t) : [])
          .when(Boolean(this.error) || !this.entries.get("")?.length, el => el.child(div().p(8).text_size(12).text_color(this.error ? t.ansi1 : t.dim).child(this.error || (this.loading || this.going ? "Loading files…" : this.root ? "Empty folder" : "No folder"))))
          .when(this.limited, el => el.child(div().p(8).text_size(11).text_color(t.dim).child("File list limited to 500 entries per folder and 5,000 total")))))
      .when(Boolean(this.job), el => el.child(this.status(t)));
  }
}

function icon(t, id, name, tip, action, { off = false } = {}) {
  return h_flex().id(id).size(24).flex_none().items_center().justify_center().rounded(6).tooltip(tip)
    .when(!off, el => el.cursor_pointer().hover(s => s.bg(t.hover)).on_click(action))
    .when(off, el => el.opacity(0.35))
    .child(svg(`mods/sh-files/${name}.svg`).size(14).text_color(t.muted));
}

// primary: true = the solid button, "danger" = red, false = quiet.
function textButton(t, id, label, primary, action, off = false) {
  const bg = primary === "danger" ? t.ansi1 : primary ? t.solid : t.raised;
  const fg = primary === "danger" ? t.background : primary ? t.solid_foreground : t.foreground;
  return h_flex().id(id).h(24).px(10).flex_none().items_center().rounded(7).border_1().border_color(primary ? bg : t.input).bg(bg).text_color(fg)
    .text_size(12).font_medium()
    .when(!off, el => el.cursor_pointer().hover(s => s.opacity(0.88)).on_click(action))
    .when(off, el => el.opacity(0.4))
    .child(label);
}
