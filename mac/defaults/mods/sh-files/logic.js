// The files pane's rules, apart from its drawing: paths, the scripts it runs on a machine, and
// what their answers mean. No host calls here (scripts/sh-files.test.ts runs it under bun).

/** Bytes per transfer piece: the same as PIECE in src/sh_files.rs. */
export const PIECE = 4 * 1024 * 1024;
/** Text up to this many bytes opens editable; up to 1 MiB it is shown read-only; past that not at all. */
export const EDIT_MAX = 400000;

export const join = (dir, name) => (dir.endsWith("/") ? dir + name : `${dir}/${name}`);
export const base = path => path.replace(/\/+$/, "").split("/").pop() || "/";
export const parent = path => {
  const trimmed = path.replace(/\/+$/, "");
  const at = trimmed.lastIndexOf("/");
  return at <= 0 ? "/" : trimmed.slice(0, at);
};

/** Where a call runs: a machine, the core's own computer (a hub's "This computer"), or this Mac. */
export const whereOf = (machine, hub) => (machine ? { on: machine } : hub ? { core: true } : {});
export const direct = where => !where.on && !where.core;

/**
 * The path as clickable parts, root first. When it is longer than `budget` characters the
 * leading parts fold into one "…" part (path: null) so the folder's own name stays visible.
 */
export function crumbs(path, budget = 44) {
  const names = path.split("/").filter(Boolean);
  const parts = [{ label: "/", path: "/" }];
  let at = "";
  for (const name of names) {
    at += `/${name}`;
    parts.push({ label: name, path: at });
  }
  const width = list => list.reduce((n, p) => n + p.label.length + 2, 0);
  if (width(parts) <= budget) return parts;
  const kept = [];
  for (let i = parts.length - 1; i > 0; i--) {
    if (kept.length && width(kept) + parts[i].label.length + 2 > budget - 3) break;
    kept.unshift(parts[i]);
  }
  return [{ label: "…", path: null }, ...kept];
}

