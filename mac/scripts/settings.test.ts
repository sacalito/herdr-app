import { test, expect } from "bun:test";
import { readFile } from "node:fs/promises";

// What a click in the Settings window writes to settings.json, without a window or a core.
const source = await readFile(new URL("../defaults/frame/settings/main.js", import.meta.url), "utf8");
// settings.json as the mod sees it through readTextFile / writeTextFile.
const disk: {
  raw: string | null;
  writes: number;
  fail?: string;
  readFail?: string;
  race?: string;
  beforeWrite?: () => Promise<void>;
  toasts: any[];
} = { raw: null, writes: 0, toasts: [] };

function resetDisk(raw: string | null, { fail, readFail, race }: Pick<typeof disk, "fail" | "readFail" | "race"> = {}) {
  Object.assign(disk, { raw, writes: 0, fail, readFail, race, beforeWrite: undefined, toasts: [] });
  shown.name = "example";
}

function delayNextWrite() {
  let signalStarted!: () => void;
  let release!: () => void;
  const started = new Promise<void>((resolve) => { signalStarted = resolve; });
  const released = new Promise<void>((resolve) => { release = resolve; });
  disk.beforeWrite = () => {
    disk.beforeWrite = undefined;
    signalStarted();
    return released;
  };
  return { started, release };
}
const shown = {
  name: "example",
  options: {
    zebra: { kind: "switch", label: "Zebra", default: false },
    apple: { kind: "switch", label: "Apple", default: true },
    mode: { kind: "choice", label: "Sidebar button", default: "rail", choices: [
      { value: "rail", label: "Rail" }, { value: "hide", label: "Hide" },
    ] },
  },
};
const element: any = new Proxy({}, {
  get: () => () => element,
});
type Rendered = {
  items: (Rendered | string)[];
  id?: string;
  click?: (event: unknown, cx: unknown) => void;
};

function recordElement() {
  const node: Rendered = { items: [] };
  const proxy: any = new Proxy(node, {
    get(target, method) {
      if (method in target || method === "id" || method === "click") {
        if (method === "id" && !target.id) return (id: string) => { target.id = id; return proxy; };
        return Reflect.get(target, method);
      }
      if (method === "child") return (item: Rendered | string) => { node.items.push(item); return proxy; };
      if (method === "children") return (items: Rendered[]) => { node.items.push(...items); return proxy; };
      if (method === "when") return (yes: boolean, build: (el: Rendered) => void) => { if (yes) build(proxy); return proxy; };
      if (method === "on_click") return (action: Rendered["click"]) => { node.click = action; return proxy; };
      return () => proxy;
    },
  });
  return proxy;
}

function* renderedItems(node: Rendered | string): Iterable<Rendered | string> {
  yield node;
  if (typeof node !== "string") for (const child of node.items) yield* renderedItems(child);
}

function control(tree: Rendered | string, id: string) {
  return Array.from(renderedItems(tree)).find((item): item is Rendered => typeof item !== "string" && item.id === id);
}

function activeLayout(tree: Rendered, name: string) {
  const tile = `st-l-${name}`;
  const section = tree.items.find((item) => control(item, tile));
  expect(section).toBeDefined();
  return section!;
}

let record = false;
let platform = "linux";
let wslList: { code: number; stdout: string; stderr: string } | Error;
const commands: string[] = [];
let otherLayouts: Record<string, { title?: string }> = {};
const makeElement = () => record ? recordElement() : element;
let unavailable: Record<string, unknown> = {};
// Sac Herd: a host (hub.env + the shim) and this Mac's own core, for the Machines tests at the end.
let hubWorld: ReturnType<typeof makeHubWorld> | null = null;
const values: Record<string, any> = {
  View: class {},
  div: makeElement,
  h_flex: makeElement,
  v_flex: makeElement,
  svg: makeElement,
  Popup: { new: makeElement },
  Input: { new: makeElement },
  window: () => ({ platform }),
  updates: () => hubWorld?.updates ?? ({ core: { version: "0.1.22" } }),
  home: () => "/Users/me",
  hc: async (args: string[]) => hubWorld ? hubWorld.hc(args) : ({ code: 0, stdout: '{"machines":[]}', stderr: "" }),
  exec: async (command: string, args: string[], options: any) => {
    if (hubWorld) return hubWorld.exec(command, args, options);
    if (wslList instanceof Error) throw wslList;
    return wslList;
  },
  layout: () => otherLayouts[shown.name] ?? shown,
  layouts: () => ["example", ...Object.keys(otherLayouts)],
  run: (cmd: string, args: { name: string }) => {
    commands.push(cmd);
    if (cmd === "layout.switch") shown.name = args.name;
  },
  layoutOptions: () => ({}),
  unavailableLayoutOptions: () => unavailable,
  shared: () => shown.name,
  appHome: () => "/home",
  notify: (n: any) => { disk.toasts.push(n); },
  readTextFile: async (path: string) => {
    if (hubWorld) return hubWorld.files[path] ?? null;
    if (disk.readFail) throw new Error(disk.readFail);
    return disk.raw;
  },
  writeTextFile: async (_path: string, text: string, expected: string | null) => {
    if (hubWorld) {
      if ((hubWorld.files[_path] ?? null) !== expected) throw new Error("changed since read");
      hubWorld.files[_path] = text;
      hubWorld.written.push(_path);
      return;
    }
    disk.writes++;
    if (disk.beforeWrite) await disk.beforeWrite();
    if (disk.fail) throw new Error(disk.fail);
    if (disk.race !== undefined) {
      disk.raw = disk.race;
      disk.race = undefined;
    }
    if (expected !== disk.raw) throw new Error("changed since read");
    disk.raw = text;
  },
};
const names = [...source.matchAll(/^import \{([^}]*)\}/gm)].flatMap(m => m[1].split(",").map(n => n.trim()));
const args = names.map(name => values[name] ?? (() => undefined));
const Settings = new Function(...names, source.replace(/^import .*;\n/gm, "").replace("export default class Settings", "return class Settings"))(...args);

function settled(invoke: (cx: unknown) => void) {
  return new Promise<void>((done) => {
    invoke({ spawn: (task: (cx: unknown) => Promise<void>) => task({ notify: done }) });
  });
}

async function change(raw: string | null, edit: (q: Record<string, any>) => void, fail?: string, readFail?: string) {
  resetDisk(raw, { fail, readFail });
  const view = new Settings();
  await settled((cx) => view.change(edit, cx));
  return { view, toasts: disk.toasts };
}

