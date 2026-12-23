/// <reference types="node" />
// A made-up Claude Code behind a made-up herdr-core, for the paths a weak link breaks: its input box, its queue, its
// transcript, and links to it that lag, go silent or drop. The agent lives on when a link goes, as the real one does.
import * as bun from "bun:test";
import { base64Encode, concat, utf8Decode, utf8Encode } from "../../../src/core/bytes";
import type { ByteTransport, Profile } from "../../../src/core/contract";
import { FRAME, FrameReader, frame } from "../../../src/core/hc";
import { createSession } from "../../../src/core/session";
import { toLines, turn } from "./claude";

const FILE = "/home/user/.claude/projects/-w/abc-123.jsonl";
const HELLO = JSON.stringify({ jsonrpc: "2.0", id: 0, result: { generation: 1, framed: true, version: "0", core: { id: "c", name: "hub" }, methods: [], features: [] } }) + "\n";
const COLS = 120;
const profile: Profile = { id: "p", name: "home", host: "server-1", port: 22, user: "user", command: "hc connect", transport: "ssh" };
export const ADDRESS = "srv/t1";

export const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
export const until = async (ok: () => boolean, ms = 8_000) => {
  for (const end = performance.now() + ms; !ok(); await wait(10)) if (performance.now() > end) throw new Error(`timed out: ${ok}`);
};

const realNow = Date.now;
let ahead = 0;
/** The clock moves on (Date.now only: timers run as they are) until the returned function is called. */
export const later = (ms: number) => {
  ahead += ms;
  Date.now = () => realNow() + ahead;
  return () => {
    ahead = 0;
    Date.now = realNow;
  };
};

export class FakeAgent {
  box = "";
  /** every text the box ever held */
  boxes: string[] = [""];
  queue: string[] = [];
  working = false;
  /** a question covers the box */
  asking = false;
  /** keys no longer change the box */
  stuck = false;
  /** the messages the agent got */
  got: string[] = [];
  /** keys named (terminal.keys) */
  pressed: string[] = [];
  sends = 0;
  /** hc waits this long before it types a terminal.send */
  quiet = 100;
  private file = utf8Encode(toLines(turn(1)));
  private n = 0;
  readonly watchers = new Set<() => void>();

  changed() {
    for (const w of this.watchers) w();
  }
  private setBox(s: string) {
    if (this.stuck) return;
    this.box = s;
    this.boxes.push(s);
    this.changed();
  }
  type(keys: string) {
    let s = this.box;
    for (const k of keys.match(/\x1b\r|[\s\S]/g) ?? []) {
      if (k === "\x1b\r") s += "\n";
      else if (k === "\x15") s = s.slice(0, s.lastIndexOf("\n") + 1);
      else if (k === "\x7f") s = s.slice(0, -1);
      else s += k;
    }
    this.setBox(s);
  }
  /** what a turn's end does with the queue, and ctrl+enter */
  take(texts = this.queue.splice(0)) {
    for (const text of texts) {
      this.got.push(text);
      const entry = { type: "user", uuid: `m-${++this.n}`, isSidechain: false, message: { role: "user", content: text } };
      this.file = concat([this.file, utf8Encode(toLines([{ ...entry, timestamp: new Date(Date.now()).toISOString() }]))]);
    }
    this.changed();
  }
  press(key: string) {
    this.pressed.push(key);
    if (key !== "enter" && key !== "ctrl+enter") return;
    const text = this.box;
    if (text) {
      this.setBox("");
      this.queue.push(text);
    }
    if (!this.working || key === "ctrl+enter") this.take();
    else this.changed();
  }
  async send(text: string) {
    this.sends++;
    await wait(this.quiet);
    this.type(text.replace(/\n/g, "\x1b\r"));
    this.press("enter");
  }
  paint(): string {
    const rule = "─".repeat(COLS);
    const rows = this.asking
      ? ["Do you want to proceed?", "❯ 1. Yes", "  2. No"]
      : [...this.queue.flatMap((q) => [`❯ ${q}`, "  ⎿  Queued · ctrl+enter to send now"]), "", rule, `❯ ${this.box.replace(/\n/g, "\r\n  ") || "\x1b[2mTry something\x1b[0m"}`, rule, "  auto mode on"];
    return `\x1b[H\x1b[2J${rows.join("\r\n")}`;
  }
  terminal() {
    return { address: ADDRESS, cwd: "/w", state: "running", pid: 1, foreground: { name: "claude", pid: 4242, cwd: "/w" }, status: { app: "claude-code", state: this.asking ? "blocked" : this.working ? "working" : "idle" }, cols: COLS, rows: 30, labels: {} };
  }
  async exec(argv: string[]) {
    const ok = (b: Uint8Array | string) => ({ code: 0, stdout: base64Encode(typeof b === "string" ? utf8Encode(b) : b), stderr: "" });
    const [, , script = "", , ...a] = argv ?? [];
    if (script.includes('f="$1"; from="$2"')) {
      const from = Number(a[1]) - 1;
      // the long-poll, shorter
      for (let i = 0; Number(a[3]) > 0 && i < 40 && this.file.length <= from; i++) await wait(25);
      return ok(concat([utf8Encode(`abc-123\n${this.file.length}\n`), this.file.slice(from, from + Number(a[2]))]));
    }
    if (script.includes('lab="$1"; shift')) return ok(`${FILE}\n${this.file.length}\n`);
    if (a[0] === FILE) return ok(this.file.slice(Number(a[1]) - 1, Number(a[1]) - 1 + Number(a[2])));
    return ok("");
  }
}

