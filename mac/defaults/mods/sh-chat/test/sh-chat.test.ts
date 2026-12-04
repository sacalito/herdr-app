// The chat core as the mod gets it: everything here goes through the built bundle
// (core/sh-chat-core.js), never through src/core directly. Run from mac/: `just sh-chat`
// (build + these tests) or `bun test defaults/mods/sh-chat/test`.
//
// The machine is real where it matters: the fake `hc` below runs the core's own shell scripts
// (CLAUDE_FIND, READ_NEW, READ_RANGE) with `sh` against a Claude config folder made in a temp dir,
// and answers in the shape `hc exec --json` prints.

import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, appendFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  AgentChat,
  ChatHub,
  Clock,
  HcError,
  ModHc,
  Transcript,
  base64Encode,
  clock,
  hcArgs,
  installTimers,
  parseLines,
  parsePrompt,
  rowsOf,
  toHcTerminal,
  utf8Encode,
} from "../core/sh-chat-core.js";
import { build, OUT } from "../../../../scripts/build-sh-chat";
import { createMockSession } from "../../../../../src/core/mock";
import type { ChatMessage } from "../../../../../src/core/contract";
import { assistant, toLines, toolResult, turn, user } from "../../../../../tools/core/fixtures/claude";

const until = async (ok: () => boolean, ms = 8000) => {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 10));
  }
};

// The mod pumps the shared clock from cx.timer.every; here a real interval does.
let pump: ReturnType<typeof setInterval>;
beforeAll(() => {
  pump = setInterval(() => clock.run(), 5);
});
afterAll(() => clearInterval(pump));