test("unavailable positions keep their row, explain why, and cannot be clicked", () => {
  record = true;
  unavailable = {
    zebra: { blocked: { off: ["usage"] }, active: "on" },
    mode: { blocked: { hide: ["panel"] }, active: "rail" },
  };
  try {
    const view = new Settings();
    const tree = view.layoutOptionRows({});
    const strings = [...renderedItems(tree)].filter((item) => typeof item === "string");
    expect(strings).toContain("Zebra");
    expect(strings).toContain("Requires mod: usage.");
    expect(strings).toContain("Requires mod: panel.");
    expect(control(tree, "st-opt-zebra-0")).toBeDefined();
    expect(control(tree, "st-opt-zebra-0")?.click).toBeUndefined();
    expect(control(tree, "st-opt-zebra-1")?.click).toBeFunction();
    expect(control(tree, "st-opt-mode-0")?.click).toBeFunction();
    expect(control(tree, "st-opt-mode-1")?.click).toBeUndefined();
  } finally {
    record = false;
    unavailable = {};
  }
});

test("a change writes settings.json, keeping what else it holds", async () => {
  const { view, toasts } = await change('{"font_size": 15}', (q) => { q.wsl = "Ubuntu"; });
  expect(JSON.parse(disk.raw!)).toEqual({ font_size: 15, wsl: "Ubuntu" });
  expect(view.person).toEqual({ font_size: 15, wsl: "Ubuntu" });
  expect(toasts).toEqual([]);
});

type Choice = (value: string, cx: unknown) => void;

function captureChoice(view: InstanceType<typeof Settings>, render: () => void) {
  let choose!: Choice;
  view.layoutOptionPicker = (_t: unknown, _id: string, _options: unknown, _selected: unknown, action: Choice) => {
    choose = action;
    return element;
  };
  render();
  return (value: string) => settled((cx) => choose(value, cx));
}

async function clickFirstOption(raw: string, race?: string, clicks = 1) {
  resetDisk(raw, { race });
  const view = new Settings();
  const labels: string[] = [];
  const actions: ((event: unknown, cx: unknown) => void)[] = [];
  view.row = (_t: unknown, label: string) => { labels.push(label); return element; };
  view.toggle = (_t: unknown, _id: string, _on: boolean, action: (event: unknown, cx: unknown) => void) => {
    actions.push(action);
    return element;
  };
  captureChoice(view, () => view.layoutOptionRows({}));
  expect(labels).toEqual(["Zebra", "Apple", "Sidebar button"]);
  await Promise.all(Array.from({ length: clicks }, () => settled((cx) => actions[0](null, cx))));
}

function layoutChoice(view: InstanceType<typeof Settings>) {
  view.row = () => element;
  view.toggle = () => element;
  return captureChoice(view, () => view.layoutOptionRows({}));
}

test("Look offers no layout to pick: only the one layout's options", () => {
  resetDisk(null);
  otherLayouts = { "other-0": { title: "Other 0" } };
  record = true;
  try {
    const view = new Settings();
    expect((view as any).layoutPicker).toBeUndefined();
    const group = view.layoutOptionsGroup({});
    expect(Array.from(renderedItems(group))).toContain("Zebra");
    expect(control(group, "st-opt-zebra")).toBeDefined();
    expect(control(group, "st-l-example")).toBeUndefined();
    expect(control(group, "st-l-other-0")).toBeUndefined();
    expect(Array.from(renderedItems(group))).not.toContain("Other layouts");
    expect(commands).not.toContain("layout.switch");
  } finally {
    record = false;
    otherLayouts = {};
  }
});

test("an option click can save when settings.json is empty", async () => {
  resetDisk("");
  await layoutChoice(new Settings())("hide");
  expect(JSON.parse(disk.raw!)).toEqual({ layouts: { example: { mode: "hide" } } });
  expect(disk.toasts).toEqual([]);
});

test("overlapping clicks keep the layout each control was rendered for", async () => {
  resetDisk('{"layouts":{"example":{"mode":"rail"},"other":{"mode":"hide"}},"keep":1}');
  const view = new Settings();
  const example = layoutChoice(view);
  const write = delayNextWrite();
  const pending = example("hide");
  await write.started;
  shown.name = "other";
  const other = layoutChoice(view);
  const second = other("rail");
  write.release();
  await Promise.all([pending, second]);
  expect(JSON.parse(disk.raw!)).toEqual({ layouts: { example: { mode: "hide" }, other: { mode: "rail" } }, keep: 1 });
  expect(disk.toasts).toEqual([]);
});

test("an option click retries a conflict and preserves unrelated choices", async () => {
  const raw = '{"layouts":{"example":{"retired":"keep"},"other":{"mode":"full"}},"outside":1}';
  const raced = '{"layouts":{"example":{"retired":"keep"},"other":{"mode":"full"}},"outside":2}';
  await clickFirstOption(raw, raced);
  expect(disk.writes).toBe(2);
  expect(JSON.parse(disk.raw!)).toEqual({
    layouts: { example: { retired: "keep", zebra: true }, other: { mode: "full" } },
    outside: 2,
  });
  expect(disk.toasts).toEqual([]);
});

test("two switch clicks before reload flip the latest saved value twice", async () => {
  await clickFirstOption('{"layouts":{"example":{"zebra":"retired","keep":1}}}', undefined, 2);
  expect(JSON.parse(disk.raw!)).toEqual({ layouts: { example: { zebra: false, keep: 1 } } });
  expect(disk.writes).toBeGreaterThanOrEqual(2);
  expect(disk.toasts).toEqual([]);
});

test("an option click leaves malformed settings maps alone", async () => {
  for (const raw of ['{"layouts":[]}', '{"layouts":{"example":[]}}']) {
    await clickFirstOption(raw);
    expect(disk.raw).toBe(raw);
    expect(disk.writes).toBe(0);
    expect(disk.toasts[0].body).toContain("must be an object");
  }
});

test("a broken settings.json is never written over, and says so", async () => {
  for (const raw of ['{"font_size": 15, "theme": "x",}', "null", "[]", "42", "{broken"]) {
    const { toasts } = await change(raw, (q) => { q.wsl = "Ubuntu"; });
    expect(disk.writes).toBe(0);
    expect(toasts).toEqual([{ title: "settings.json has errors: fix it first", level: "error" }]);
  }
});

test("a write that keeps failing is reported, not dropped", async () => {
  const { view, toasts } = await change("{}", (q) => { q.wsl = "Ubuntu"; }, "disk full");
  expect(disk.writes).toBe(3);
  expect(toasts).toEqual([{ title: "Not saved to settings.json", body: "disk full", level: "error" }]);
  expect(view.person?.wsl).toBeUndefined();
});

