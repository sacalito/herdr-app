import { expect, test } from "bun:test";
import { mkdtemp, mkdir, writeFile, readFile, rm, symlink, readdir, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join as joinPath } from "node:path";
import {
  join, base, parent, whereOf, direct, crumbs, sizeText, deletable, listArgv, parseList, goArgv, parseGo,
  claimArgv, sizeArgv, removeArgv, archiveArgv, dropArchiveArgv, said, language, opened, EDIT_MAX,
  archiveKindArgv, archiveName, placeArgv, crumbBudget, download,
  DIRTY_KEY, fileOpenMode, findOpenFileTab, paneSpace, anchoredLocation, stripLinkCoords,
} from "../defaults/mods/sh-files/logic.js";

const sh = async (argv: string[], env: Record<string, string> = {}) => {
  const p = Bun.spawn(argv, { stdout: "pipe", stderr: "pipe", env: { ...process.env, ...env } });
  const [code, stdout, stderr] = await Promise.all([p.exited, new Response(p.stdout).text(), new Response(p.stderr).text()]);
  return { code, stdout, stderr };
};
const scratch = () => mkdtemp(joinPath(tmpdir(), "sh-files-test-"));

test("paths: join, base, parent", () => {
  expect(join("/", "etc")).toBe("/etc");
  expect(join("/srv/app", "a b.txt")).toBe("/srv/app/a b.txt");
  expect(base("/srv/app/")).toBe("app");
  expect(base("/")).toBe("/");
  expect(parent("/srv/app")).toBe("/srv");
  expect(parent("/srv/")).toBe("/");
  expect(parent("/")).toBe("/");
});

test("a machine wins, a hub's own computer goes through the core, else this Mac", () => {
  expect(whereOf("vps", true)).toEqual({ on: "vps" });
  expect(whereOf(null, true)).toEqual({ core: true });
  expect(whereOf(null, false)).toEqual({});
  expect(direct(whereOf(null, false))).toBe(true);
  expect(direct(whereOf(null, true))).toBe(false);
  expect(direct(whereOf("vps", false))).toBe(false);
});

test("the path bar: every part is a place to go, long paths keep their end", () => {
  expect(crumbs("/")).toEqual([{ label: "/", path: "/" }]);
  expect(crumbs("/srv/app")).toEqual([{ label: "/", path: "/" }, { label: "srv", path: "/srv" }, { label: "app", path: "/srv/app" }]);
  const long = crumbs("/home/someone/projects/a-rather-long-name/packages/client/src", 30);
  expect(long[0]).toEqual({ label: "…", path: null });
  expect(long.at(-1)).toEqual({ label: "src", path: "/home/someone/projects/a-rather-long-name/packages/client/src" });
  expect(long.slice(1).every(p => p.path?.startsWith("/home/someone/"))).toBe(true);
  // One very long name is still shown.
  expect(crumbs("/a/" + "x".repeat(80), 30).map(p => p.label)).toEqual(["…", "x".repeat(80)]);
});

test("sizes and what may be deleted", () => {
  expect(sizeText(0)).toBe("0 B");
  expect(sizeText(1536)).toBe("1.5 KB");
  expect(sizeText(5 * 1024 * 1024)).toBe("5.0 MB");
  expect(sizeText(300 * 1024 * 1024)).toBe("300 MB");
  expect(deletable("/")).toBe(false);
  expect(deletable("/etc")).toBe(false);
  expect(deletable("/root/")).toBe(false);
  expect(deletable("relative/path")).toBe(false);
  expect(deletable("/tmp/x")).toBe(true);
});