describe("bundle", () => {
  test("is what the sources build now, and a plain module with no imports", async () => {
    const text = readFileSync(OUT, "utf8");
    expect(text === (await build())).toBe(true);
    expect(/^\s*import\s/m.test(text)).toBe(false);
    expect(/\brequire\(/.test(text)).toBe(false);
    expect(text.includes("xterm-headless.js\nvar require_xterm_headless")).toBe(true); // the stub, not the package
  });
});

describe("Clock", () => {
  test("fires what is due in order; cleared timers and later ones do not fire", () => {
    let now = 1000;
    const c = new Clock(() => now);
    const out: string[] = [];
    c.setTimeout(() => out.push("b"), 20);
    c.setTimeout((x: string) => out.push(x), 10, "a");
    const gone = c.setTimeout(() => out.push("gone"), 5);
    c.setTimeout(() => out.push("late"), 500);
    c.clearTimeout(gone);
    expect(c.run()).toBe(0);
    now += 20;
    expect(c.run()).toBe(2);
    expect(out).toEqual(["a", "b"]);
    expect(c.pending).toBe(1);
  });

  test("a timer set while running waits for the next run; a throwing callback does not stop the rest", () => {
    let now = 0;
    const c = new Clock(() => now);
    const out: string[] = [];
    c.setTimeout(() => {
      out.push("first");
      c.setTimeout(() => out.push("again"), 0);
      throw new Error("boom");
    }, 0);
    c.setTimeout(() => out.push("second"), 0);
    expect(c.run()).toBe(2);
    expect(out).toEqual(["first", "second"]);
    expect(c.run()).toBe(1);
    expect(out).toEqual(["first", "second", "again"]);
  });

  test("the core's setTimeout goes to the installed clock (the mod runtime has none of its own)", async () => {
    const mine = new Clock();
    installTimers(mine);
    try {
      // AgentChat schedules its first read with setTimeout(…, 0) in its constructor
      const feed = new AgentChat("t1", { hc: () => null, terminal: () => undefined });
      expect(mine.pending).toBe(1);
      feed.close();
      expect(mine.pending).toBe(0);
    } finally {
      installTimers(clock);
    }
  });
});

describe("ModHc: API calls as hc commands", () => {
  test("arguments", () => {
    expect(hcArgs("machine.exec", { argv: ["sh", "-c", "echo hi", "sh", "-x"], on: "srv", timeout: 20 })).toEqual(["exec", "--json", "--on", "srv", "--timeout", "20", "--", "sh", "-c", "echo hi", "sh", "-x"]);
    // this computer: no --on; a long-poll's timeout is cut to what hc() in a mod allows
    expect(hcArgs("machine.exec", { argv: ["true"], timeout: 45 })).toEqual(["exec", "--json", "--timeout", "25", "--", "true"]);
    expect(hcArgs("terminal.read", { terminal: "srv/t4", lines: 0 })).toEqual(["read", "--json", "--lines", "0", "--", "srv/t4"]);
    expect(hcArgs("terminal.keys", { terminal: "t4", keys: ["down", "enter"] })).toEqual(["keys", "--json", "--", "t4", "down", "enter"]);
    expect(hcArgs("terminal.send", { terminal: "t4", text: "--help me" })).toEqual(["send", "--json", "--", "t4", "--help me"]);
    expect(hcArgs("terminal.send", { terminal: "t4", text: "go", force: true })).toEqual(["send", "--json", "--force", "--", "t4", "go"]);
    expect(hcArgs("terminal.list", {})).toEqual(["ls", "--json"]);
    expect(() => hcArgs("terminal.attach", {})).toThrow();
  });

  test("answers: the JSON as it is, hc's error object as an HcError, anything else as a failure", async () => {
    const seen: string[][] = [];
    let next = { code: 0, stdout: "", stderr: "" };
    const hc = new ModHc(async (args: string[]) => {
      seen.push(args);
      return next;
    });
    next = { code: 0, stdout: '{"code":3,"ms":5,"stdout":"YQo=","stderr":"","timed_out":false}\n', stderr: "" };
    expect(await hc.call("machine.exec", { argv: ["x"] })).toEqual({ code: 3, ms: 5, stdout: "YQo=", stderr: "", timed_out: false });
    next = { code: 3, stdout: '{"error":{"hint":"see `hc ls --all`","kind":"not_found","message":"no terminal \\"t99\\""}}\n', stderr: "" };
    const e = await hc.call("terminal.read", { terminal: "t99" }).catch((x: unknown) => x);
    expect(e instanceof HcError).toBe(true);
    expect([(e as any).kind, (e as any).message]).toEqual(["not_found", 'no terminal "t99"']);
    next = { code: 1, stdout: "", stderr: "hc: cannot reach the core\n" };
    expect(((await hc.call("terminal.list").catch((x: unknown) => x)) as Error).message).toBe("hc: cannot reach the core");
    expect(seen.map((a) => a[0])).toEqual(["exec", "read", "ls"]);
    expect(hc.calls).toBe(3);
    expect(await hc.open("terminal.attach").catch((x: any) => x.kind)).toBe("unsupported");
    hc.close();
    expect(await hc.call("terminal.list").catch((x: any) => x.kind)).toBe("closed");
  });

  test("terminals() records become terminal.list entries", () => {
    const rec = { address: "srv/t4", cwd: "/w", state: "running", status: "working", report: { app: "claude-code", state: "working", msg: "x" }, program: { key: "claude" }, labels: { a: "b" }, turn: 3 };
    expect(toHcTerminal(rec)).toEqual({ ...rec, status: { app: "claude-code", state: "working", msg: "x" } });
    // a plain shell: no report
    expect(toHcTerminal({ address: "t1", cwd: "/", state: "running", status: null, report: null }).status).toBe(null);
  });
});

/** src/core/mock.ts messages as Claude Code transcript lines (text, thinking and tool calls). */
function asTranscript(messages: ChatMessage[]): unknown[] {
  const out: unknown[] = [];
  for (const m of messages) {
    for (const b of m.blocks) {
      if (m.role === "user" && b.kind === "text") out.push(user(b.text));
      else if (m.role !== "assistant") continue;
      else if (b.kind === "text") out.push(assistant(m.id, { type: "text", text: b.text }));
      else if (b.kind === "thinking") out.push(assistant(m.id, { type: "thinking", thinking: b.text }));
      else if (b.kind === "tool") {
        out.push(assistant(m.id, { type: "tool_use", id: b.id, name: b.name, input: b.input }));
        if (b.result) out.push(toolResult(b.id, b.result.text, b.result.isError));
      }
    }
  }
  return out;
}
const texts = (messages: readonly ChatMessage[]) =>
  messages
    .filter((m) => m.role !== "system")
    .map((m) => [m.role, m.blocks.filter((b) => b.kind === "text").map((b) => (b as any).text.trim()).join("\n")])
    .filter(([, t]) => t);
const tools = (messages: readonly ChatMessage[]) => messages.flatMap((m) => m.blocks).filter((b) => b.kind === "tool").map((b: any) => [b.name, b.result?.text ?? null]);

function mockChats(): Record<string, ChatMessage[]> {
  const s = createMockSession();
  try {
    return Object.fromEntries(["t1", "t5", "t8"].map((a) => [a, [...s.chat(a).messages]]));
  } finally {
    s.close();
  }
}

describe("transcript parsing through the bundle", () => {
  test("fixture turns: prompt, thinking + tool call + result in one message, answer", () => {
    const bytes = utf8Encode(toLines([...turn(1), ...turn(2, " é🐑")]));
    const { entries, consumed } = parseLines(bytes, 0);
    expect(consumed).toBe(bytes.length);
    const tr = new Transcript("claude");
    tr.append(entries);
    expect(tr.messages.map((m: ChatMessage) => m.role)).toEqual(["user", "assistant", "assistant", "user", "assistant", "assistant"]);
    expect(rowsOf(tr.messages).map((r: any) => [r.role, r.text])).toEqual([
      ["user", "question 1"],
      ["assistant", "[Bash] echo 1 …"],
      ["assistant", "answer 1"],
      ["user", "question 2 é🐑"],
      ["assistant", "[Bash] echo 2 …"],
      ["assistant", "answer 2"],
    ]);
    expect(tools(tr.messages)).toEqual([["Bash", "out 1"], ["Bash", "out 2"]]);
  });

  test("mock.ts conversations written as transcripts parse back to the same texts and tool results", () => {
    const chats = mockChats();
    let total = 0;
    for (const [address, messages] of Object.entries(chats)) {
      expect(texts(messages).length).toBeGreaterThan(1);
      const bytes = utf8Encode(toLines(asTranscript(messages)));
      const tr = new Transcript("claude");
      tr.append(parseLines(bytes, 0).entries);
      expect([address, texts(tr.messages)]).toEqual([address, texts(messages)]);
      expect([address, tools(tr.messages)]).toEqual([address, tools(messages)]);
      total += tools(tr.messages).length;
    }
    expect(total).toBeGreaterThan(3); // the mock conversations do carry tool calls
  });

  test("rowsOf: one row per message with something to show", () => {
    const rows = rowsOf([
      { id: "a", role: "user", time: 1, blocks: [{ kind: "image", mediaType: "image/png" }, { kind: "text", text: " look " }] },
      { id: "b", role: "assistant", time: 2, blocks: [{ kind: "thinking", text: "hm" }] },
      { id: "c", role: "assistant", time: 3, blocks: [{ kind: "tool", id: "t", name: "Read", summary: "src/app.ts", input: {} }, { kind: "text", text: "done" }] },
    ]);
    expect(rows).toEqual([
      { id: "a", role: "user", time: 1, text: "[image]\nlook" },
      { id: "c", role: "assistant", time: 3, text: "[Read] src/app.ts\ndone" },
    ]);
  });

  test("prompt parsing is in the bundle too", () => {
    expect(parsePrompt(" Do you want to proceed?\n ❯ 1. Yes\n   2. No (esc)\n")).toEqual({ question: "Do you want to proceed?", options: [{ label: "Yes", keys: ["1"] }, { label: "No", keys: ["2"] }] });
  });
});

/**
 * A machine for the hub: a Claude config folder on disk, and an `hc` that does what the CLI does
 * for the commands ModHc sends (exec runs the program for real; read gives the screen set here).
 */
function machine() {
  const root = mkdtempSync(join(tmpdir(), "sh-chat-test-"));
  const cfg = join(root, "claude");
  const project = join(cfg, "projects", "-home-dev-api");
  mkdirSync(join(cfg, "sessions"), { recursive: true });
  mkdirSync(project, { recursive: true });
  const PID = 4242;
  let sid = "abc-123";
  let screen = "";
  const calls: string[][] = [];
  const setSession = (id: string) => {
    sid = id;
    writeFileSync(join(cfg, "sessions", `${PID}.json`), JSON.stringify({ pid: PID, sessionId: id, cwd: "/home/dev/api" }));
  };
  setSession(sid);
  const hc = async (args: string[]) => {
    calls.push(args);
    const out = (v: unknown, code = 0) => ({ code, stdout: JSON.stringify(v) + "\n", stderr: "" });
    const at = args.indexOf("--");
    const rest = args.slice(at + 1);
    if (args[0] === "exec") {
      const p = Bun.spawn(rest, { stdout: "pipe", stderr: "pipe", stdin: "ignore", env: { ...process.env, HOME: root } });
      const [o, e, code] = await Promise.all([new Response(p.stdout).arrayBuffer(), new Response(p.stderr).arrayBuffer(), p.exited]);
      return out({ code, ms: 1, signal: null, stdout: base64Encode(new Uint8Array(o)), stderr: base64Encode(new Uint8Array(e)), timed_out: false, truncated: false });
    }
    if (args[0] === "read") return rest[0] === "srv/t1" ? out({ text: screen, complete: true, how: "screen" }) : out({ error: { kind: "not_found", message: `no terminal "${rest[0]}"` } }, 3);
    return out({ error: { kind: "bad_request", message: `unexpected: hc ${args.join(" ")}` } }, 2);
  };
  // as the mod API's terminals() gives it: status a word, the agent's report beside it
  let record: Record<string, any> = {
    address: "srv/t1",
    cwd: "/home/dev/api",
    state: "running",
    pid: 4000,
    foreground: { name: "claude", pid: PID, cwd: "/home/dev/api" },
    labels: { "claude.config_dir": cfg },
    status: "idle",
    report: { app: "claude-code", state: "idle" },
    program: { key: "claude", name: "Claude Code", agent: true },
    turn: 1,
    title: "api",
  };
  let listed = true;
  return {
    hc,
    calls,
    cfg,
    terminals: () => (listed ? [record] : []),
    set: (patch: Record<string, any>) => (record = { ...record, ...patch, turn: record.turn + 1 }),
    gone: () => (listed = false),
    file: (id = sid) => join(project, `${id}.jsonl`),
    append: (data: string | Uint8Array, id = sid) => appendFileSync(join(project, `${id}.jsonl`), data),
    setScreen: (s: string) => (screen = s),
    setSession,
    remove: () => rmSync(root, { recursive: true, force: true }),
    scripts: () => calls.filter((a) => a[0] === "exec").map((a) => a[a.indexOf("--") + 3] ?? ""),
  };
}

describe("ChatHub: an agent's chat over the mod API", () => {
  const made: { hub: InstanceType<typeof ChatHub>; m: ReturnType<typeof machine> }[] = [];
  const start = () => {
    const m = machine();
    const hub = new ChatHub({ hc: m.hc, terminals: m.terminals });
    made.push({ hub, m });
    return { m, hub };
  };
  afterEach(() => {
    for (const { hub, m } of made.splice(0)) {
      hub.close();
      m.remove();
    }
  });

  test("reads the transcript with the core's own scripts, then follows new lines (cut inside a character)", async () => {
    const { m, hub } = start();
    const chat = mockChats().t1!;
    m.append(toLines(asTranscript(chat)));
    let changes = 0;
    const feed = hub.show("srv/t1", () => changes++)!;
    expect(feed).toBe(hub.feed("srv/t1"));
    expect([hub.program("srv/t1"), hub.status("srv/t1"), hub.showing]).toEqual(["claude", "idle", "srv/t1"]);
    await until(() => !feed.loading && !feed.backfilling);
    expect(feed.available).toBe(true);
    expect(feed.readError).toBe(null);
    expect(texts(feed.messages)).toEqual(texts(chat));
    expect(tools(feed.messages)).toEqual(tools(chat));
    expect(feed.file).toBe(m.file());
    expect(changes).toBeGreaterThan(0);
    // every exec went to the agent's machine, and the scripts ran unchanged
    const execs = m.calls.filter((a) => a[0] === "exec");
    expect(execs.every((a) => a[1] === "--json" && a[2] === "--on" && a[3] === "srv")).toBe(true);
    expect(m.scripts().some((s) => s.includes('lab="$1"; shift'))).toBe(true);

    // the agent writes: its terminal changes (render -> sync), the feed reads the new bytes
    const before = feed.messages.length;
    const more = utf8Encode(toLines(turn(7, " é🐑")));
    const cut = more.length - 3;
    // first piece ends inside the 4-byte sheep of the question line
    const q = utf8Encode(toLines(turn(7, " é🐑").slice(0, 1)));
    const sheep = q.indexOf(0xf0) + 2;
    m.append(more.subarray(0, sheep));
    m.set({ status: "working", report: { app: "claude-code", state: "working" } });
    hub.sync();
    await new Promise((r) => setTimeout(r, 300));
    expect(feed.messages.length).toBe(before); // an unfinished line is not a message yet
    m.append(more.subarray(sheep, cut));
    m.set({});
    hub.sync();
    await until(() => feed.messages.length === before + 2);
    m.append(more.subarray(cut));
    m.set({ status: "idle", report: { app: "claude-code", state: "idle" } });
    hub.sync();
    await until(() => feed.messages.length === before + 3);
    expect(rowsOf(feed.messages).slice(-3).map((r: any) => [r.role, r.text])).toEqual([
      ["user", "question 7 é🐑"],
      ["assistant", "[Bash] echo 7 …"],
      ["assistant", "answer 7"],
    ]);
  }, 30000);

  test("a blocked agent's question is read from its screen (hc read)", async () => {
    const { m, hub } = start();
    m.append(toLines(turn(1)));
    const feed = hub.show("srv/t1")!;
    await until(() => !feed.loading);
    expect(feed.prompt).toBe(null);
    m.setScreen(" Do you want to proceed?\n ❯ 1. Yes\n   2. No (esc)\n");
    m.set({ status: "blocked", report: { app: "claude-code", state: "blocked", msg: "permission" } });
    hub.sync();
    await until(() => feed.prompt !== null);
    expect(feed.prompt!.question).toBe("Do you want to proceed?");
    expect(feed.prompt!.options.map((o: any) => o.label)).toEqual(["Yes", "No"]);
    expect(m.calls.some((a) => a[0] === "read" && a.at(-1) === "srv/t1")).toBe(true);
    expect(feed.streaming).toBe(false); // no live screen in a mod
  }, 20000);

  test("/clear: a new session id switches the chat to the new file", async () => {
    const { m, hub } = start();
    m.append(toLines(turn(1)));
    const feed = hub.show("srv/t1")!;
    await until(() => !feed.loading && feed.messages.length === 3);
    m.setSession("def-456");
    m.append(toLines(turn(2)), "def-456");
    m.set({});
    hub.sync();
    await until(() => feed.file === m.file("def-456") && feed.messages.length === 3);
    expect(rowsOf(feed.messages)[0]!.text).toBe("question 2");
  }, 20000);

  test("no transcript: not available; an unknown terminal has no chat; a gone terminal's chat is closed", async () => {
    const { m, hub } = start();
    expect(hub.feed("srv/t77")).toBe(null);
    expect(hub.show("srv/t77")).toBe(null);
    rmSync(join(m.cfg, "sessions"), { recursive: true });
    const feed = hub.show("srv/t1")!;
    await until(() => !feed.loading);
    expect([feed.available, feed.messages.length]).toEqual([false, 0]);
    m.gone();
    hub.sync();
    expect(feed.disposed).toBe(true);
    expect([hub.showing, hub.feed("srv/t1")]).toEqual([null, null]);
  }, 20000);

  test("a failing hc keeps the chat and says it is retrying", async () => {
    const m = machine();
    let fail = false;
    const hub = new ChatHub({ hc: async (a: string[]) => (fail ? { code: 1, stdout: "", stderr: "hc: cannot reach the core\n" } : m.hc(a)), terminals: m.terminals });
    made.push({ hub, m });
    m.append(toLines(turn(1)));
    const feed = hub.show("srv/t1")!;
    await until(() => !feed.loading && feed.messages.length === 3);
    fail = true;
    m.set({});
    hub.sync();
    await until(() => !!feed.readError);
    expect(feed.readError).toContain("cannot reach the core");
    expect(feed.messages.length).toBe(3);
    fail = false;
    m.append(toLines(turn(2)));
    await until(() => feed.messages.length === 6 && feed.readError === null, 15000);
  }, 30000);
});