test("a settings.json that can't be read, or an edit that throws, says why", async () => {
  const unread = await change("{}", (q) => { q.wsl = "Ubuntu"; }, undefined, "permission denied");
  expect(disk.writes).toBe(0);
  expect(unread.toasts).toEqual([{ title: "Cannot read settings.json", body: "permission denied", level: "error" }]);

  const thrown = await change("{}", () => { throw new Error("no such section"); });
  expect(disk.writes).toBe(0);
  expect(thrown.toasts).toEqual([{ title: "Cannot read settings.json", body: "no such section", level: "error" }]);
});

test("the single-click links switch writes click_links: false, and removes it when turned back on", async () => {
  record = true;
  try {
    resetDisk('{"keep":1}');
    const view = new Settings();
    const click = (on: boolean) => settled((cx) => control(view.clickLinksRow({}, on), "st-click_links")!.click!({}, cx));
    const strings = [...renderedItems(view.clickLinksRow({}, true))].filter((item) => typeof item === "string");
    expect(strings).toContain("Open links with a single click");
    await click(true);
    expect(JSON.parse(disk.raw!)).toEqual({ keep: 1, click_links: false });
    await click(false);
    expect(JSON.parse(disk.raw!)).toEqual({ keep: 1 });
    expect(disk.toasts).toEqual([]);
  } finally {
    record = false;
  }
});

test("Settings surfaces distro list failures and recovers without losing the selected distro", async () => {
  const view = new Settings();
  view.person = { wsl: "Ubuntu" };
  view.wslDistros = [];
  platform = "windows";
  try {
    wslList = new Error("wsl.exe unavailable");
    await view.loadMachines();
    expect(view.wslListError).toContain("Couldn't list WSL distros: Error: wsl.exe unavailable");
    expect(view.person.wsl).toBe("Ubuntu");
    wslList = { code: 1, stdout: "", stderr: "WSL is starting" };
    await view.loadMachines();
    expect(view.wslListError).toContain("WSL is starting");
    wslList = { code: 0, stdout: "Ubuntu\r\n日本語\r\nubuntu\r\ndocker-desktop\r\n", stderr: "" };
    await view.loadMachines();
    expect(view.wslListError).toBeNull();
    expect(view.wslDistros).toEqual(["Ubuntu", "日本語"]);
  } finally {
    platform = "linux";
  }
});

test("Settings WSL Restart runs app.restart without requesting an update", () => {
  const view = new Settings();
  view.person = { wsl: "Ubuntu" };
  view.wslDistros = ["Ubuntu"];
  view.machineList = [];
  commands.length = 0;
  record = true;
  platform = "windows";
  try {
    const restart = control(view.machines({}), "st-wsl-restart");
    expect(restart?.click).toBeFunction();
    restart!.click!(null, {});
    expect(commands).toEqual(["app.restart"]);
  } finally {
    record = false;
    platform = "linux";
  }
});

test("Settings saves the chosen distro at once and keeps what else settings.json holds", async () => {
  resetDisk('{"font":"Geist","core":"/home/Name With Space/hc"}');
  const view = new Settings();
  view.handle = { focus() {} };
  await view.load();
  await settled((cx) => view.selectWsl("Ubuntu", cx));
  const expected = { font: "Geist", core: "/home/Name With Space/hc", wsl: "Ubuntu" };
  expect(view.person).toEqual(expected);
  expect(JSON.parse(disk.raw!)).toEqual(expected);
});

test("Settings saves Windows as no distro", async () => {
  resetDisk('{"font":"Geist","wsl":"Ubuntu"}');
  const view = new Settings();
  view.handle = { focus() {} };
  await view.load();
  await settled((cx) => view.selectWsl(null, cx));
  expect(view.person).toEqual({ font: "Geist" });
  expect(JSON.parse(disk.raw!)).toEqual({ font: "Geist" });
});

// Sac Herd: sizes typed in (app text as a percent = zoom, terminal font in px).
async function typeSize(raw: string, key: "zoom" | "font_size", shown: string, typed: string) {
  resetDisk(raw);
  const view = new Settings();
  view.sizeInputs = { [key]: { state: { value: () => typed }, focused: false, shown } };
  let saving: Promise<void> | undefined;
  view.applySize(key, { notify() {}, spawn: (task: (cx: unknown) => Promise<void>) => { saving = task({ notify() {} }); } });
  await saving;
  // The field forgets what it showed, so the next render fills in the saved size.
  expect(view.sizeInputs[key].shown).toBeNull();
  return JSON.parse(disk.raw!);
}

test("a typed app text size saves zoom as a percent, inside 50 to 300", async () => {
  expect(await typeSize('{"zoom":1,"font_size":15}', "zoom", "100", "137")).toEqual({ zoom: 1.37, font_size: 15 });
  expect(await typeSize('{"zoom":1}', "zoom", "100", "125%")).toEqual({ zoom: 1.25 });
  expect(await typeSize('{"zoom":1}', "zoom", "100", "999")).toEqual({ zoom: 3 });
  expect(await typeSize('{"zoom":1}', "zoom", "100", "7")).toEqual({ zoom: 0.5 });
});

test("a typed terminal text size saves font_size in px, inside 8 to 32, and leaves zoom alone", async () => {
  expect(await typeSize('{"zoom":1.2}', "font_size", "14", "17")).toEqual({ zoom: 1.2, font_size: 17 });
  expect(await typeSize('{"zoom":1.2}', "font_size", "14", "15.6")).toEqual({ zoom: 1.2, font_size: 16 });
  expect(await typeSize('{"zoom":1.2}', "font_size", "14", "90")).toEqual({ zoom: 1.2, font_size: 32 });
});

test("a typed size that isn't a number, or is the one shown, writes nothing", async () => {
  for (const [key, shown, typed] of [["zoom", "100", "abc"], ["zoom", "100", ""], ["zoom", "100", "0"], ["zoom", "120", "120"], ["font_size", "14", "14"]] as const) {
    expect(await typeSize('{"zoom":1.2}', key, shown, typed)).toEqual({ zoom: 1.2 });
    expect(disk.writes).toBe(0);
  }
});

// Sac Herd: Settings > Machines with a host ------------------------------------------------------------------

const SHIM = "/Applications/Sac Herd.app/Contents/Resources/sacherd-hub-core";
const HUB_ENV = "/Users/me/.config/sacherd/hub.env";
const NOTES = "/home/hub-machines.json";
const NEW_KEY = "cannot reach it: Host key verification failed.";
type M = { name: string; target: string; state?: string; version?: string; temporary?: boolean };