test("listing: folders and files with odd names, without .git", async () => {
  const dir = await scratch();
  try {
    await mkdir(joinPath(dir, "src"));
    await mkdir(joinPath(dir, ".git"));
    await writeFile(joinPath(dir, "a b.txt"), "x");
    await writeFile(joinPath(dir, ".env"), "x");
    await writeFile(joinPath(dir, "mañana\nline"), "x");
    await symlink("/nowhere-at-all", joinPath(dir, "dangling"));
    const r = await sh(listArgv(dir));
    expect(r.code).toBe(0);
    const list = parseList(r.stdout).sort((a, b) => a.name.localeCompare(b.name));
    expect(list).toEqual([
      { name: ".env", dir: false }, { name: "a b.txt", dir: false }, { name: "dangling", dir: false },
      { name: "mañana\nline", dir: false }, { name: "src", dir: true },
    ].sort((a, b) => a.name.localeCompare(b.name)));
    expect(parseList((await sh(listArgv(joinPath(dir, "src")))).stdout)).toEqual([]);
    const gone = await sh(listArgv(joinPath(dir, "nope")));
    expect(gone.code).not.toBe(0);
    expect(said(gone, "Cannot list")).toContain("nope");
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("the typed path: absolute, relative, ~, a file, and a clear error", async () => {
  const dir = await scratch();
  try {
    await mkdir(joinPath(dir, "sub dir"));
    await writeFile(joinPath(dir, "sub dir", "note.txt"), "x");
    const go = async (typed: string, from = dir, env = {}) => { const r = await sh(goArgv(typed, from), env); return r.code === 0 ? parseGo(r.stdout) : r; };
    expect(await go(joinPath(dir, "sub dir"))).toEqual({ folder: joinPath(dir, "sub dir"), file: null });
    expect(await go("sub dir")).toEqual({ folder: joinPath(dir, "sub dir"), file: null });
    expect(await go("  sub dir/ ")).toEqual({ folder: joinPath(dir, "sub dir"), file: null });
    expect(await go("sub dir/note.txt")).toEqual({ folder: joinPath(dir, "sub dir"), file: "note.txt" });
    expect(await go("~", "/", { HOME: dir })).toEqual({ folder: dir, file: null });
    expect(await go("", "/", { HOME: dir })).toEqual({ folder: dir, file: null });
    expect(await go("~/sub dir", "/", { HOME: dir })).toEqual({ folder: joinPath(dir, "sub dir"), file: null });
    const missing: any = await go("/no/such/place");
    expect(missing.code).toBe(1);
    expect(said(missing, "x")).toBe("No such file or folder: /no/such/place");
    expect(parseGo("")).toBeNull();
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("a claimed name never overwrites: name, name-2.ext, name-3.ext", async () => {
  const dir = await scratch();
  try {
    const claim = async (name: string) => (await sh(claimArgv(dir, name))).stdout;
    expect(await claim("report.pdf")).toBe(joinPath(dir, "report.pdf"));
    await writeFile(joinPath(dir, "report.pdf"), "kept");
    expect(await claim("report.pdf")).toBe(joinPath(dir, "report-2.pdf"));
    expect(await claim("report.pdf")).toBe(joinPath(dir, "report-3.pdf"));
    expect(await claim(".env")).toBe(joinPath(dir, ".env"));
    expect(await claim(".env")).toBe(joinPath(dir, ".env-2"));
    expect(await claim("Makefile")).toBe(joinPath(dir, "Makefile"));
    expect(await claim("Makefile")).toBe(joinPath(dir, "Makefile-2"));
    expect(await readFile(joinPath(dir, "report.pdf"), "utf8")).toBe("kept");
    // A trailing slash on the folder is the same folder.
    expect(await claim("a b.txt")).toBe(joinPath(dir, "a b.txt"));
    expect((await sh(claimArgv(dir + "/", "a b.txt"))).stdout).toBe(joinPath(dir, "a b-2.txt"));
    const none = await sh(claimArgv(joinPath(dir, "missing"), "x.txt"));
    expect(none.code).toBe(1);
    expect(none.stderr).toContain("No folder");
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("size, delete (file, link, full folder) and nothing beyond the path given", async () => {
  const dir = await scratch();
  try {
    await mkdir(joinPath(dir, "full", "deep"), { recursive: true });
    await writeFile(joinPath(dir, "full", "deep", "x"), "12345");
    await writeFile(joinPath(dir, "keep.txt"), "keep");
    await symlink(joinPath(dir, "full"), joinPath(dir, "link"));
    expect((await sh(sizeArgv(joinPath(dir, "full", "deep", "x")))).stdout.trim()).toBe("5");
    expect((await sh(sizeArgv(joinPath(dir, "full")))).code).toBe(1);
    // A link to a folder: only the link goes.
    expect((await sh(removeArgv(joinPath(dir, "link")))).code).toBe(0);
    expect((await stat(joinPath(dir, "full", "deep", "x"))).size).toBe(5);
    expect((await sh(removeArgv(joinPath(dir, "full")))).code).toBe(0);
    expect((await readdir(dir)).sort()).toEqual(["keep.txt"]);
    expect((await sh(removeArgv(joinPath(dir, "nope")))).code).not.toBe(0);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("a folder's archive is made in its own temporary folder and removed after", async () => {
  const dir = await scratch();
  try {
    await mkdir(joinPath(dir, "tmp"));
    await mkdir(joinPath(dir, "my folder", "in"), { recursive: true });
    await writeFile(joinPath(dir, "my folder", "in", "a.txt"), "hello");
    const env = { TMPDIR: joinPath(dir, "tmp") };
    const made = await sh(archiveArgv(joinPath(dir, "my folder") + "/"), env);
    expect(made.code).toBe(0);
    expect(made.stdout).toMatch(/\/tmp\/sacherd-zip\.[^/]+\/my folder\.(zip|tar\.gz)$/);
    expect((await stat(made.stdout)).size).toBeGreaterThan(20);
    // The folder itself is untouched.
    expect(await readFile(joinPath(dir, "my folder", "in", "a.txt"), "utf8")).toBe("hello");
    expect((await sh(dropArchiveArgv(made.stdout))).code).toBe(0);
    expect(await readdir(joinPath(dir, "tmp"))).toEqual([]);
    // Only its own archives are ever removed.
    expect((await sh(dropArchiveArgv(joinPath(dir, "my folder", "in", "a.txt")))).code).toBe(0);
    expect(await readFile(joinPath(dir, "my folder", "in", "a.txt"), "utf8")).toBe("hello");
    expect((await sh(archiveArgv(joinPath(dir, "nope")), env)).code).toBe(1);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("without zip and python3 the archive is a .tar.gz", async () => {
  const dir = await scratch();
  try {
    // A PATH with only what the script needs besides zip/python3.
    const bin = joinPath(dir, "bin");
    await mkdir(bin);
    for (const tool of ["sh", "mktemp", "basename", "dirname", "tar", "gzip", "rm", "rmdir"]) {
      const at = (await sh(["sh", "-c", `command -v ${tool}`])).stdout.trim();
      if (at) await symlink(at, joinPath(bin, tool));
    }
    await mkdir(joinPath(dir, "tmp"));
    await mkdir(joinPath(dir, "data"));
    await writeFile(joinPath(dir, "data", "a.txt"), "hello");
    const made = await sh(archiveArgv(joinPath(dir, "data")), { PATH: bin, TMPDIR: joinPath(dir, "tmp") });
    expect(made.stderr).toBe("");
    expect(made.stdout).toMatch(/\/data\.tar\.gz$/);
    const listed = await sh(["tar", "-tzf", made.stdout]);
    expect(listed.stdout.split("\n").filter(Boolean).sort()).toEqual(["data/", "data/a.txt"]);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("what the viewer does with a file", () => {
  expect(opened({ state: "text", text: "hi\n", size: 3 })).toEqual({ text: "hi\n", editable: true, note: null });
  const big = opened({ state: "text", text: "x".repeat(EDIT_MAX + 10), size: EDIT_MAX + 10 });
  expect(big.editable).toBe(false);
  expect(big.text!.length).toBeLessThan(EDIT_MAX + 30);
  expect(big.note).toContain("read-only");
  for (const state of ["binary", "large", "folder", "missing"]) {
    const o = opened({ state, size: 2048 });
    expect(o.editable).toBe(false);
    expect(o.text).toBeNull();
    expect(o.note).toBeTruthy();
  }
  expect(opened({ state: "binary", size: 2048 }).note).toContain("2.0 KB");
  expect(language("main.TSX")).toBe("js");
  expect(language("Cargo.toml")).toBe("yaml");
  expect(language("Makefile")).toBe("txt");
  expect(language("notes.md")).toBe("md");
});

// The view itself, with the host stubbed: what it asks of the machine and when.
const viewSource = await readFile(new URL("../defaults/mods/sh-files/main.js", import.meta.url), "utf8");
function loadView(host: Record<string, any>) {
  const logic = {
    PIECE: 4 * 1024 * 1024, DIRTY_KEY, join, base, parent, whereOf, direct, crumbs, deletable, listArgv, parseList,
    goArgv, parseGo, claimArgv, sizeArgv, removeArgv, archiveArgv, dropArchiveArgv, said, language, opened, crumbBudget,
    download, fileOpenMode, findOpenFileTab, paneSpace, anchoredLocation, stripLinkCoords,
  };
  const names = [...viewSource.matchAll(/^import \{([^}]+)\} from "(?:herdr|gpui-kit|gpui-base|\.\/logic\.js)";$/gms)].flatMap(m => m[1].split(",").map(s => s.trim()).filter(Boolean));
  const body = viewSource.replace(/^import \{[^}]+\} from "[^"]+";$/gms, "").replace("export default class", "class");
  const scope: Record<string, any> = {
    View: class {}, props: () => ({}), run: () => null, checking: () => false,
    layoutOptions: () => ({}), shared: () => null, setShared: () => null,
    spaces: () => [], panes: () => [], updates: () => ({ hub: false }),
    ...logic, ...host,
  };
  return new Function(...names, `${body}; return Files;`)(...names.map(n => scope[n] ?? (() => { throw new Error(`unexpected host call ${n}`); })));
}
function fakeCx() {
  const tasks: Promise<unknown>[] = [];
  const cx: any = { notify() {}, stop_propagation() {}, spawn(f: (cx: any) => Promise<unknown>) { const t = f(cx); tasks.push(t); return t; }, timer: { every() {}, after() {} } };
  return { cx, settle: async () => { for (let i = 0; i < tasks.length; i++) await tasks[i]; } };
}

test("the view: uploads go piece by piece to a claimed name and failures clean up", async () => {
  const calls: any[] = [];
  let failAt = -1;
  const Files = loadView({
    fileRun: async (argv: string[], where: any) => {
      calls.push(["run", argv[3], argv.slice(4), where]);
      if (argv[3] === "sh-files-claim") return { code: 0, stdout: `${argv[4]}/${argv[5]}`, stderr: "" };
      return { code: 0, stdout: "", stderr: "" };
    },
    exec: async (command: string, args: string[]) => { calls.push(["exec", command]); return { code: 0, stdout: String(9 * 1024 * 1024), stderr: "" }; },
    fileSend: async (src: string, dest: string, i: number, where: any) => {
      calls.push(["send", src, dest, i, where]);
      if (i === failAt) throw new Error("vps is not connected");
      return i < 2 ? 4 * 1024 * 1024 : 1024 * 1024;
    },
  });
  const files = new Files();
  Object.assign(files, { context: { where: { on: "vps" }, gen: 1 }, root: "/srv/app", job: null, refresh() {}, folders: new Set(), entries: new Map() });
  let run = fakeCx();
  files.send(["/Users/me/photo.png"], run.cx);
  await run.settle();
  expect(calls.filter(c => c[0] === "send").map(c => [c[1], c[2], c[3]])).toEqual([
    ["/Users/me/photo.png", "/srv/app/photo.png", 0], ["/Users/me/photo.png", "/srv/app/photo.png", 1], ["/Users/me/photo.png", "/srv/app/photo.png", 2],
  ]);
  expect(calls.every(c => c[0] !== "send" || c[4].on === "vps")).toBe(true);
  expect(files.job.done).toBe("Uploaded photo.png to /srv/app");

  calls.length = 0; failAt = 1; files.job = null;
  run = fakeCx();
  files.send(["/Users/me/photo.png"], run.cx);
  await run.settle();
  expect(files.job.error).toBe("Not uploaded: vps is not connected");
  // The half-written file is removed again.
  expect(calls.at(-1)).toEqual(["run", "/srv/app/photo.png", [], { on: "vps" }]); // rm -f -- <the claimed name>
});

// A download on this Mac for real: `io` as the view builds it, the save panel answered by `pick`.
function localIo(pick: (o: { name: string; directory?: string }) => string | null, env: Record<string, string> = {}) {
  const asked: any[] = [], shown: any[] = [], ran: string[] = [];
  const io = {
    run: (argv: string[]) => { ran.push(argv[3]); return sh(argv, env); },
    local: (argv: string[]) => { ran.push(argv[0] === "sh" ? argv[3] : argv[0]); return sh(argv, env); },
    fetch: async () => { throw new Error("no pieces on this Mac"); },
    pick: async (o: any) => { asked.push(o); return pick(o); },
    progress: (job: any) => { shown.push(job); },
  };
  return { io, asked, shown, ran };
}

test("a download asks where to save: the file's name is suggested and the chosen path is written", async () => {
  const dir = await scratch();
  try {
    await mkdir(joinPath(dir, "src"));
    await mkdir(joinPath(dir, "out"));
    await writeFile(joinPath(dir, "src", "report v2.pdf"), "the report");
    const { io, asked, shown } = localIo(o => joinPath(dir, "out", "renamed.pdf"));
    const saved = await download(io, { path: joinPath(dir, "src", "report v2.pdf"), folder: false, where: {}, directory: joinPath(dir, "out") });
    expect(asked).toEqual([{ name: "report v2.pdf", directory: joinPath(dir, "out") }]);
    expect(saved).toEqual({ dest: joinPath(dir, "out", "renamed.pdf") });
    expect(await readFile(joinPath(dir, "out", "renamed.pdf"), "utf8")).toBe("the report");
    // Nothing else is left beside it, and the source is untouched.
    expect(await readdir(joinPath(dir, "out"))).toEqual(["renamed.pdf"]);
    expect(await readFile(joinPath(dir, "src", "report v2.pdf"), "utf8")).toBe("the report");
    expect(shown.at(-1)).toMatchObject({ label: "Downloading renamed.pdf" });
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("cancel in the save panel: nothing is downloaded, archived or written, and it is not an error", async () => {
  const dir = await scratch();
  try {
    await mkdir(joinPath(dir, "tmp"));
    await mkdir(joinPath(dir, "site"));
    await writeFile(joinPath(dir, "site", "a.txt"), "hello");
    await writeFile(joinPath(dir, "note.txt"), "x");
    for (const [path, folder] of [[joinPath(dir, "note.txt"), false], [joinPath(dir, "site"), true]] as const) {
      const { io, asked, shown, ran } = localIo(() => null, { TMPDIR: joinPath(dir, "tmp") });
      expect(await download(io, { path, folder, where: {}, directory: dir })).toBeNull();
      expect(asked.length).toBe(1);
      expect(shown).toEqual([]);
      expect(ran).toEqual(folder ? ["sh-files-kind"] : []);
    }
    expect((await readdir(dir)).sort()).toEqual(["note.txt", "site", "tmp"]);
    expect(await readdir(joinPath(dir, "tmp"))).toEqual([]);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("a file chosen in the save panel is replaced, and only once the download is whole", async () => {
  const dir = await scratch();
  try {
    await writeFile(joinPath(dir, "new.txt"), "new text");
    await writeFile(joinPath(dir, "old.txt"), "old text");
    // The download fails (the source is gone): the file that was there stays as it was.
    const failing = localIo(() => joinPath(dir, "old.txt"));
    await expect(download(failing.io, { path: joinPath(dir, "missing.txt"), folder: false, where: {}, directory: dir })).rejects.toThrow();
    expect(await readFile(joinPath(dir, "old.txt"), "utf8")).toBe("old text");
    expect((await readdir(dir)).sort()).toEqual(["new.txt", "old.txt"]);
    // A copy that fails halfway: its hidden part is removed, the old file still stays.
    const half = localIo(() => joinPath(dir, "old.txt"));
    const local = half.io.local;
    half.io.local = (argv: string[]) => argv[0] === "cp" ? Promise.resolve({ code: 1, stdout: "", stderr: "cp: disk full" }) : local(argv);
    await expect(download(half.io, { path: joinPath(dir, "new.txt"), folder: false, where: {}, directory: dir })).rejects.toThrow("disk full");
    expect(await readFile(joinPath(dir, "old.txt"), "utf8")).toBe("old text");
    expect((await readdir(dir)).sort()).toEqual(["new.txt", "old.txt"]);
    // It works: the person confirmed the overwrite in the panel, so the file is replaced.
    const ok = localIo(() => joinPath(dir, "old.txt"));
    expect(await download(ok.io, { path: joinPath(dir, "new.txt"), folder: false, where: {}, directory: dir })).toEqual({ dest: joinPath(dir, "old.txt") });
    expect(await readFile(joinPath(dir, "old.txt"), "utf8")).toBe("new text");
    expect((await readdir(dir)).sort()).toEqual(["new.txt", "old.txt"]);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("a folder downloads as its archive: the archive's name is suggested, its temporary copy removed", async () => {
  const dir = await scratch();
  try {
    await mkdir(joinPath(dir, "tmp"));
    await mkdir(joinPath(dir, "out"));
    await mkdir(joinPath(dir, "my site", "in"), { recursive: true });
    await writeFile(joinPath(dir, "my site", "in", "a.txt"), "hello");
    const env = { TMPDIR: joinPath(dir, "tmp") };
    const kind = (await sh(archiveKindArgv(), env)).stdout;
    expect(["zip", "tar.gz"]).toContain(kind);
    const { io, asked, shown } = localIo(o => joinPath(dir, "out", o.name), env);
    const saved = await download(io, { path: joinPath(dir, "my site"), folder: true, where: {}, directory: joinPath(dir, "out") });
    expect(asked[0].name).toBe(`my site.${kind}`);
    expect(saved).toEqual({ dest: joinPath(dir, "out", `my site.${kind}`) });
    expect((await stat(saved!.dest)).size).toBeGreaterThan(20);
    expect(await readdir(joinPath(dir, "out"))).toEqual([`my site.${kind}`]);
    expect(await readdir(joinPath(dir, "tmp"))).toEqual([]);
    expect(shown[0]).toEqual({ label: "Archiving my site", spin: true });
    expect(archiveName("/", "zip")).toBe("root.zip");
    expect(archiveName("/srv/data/", "tar.gz")).toBe("data.tar.gz");
    expect(archiveName("/srv/data", "anything else")).toBe("data.zip");
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("the path bar shows fewer characters in the sidebar's narrow column", () => {
  expect(crumbBudget(undefined as any)).toBe(40);
  expect(crumbBudget(368)).toBeGreaterThan(crumbBudget(268));
  expect(crumbBudget(268)).toBeLessThan(32);
  expect(crumbBudget(60)).toBe(12);
  expect(placeArgv("/a/.x.download", "/a/x").slice(-2)).toEqual(["/a/.x.download", "/a/x"]);
});

function downloadView(pick: (o: any) => Promise<string | null>, calls: any[], store: Map<string, string>) {
  (globalThis as any).localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); } };
  return loadView({
    home: () => "/Users/me",
    checking: () => false,
    pickSave: async (o: any) => { calls.push(["pick", o]); return pick(o); },
    fileRun: async (argv: string[], where: any) => {
      calls.push([argv[3], ...argv.slice(4)]);
      if (argv[3] === "sh-files-kind") return { code: 0, stdout: "zip", stderr: "" };
      if (argv[3] === "sh-files-zip") return { code: 0, stdout: "/tmp/sacherd-zip.abc/site.zip", stderr: "" };
      if (argv[3] === "sh-files-size") return { code: 0, stdout: "5000000\n", stderr: "" };
      return { code: 0, stdout: "", stderr: "" };
    },
    exec: async (command: string, args: string[]) => {
      const script = command === "sh" ? args[2] : command;
      calls.push(["exec", script, ...(command === "sh" ? args.slice(3) : args)]);
      return { code: 0, stdout: script === "sh-files-claim" ? `${args[3]}/${args[4]}` : "", stderr: "" };
    },
    fileFetch: async (path: string, dest: string, i: number) => { calls.push(["fetch", path, dest, i]); return i === 0 ? 4 * 1024 * 1024 : 5000000 - 4 * 1024 * 1024; },
  });
}

test("the view: a download asks where, fetches beside the chosen path, moves it in and drops the archive", async () => {
  const calls: any[] = [], store = new Map<string, string>();
  const Files = downloadView(async () => "/Users/me/Desktop/my site.zip", calls, store);
  const files = new Files();
  Object.assign(files, { context: { where: { core: true }, gen: 1 }, root: "/srv", job: null });
  const run = fakeCx();
  files.download("/srv/site", true, run.cx);
  // While the panel is open the pane says so and starts nothing else.
  expect(files.job).toMatchObject({ label: "Where to save site?" });
  expect(files.busy()).toBe(true);
  await run.settle();
  // Asked before anything is archived: the archive's name, starting in ~/Downloads.
  expect(calls.slice(0, 3)).toEqual([["sh-files-kind"], ["pick", { name: "site.zip", directory: "/Users/me/Downloads" }], ["sh-files-zip", "/srv/site"]]);
  const part = "/Users/me/Desktop/.my site.zip.download";
  expect(calls.filter(c => c[0] === "fetch")).toEqual([
    ["fetch", "/tmp/sacherd-zip.abc/site.zip", part, 0], ["fetch", "/tmp/sacherd-zip.abc/site.zip", part, 1],
  ]);
  expect(calls.at(-2)).toEqual(["exec", "sh-files-place", part, "/Users/me/Desktop/my site.zip"]);
  expect(calls.at(-1)).toEqual(["sh-files-unzip", "/tmp/sacherd-zip.abc/site.zip"]);
  expect(files.job).toMatchObject({ done: "Saved my site.zip in Desktop", reveal: "/Users/me/Desktop/my site.zip" });
  // The next download's panel opens in the folder used last.
  expect(store.get("save-dir")).toBe("/Users/me/Desktop");
  calls.length = 0; files.job = null;
  const again = fakeCx();
  files.download("/srv/a.txt", false, again.cx);
  await again.settle();
  expect(calls[0]).toEqual(["pick", { name: "a.txt", directory: "/Users/me/Desktop" }]);
});

test("the view: cancel in the save panel downloads nothing and shows no error", async () => {
  const calls: any[] = [];
  const Files = downloadView(async () => null, calls, new Map());
  const files = new Files();
  Object.assign(files, { context: { where: { on: "vps" }, gen: 1 }, root: "/srv", job: null });
  for (const folder of [false, true]) {
    calls.length = 0;
    const run = fakeCx();
    files.download("/srv/site", folder, run.cx);
    await run.settle();
    expect(files.job).toBeNull();
    expect(calls.filter(c => c[0] !== "pick")).toEqual(folder ? [["sh-files-kind"]] : []);
  }
});

test("the view: a failed download says why, removes its part and leaves the chosen file alone", async () => {
  const calls: any[] = [];
  const Files = downloadView(async () => "/Users/me/Downloads/a.bin", calls, new Map());
  const files = new Files();
  Object.assign(files, { context: { where: { on: "vps" }, gen: 1 }, root: "/srv", job: null });
  const run = fakeCx();
  files.download("/srv/a.bin", false, run.cx);
  await run.settle();
  // The fake machine sends 5,000,000 bytes in two pieces; make the size disagree.
  expect(files.job.done).toBe("Saved a.bin in Downloads");
  const Short = loadView({
    home: () => "/Users/me", checking: () => false,
    pickSave: async () => "/Users/me/Downloads/a.bin",
    fileRun: async (argv: string[]) => ({ code: 0, stdout: argv[3] === "sh-files-size" ? "9000000" : "", stderr: "" }),
    exec: async (command: string, args: string[]) => { calls.push(["exec", command === "sh" ? args[2] : command, ...(command === "sh" ? args.slice(3) : args)]); return { code: 0, stdout: args[2] === "sh-files-claim" ? `${args[3]}/${args[4]}` : "", stderr: "" }; },
    fileFetch: async () => 1000,
  });
  const short = new Short();
  Object.assign(short, { context: { where: { on: "vps" }, gen: 1 }, root: "/srv", job: null });
  calls.length = 0;
  const failing = fakeCx();
  short.download("/srv/a.bin", false, failing.cx);
  await failing.settle();
  expect(short.job.error).toBe("Not downloaded: got 1000 of 9000000 bytes");
  expect(calls.at(-1)).toEqual(["exec", "rm", "-f", "--", "/Users/me/Downloads/.a.bin.download"]);
  expect(calls.some(c => c[1] === "sh-files-place")).toBe(false);
});

test("the view: delete asks first, refuses top-level folders, and only then removes", async () => {
  const calls: any[] = [], overlays: any[] = [];
  const Files = loadView({
    openOverlay: (spec: any) => { overlays.push(spec); return "o1"; },
    fileRun: async (argv: string[], where: any) => { calls.push([argv[3], ...argv.slice(4), where]); return { code: 0, stdout: "", stderr: "" }; },
  });
  const files = new Files();
  Object.assign(files, { context: { where: { on: "vps" }, gen: 1 }, root: "/srv", job: null, ask: null, target: null, refresh() {} });
  files.askDelete({ path: "/etc", dir: true });
  expect(overlays).toEqual([]);
  expect(files.job.error).toContain("top-level");
  files.job = null;
  files.askDelete({ path: "/srv/old site", dir: true });
  expect(calls).toEqual([]);
  expect(overlays[0]).toMatchObject({ mod: "sh-files", kind: "dialog" });
  expect(overlays[0].props.dialog.detail).toBe("The folder /srv/old site and everything in it on vps will be deleted. This cannot be undone.");
  // Cancel: nothing runs.
  let run = fakeCx();
  files.command("dismiss", run.cx);
  files.command("confirm", run.cx);
  await run.settle();
  expect(calls).toEqual([]);
  files.askDelete({ path: "/srv/old site", dir: true });
  run = fakeCx();
  files.command("confirm", run.cx);
  await run.settle();
  expect(calls).toEqual([["sh-files-rm", "/srv/old site", { on: "vps", timeout: 300000 }]]);
  expect(files.job.done).toBe("Deleted old site");
});

test("the view: Save writes the editor's text against what was opened; Cancel puts it back", async () => {
  const saves: any[] = [], ran: string[] = [];
  let reject: string | null = null;
  const Files = loadView({
    run: (command: string) => { ran.push(command); return null; },
    fileSave: async (...a: any[]) => { saves.push(a); if (reject) throw new Error(reject); return null; },
  });
  const files = new Files();
  let value = "one\n";
  const code = { value: () => value, set_value: (v: string) => { value = v; }, release() {} };
  Object.assign(files, { context: { where: {}, gen: 1 }, root: "/srv", job: null, file: "/srv/a.txt", code, doc: { path: "/srv/a.txt", text: "one\n", editable: true, note: null }, dirty: false, refresh() {} });
  let run = fakeCx();
  files.save(run.cx);
  await run.settle();
  expect(saves).toEqual([]); // nothing changed, nothing written
  value = "two\n"; files.dirty = true;
  reject = "The file changed on disk since you opened it. Your edits are still here.";
  run = fakeCx();
  files.save(run.cx);
  await run.settle();
  expect(saves).toEqual([["/srv/a.txt", "two\n", "one\n", {}]]);
  expect(files.saveError).toContain("changed on disk");
  expect(files.dirty).toBe(true);
  expect(value).toBe("two\n");
  reject = null;
  run = fakeCx();
  files.save(run.cx);
  await run.settle();
  expect(files.saveError).toBeNull();
  expect(files.dirty).toBe(false);
  expect(files.doc.text).toBe("two\n");
  // Only a save that worked makes the pane behind the pop-up list again.
  expect(ran).toEqual(["sh-files.reload"]);
  value = "three\n"; files.dirty = true;
  files.cancel(run.cx);
  expect(value).toBe("two\n");
  expect(files.dirty).toBe(false);
});

test("the view: a file opens in a tab by default (deduped), or in a pop-up when chosen in Settings > Look", async () => {
  const overlays: any[] = [], ran: any[] = [];
  let mode = "tab";
  const openPanes: any[] = [];
  const Files = loadView({
    layoutOptions: () => ({ files_open: mode }),
    spaces: () => [{ id: "s1", active: true, machine: "vps", tabs: [{ id: "tb1" }, { id: "tb2" }] }],
    panes: () => openPanes,
    run: (cmd: string, args: any) => { ran.push([cmd, args]); return null; },
    openOverlay: (spec: any) => { overlays.push(spec); return "o1"; },
    fileRun: async () => ({ code: 0, stdout: "f\0/srv/docs\0note.md", stderr: "" }),
    fileText: async () => { throw new Error("the pane itself never reads a file"); },
  });
  const files = new Files();
  Object.assign(files, { context: { key: "k", space: "s1", where: { on: "vps" }, gen: 1 }, root: "/srv", job: null, ask: null, target: null,
    entries: new Map(), folders: new Set(), pending: new Set(), marks: {}, refresh() {} });

  // Default (Tab): opens a portable mod tab with only `{ file }` in props.
  files.open("/srv/a.txt");
  expect(ran[0]).toEqual(["tab.new", { name: "a.txt", space: "s1", mod: "sh-files", props: { file: "/srv/a.txt" } }]);
  expect(overlays).toEqual([]);
  // Already open in this space: focuses existing tab instead of opening a second one.
  openPanes.push({ pane: "p9", tab: "tb2", mod: "sh-files", props: { file: "/srv/a.txt" } });
  files.open("/srv/a.txt");
  expect(ran.slice(1)).toEqual([["tab.select", { id: "tb2" }], ["pane.focus", { pane: "p9" }]]);
  // Split right from the menu: opens beside the focused pane.
  const run = fakeCx();
  files.target = { path: "/srv/b.txt", dir: false };
  files.command("menu-open-split", run.cx);
  expect(ran.at(-1)).toEqual(["pane.split", { direction: "right", mod: "sh-files", props: { file: "/srv/b.txt" } }]);
  // Open in pop-up from the menu overrides the setting.
  files.command("menu-open-popup", run.cx);
  expect(overlays[0]).toMatchObject({ mod: "sh-files", kind: "window", frame: "none", width: 1, height: 1,
    props: { viewer: { path: "/srv/b.txt", where: { on: "vps" }, on: "vps" } } });

  // Settings > Look = Pop-up: click, menu-open and path bar open in the pop-up.
  mode = "popup";
  overlays.length = 0;
  files.open("/srv/a.txt");
  expect(overlays[0]).toMatchObject({ mod: "sh-files", kind: "window", props: { viewer: { path: "/srv/a.txt", where: { on: "vps" }, on: "vps" } } });
  expect(files.file ?? null).toBeNull();
  files.target = { path: "/srv/b.txt", dir: false };
  files.command("menu-open", run.cx);
  expect(overlays[1].props.viewer.path).toBe("/srv/b.txt");
  files.go("docs/note.md", run.cx);
  await run.settle();
  expect(files.root).toBe("/srv/docs");
  expect(overlays[2].props.viewer.path).toBe("/srv/docs/note.md");
  expect(overlays.length).toBe(3);
});

test("tab helpers: anchored location, link coord stripping, and file-tab dirty state", () => {
  expect(fileOpenMode({})).toBe("tab");
  expect(fileOpenMode({ files_open: "popup" })).toBe("popup");
  expect(stripLinkCoords("src/app.rs:42")).toBe("src/app.rs");
  expect(stripLinkCoords("src/app.rs:42:10")).toBe("src/app.rs");
  expect(stripLinkCoords("src/app.rs:42-50")).toBe("src/app.rs");
  expect(stripLinkCoords("src/app.rs#L12-L20")).toBe("src/app.rs");
  expect(stripLinkCoords("src/app.rs(12,4)")).toBe("src/app.rs");
  expect(stripLinkCoords("file:///tmp/my%20file.txt")).toBe("/tmp/my file.txt");
  expect(stripLinkCoords("file://otherhost/tmp/x.txt")).toBe("");

  // Focusing a mod pane keeps the space's last terminal folder instead of jumping to space.folder.
  const last = new Map<string, string>();
  expect(anchoredLocation({ cwd: "/srv/app/src", on: "vps", space: "s1", modPane: false }, last)).toEqual({ cwd: "/srv/app/src", on: "vps", space: "s1" });
  expect(anchoredLocation({ cwd: "/srv", on: "vps", space: "s1", modPane: true }, last)).toEqual({ cwd: "/srv/app/src", on: "vps", space: "s1" });
  // Without a prior visit, falls back to another terminal pane in the same space.
  expect(anchoredLocation({
    cwd: null, on: null, space: "s2", modPane: true,
    tabs: [{ id: "t1" }, { id: "t2" }],
    allPanes: [{ pane: "p1", tab: "t1", cwd: "/work/repo" }, { pane: "p2", tab: "t2", mod: "sh-files" }],
  }, last)).toEqual({ cwd: "/work/repo", on: null, space: "s2" });

  // File tab tracks dirty state in shared("sh-files.dirty"), asks before closing dirty, clears on close.
  const sharedStore: Record<string, any> = {};
  const overlays: any[] = [], ran: any[] = [];
  const Files = loadView({
    props: () => ({ file: "/remote/a.txt", pane: "p7" }),
    spaces: () => [{ id: "s2", machine: "vps", tabs: [{ id: "tb2" }] }],
    panes: () => [{ pane: "p7", tab: "tb2", mod: "sh-files", props: { file: "/remote/a.txt" } }],
    shared: (k: string) => sharedStore[k] ?? null,
    setShared: (k: string, v: any) => { sharedStore[k] = v; },
    openOverlay: (spec: any) => { overlays.push(spec); return "o1"; },
    run: (cmd: string, args: any) => { ran.push([cmd, args]); return null; },
  });
  const tab = new Files();
  const { cx } = fakeCx();
  Object.assign(tab, { paneId: "p7", file: "/remote/a.txt", context: { where: { on: "vps" } }, code: { release() {} }, doc: {}, dirty: false, ask: null, job: null, handle: { focus() {} } });
  tab.setDirty(true);
  expect(sharedStore[DIRTY_KEY]).toEqual({ p7: "/remote/a.txt" });
  tab.requestClose(cx);
  expect(ran).toEqual([]);
  expect(overlays[0].props.dialog.title).toBe("Discard your edits?");
  tab.command("confirm", cx);
  expect(sharedStore[DIRTY_KEY]).toEqual({});
  expect(ran).toEqual([["pane.close", { pane: "p7" }]]);
  tab.setDirty(true);
  tab.close();
  expect(sharedStore[DIRTY_KEY]).toEqual({});
});

const linkSource = await readFile(new URL("../defaults/mods/sh-files/link.js", import.meta.url), "utf8");
function loadLinkHandler(host: Record<string, any>) {
  const logic = { base, join, whereOf, direct, goArgv, parseGo, fileOpenMode, findOpenFileTab, stripLinkCoords };
  const names = [...linkSource.matchAll(/^import \{([^}]+)\} from "(?:herdr|\.\/logic\.js)";$/gms)].flatMap(m => m[1].split(",").map(s => s.trim()).filter(Boolean));
  const body = linkSource.replace(/^import \{[^}]+\} from "[^"]+";$/gms, "").replace("export async function handleLink", "async function handleLink");
  const scope: Record<string, any> = {
    spaces: () => [], panes: () => [], updates: () => ({ hub: false }), layoutOptions: () => ({}),
    run: () => null, openOverlay: () => "o1", ...logic, ...host,
  };
  return new Function(...names, `${body}; return handleLink;`)(...names.map(n => scope[n] ?? (() => { throw new Error(`unexpected host call ${n}`); })));
}

test("link handler: opens local and remote terminal file links in a tab (or pop-up), passes folders", async () => {
  const ran: any[] = [], overlays: any[] = [], fileRuns: any[] = [];
  let mode = "tab";
  const openPanes: any[] = [];
  const handleLink = loadLinkHandler({
    layoutOptions: () => ({ files_open: mode }),
    spaces: () => [{ id: "s1", active: true, machine: "vps", tabs: [{ id: "tb1" }, { id: "tb2" }] }],
    panes: () => openPanes,
    run: (cmd: string, args: any) => { ran.push([cmd, args]); return null; },
    openOverlay: (spec: any) => { overlays.push(spec); return "o1"; },
    fileRun: async (argv: string[], where: any) => {
      fileRuns.push([argv.slice(-2), where]);
      const p = argv[4];
      if (p.endsWith("/dir")) return { code: 0, stdout: "d\0/srv/dir", stderr: "" };
      if (p.includes("missing")) return { code: 1, stdout: "", stderr: "no such file" };
      return { code: 0, stdout: "f\0/srv/app\0main.rs", stderr: "" };
    },
  });

  // Remote file with :line -> resolves on remote machine and opens in a tab.
  expect(await handleLink({ link: { kind: "file", raw: "src/main.rs:42", path: null }, source: { space: "s1", machine: "vps", cwd: "/srv/app" } })).toBe("handled");
  expect(fileRuns[0]).toEqual([["src/main.rs", "/srv/app"], { on: "vps" }]);
  expect(ran[0]).toEqual(["tab.new", { name: "main.rs", space: "s1", mod: "sh-files", props: { file: "/srv/app/main.rs" } }]);

  // Clicking the same file again focuses the existing tab.
  openPanes.push({ pane: "p5", tab: "tb2", mod: "sh-files", props: { file: "/srv/app/main.rs" } });
  expect(await handleLink({ link: { kind: "file", raw: "src/main.rs:99", path: null }, source: { space: "s1", machine: "vps", cwd: "/srv/app" } })).toBe("handled");
  expect(ran.slice(1)).toEqual([["tab.select", { id: "tb2" }], ["pane.focus", { pane: "p5" }]]);

  // Folder and missing paths pass through to the OS opener.
  expect(await handleLink({ link: { kind: "file", raw: "/srv/dir", path: "/srv/dir" }, source: { space: "s1", machine: null, cwd: "/srv" } })).toBe("pass");
  expect(await handleLink({ link: { kind: "file", raw: "missing.txt", path: null }, source: { space: "s1", machine: "vps", cwd: "/srv" } })).toBe("pass");

  // Settings > Look = Pop-up opens in the centered pop-up.
  mode = "popup";
  expect(await handleLink({ link: { kind: "file", raw: "/srv/app/main.rs", path: "/srv/app/main.rs" }, source: { space: "s1", machine: null, cwd: "/srv/app" } })).toBe("handled");
  expect(overlays[0]).toMatchObject({ mod: "sh-files", kind: "window", props: { viewer: { path: "/srv/app/main.rs", where: {}, on: null } } });
});

test("the pop-up: closing with unsaved edits asks first; without edits it just closes", () => {
  const overlays: any[] = [], closed: string[] = [];
  const Files = loadView({
    props: () => ({ overlay: "v1", viewer: { path: "/srv/a.txt", where: {}, on: null } }),
    openOverlay: (spec: any) => { overlays.push(spec); return "o1"; },
    closeOverlay: (id: string) => { closed.push(id); return null; },
  });
  const files = new Files();
  const { cx } = fakeCx();
  Object.assign(files, { context: { where: {} }, file: "/srv/a.txt", code: { release() {} }, doc: {}, dirty: true, ask: null, job: null, handle: { focus() {} } });
  // ×, Esc and a click beside the card all come here.
  files.requestClose(cx);
  expect(closed).toEqual([]);
  expect(overlays[0]).toMatchObject({ mod: "sh-files", kind: "dialog" });
  expect(overlays[0].props.dialog.title).toBe("Discard your edits?");
  // Asked once, however often Esc is pressed meanwhile.
  files.requestClose(cx);
  expect(overlays.length).toBe(1);
  files.command("dismiss", cx);
  expect(closed).toEqual([]);
  expect(files.dirty).toBe(true);
  files.requestClose(cx);
  files.command("confirm", cx);
  expect(closed).toEqual(["v1"]);
  // The pane's own commands are not the pop-up's.
  files.target = { path: "/srv/b.txt", dir: false };
  files.command("menu-open", cx);
  files.command("reload", cx);
  expect(overlays.length).toBe(2);
  // No edits: no question.
  closed.length = 0; files.dirty = false;
  files.requestClose(cx);
  expect(closed).toEqual(["v1"]);
  expect(overlays.length).toBe(2);
});
