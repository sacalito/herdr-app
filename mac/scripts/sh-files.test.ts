import { expect, test } from "bun:test";
import { mkdtemp, mkdir, writeFile, readFile, rm, symlink, readdir, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join as joinPath } from "node:path";
import {
  join, base, parent, whereOf, direct, crumbs, sizeText, deletable, listArgv, parseList, goArgv, parseGo,
  claimArgv, sizeArgv, removeArgv, archiveArgv, dropArchiveArgv, said, language, opened, EDIT_MAX,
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
  const logic = { PIECE: 4 * 1024 * 1024, join, base, parent, whereOf, direct, crumbs, deletable, listArgv, parseList, goArgv, parseGo, claimArgv, sizeArgv, removeArgv, archiveArgv, dropArchiveArgv, said, language, opened };
  const names = [...viewSource.matchAll(/^import \{([^}]+)\} from "(?:herdr|gpui-kit|gpui-base|\.\/logic\.js)";$/gms)].flatMap(m => m[1].split(",").map(s => s.trim()).filter(Boolean));
  const body = viewSource.replace(/^import \{[^}]+\} from "[^"]+";$/gms, "").replace("export default class", "class");
  const scope: Record<string, any> = { View: class {}, ...logic, ...host };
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

test("the view: a download checks its size, lands in ~/Downloads and drops the archive", async () => {
  const calls: any[] = [];
  const Files = loadView({
    home: () => "/Users/me",
    fileRun: async (argv: string[], where: any) => {
      calls.push([argv[3], ...argv.slice(4)]);
      if (argv[3] === "sh-files-zip") return { code: 0, stdout: "/tmp/sacherd-zip.abc/site.zip", stderr: "" };
      if (argv[3] === "sh-files-size") return { code: 0, stdout: "5000000\n", stderr: "" };
      return { code: 0, stdout: "", stderr: "" };
    },
    exec: async (command: string, args: string[]) => {
      const claim = args[2] === "sh-files-claim";
      calls.push([command, claim ? "claim" : args[0]]);
      return { code: 0, stdout: claim ? `${args[3]}/${args[4]}` : "", stderr: "" };
    },
    fileFetch: async (path: string, dest: string, i: number) => { calls.push(["fetch", path, dest, i]); return i === 0 ? 4 * 1024 * 1024 : 5000000 - 4 * 1024 * 1024; },
  });
  const files = new Files();
  Object.assign(files, { context: { where: { core: true }, gen: 1 }, root: "/srv", job: null });
  const run = fakeCx();
  files.download("/srv/site", true, run.cx);
  await run.settle();
  expect(calls.filter(c => c[0] === "fetch")).toEqual([
    ["fetch", "/tmp/sacherd-zip.abc/site.zip", "/Users/me/Downloads/site.zip", 0], ["fetch", "/tmp/sacherd-zip.abc/site.zip", "/Users/me/Downloads/site.zip", 1],
  ]);
  expect(calls.at(-1)).toEqual(["sh-files-unzip", "/tmp/sacherd-zip.abc/site.zip"]);
  expect(files.job).toMatchObject({ done: "Saved to Downloads: site.zip", reveal: "/Users/me/Downloads/site.zip" });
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
  const saves: any[] = [];
  let reject: string | null = null;
  const Files = loadView({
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
  value = "three\n"; files.dirty = true;
  files.cancel(run.cx);
  expect(value).toBe("two\n");
  expect(files.dirty).toBe(false);
});

test("the view: leaving a file with unsaved edits asks first", () => {
  const overlays: any[] = [];
  const Files = loadView({ openOverlay: (spec: any) => { overlays.push(spec); return "o1"; } });
  const files = new Files();
  const { cx } = fakeCx();
  Object.assign(files, { context: { where: {}, gen: 1 }, file: "/srv/a.txt", code: { release() {} }, doc: {}, dirty: true });
  files.back(cx);
  expect(files.file).toBe("/srv/a.txt");
  expect(overlays[0].props.dialog.title).toBe("Discard your edits?");
  files.command("dismiss", cx);
  expect(files.file).toBe("/srv/a.txt");
  files.back(cx);
  files.command("confirm", cx);
  expect(files.file).toBeNull();
  expect(files.dirty).toBe(false);
});