// The host's core behind the shim, and this Mac's own core: `machine ls/add/rm`, as the real ones answer.
function makeHubWorld({ host = [] as M[], mac = [] as M[], unreachable = {} as Record<string, string>, env = "SACHERD_HUB=user@host\nSACHERD_HUB_CONTAINER=herdr-web\n" as string | null, hubMode = false } = {}) {
  const core = (list: M[], log: string[][], fail: Record<string, string>) => (args: string[]) => {
    log.push(args);
    const [a, b, c, , name] = args;
    if (a === "--version") return { code: 0, stdout: "hc 0.1.23\n", stderr: "" };
    if (a !== "machine") return { code: 2, stdout: "", stderr: `unexpected ${args.join(" ")}` };
    if (b === "ls") return { code: 0, stdout: JSON.stringify({ machines: list }), stderr: "" };
    if (b === "add") {
      if (fail[c]) return { code: 1, stdout: JSON.stringify({ error: { kind: "auth_failed", message: fail[c] } }), stderr: "" };
      list.push({ name, target: c, state: "connected", version: "0.1.23" });
      return { code: 0, stdout: "{}", stderr: "" };
    }
    if (b === "rename") {
      const [, , from, to] = args;
      const m = list.find((x) => x.name === from);
      if (!m) return { code: 1, stdout: JSON.stringify({ error: { message: `no machine ${from}` } }), stderr: "" };
      if (fail[`rename:${from}`]) return { code: 1, stdout: JSON.stringify({ error: { message: fail[`rename:${from}`] } }), stderr: "" };
      if (list.some((x) => x.name === to)) return { code: 1, stdout: JSON.stringify({ error: { message: `${to} is already a machine here` } }), stderr: "" };
      m.name = to;
      return { code: 0, stdout: "{}", stderr: "" };
    }
    if (b === "rm") {
      const i = list.findIndex((m) => m.name === c);
      if (i < 0) return { code: 1, stdout: JSON.stringify({ error: { message: `no machine ${c}` } }), stderr: "" };
      list.splice(i, 1);
      return { code: 0, stdout: "{}", stderr: "" };
    }
    return { code: 2, stdout: "", stderr: "unexpected" };
  };
  const world = {
    host, mac, hostCalls: [] as string[][], macCalls: [] as string[][], timeouts: [] as number[], written: [] as string[],
    hostDown: null as string | null,
    files: {} as Record<string, string | null>,
    updates: { core: { version: "0.1.23" }, hub: hubMode ? "herdr-core runs on your hub (host)" : null, hub_shim: SHIM } as any,
    hc: async (args: string[]) => macCore(args),
    sshCalls: [] as string[][],
    exec: async (command: string, args: string[], options: any) => {
      if (command === "ssh") {
        // ssh remembers a new host's key (accept-new), whether or not the login then works.
        world.sshCalls.push(args);
        const target = args.includes("-p") ? `${args.at(-2)}:${args[args.indexOf("-p") + 1]}` : args.at(-2)!;
        if (unreachable[target] === NEW_KEY) delete unreachable[target];
        return { code: 255, stdout: "", stderr: "Permission denied (publickey)" };
      }
      expect(command).toBe(SHIM);
      world.timeouts.push(options?.timeout);
      if (world.hostDown) { world.hostCalls.push(args); return { code: 255, stdout: "", stderr: world.hostDown }; }
      return hostCore(args);
    },
  };
  if (env !== null) world.files[HUB_ENV] = env;
  const hostCore = core(host, world.hostCalls, {});
  const macCore = core(mac, world.macCalls, unreachable);
  return world;
}

// A Settings view on Machines, without a window: tasks started with cx.spawn are awaited by `idle()`.
function machinesView(world: ReturnType<typeof makeHubWorld>) {
  hubWorld = world;
  const tasks: Promise<unknown>[] = [];
  const cx: any = { notify() {}, spawn: (task: (cx: unknown) => Promise<unknown>) => { tasks.push(task(cx)); } };
  const view: any = new Settings();
  const field = () => { let v = ""; return { state: { value: () => v, set_value: (x: string) => { v = x; }, focus() {} }, focused: false }; };
  Object.assign(view, {
    section: "machines", person: {}, handle: { focus() {} }, machineList: null, machineBusy: {}, machineResults: {}, machineEdit: null, machineNotice: null,
    hub: null, hostList: null, hostError: null, hostAt: 0, here: {}, hubNotes: { from_host: [], skip_here: [] }, hubNotesRaw: null,
    hostForm: null, hostTest: null, hostAsk: null, addForm: null, wslDistros: [],
    fields: { hostName: field(), hostTarget: field(), hostContainer: field(), hostKey: field(), addTarget: field(), addName: field() },
    renameInput: { value: () => "", set_value() {}, set_selected_range() {}, focus() {} },
  });
  const idle = async () => { while (tasks.length) await tasks.shift(); };
  const open = async (force = true) => { view.refreshMachines(cx, force); await idle(); };
  const texts = () => {
    record = true;
    try {
      const tree = view.machines(new Proxy({}, { get: (_t, name) => String(name) }));
      return { tree, strings: [...renderedItems(tree)].filter((i): i is string => typeof i === "string") };
    } finally { record = false; }
  };
  const click = async (id: string) => {
    const c = control(texts().tree, id);
    expect(c?.click, id).toBeFunction();
    c!.click!({}, cx);
    await idle();
  };
  return { view, cx, idle, open, texts, click };
}

const hostMachines = (): M[] => [
  { name: "alpha", target: "user@alpha", state: "connected", version: "0.1.23" },
  { name: "beta", target: "user@beta", state: "connected", version: "0.1.23" },
  { name: "gamma", target: "user@gamma", state: "unreachable", version: "0.1.23" },
  { name: "delta", target: "user@delta", state: "connected", version: "0.1.23" },
  { name: "sandbox", target: "user@tmp", state: "connected", temporary: true },
];