/** One `hc connect` to the agent. */
export class FakeLink {
  /** each way takes this long */
  lag = 0;
  /** nothing gets through any more, and nobody says so */
  silent = false;
  /** called with every method on its way to hc: false = it is lost there and the link goes silent */
  onCall: (method: string) => boolean = () => true;
  private onData: (b: Uint8Array) => void = () => {};
  private onClose: (r: string) => void = () => {};
  private up = false;
  private open = true;
  private channel = 10;
  private typing = new Set<number>();
  private offs = new Map<number, () => void>();
  private reader = new FrameReader((ch, kind, payload) => void this.frame(ch, kind, payload));

  constructor(private agent: FakeAgent) {}

  readonly transport: ByteTransport = {
    write: (b) => {
      const at = b.slice();
      setTimeout(() => {
        if (this.silent || !this.open) return;
        if (this.up) return void this.reader.push(at);
        this.up = true;
        this.down(utf8Encode(HELLO));
      }, this.lag);
    },
    onData: (cb) => (this.onData = cb),
    onClose: (cb) => (this.onClose = cb),
    close: () => this.drop("closed"),
  };

  drop(why = "network down") {
    if (!this.open) return;
    this.open = false;
    for (const off of this.offs.values()) off();
    this.onClose(why);
  }

  private down(b: Uint8Array) {
    setTimeout(() => this.open && !this.silent && this.onData(b), this.lag);
  }

  private async frame(ch: number, kind: number, payload: Uint8Array) {
    const a = this.agent;
    if (ch) {
      if (kind === FRAME.DATA && this.typing.has(ch)) a.type(utf8Decode(payload));
      if (kind === FRAME.CLOSE) this.offs.get(ch)?.();
      return;
    }
    const { id, method, params: p } = JSON.parse(utf8Decode(payload));
    if (!this.onCall(method)) return void (this.silent = true);
    const answer = (result: unknown) => this.down(frame(0, FRAME.DATA, JSON.stringify({ jsonrpc: "2.0", id, result })));
    if (method === "terminal.list") return answer({ terminals: [a.terminal()] });
    if (method === "terminal.get") return answer(a.terminal());
    if (method === "machine.list") return answer({ machines: [{ name: "srv", state: "connected" }] });
    if (method === "machine.exec") return answer(await a.exec(p.argv));
    if (method === "terminal.read") return answer({ text: "" });
    if (method === "events.subscribe") return answer({ channel: ++this.channel, seq: 0, terminals: [] });
    if (method === "terminal.keys") return p.keys.forEach((k: string) => a.press(k)), answer({});
    if (method === "terminal.send") return await a.send(p.text), answer({});
    if (method === "terminal.attach") {
      const c = ++this.channel;
      answer({ channel: c, terminal: { cols: COLS, rows: 30 }, resize_notifications: true });
      if (!p.observe) return void this.typing.add(c);
      const paint = () => this.down(frame(c, FRAME.DATA, a.paint()));
      a.watchers.add(paint);
      this.offs.set(c, () => a.watchers.delete(paint));
      return paint();
    }
    if (method === "doc.get") return answer({ value: { spaces: [{ id: "sp", name: "w", tabs: [{ id: "tb", name: "", root: { id: "tb", type: "row", children: [{ id: "pn", type: "block", content: { terminal: "t1" } }] } }] }] }, version: 1 });
    answer({});
  }
}

/** A session to that agent; `links` = every connection made so far, `setup` gets each new one. */
export function fakeHost(setup: (l: FakeLink, n: number) => void = () => {}) {
  const agent = new FakeAgent();
  const links: FakeLink[] = [];
  const session = createSession(profile, { privateKey: "k" }, async () => {
    const l = new FakeLink(agent);
    setup(l, links.length);
    links.push(l);
    return { transport: l.transport, hostKey: "SHA256:abc" };
  });
  return { agent, links, session, link: () => links.at(-1)!, ready: () => until(() => session.world.agents.length === 1 && !session.chat(ADDRESS).loading) };
}

/** The chat's modules, with the phone's storage out of the way. */
export async function loadChat() {
  const { mock } = bun as unknown as { mock: { module(path: string, factory: () => Record<string, unknown>): void } };
  mock.module("expo-secure-store", () => ({ WHEN_UNLOCKED_THIS_DEVICE_ONLY: 1, canUseBiometricAuthentication: () => false, getItemAsync: async () => null, setItemAsync: async () => {}, deleteItemAsync: async () => {} }));
  mock.module("expo-local-authentication", () => ({ SecurityLevel: { NONE: 0 }, getEnrolledLevelAsync: async () => 0, authenticateAsync: async () => ({ success: true }) }));
  mock.module("react-native", () => ({ Platform: { OS: "ios" }, AppState: { currentState: "active", addEventListener: () => ({ remove: () => {} }) } }));
  mock.module("expo-file-system", () => ({ Directory: class {}, File: class {}, Paths: {} }));
  return {
    store: await import("../../../src/ui/chat/store"),
    sync: await import("../../../src/ui/chat/input-sync"),
    drafts: await import("../../../src/ui/drafts"),
  };
}