export function sizeText(n) {
  if (!Number.isFinite(n)) return "";
  if (n < 1024) return `${n} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let i = -1;
  do { n /= 1024; i++; } while (n >= 1024 && i < units.length - 1);
  return `${n.toFixed(n < 10 ? 1 : 0)} ${units[i]}`;
}

/** Deleting `/` or a top-level folder (`/etc`, `/root`) is refused, as herdr-web does. */
export const deletable = path => path.startsWith("/") && path.split("/").filter(Boolean).length >= 2;

const sh = (name, script, ...args) => ["sh", "-c", script, name, ...args];

/** One folder: `kind NUL name NUL` pairs (d or f), at most 501, without `.git`. */
export const listArgv = path => sh("sh-files-list",
  'cd -- "$1" || exit 1; n=0; for p in * .[!.]* ..?*; do [ -e "$p" ] || [ -L "$p" ] || continue; [ "$p" = .git ] && continue; if [ -d "$p" ]; then k=d; else k=f; fi; printf "%s\\0%s\\0" "$k" "$p"; n=$((n+1)); [ "$n" -gt 500 ] && break; done; exit 0',
  path);

export function parseList(stdout) {
  const fields = stdout.split("\0"), out = [];
  for (let i = 0; i + 1 < fields.length; i += 2) out.push({ name: fields[i + 1], dir: fields[i] === "d" });
  return out;
}

/**
 * What was typed in the path bar: `~`, an absolute path, or one relative to the folder shown.
 * Answers `d NUL folder` or `f NUL folder NUL name` (a file: its folder, and the file to open).
 */
export const goArgv = (typed, from) => sh("sh-files-go",
  'p=$1; case "$p" in "~") p=$HOME;; "~/"*) p=$HOME/${p#"~/"};; /*) ;; *) p=$2/$p;; esac; ' +
  'if [ -d "$p" ]; then cd -- "$p" && printf "d\\0%s" "$PWD"; ' +
  'elif [ -e "$p" ]; then cd -- "$(dirname -- "$p")" && printf "f\\0%s\\0%s" "$PWD" "$(basename -- "$p")"; ' +
  'else echo "No such file or folder: $p" >&2; exit 1; fi',
  typed.trim() || "~", from || "/");

export function parseGo(stdout) {
  const [kind, folder, name] = stdout.split("\0");
  if (kind === "d" && folder) return { folder, file: null };
  if (kind === "f" && folder && name) return { folder, file: name };
  return null;
}

/**
 * Claims a free name in a folder: `name`, else `name-2.ext`, `name-3.ext`... and prints the path.
 * Nothing that exists is ever overwritten (uploads, and a download's hidden part file).
 */
export const claimArgv = (dir, name) => sh("sh-files-claim",
  '[ -d "$1" ] || { echo "No folder $1" >&2; exit 1; }; ' +
  'case "$2" in ?*.*) stem="${2%.*}"; ext=".${2##*.}";; *) stem="$2"; ext="";; esac; ' +
  'f="$1/$2"; i=2; while [ -e "$f" ] || [ -L "$f" ]; do f="$1/$stem-$i$ext"; i=$((i+1)); done; ' +
  ': > "$f" && printf %s "$f"',
  dir.replace(/(.)\/+$/, "$1"), name);

/** A file's size in bytes; a folder is refused. */
export const sizeArgv = path => sh("sh-files-size", 'if [ -d "$1" ]; then echo "That is a folder" >&2; exit 1; fi; wc -c < "$1"', path);

/** Deletes a file, a link, or a folder with everything in it. */
export const removeArgv = path => sh("sh-files-rm", 'if [ -d "$1" ] && [ ! -L "$1" ]; then rm -rf -- "$1"; else rm -- "$1"; fi', path);

/**
 * Archives a folder into a private temporary folder on its machine and prints the archive's
 * path: a .zip (`zip`, else python3's zipfile), or a .tar.gz when the machine has neither.
 */
export const archiveArgv = path => sh("sh-files-zip",
  '[ -d "$1" ] || { echo "Not a folder: $1" >&2; exit 1; }; ' +
  'd=$(mktemp -d "${TMPDIR:-/tmp}/sacherd-zip.XXXXXX") || exit 1; n=$(basename -- "$1"); [ "$n" = / ] && n=root; cd -- "$(dirname -- "$1")" || exit 1; ' +
  'if command -v zip >/dev/null 2>&1; then o="$d/$n.zip"; zip -qry "$o" "$n" >&2 || { rm -rf "$d"; exit 1; }; ' +
  'elif command -v python3 >/dev/null 2>&1; then o="$d/$n.zip"; python3 -m zipfile -c "$o" "$n" >&2 || { rm -rf "$d"; exit 1; }; ' +
  'else o="$d/$n.tar.gz"; tar -czf "$o" "$n" >&2 || { rm -rf "$d"; exit 1; }; fi; printf %s "$o"',
  path.replace(/(.)\/+$/, "$1"));

/** Removes an archive made by archiveArgv, and its temporary folder. Anything else is left alone. */
export const dropArchiveArgv = archive => sh("sh-files-unzip",
  'case "$1" in */sacherd-zip.*/*) rm -f -- "$1"; rmdir -- "$(dirname -- "$1")";; esac; exit 0', archive);

/** The message of a failed call: what it wrote to stderr, else its exit code. */
export const said = (r, what) => (r.stderr || "").trim() || `${what}: exit ${r.code}`;

/** Which archive that machine makes: prints `zip` or `tar.gz`, the same choice as archiveArgv. */
export const archiveKindArgv = () => sh("sh-files-kind",
  'if command -v zip >/dev/null 2>&1 || command -v python3 >/dev/null 2>&1; then printf zip; else printf tar.gz; fi');

/** The name archiveArgv gives a folder's archive: what the save panel suggests. */
export const archiveName = (path, kind) => `${base(path) === "/" ? "root" : base(path)}.${kind === "tar.gz" ? "tar.gz" : "zip"}`;

/** Puts a finished download in its place: one rename, so a file there is replaced whole or not at all. */
export const placeArgv = (part, dest) => sh("sh-files-place", 'mv -f -- "$1" "$2"', part, dest);

/** How many characters of path the bar shows in a pane this wide (the sidebar is narrow). */
export const crumbBudget = width => (width > 0 ? Math.max(12, Math.floor((width - 56) / 7.2)) : 40);

/**
 * A download: asks where to save it (the system's save panel, every time), then brings the file,
 * or the folder as an archive, to the path chosen. Resolves with `{ dest }`, or null when the
 * person cancelled: then nothing was made, archived or written. A file already at the chosen path
 * was confirmed for replacing in the panel; it is replaced only once the whole download is on
 * this Mac (a hidden `.name.download` beside it until then, removed if anything fails).
 *
 * `io`: `run(argv, where)` there, `local(argv, timeout?)` on this Mac, `fetch(path, dest, index,
 * where)` one piece, `pick({ name, directory })` the save panel, `progress(job)` what to show.
 */
export async function download(io, { path, folder, where, directory }) {
  let kind = "zip";
  if (folder) {
    const k = await io.run(archiveKindArgv(), where);
    if (k.code === 0 && k.stdout.trim()) kind = k.stdout.trim();
  }
  const dest = await io.pick({ name: folder ? archiveName(path, kind) : base(path), directory });
  if (!dest) return null;
  const name = base(dest), dir = parent(dest);
  let made = null, part = null;
  try {
    let source = path;
    if (folder) {
      io.progress({ label: `Archiving ${base(path)}`, spin: true });
      const z = await io.run(archiveArgv(path), { ...where, timeout: 600000 });
      if (z.code !== 0 || !z.stdout) throw new Error(said(z, "Cannot archive the folder"));
      source = made = z.stdout;
    }
    const label = `Downloading ${name}`;
    io.progress({ label, pct: 0 });
    const sized = await io.run(sizeArgv(source), where);
    if (sized.code !== 0) throw new Error(said(sized, "Cannot read the file"));
    const size = Number(sized.stdout.trim()) || 0;
    const claim = await io.local(claimArgv(dir, `.${name}.download`));
    if (claim.code !== 0 || !claim.stdout) throw new Error(said(claim, `Cannot write to ${dir}`));
    part = claim.stdout;
    if (direct(where)) {
      const r = await io.local(["cp", "--", source, part], 600000);
      if (r.code !== 0) throw new Error(said(r, "cp"));
    } else {
      let got = 0;
      for (let i = 0; ; i++) {
        const n = await io.fetch(source, part, i, where);
        got += n;
        io.progress({ label, pct: size ? Math.min(1, got / size) : 1 });
        if (n < PIECE || got >= size) break;
      }
      if (got !== size) throw new Error(`got ${got} of ${size} bytes`);
    }
    const placed = await io.local(placeArgv(part, dest));
    if (placed.code !== 0) throw new Error(said(placed, `Cannot write ${dest}`));
    part = null;
    return { dest };
  } catch (e) {
    if (part) await io.local(["rm", "-f", "--", part]).catch(() => null);
    throw e;
  } finally {
    if (made) await io.run(dropArchiveArgv(made), where).catch(() => null);
  }
}

const LANG = { ts: "js", tsx: "js", mts: "js", cts: "js", jsx: "js", mjs: "js", toml: "yaml", jsonc: "json", svelte: "html", vue: "html" };
export function language(name) {
  const ext = name.includes(".") ? name.split(".").pop().toLowerCase() : "txt";
  return LANG[ext] ?? ext;
}

/** What the viewer does with a file, from `fileText()`'s answer. */
export function opened(answer) {
  switch (answer?.state) {
    case "text":
      return answer.size > EDIT_MAX
        ? { text: answer.text.slice(0, EDIT_MAX) + "\n… (file truncated)", editable: false, note: `Large file (${sizeText(answer.size)}): shown read-only, cut at ${sizeText(EDIT_MAX)}. Download it to edit.` }
        : { text: answer.text, editable: true, note: null };
    case "binary": return { text: null, editable: false, note: `Binary file (${sizeText(answer.size)}): no text view. Download it instead.` };
    case "large": return { text: null, editable: false, note: `Too large to open here (${sizeText(answer.size)}). Download it instead.` };
    case "folder": return { text: null, editable: false, note: "That is a folder." };
    default: return { text: null, editable: false, note: "This file is no longer there." };
  }
}

/** Shared map of dirty sh-files tab panes (`paneId -> filePath`), read by sh-tabs and sheet-pane. */
export const DIRTY_KEY = "sh-files.dirty";

/** Where clicking a file opens it: `"tab"` (default) or `"popup"`. */
export const fileOpenMode = opts => (opts?.files_open === "popup" ? "popup" : "tab");

/** Finds an existing sh-files pane in `spaceId` already showing `path`, or null. */
export function findOpenFileTab(allSpaces, allPanes, spaceId, path) {
  if (!path) return null;
  const space = (allSpaces ?? []).find(s => s.id === spaceId);
  if (!space) return null;
  const tabIds = new Set((space.tabs ?? []).map(t => t.id));
  const hit = (allPanes ?? []).find(p => tabIds.has(p.tab) && p.mod === "sh-files" && p.props?.file === path);
  return hit ? { tab: hit.tab, pane: hit.pane } : null;
}

/** Finds the space and pane entry for a sh-files tab/pane copy. */
export function paneSpace(allSpaces, allPanes, paneId, filePath) {
  const pane = (paneId && (allPanes ?? []).find(p => p.pane === paneId))
    || (filePath && (allPanes ?? []).find(p => p.mod === "sh-files" && p.props?.file === filePath))
    || null;
  const space = (pane && (allSpaces ?? []).find(s => (s.tabs ?? []).some(t => t.id === pane.tab)))
    || (allSpaces ?? []).find(s => s.active)
    || null;
  return { pane, space };
}

/**
 * Keeps the Files sidebar anchored on the space's last terminal folder when focus moves onto a
 * mod pane (such as an open file tab), avoiding jumping back to `space.folder`.
 */
export function anchoredLocation({ cwd, on, space, modPane, tabs = [], allPanes = [] }, lastBySpace) {
  if (!modPane && cwd) {
    if (space && lastBySpace) lastBySpace.set(space, cwd);
    return { cwd, on, space };
  }
  if (modPane && space) {
    const remembered = lastBySpace?.get(space);
    if (remembered) return { cwd: remembered, on, space };
    const tabIds = new Set(tabs.map(t => t.id));
    const terminalCwd = allPanes.find(p => tabIds.has(p.tab) && p.cwd)?.cwd;
    if (terminalCwd) return { cwd: terminalCwd, on, space };
  }
  return { cwd, on, space };
}

/**
 * Strips `:line`, `:line:col`, `:line-end`, `#L5`, `#L5-L12` and `(line,col)` suffixes from a
 * clicked terminal file link, and decodes `file://` URIs into a POSIX path.
 */
export function stripLinkCoords(raw) {
  let s = String(raw ?? "").trim();
  if (!s) return "";
  if (s.startsWith("file://")) {
    try {
      const u = new URL(s);
      if (u.hostname && u.hostname !== "localhost") return "";
      s = decodeURIComponent(u.pathname);
    } catch { return ""; }
  }
  s = s.replace(/#L\d+(?:C\d+)?(?:-L?\d+(?:C\d+)?)?$/i, "");
  s = s.replace(/\(\d+(?:,\d+)?\)$/, "");
  s = s.replace(/:\d+(?:-\d+|:\d+)?$/, "");
  return s;
}