test("machines: the host's list and this Mac's are two groups, each host machine with both states", async () => {
  const world = makeHubWorld({
    host: hostMachines(),
    mac: [
      { name: "alpha", target: "user@alpha", state: "connected", version: "0.1.23" },
      { name: "beta", target: "user@beta", state: "connecting" },
      { name: "gamma", target: "user@gamma", state: "unreachable" },
      { name: "laptop", target: "me@laptop", state: "connected", version: "0.1.23" },
      { name: "old", target: "user@old", state: "connected", version: "0.1.23" },
    ],
    unreachable: { "user@delta": "Permission denied (publickey)" },
  });
  world.files[NOTES] = JSON.stringify({ from_host: ["old"], skip_here: [] });
  try {
    const s = machinesView(world);
    await s.open();
    const { tree, strings } = s.texts();
    expect(strings).toContain("Host user@host");
    expect(strings).toContain("This Mac");
    expect(strings.some((x) => x.startsWith('"This computer" is this Mac'))).toBe(true);
    // Host group: state on the host, then state on this Mac.
    expect(strings).toContain("user@alpha · on the host: connected · hc 0.1.23");
    expect(strings).toContain("user@gamma · on the host: unreachable · hc 0.1.23");
    const here = (name: string) => [...renderedItems(control(tree, `st-h-here-state-${name}`)!)].filter((i) => typeof i === "string");
    expect(here("alpha")).toEqual(["this Mac: connected here"]);
    expect(here("beta")).toEqual(["this Mac: connecting"]);
    expect(here("gamma")).toEqual(["this Mac: not reachable from this Mac"]);
    expect(here("delta")).toEqual(["this Mac: not reachable from this Mac"]);
    expect([...renderedItems(control(tree, "st-h-reason-delta")!)]).toContain("Permission denied (publickey)");
    expect(control(tree, "st-h-retry-delta")?.click).toBeFunction();
    expect(control(tree, "st-h-sandbox")).toBeUndefined();
    // This Mac group: only what the host doesn't list; one that left the host says so and can be removed.
    for (const name of ["alpha", "beta", "gamma", "delta"]) expect(control(tree, `st-m-rm-${name}`)).toBeUndefined();
    expect(control(tree, "st-m-rm-laptop")?.click).toBeFunction();
    expect(control(tree, "st-m-note-laptop")).toBeUndefined();
    expect([...renderedItems(control(tree, "st-m-note-old")!)]).toContain("not on the host any more");
    expect(control(tree, "st-m-rm-old")?.click).toBeFunction();
    // The host was only read, with a timeout.
    expect(world.hostCalls).toEqual([["machine", "ls", "--json"]]);
    expect(world.timeouts).toEqual([20000]);
    expect(JSON.parse(world.files[NOTES]!).from_host.sort()).toEqual(["alpha", "beta", "delta", "gamma", "old"]);
  } finally { hubWorld = null; }
});

test("machines: every host machine is added to this Mac directly, once; a failure stays until Try again", async () => {
  const world = makeHubWorld({ host: hostMachines().slice(0, 3), unreachable: { "user@gamma": "ssh: connect to host gamma: Operation timed out" } });
  try {
    const s = machinesView(world);
    await s.open();
    const adds = () => world.macCalls.filter((a) => a[1] === "add");
    expect(adds()).toEqual([
      ["machine", "add", "user@alpha", "--name", "alpha", "--json"],
      ["machine", "add", "user@beta", "--name", "beta", "--json"],
      ["machine", "add", "user@gamma", "--name", "gamma", "--json"],
    ]);
    expect(world.mac.map((m) => m.name)).toEqual(["alpha", "beta"]);
    expect(s.view.hereState(world.host[2])).toMatchObject({ kind: "unreachable", text: "not reachable from this Mac", reason: "ssh: connect to host gamma: Operation timed out", retry: true });
    // The 3 s refresh and a forced one don't try again (no tight loop), and the host isn't asked every tick.
    await s.open(false);
    await s.open(false);
    expect(world.hostCalls.length).toBe(1);
    await s.open(true);
    expect(adds().length).toBe(3);
    // Try again is one more try; once the machine answers it is "connected here".
    await s.click("st-h-retry-gamma");
    expect(adds().length).toBe(4);
    world.mac.push({ name: "gamma", target: "user@gamma", state: "connected" });
    await s.open(true);
    expect(s.view.hereState(world.host[2])).toMatchObject({ kind: "connected", text: "connected here" });
    // Nothing was ever written on the host.
    expect(world.hostCalls.every((a) => a.join(" ") === "machine ls --json")).toBe(true);
    // A machine that leaves the host stays on this Mac, marked.
    world.host.splice(0, 1);
    await s.open(true);
    expect(world.mac.map((m) => m.name)).toContain("alpha");
    expect([...renderedItems(control(s.texts().tree, "st-m-note-alpha")!)]).toContain("not on the host any more");
    expect(world.macCalls.some((a) => a[1] === "rm")).toBe(false);
  } finally { hubWorld = null; }
});

test("machines: a host key this Mac has never seen is accepted once (accept-new), without a prompt", async () => {
  const world = makeHubWorld({
    host: [{ name: "fresh", target: "user@fresh:2222", state: "connected" }, { name: "locked", target: "user@locked", state: "connected" }],
    unreachable: { "user@fresh:2222": NEW_KEY, "user@locked": "Permission denied (publickey)" },
  });
  try {
    const s = machinesView(world);
    await s.open();
    expect(world.sshCalls).toEqual([["-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=accept-new", "-o", "ConnectTimeout=10", "-p", "2222", "--", "user@fresh", "true"]]);
    expect(world.macCalls.filter((a) => a[1] === "add").map((a) => a[2])).toEqual(["user@fresh:2222", "user@fresh:2222", "user@locked"]);
    expect(world.mac.map((m) => m.name)).toEqual(["fresh"]);
    expect(s.view.hereState(world.host[1])).toMatchObject({ kind: "unreachable", reason: "Permission denied (publickey)" });
    expect(await s.view.acceptHostKey("-oProxyCommand=x")).toBe(false);
    expect(world.sshCalls.length).toBe(1);
  } finally { hubWorld = null; }
});

test("machines: a host that doesn't answer shows why and changes nothing here", async () => {
  const world = makeHubWorld({ host: hostMachines(), mac: [{ name: "alpha", target: "user@alpha", state: "connected" }] });
  world.hostDown = "ssh: connect to host: Connection refused";
  try {
    const s = machinesView(world);
    await s.open();
    const { strings, tree } = s.texts();
    expect(strings).toContain("Couldn't read the host's machines: ssh: connect to host: Connection refused");
    expect(world.macCalls.every((a) => a[1] === "ls")).toBe(true);
    // Its machines can't be told apart yet: all of this Mac's show under This Mac, none marked.
    expect(control(tree, "st-m-rm-alpha")?.click).toBeFunction();
    expect(control(tree, "st-m-note-alpha")).toBeUndefined();
  } finally { hubWorld = null; }
});

test("machines: Add a machine asks where; on the host adds there, then here directly", async () => {
  const world = makeHubWorld({ host: hostMachines().slice(0, 1), mac: [{ name: "alpha", target: "user@alpha", state: "connected" }] });
  try {
    const s = machinesView(world);
    await s.open();
    await s.click("st-m-add");
    expect(commands).not.toContain("mod.open");
    let { tree, strings } = s.texts();
    expect(strings).toContain("On the host");
    expect(strings).toContain("Only on this Mac");
    expect(s.view.addForm.where).toBe("host");
    // Nothing typed: nothing runs.
    await s.click("st-add-go");
    expect(s.view.addForm.error).toContain("user@host");
    expect(world.hostCalls.length).toBe(1);
    s.view.fields.addTarget.state.set_value(" user@new:2222 ");
    await s.click("st-add-go");
    expect(world.hostCalls.at(-2)).toEqual(["machine", "add", "user@new:2222", "--name", "new", "--json"]);
    expect(world.macCalls.filter((a) => a[1] === "add")).toEqual([["machine", "add", "user@new:2222", "--name", "new", "--json"]]);
    expect(s.view.addForm).toBeNull();
    expect(s.view.machineNotice).toBe("Added new on the host and on this Mac.");
    expect(world.host.map((m) => m.name)).toEqual(["alpha", "new"]);
    expect(world.mac.map((m) => m.name)).toEqual(["alpha", "new"]);

    // Only on this Mac: the host is not asked to add anything.
    const before = world.hostCalls.filter((a) => a[1] === "add").length;
    await s.click("st-m-add");
    await s.click("st-add-where-mac");
    s.view.fields.addTarget.state.set_value("me@laptop");
    s.view.fields.addName.state.set_value("laptop");
    ({ tree } = s.texts());
    expect([...renderedItems(control(tree, "st-add-go")!)]).toContain("Add on this Mac");
    await s.click("st-add-go");
    expect(world.hostCalls.filter((a) => a[1] === "add").length).toBe(before);
    expect(world.macCalls.at(-2)).toEqual(["machine", "add", "me@laptop", "--name", "laptop", "--json"]);
    expect(world.host.map((m) => m.name)).toEqual(["alpha", "new"]);
    expect(s.view.machineNotice).toBe("Added laptop on this Mac only.");
    expect(control(s.texts().tree, "st-m-rm-laptop")?.click).toBeFunction();
  } finally { hubWorld = null; commands.length = 0; }
});

test("machines: added on the host but not reachable from this Mac, and a host that refuses", async () => {
  const world = makeHubWorld({ unreachable: { "user@far": "Permission denied (publickey)" } });
  try {
    const s = machinesView(world);
    await s.open();
    s.view.addForm = { where: "host" };
    s.view.addMachine({ target: "user@far", name: "far", where: "host" }, s.cx);
    await s.idle();
    expect(world.host.map((m) => m.name)).toEqual(["far"]);
    expect(world.mac).toEqual([]);
    expect(s.view.machineNotice).toBe("Added far on the host. Not reachable from this Mac: Permission denied (publickey)");
    expect(s.view.hereState(world.host[0])).toMatchObject({ kind: "unreachable", retry: true });
    // The host refuses: this Mac is not touched, the form stays with the reason.
    world.hostDown = "ssh: connect to host: Connection refused";
    const adds = world.macCalls.filter((a) => a[1] === "add").length;
    s.view.addForm = { where: "host" };
    s.view.addMachine({ target: "user@other", name: "", where: "host" }, s.cx);
    await s.idle();
    expect(s.view.addForm.error).toBe("The host couldn't add it: ssh: connect to host: Connection refused");
    expect(world.macCalls.filter((a) => a[1] === "add").length).toBe(adds);
    // Odd targets never reach a command line.
    for (const target of ["-oProxyCommand=x", "a b", ""]) {
      s.view.addForm = { where: "mac" };
      const calls = world.macCalls.length;
      s.view.addMachine({ target, name: "x", where: "mac" }, s.cx);
      await s.idle();
      expect(world.macCalls.length).toBe(calls);
    }
  } finally { hubWorld = null; }
});

test("machines: remove from the host asks about this Mac; remove from this Mac stays removed", async () => {
  const mk = () => makeHubWorld({
    host: hostMachines().slice(0, 2),
    mac: [{ name: "alpha", target: "user@alpha", state: "connected" }, { name: "beta", target: "user@beta", state: "connected" }],
  });
  let world = mk();
  try {
    let s = machinesView(world);
    await s.open();
    await s.click("st-h-rm-alpha");
    let { tree } = s.texts();
    expect(control(tree, "st-h-rm-host-alpha")?.click).toBeFunction();
    expect(control(tree, "st-h-rm-mac-alpha")?.click).toBeFunction();
    // From the host: host `machine rm`, this Mac untouched until asked.
    await s.click("st-h-rm-host-alpha");
    expect(world.hostCalls.filter((a) => a[1] === "rm")).toEqual([["machine", "rm", "alpha", "--json"]]);
    expect(world.macCalls.some((a) => a[1] === "rm")).toBe(false);
    expect(s.view.hostAsk).toEqual({ name: "alpha", local: "alpha" });
    expect(s.texts().strings).toContain("alpha is off the host. Remove it from this Mac too?");
    expect([...renderedItems(control(s.texts().tree, "st-m-note-alpha")!)]).toContain("not on the host any more");
    await s.click("st-host-ask-rm");
    expect(world.macCalls.filter((a) => a[1] === "rm")).toEqual([["machine", "rm", "alpha"]]);
    expect(world.mac.map((m) => m.name)).toEqual(["beta"]);
    expect(s.view.hostAsk).toBeNull();

    // "Keep it on this Mac" removes nothing here.
    world = mk();
    s = machinesView(world);
    await s.open();
    await s.click("st-h-rm-alpha");
    await s.click("st-h-rm-host-alpha");
    await s.click("st-host-ask-keep");
    expect(world.macCalls.some((a) => a[1] === "rm")).toBe(false);
    expect(world.mac.map((m) => m.name)).toEqual(["alpha", "beta"]);

    // From this Mac only: the host keeps it, and the host list doesn't add it back, now or next time.
    await s.click("st-h-rm-beta");
    await s.click("st-h-rm-mac-beta");
    expect(world.hostCalls.filter((a) => a[1] === "rm").length).toBe(1);
    expect(world.macCalls.filter((a) => a[1] === "rm")).toEqual([["machine", "rm", "beta"]]);
    expect(JSON.parse(world.files[NOTES]!).skip_here).toEqual(["beta"]);
    await s.open(true);
    const again = machinesView(world);
    await again.open();
    expect(world.macCalls.some((a) => a[1] === "add")).toBe(false);
    expect(again.view.hereState(world.host[0])).toMatchObject({ kind: "skipped" });
    // "Add here" takes it back.
    await again.click("st-h-here-beta");
    expect(world.macCalls.filter((a) => a[1] === "add")).toEqual([["machine", "add", "user@beta", "--name", "beta", "--json"]]);
    expect(JSON.parse(world.files[NOTES]!).skip_here).toEqual([]);

    // A host that fails to remove: said on the row, nothing asked.
    world.hostDown = "ssh: connect to host: Connection refused";
    await again.click("st-h-rm-beta");
    await again.click("st-h-rm-host-beta");
    expect(again.view.machineResults.beta.message).toBe("The host didn't remove it: ssh: connect to host: Connection refused");
    expect(again.view.hostAsk).toBeNull();
  } finally { hubWorld = null; }
});

test("machines: the host form writes hub.env only, and Test asks the host for its version", async () => {
  const world = makeHubWorld({ env: null });
  try {
    const s = machinesView(world);
    await s.open();
    expect(world.hostCalls).toEqual([]);
    expect(s.texts().strings).toContain("No host");
    await s.click("st-host-set");
    expect(s.view.fields.hostContainer.state.value()).toBe("herdr-web");
    for (const host of ["", "-oProxyCommand=x", "user@host; rm -rf ~", "user@$(x)"]) {
      s.view.fields.hostTarget.state.set_value(host);
      await s.click("st-host-save");
      expect(s.view.hostForm.error).toContain("user@host");
    }
    s.view.fields.hostTarget.state.set_value("user@host");
    s.view.fields.hostKey.state.set_value("~/.ssh/my key");
    await s.click("st-host-save");
    expect(world.files[HUB_ENV]).toBe("SACHERD_HUB=user@host\nSACHERD_HUB_KEY='/Users/me/.ssh/my key'\nSACHERD_HUB_CONTAINER=herdr-web\nSACHERD_HUB_SSH_OPTS=\"-o StrictHostKeyChecking=accept-new\"\n");
    expect(world.written.filter((p) => p !== NOTES)).toEqual([HUB_ENV]);
    expect(s.view.hostForm).toBeNull();
    expect(world.hostCalls).toEqual([["--version"], ["machine", "ls", "--json"]]);
    expect(s.view.hostTest).toEqual({ ok: true, message: "The host answers: hc 0.1.23" });
    expect(s.texts().strings).toContain("Host user@host");
    // What it wrote reads back the same, and a change keeps the ssh options the file had.
    expect(s.view.parseHubEnv(world.files[HUB_ENV])).toEqual({ host: "user@host", key: "/Users/me/.ssh/my key", container: "herdr-web", opts: "-o StrictHostKeyChecking=accept-new", name: "" });
    expect(s.view.hubEnvText({ host: "box", container: "-", key: "" }, "-o Port=2222").text).toBe("SACHERD_HUB=box\nSACHERD_HUB_SSH_OPTS=\"-o Port=2222\"\n");
    for (const bad of [{ host: "user@host", container: "a b", key: "" }, { host: "user@host", container: "", key: "/k'; x" }]) expect(s.view.hubEnvText(bad, null).error).toBeDefined();
    world.hostDown = "Permission denied (publickey)";
    await s.click("st-host-test");
    expect(s.view.hostTest).toEqual({ ok: false, message: "The host doesn't answer: Permission denied (publickey)" });
  } finally { hubWorld = null; }
});

test("machines: when the app runs on the host itself (hub mode) nothing changes: one list, no host calls", async () => {
  const world = makeHubWorld({ host: hostMachines(), mac: [{ name: "alpha", target: "user@alpha", state: "connected" }], hubMode: true });
  try {
    const s = machinesView(world);
    await s.open();
    const { strings, tree } = s.texts();
    expect(world.hostCalls).toEqual([]);
    expect(world.macCalls).toEqual([["machine", "ls", "--json"]]);
    expect(strings).toContain("Machines");
    expect(strings).not.toContain("This Mac");
    expect(strings.some((x) => x.startsWith("herdr-core runs on your hub (host): this is its machine list"))).toBe(true);
    expect(control(tree, "st-m-rm-alpha")?.click).toBeFunction();
    await s.click("st-m-add");
    expect(commands).toContain("mod.open");
  } finally { hubWorld = null; commands.length = 0; }
});

test("machines: Rename on a host machine renames it on the host, then on this Mac; bad names say why", async () => {
  const world = makeHubWorld({
    host: hostMachines().slice(0, 3),
    mac: [
      { name: "alpha", target: "user@alpha", state: "connected", version: "0.1.23" },
      { name: "beta", target: "user@beta", state: "connected", version: "0.1.23" },
      { name: "laptop", target: "me@laptop", state: "connected", version: "0.1.23" },
    ],
    unreachable: { "user@gamma": "Permission denied (publickey)" },
  });
  world.files[NOTES] = JSON.stringify({ from_host: ["alpha", "beta", "gamma"], skip_here: ["gamma"] });
  try {
    const s = machinesView(world);
    await s.open();
    world.hostCalls.length = 0; world.macCalls.length = 0;
    // Every host row has Rename; the form opens in the row and Cancel changes nothing.
    for (const name of ["alpha", "beta", "gamma"]) expect(control(s.texts().tree, `st-h-rename-${name}`)?.click).toBeFunction();
    await s.click("st-h-rename-alpha");
    expect(s.view.machineEdit).toEqual({ machine: "alpha", action: "rename-host", name: "alpha", error: null });
    expect(control(s.texts().tree, "st-h-rename-form-alpha")).toBeDefined();
    await s.click("st-h-cancel-alpha");
    expect(s.view.machineEdit).toBeNull();
    // Names hc would refuse never leave this Mac: the reason shows under the field.
    await s.click("st-h-rename-alpha");
    for (const [bad, why] of [["", "Type a name."], ["office box", "no spaces"], ["a/b", "letters, digits"], ["-x", "starting with"], ["x".repeat(33), "at most 32"], ["beta", "already a machine there"], ["laptop", "already another machine on this Mac"]]) {
      s.view.machineEdit.name = bad;
      await s.click("st-h-save-alpha");
      expect(s.view.machineEdit?.error, bad).toContain(why);
      expect([...renderedItems(control(s.texts().tree, "st-h-rename-error-alpha")!)].filter((i) => typeof i === "string").join(" ")).toContain(why);
    }
    expect(world.hostCalls).toEqual([]);
    expect(world.macCalls).toEqual([]);
    // A good name: the host first, then this Mac's own core, so the host list doesn't add it again.
    s.view.machineEdit.name = " office ";
    await s.click("st-h-save-alpha");
    expect(world.hostCalls[0]).toEqual(["machine", "rename", "alpha", "office", "--json"]);
    expect(world.macCalls[0]).toEqual(["machine", "rename", "alpha", "office", "--json"]);
    expect(world.macCalls.some((c) => c[1] === "add")).toBe(false);
    expect(world.host.map((m) => m.name)).toEqual(["office", "beta", "gamma"]);
    expect(world.mac.map((m) => m.name)).toEqual(["office", "beta", "laptop"]);
    expect(s.view.machineNotice).toBe("Renamed alpha to office on the host and on this Mac.");
    expect(JSON.parse(world.files[NOTES]!).from_host.sort()).toEqual(["beta", "gamma", "office"]);
    expect(s.view.machineEdit).toBeNull();
    // A machine this Mac doesn't have (removed from it on purpose): the host only, and it stays skipped.
    await s.click("st-h-rename-gamma");
    s.view.machineEdit.name = "attic";
    world.hostCalls.length = 0; world.macCalls.length = 0;
    s.view.renameInput.value = () => "attic";
    s.view.submitRename(s.cx);
    await s.idle();
    expect(world.hostCalls[0]).toEqual(["machine", "rename", "gamma", "attic", "--json"]);
    expect(world.macCalls.filter((c) => c[1] !== "ls")).toEqual([]);
    expect(JSON.parse(world.files[NOTES]!).skip_here).toEqual(["attic"]);
    expect(s.view.machineNotice).toBe("Renamed gamma to attic on the host.");
    // The host refuses: nothing changes here, its words show in the row.
    world.hostDown = "Permission denied (publickey)";
    world.macCalls.length = 0;
    await s.click("st-h-rename-beta");
    s.view.machineEdit.name = "cellar";
    await s.click("st-h-save-beta");
    expect(s.view.machineResults.beta).toEqual({ message: "The host didn't rename it: Permission denied (publickey)", ok: false });
    expect(world.macCalls.filter((c) => c[1] === "rename")).toEqual([]);
    expect(world.mac.map((m) => m.name)).toEqual(["office", "beta", "laptop"]);
  } finally { hubWorld = null; }
});

test("machines: a machine only this Mac has is renamed here only; this Mac's refusal shows after a host rename", async () => {
  const world = makeHubWorld({
    host: hostMachines().slice(0, 1),
    mac: [{ name: "alpha", target: "user@alpha", state: "connected" }, { name: "laptop", target: "me@laptop", state: "connected" }],
    unreachable: { "rename:alpha": "a live terminal is already named office" },
  });
  try {
    const s = machinesView(world);
    await s.open();
    world.hostCalls.length = 0; world.macCalls.length = 0;
    await s.click("st-m-rename-laptop");
    expect(s.view.machineEdit.action).toBe("rename");
    for (const [bad, why] of [["my laptop", "no spaces"], ["alpha", "already a machine there"]]) {
      s.view.machineEdit.name = bad;
      await s.click("st-m-save-laptop");
      expect([...renderedItems(control(s.texts().tree, "st-m-rename-error-laptop")!)].filter((i) => typeof i === "string").join(" ")).toContain(why);
    }
    expect(world.macCalls).toEqual([]);
    s.view.machineEdit.name = "air";
    await s.click("st-m-save-laptop");
    expect(world.macCalls[0]).toEqual(["machine", "rename", "laptop", "air", "--json"]);
    expect(world.hostCalls).toEqual([]);
    expect(s.view.machineNotice).toBe("Renamed laptop to air.");
    // Renamed on the host, refused on this Mac: said plainly; the same target keeps it from being added twice.
    await s.click("st-h-rename-alpha");
    s.view.machineEdit.name = "office";
    await s.click("st-h-save-alpha");
    expect(s.view.machineNotice).toBe("Renamed alpha to office on the host. This Mac still calls it alpha: a live terminal is already named office");
    expect(world.macCalls.some((c) => c[1] === "add")).toBe(false);
    expect(s.texts().strings).toContain("this Mac: connected here (as alpha)");
  } finally { hubWorld = null; }
});

test("machines: the host has a name of its own, kept in hub.env as SACHERD_HUB_NAME", async () => {
  const world = makeHubWorld({ host: hostMachines().slice(0, 1), mac: [{ name: "alpha", target: "user@alpha", state: "connected" }] });
  try {
    const s = machinesView(world);
    await s.open();
    // No name yet: the title is user@host, and "Name it" (or a click on the title) opens the field in place.
    expect(s.texts().strings).toContain("Host user@host");
    expect(s.texts().strings).toContain("Name it");
    await s.click("st-host-name");
    expect(s.view.machineEdit).toEqual({ machine: "", action: "host-name", name: "", error: null });
    for (const bad of ["it's mine", "a$b", "x`y`", 'say "hub"', "back\\slash", "x".repeat(41)]) {
      s.view.machineEdit.name = bad;
      await s.click("st-host-name-save");
      expect(s.view.machineEdit?.error, bad).toBeTruthy();
    }
    expect(world.written.filter((p) => p !== NOTES)).toEqual([]);
    s.view.machineEdit.name = " Office hub ";
    await s.click("st-host-name-save");
    expect(world.files[HUB_ENV]).toBe("SACHERD_HUB=user@host\nSACHERD_HUB_CONTAINER=herdr-web\nSACHERD_HUB_NAME='Office hub'\n");
    expect(s.view.machineEdit).toBeNull();
    // The name is the title, user@host beside it; the host itself was not asked anything.
    const { strings, tree } = s.texts();
    expect(strings).toContain("Office hub");
    expect([...renderedItems(control(tree, "st-host-target")!)]).toContain("Host user@host");
    expect(strings).toContain("Rename");
    expect(world.hostCalls).toEqual([["machine", "ls", "--json"]]);
    // Change host keeps the name (its field is in the form); an emptied name leaves hub.env without the line.
    await s.click("st-host-change");
    expect(s.view.fields.hostName.state.value()).toBe("Office hub");
    await s.click("st-host-save");
    expect(world.files[HUB_ENV]).toBe("SACHERD_HUB=user@host\nSACHERD_HUB_CONTAINER=herdr-web\nSACHERD_HUB_SSH_OPTS=\"-o StrictHostKeyChecking=accept-new\"\nSACHERD_HUB_NAME='Office hub'\n");
    await s.click("st-host-rename");
    s.view.machineEdit.name = "";
    await s.click("st-host-name-save");
    expect(world.files[HUB_ENV]).toBe("SACHERD_HUB=user@host\nSACHERD_HUB_CONTAINER=herdr-web\nSACHERD_HUB_SSH_OPTS=\"-o StrictHostKeyChecking=accept-new\"\n");
    expect(s.texts().strings).toContain("Host user@host");
  } finally { hubWorld = null; }
});

test("Settings has no Privacy section", async () => {
  expect(source).not.toContain("privacy");
  expect(source).not.toContain("telemetry(");
  expect(await Bun.file(new URL("../defaults/frame/settings/shield.svg", import.meta.url)).exists()).toBe(false);
});
