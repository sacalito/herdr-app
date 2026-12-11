import { describe, expect, test } from "bun:test";
import { AgentChat, Limiter } from "../../src/core/chat";
import type { HcTerminal } from "../../src/core/world-builder";
import { base64Encode, concat, utf8Decode, utf8Encode } from "../../src/core/bytes";
import { toLines, turn } from "./fixtures/claude";

/**
 * A machine with Claude transcripts, reached through a fake machine.exec. `sid` = the sessionId in
 * ~/.claude/sessions/4242.json; its file is <dir>/<sid>.jsonl (missing until something is written).
 */
const DIR = "/home/user/.claude/projects/-home-user-my-app/";
function fakeMachine() {
  const files = new Map<string, Uint8Array>();
  let sid = "abc-123";
  let screen = "";
  const calls: string[] = [];
  /** fail the next n execs (hc answers, the command fails) */
  let failNext = 0;
  const sent: { method: string; p: any }[] = [];
  const ok = (b: Uint8Array | string) => ({ code: 0, stdout: base64Encode(typeof b === "string" ? utf8Encode(b) : b), stderr: "" });
  const cur = () => files.get(DIR + sid + ".jsonl");
  const hc = {
    alive: true,
    async call(method: string, p: any) {
      if (method === "terminal.keys" || method === "terminal.send") {
        sent.push({ method, p });
        return {};
      }
      if (method === "terminal.read") {
        calls.push("read");
        return { text: screen };
      }
      if (method !== "machine.exec") throw new Error(method);
      expect(p.on).toBe("srv");
      const [, , script, , ...args] = p.argv as string[];
      if (failNext > 0) {
        failNext--;
        calls.push("fail");
        return { code: 1, stdout: "", stderr: base64Encode(utf8Encode("ssh: connect to host: timed out")) };
      }
      if (script!.includes('f="$1"; from="$2"')) {
        // READ_NEW: sessionId line, size line (-1 = missing), new bytes; long-poll when wait > 0
        const [path, from, max, wait, want, ...pids] = args;
        calls.push(Number(wait) > 0 ? "poll" : "new");
        if (Number(wait) > 0 && !p.__limited) {
          const end = Date.now() + Number(wait) * 1000;
          while (Date.now() < end && (files.get(path!)?.length ?? -1) < Number(from) && !(want && pids.includes("4242") && sid !== want)) await new Promise((r) => setTimeout(r, 20));
        }
        const f = files.get(path!);
        const head = `${pids.includes("4242") ? sid : ""}\n`;
        if (!f) return ok(head + "-1\n");
        return ok(concat([utf8Encode(`${head}${f.length}\n`), f.slice(Number(from) - 1, Number(from) - 1 + Number(max))]));
      }
      if (script!.includes('lab="$1"; shift')) {
        // CLAUDE_FIND: session file of the first pid that has one -> transcript path + size
        calls.push("find");
        const f = cur();
        return args.includes("4242") && f ? ok(`${DIR}${sid}.jsonl\n${f.length}\n`) : { code: 3, stdout: "", stderr: "" };
      }
      // READ_RANGE
      const f = files.get(args[0]!) ?? new Uint8Array(0);
      const from = Number(args[1]) - 1;
      const len = Number(args[2]);
      calls.push(`range ${from} ${len}`);
      return ok(f.slice(from, from + len));
    },
  };
  return {
    hc,
    calls,
    sent,
    fail: (n: number) => (failNext = n),
    append: (s: string | Uint8Array) => {
      const path = DIR + sid + ".jsonl";
      files.set(path, concat([files.get(path) ?? new Uint8Array(0), typeof s === "string" ? utf8Encode(s) : s]));
    },
    size: () => cur()?.length ?? 0,
    setScreen: (s: string) => (screen = s),
    /** /clear: a new session id; its file appears with the first write */
    switchSession: (id: string) => (sid = id),
  };
}

const until = async (ok: () => boolean, ms = 5000) => {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 10));
  }
};

describe("AgentChat (Claude Code)", () => {
  test("last messages first, older pages, new lines, prompt", async () => {
    const m = fakeMachine();
    const pad = " " + "x".repeat(1500); // ~2 KB per turn: 1000 turns = several 512 KB pieces
    const all: unknown[] = [];
    for (let i = 1; i <= 1000; i++) all.push(...turn(i, pad));
    m.append(toLines(all));
    let term: HcTerminal = { address: "srv/t3", cwd: "/home/user/my.app", state: "running", pid: 100, foreground: { name: "claude", pid: 4242, cwd: "/home/user/my.app" }, status: { app: "claude-code", state: "working" } };
    const feed = new AgentChat("srv/t3", { hc: () => m.hc as any, terminal: () => term });
    expect([feed.loading, feed.available]).toEqual([true, false]);
    let fired = 0;
    let sawNoChatWhileLoaded = false;
    feed.watch(); // on screen: paged-back history is kept
    feed.subscribe(() => {
      fired++;
      if (!feed.loading && !feed.available) sawNoChatWhileLoaded = true;
    });
    await until(() => !feed.loading);
    expect(feed.messages.length).toBeGreaterThanOrEqual(200);
    expect(sawNoChatWhileLoaded).toBe(false);
    expect(feed.available).toBe(true);
    // 3 messages per turn (prompt, thinking + tool call, answer)
    const last = feed.messages.at(-1)!;
    expect(last.blocks[0]).toEqual({ kind: "text", text: "answer 1000" });
    const firstCount = feed.messages.length;
    expect(firstCount).toBeLessThan(1200);

    // older pages until the start of the file
    let pages = 0;
    while (await feed.loadEarlier()) pages++;
    expect(pages).toBeGreaterThan(0);
    expect(feed.messages.length).toBe(3000);
    expect(feed.messages[0]!.blocks[0]).toEqual({ kind: "text", text: "question 1" + pad });
    const tools = feed.messages.flatMap((x) => x.blocks).filter((b) => b.kind === "tool");
    expect(tools.length).toBe(1000);
    expect(tools.every((b) => b.kind === "tool" && b.result?.text.startsWith("out "))).toBe(true);
    // ids are unique
    expect(new Set(feed.messages.map((x) => x.id)).size).toBe(3000);

    // new lines, the last one written in two goes (and split inside a UTF-8 character)
    const before = feed.messages;
    const more = utf8Encode(toLines(turn(1001, " é🐑")));
    const cut = more.length - 3;
    m.append(more.subarray(0, cut));
    feed.poke();
    await until(() => feed.messages.length === 3002);
    expect(feed.messages[0]).toBe(before[0]!); // unchanged messages keep their identity (React memo)
    m.append(more.subarray(cut));
    feed.poke();
    await until(() => feed.messages.length === 3003);
    expect(utf8Decode(utf8Encode((feed.messages.at(-1)!.blocks[0] as any).text))).toBe("answer 1001");
    expect((feed.messages.at(-3)!.blocks[0] as any).text).toBe("question 1001 é🐑");

    // blocked: the menu on the screen becomes the prompt
    m.setScreen(" Do you want to proceed?\n ❯ 1. Yes\n   2. No (esc)\n");
    term = { ...term, status: { app: "claude-code", state: "blocked", msg: "permission" } };
    feed.poke();
    await until(() => feed.prompt !== null);
    expect(feed.prompt).toEqual({ question: "Do you want to proceed?", options: [{ label: "Yes", keys: ["1"] }, { label: "No", keys: ["2"] }] });
    term = { ...term, status: { app: "claude-code", state: "working" } };
    feed.poke();
    await until(() => feed.prompt === null);
    expect(fired).toBeGreaterThan(3);
    feed.close();
  }, 20000);

  test("first paint from the file's last 48 KB, then backfill in growing pieces; ids stay", async () => {
    const m = fakeMachine();
    const all: unknown[] = [];
    for (let i = 1; i <= 2000; i++) all.push(...turn(i, " " + "z".repeat(1500)));
    m.append(toLines(all)); // ~4 MB
    const term: HcTerminal = { address: "srv/t9", cwd: "/", state: "running", pid: 1, foreground: { name: "claude", pid: 4242, cwd: "/" }, status: { app: "claude-code", state: "idle" } };
    const feed = new AgentChat("srv/t9", { hc: () => m.hc as any, terminal: () => term });
    // the moment loading ends: what had been read and shown
    let atPaint: { ranges: string[]; count: number; available: boolean; last?: any } | null = null;
    const off = feed.subscribe(() => {
      if (!feed.loading && !atPaint) atPaint = { ranges: m.calls.filter((c) => c.startsWith("range")), count: feed.messages.length, available: feed.available, last: feed.messages.at(-1) };
    });
    await until(() => !feed.loading);
    const p = atPaint!;
    expect(p.ranges.length).toBe(1);
    expect(Number(p.ranges[0]!.split(" ")[2])).toBeLessThanOrEqual(48 * 1024);
    expect([p.available, p.count >= 2, p.count < 100]).toEqual([true, true, true]);
    const last = p.last;
    expect((last.blocks[0] as any).text).toBe("answer 2000");
    await until(() => !feed.backfilling);
    expect(feed.messages.length).toBeGreaterThanOrEqual(300);
    expect(feed.messages.at(-1)).toBe(last); // the first-painted message object is kept (scroll position)
    const sizes = m.calls.filter((c) => c.startsWith("range")).slice(1).map((c) => Number(c.split(" ")[2]));
    expect(sizes[0]).toBe(256 * 1024);
    expect(sizes[1]).toBe(512 * 1024);
    off();
    feed.close();
  });

  test("a huge line is clipped before parsing: long tool output cut, big image kept as a placeholder", async () => {
    const { userBlocks, toolResult, assistant } = await import("./fixtures/claude");
    const m = fakeMachine();
    m.append(
      toLines([
        assistant("m1", { type: "tool_use", id: "big", name: "Bash", input: { command: "cat huge.log" } }),
        toolResult("big", "line\n".repeat(600_000) + "end"), // ~3 MB of text in one line
        userBlocks([{ type: "text", text: "look" }, { type: "image", source: { type: "base64", media_type: "image/png", data: "B".repeat(500_000) } }]),
      ]),
    );
    const term: HcTerminal = { address: "srv/t10", cwd: "/", state: "running", pid: 1, foreground: { name: "claude", pid: 4242, cwd: "/" }, status: { app: "claude-code", state: "idle" } };
    const feed = new AgentChat("srv/t10", { hc: () => m.hc as any, terminal: () => term });
    await until(() => !feed.loading && !feed.backfilling);
    while (await feed.loadEarlier());
    const tool = feed.messages[0]!.blocks[0] as any;
    expect(tool.result.text.length).toBeLessThan(21_000);
    expect(tool.result.text.endsWith("… truncated")).toBe(true);
    expect((feed.messages[1]!.blocks[1] as any).base64.length).toBe(500_000); // under 1 MB: kept
    feed.close();
  });

  test("lines longer than a read piece are joined; longer than 16 MB are dropped", async () => {
    const m = fakeMachine();
    const img = (kb: number) => [{ type: "text", text: "see" }, { type: "image", source: { type: "base64", media_type: "image/png", data: "A".repeat(kb * 1024) } }];
    const { userBlocks } = await import("./fixtures/claude");
    m.append(toLines([...turn(1), userBlocks(img(3 * 1024)), ...turn(2), userBlocks(img(17 * 1024)), ...turn(3), userBlocks(img(2500))]));
    const term: HcTerminal = { address: "srv/t3", cwd: "/", state: "running", pid: 1, foreground: { name: "claude", pid: 4242, cwd: "/home/user/my.app" }, status: { app: "claude-code", state: "working" } };
    const feed = new AgentChat("srv/t3", { hc: () => m.hc as any, terminal: () => term });
    await until(() => feed.messages.length > 0 && !(m.calls.length < 3));
    while (await feed.loadEarlier());
    const shape = feed.messages.map((x) => x.blocks.map((b) => (b.kind === "image" ? `img${Math.round((b.base64?.length ?? 0) / 1048576)}` : b.kind)).join("+"));
    expect(shape).toEqual(["text", "thinking+tool", "text", "text+img0", "text", "thinking+tool", "text", "text", "thinking+tool", "text", "text+img0"]);
    // a 3 MB line written in pieces while followed
    const more = new TextEncoder().encode(toLines([userBlocks(img(3 * 1024)), ...turn(4)]));
    for (let i = 0; i < more.length; i += 700_000) {
      m.append(more.subarray(i, i + 700_000));
      feed.poke();
      await new Promise((r) => setTimeout(r, 30));
    }
    await until(() => feed.messages.length === 15);
    expect(feed.messages.at(-4)!.blocks.map((b) => b.kind)).toEqual(["text", "image"]);
    feed.close();
  }, 20000);

  test("unwatched feeds keep the newest 300 messages; a watcher pages back again", async () => {
    const m = fakeMachine();
    const all: unknown[] = [];
    for (let i = 1; i <= 1000; i++) all.push(...turn(i, " " + "y".repeat(500)));
    m.append(toLines(all));
    const term: HcTerminal = { address: "srv/t5", cwd: "/", state: "running", pid: 1, foreground: { name: "claude", pid: 4242, cwd: "/" }, status: { app: "claude-code", state: "idle" } };
    const feed = new AgentChat("srv/t5", { hc: () => m.hc as any, terminal: () => term });
    await until(() => !feed.loading && !feed.backfilling);
    expect(feed.messages.length).toBe(300);
    expect((feed.messages.at(-1)!.blocks[0] as any).text).toBe("answer 1000");
    const off = feed.subscribe(() => {});
    const unwatch = feed.watch(); // on screen (subscribing alone does not watch)
    while (await feed.loadEarlier());
    expect(feed.messages.length).toBe(3000);
    expect(new Set(feed.messages.map((x) => x.id)).size).toBe(3000);
    expect((feed.messages[0]!.blocks[0] as any).text.startsWith("question 1 ")).toBe(true);
    expect(feed.messages.flatMap((x) => x.blocks).filter((b) => b.kind === "tool" && !b.result).length).toBeLessThanOrEqual(1);
    off(); // a render subscriber leaving changes nothing
    expect(feed.messages.length).toBe(3000);
    unwatch(); // the last watcher leaves: back to 300
    expect(feed.messages.length).toBe(300);
    feed.close();
  }, 20000);

  test("limiter: at most 3 at a time, a watched feed's call first", async () => {
    const l = new Limiter(3);
    let running = 0;
    let peak = 0;
    const order: string[] = [];
    const job = (name: string) => async () => {
      running++;
      peak = Math.max(peak, running);
      await new Promise((r) => setTimeout(r, 5));
      order.push(name);
      running--;
    };
    await Promise.all([...["a", "b", "c", "d", "e"].map((n) => l.run(job(n))), l.run(job("urgent"), true)]);
    expect(peak).toBe(3);
    expect(order.indexOf("urgent")).toBe(3);
  });

  test("activity: only for a watched working agent, fired on change", async () => {
    const m = fakeMachine();
    m.append(toLines(turn(1)));
    m.setScreen("● Bash(make)\n  ⎿  Running…\n\n✻ Herding… (3s · ↓ 20 tokens · esc to interrupt)\n> ");
    let term: HcTerminal = { address: "srv/t6", cwd: "/", state: "running", pid: 1, foreground: { name: "claude", pid: 4242, cwd: "/" }, status: { app: "claude-code", state: "working" } };
    const feed = new AgentChat("srv/t6", { hc: () => m.hc as any, terminal: () => term });
    await until(() => !feed.loading);
    expect(m.calls.includes("read")).toBe(false); // unwatched working: no screen reads
    expect(feed.activity).toBeNull();
    let fired = 0;
    const off = feed.subscribe(() => fired++);
    const unwatch = feed.watch(); // on screen (subscribing alone does not watch)
    await until(() => feed.activity !== null);
    expect(feed.activity).toEqual({ line: "Herding…", elapsed: "3s", detail: "↓ 20 tokens", tool: "Bash(make)" });
    const after = fired;
    await new Promise((r) => setTimeout(r, 1300)); // same screen: no new events
    expect(fired).toBe(after);
    m.setScreen("✻ Herding… (5s · ↓ 90 tokens · esc to interrupt)\n> ");
    await until(() => feed.activity?.elapsed === "5s", 3000);
    expect(feed.activity!.tool).toBeUndefined();
    term = { ...term, status: { app: "claude-code", state: "idle" } };
    feed.poke();
    await until(() => feed.activity === null);
    off();
    unwatch();
    feed.close();
  }, 10000);

  test("a new sessionId (/clear) switches the watched feed at the next read; /resume loads history", async () => {
    const m = fakeMachine();
    m.append(toLines([...turn(1), ...turn(2)]));
    const term: HcTerminal = { address: "srv/t7", cwd: "/", state: "running", pid: 1, foreground: { name: "claude", pid: 4242, cwd: "/" }, status: { app: "claude-code", state: "idle" } };
    const feed = new AgentChat("srv/t7", { hc: () => m.hc as any, terminal: () => term });
    const off = feed.subscribe(() => {});
    const unwatch = feed.watch(); // on screen (subscribing alone does not watch)
    await until(() => feed.messages.length === 6);
    // /clear: same pid, new id, no file yet -> empty chat at once, still available, not loading
    m.switchSession("new-0001");
    const t0 = Date.now();
    feed.expectSwitch();
    await until(() => feed.messages.length === 0, 3000);
    expect(Date.now() - t0).toBeLessThan(1500);
    expect([feed.loading, feed.available]).toEqual([false, true]);
    // the new file appears with the first prompt (sending it stirs the feed, as a hub event does)
    feed.stir();
    m.append(toLines(turn(3)));
    await until(() => feed.messages.length === 3, 4000);
    expect((feed.messages[0]!.blocks[0] as any).text).toBe("question 3");
    // /resume back to the first session: its history loads
    m.switchSession("abc-123");
    feed.expectSwitch();
    await until(() => feed.messages.length === 6, 3000);
    expect((feed.messages[0]!.blocks[0] as any).text).toBe("question 1");
    // without expectSwitch (typed in the terminal): noticed at the hub's next event for this terminal
    m.switchSession("new-0001");
    const t1 = Date.now();
    feed.stir();
    await until(() => feed.messages.length === 3, 4000);
    expect(Date.now() - t1).toBeLessThan(3000);
    off();
    unwatch();
    feed.close();
  }, 20000);

  test("the /resume picker typed in the terminal becomes a prompt while watched", async () => {
    const m = fakeMachine();
    m.append(toLines(turn(1)));
    m.setScreen("Resume Session\n⌕ Search…\n\n❯ Fix the login bug\n  2 hours ago · 45 messages · main\n  Add parser tests\n  1 day ago · 12 messages\n\n  Enter to select · Esc to cancel");
    const term: HcTerminal = { address: "srv/t8", cwd: "/", state: "running", pid: 1, foreground: { name: "claude", pid: 4242, cwd: "/" }, status: { app: "claude-code", state: "idle" } };
    const feed = new AgentChat("srv/t8", { hc: () => m.hc as any, terminal: () => term });
    const off = feed.subscribe(() => {});
    const unwatch = feed.watch(); // on screen (subscribing alone does not watch)
    await until(() => !feed.loading);
    feed.expectSwitch(); // the app sent "/resume"
    await until(() => feed.prompt !== null, 3000);
    expect(feed.prompt!.options.map((o) => [o.label, o.keys.join(" ")])).toEqual([
      ["Fix the login bug", "enter"],
      ["Add parser tests", "down enter"],
      ["Cancel", "esc"],
    ]);
    m.setScreen("> ");
    await until(() => feed.prompt === null, 4000);
    off();
    unwatch();
    feed.close();
  }, 10000);

  test("a failed read keeps the chat and says it is retrying (items 6 + 21)", async () => {
    const m = fakeMachine();
    m.append(toLines([...turn(1), ...turn(2)]));
    const term: HcTerminal = { address: "srv/t11", cwd: "/", state: "running", pid: 1, foreground: { name: "claude", pid: 4242, cwd: "/" }, status: { app: "claude-code", state: "working" } };
    const feed = new AgentChat("srv/t11", { hc: () => m.hc as any, terminal: () => term });
    await until(() => !feed.loading && feed.messages.length === 6);
    m.fail(2);
    feed.poke();
    await until(() => feed.readError !== null, 4000);
    expect(feed.readError).toContain("retrying");
    expect(feed.messages.length).toBe(6);
    expect(feed.available).toBe(true);
    await until(() => feed.readError === null, 20000);
    m.append(toLines(turn(3)));
    feed.poke();
    await until(() => feed.messages.length === 9, 10000);
    feed.close();
  }, 40000);

  test("a watched feed reads nothing while quiet; stirred by a hub event it long-polls (item 5)", async () => {
    const m = fakeMachine();
    m.append(toLines(turn(1)));
    const term: HcTerminal = { address: "srv/t12", cwd: "/", state: "running", pid: 1, foreground: { name: "claude", pid: 4242, cwd: "/" }, status: { app: "claude-code", state: "idle" } };
    const limiter = new Limiter(3);
    const feed = new AgentChat("srv/t12", { hc: () => m.hc as any, terminal: () => term, limiter });
    const off = feed.subscribe(() => {});
    const unwatch = feed.watch(); // on screen (subscribing alone does not watch)
    await until(() => !feed.loading);
    // quiet (idle, no event): nothing is read at all
    await new Promise((r) => setTimeout(r, 300));
    const quiet = m.calls.length;
    await new Promise((r) => setTimeout(r, 2500));
    expect(m.calls.length).toBe(quiet);
    expect(m.calls.includes("poll")).toBe(false);
    // the hub says this terminal changed: the feed is on the transcript again, waiting on the machine
    feed.stir();
    await until(() => m.calls.includes("poll"));
    const before = m.calls.length;
    await new Promise((r) => setTimeout(r, 2500));
    expect(m.calls.length - before).toBeLessThanOrEqual(1); // still waiting on the machine
    expect(m.calls.includes("read")).toBe(false); // idle: no screen reads
    const t0 = Date.now();
    m.append(toLines(turn(2)));
    await until(() => feed.messages.length === 6, 3000);
    expect(Date.now() - t0).toBeLessThan(500); // answered as soon as the file grew
    off();
    unwatch();
    feed.close();
  }, 20000);

  test("choose(): keys from a fresh screen; text picks the tell-instead option first (items 24 + 19 + 3)", async () => {
    const { assistant } = await import("./fixtures/claude");
    const m = fakeMachine();
    m.append(toLines([...turn(1), assistant("m2", { type: "tool_use", id: "pending-1", name: "Bash", input: { command: "rm -rf build" } })]));
    const menu = (sel: number) =>
      ` Bash command\n\n   rm -rf build\n\n Do you want to proceed?\n${["Yes", "Yes, and don't ask again for rm commands", "No, and tell Claude what to do differently (esc)"].map((l, i) => `${i === sel ? " ❯" : "  "} ${i + 1}. ${l}`).join("\n")}\n`;
    m.setScreen(menu(0));
    const term: HcTerminal = { address: "srv/t13", cwd: "/", state: "running", pid: 1, foreground: { name: "claude", pid: 4242, cwd: "/" }, status: { app: "claude-code", state: "blocked" } };
    const feed = new AgentChat("srv/t13", { hc: () => m.hc as any, terminal: () => term });
    const off = feed.subscribe(() => {});
    const unwatch = feed.watch(); // on screen (subscribing alone does not watch)
    await until(() => feed.prompt !== null);
    expect(feed.prompt!.tool?.name).toBe("Bash");
    expect((feed.prompt!.tool?.input as any).command).toBe("rm -rf build");
    expect(feed.prompt!.tellInsteadKeys).toEqual(["3"]);
    // the menu moved under the person's finger: the label still finds the right option
    m.setScreen(menu(0).replace("Yes, and don't ask again for rm commands", "Yes, allow all").replace(" 1. Yes\n", " 1. Yes\n   2. Maybe\n").replace(" 2. Yes, allow all", " 3. Yes, allow all").replace(" 3. No", " 4. No"));
    await feed.choose(2);
    expect(m.sent.at(-1)).toEqual({ method: "terminal.keys", p: { terminal: "srv/t13", keys: ["4"] } });
    m.setScreen(menu(0));
    await until(() => feed.prompt !== null, 3000);
    await feed.choose(null, "use git clean instead");
    expect(m.sent.slice(-2).map((x) => [x.method, x.p.keys ?? x.p.text])).toEqual([
      ["terminal.keys", ["3"]],
      ["terminal.send", "use git clean instead"],
    ]);
    off();
    unwatch();
    feed.close();
  }, 20000);

  test("seeded from a snapshot: shown at once, replaced by the transcript", async () => {
    const m = fakeMachine();
    m.append(toLines(turn(1)));
    const term: HcTerminal = { address: "srv/t14", cwd: "/", state: "running", pid: 1, foreground: { name: "claude", pid: 4242, cwd: "/" }, status: { app: "claude-code", state: "idle" } };
    const seed = [{ id: "old", role: "user" as const, time: 1, blocks: [{ kind: "text" as const, text: "saved" }] }];
    const feed = new AgentChat("srv/t14", { hc: () => m.hc as any, terminal: () => term }, seed);
    expect([feed.loading, feed.available, feed.messages.length]).toEqual([false, true, 1]);
    await until(() => feed.messages.length === 3);
    expect((feed.messages[0]!.blocks[0] as any).text).toBe("question 1");
    feed.close();
  });

  test("local first: the copy on the phone is shown at once, then only the new bytes are read", async () => {
    const m = fakeMachine();
    m.append(toLines(Array.from({ length: 40 }, (_, i) => turn(i + 1)).flat()));
    const term: HcTerminal = { address: "srv/t20", cwd: "/", state: "running", pid: 1, foreground: { name: "claude", pid: 4242, cwd: "/" }, status: { app: "claude-code", state: "idle" } };
    const saved = new Map<string, string>();
    const store = {
      load: (a: string) => (saved.has(a) ? JSON.parse(saved.get(a)!) : null),
      save: (a: string, c: unknown) => void saved.set(a, JSON.stringify(c)),
      remove: (a: string) => void saved.delete(a),
    };
    const first = new AgentChat("srv/t20", { hc: () => m.hc as any, terminal: () => term, store });
    await until(() => !first.loading && !first.backfilling && first.messages.length === 120);
    first.close(); // writes the copy
    const copy = JSON.parse(saved.get("srv/t20")!);
    expect([copy.path, copy.end, copy.low, copy.transcript.messages.length]).toEqual([DIR + "abc-123.jsonl", m.size(), 0, 120]);

    // the agent wrote more while the app was closed
    m.append(toLines(turn(41)));
    m.calls.length = 0;
    // offline: the conversation is there, with no error and no loader
    const offline = new AgentChat("srv/t20", { hc: () => null, terminal: () => term, store });
    expect([offline.loading, offline.available, offline.messages.length, offline.readError]).toEqual([false, true, 120, null]);
    await new Promise((r) => setTimeout(r, 50));
    expect(offline.readError).toBe(null);
    offline.close();

    const feed = new AgentChat("srv/t20", { hc: () => m.hc as any, terminal: () => term, store });
    expect([feed.loading, feed.available, feed.messages.length]).toEqual([false, true, 120]);
    const shown = feed.messages.slice();
    await until(() => feed.messages.length === 123);
    // one look for the transcript, then the new bytes from the saved offset: nothing is read again
    expect(m.calls).toEqual(["find", "new"]);
    expect(feed.messages.slice(0, 120).every((x, i) => x === shown[i])).toBe(true); // the rows on screen stay
    expect((feed.messages[122]!.blocks[0] as any).text).toBe("answer 41");
    feed.close();
    expect(JSON.parse(saved.get("srv/t20")!).transcript.messages.length).toBe(123);

    // another conversation in this terminal (/clear): the copy is not it, the transcript is read
    m.switchSession("new-1");
    m.append(toLines(turn(1)));
    const other = new AgentChat("srv/t20", { hc: () => m.hc as any, terminal: () => term, store });
    expect(other.messages.length).toBe(123);
    await until(() => other.messages.length === 3);
    other.close();
    expect(JSON.parse(saved.get("srv/t20")!).path).toBe(DIR + "new-1.jsonl");
  }, 20000);

  test("live screen (hardening item 6): a watched working agent is followed by an observer attach, not read every second", async () => {
    const m = fakeMachine();
    m.append(toLines(turn(1)));
    m.setScreen("✻ Herding… (1s · esc to interrupt)\n> ");
    let term: HcTerminal = { address: "srv/t21", cwd: "/", state: "running", pid: 1, foreground: { name: "claude", pid: 4242, cwd: "/" }, status: { app: "claude-code", state: "working" }, cols: 60, rows: 6 };
    const opened: { params: any; push: (s: string) => void; resize: (c: number, r: number) => void; closed: boolean }[] = [];
    (m.hc as any).open = async (method: string, params: any, h: any) => {
      expect(method).toBe("terminal.attach");
      const o = { params, push: (x: string) => h.onData(utf8Encode(x)), resize: (c: number, r: number) => h.onResize?.(c, r), closed: false };
      opened.push(o);
      // the first paint comes before the answer (held by the client until then)
      h.onData(utf8Encode("\x1b[H\x1b[2J✻ Herding… (2s · ↓ 10 tokens · esc to interrupt)\r\n> "));
      return { result: { channel: 9, terminal: { cols: 60, rows: 6 }, resize_notifications: true }, channel: { id: 9, close: () => (o.closed = true), write() {}, resize() {}, focus() {} } };
    };
    const feed = new AgentChat("srv/t21", { hc: () => m.hc as any, terminal: () => term });
    await until(() => !feed.loading);
    expect(opened.length).toBe(0); // unwatched: no stream
    const unwatch = feed.watch();
    await until(() => feed.activity?.elapsed === "2s", 3000);
    // watch only, the terminal's own size, no history, RESIZE asked for
    expect(opened[0]!.params).toEqual({ terminal: "srv/t21", cols: 60, rows: 6, history: 0, observe: true, resize_notifications: true });
    const reads = m.calls.filter((c) => c === "read").length;
    expect(reads).toBeLessThanOrEqual(1); // at most the one read while the stream opened
    opened[0]!.push("\x1b[H\x1b[2J✻ Herding… (9s · ↓ 90 tokens · esc to interrupt)\r\n> ");
    await until(() => feed.activity?.elapsed === "9s", 2000);
    opened[0]!.resize(44, 4); // RESIZE from hc: the next paint is at the new size
    opened[0]!.push("\x1b[H\x1b[2J✻ Spinning… (10s · esc to interrupt)\r\n> ");
    await until(() => feed.activity?.line === "Spinning…", 2000);
    await new Promise((r) => setTimeout(r, 1500));
    expect(m.calls.filter((c) => c === "read").length).toBe(reads); // no screen reads while live
    // idle while watched: the stream stays (Claude Code's input box is followed for the draft sync), no activity
    term = { ...term, status: { app: "claude-code", state: "idle" } };
    feed.onWorld();
    await until(() => feed.activity === null, 2000);
    expect(opened[0]!.closed).toBe(false);
    term = { ...term, status: { app: "claude-code", state: "working" } };
    feed.onWorld();
    await new Promise((r) => setTimeout(r, 300));
    expect(opened.length).toBe(1); // the same stream
    // unwatched: it closes
    unwatch();
    expect(opened[0]!.closed).toBe(true);
    expect(feed.streaming).toBe(false);
    feed.close();
  }, 15000);

  test("live screen refused (an older core): the screen is read every second as before", async () => {
    const m = fakeMachine();
    m.append(toLines(turn(1)));
    m.setScreen("✻ Herding… (3s · esc to interrupt)\n> ");
    const term: HcTerminal = { address: "srv/t22", cwd: "/", state: "running", pid: 1, foreground: { name: "claude", pid: 4242, cwd: "/" }, status: { app: "claude-code", state: "working" } };
    let tries = 0;
    (m.hc as any).open = async () => {
      tries++;
      throw new Error("unknown param observe");
    };
    const feed = new AgentChat("srv/t22", { hc: () => m.hc as any, terminal: () => term });
    await until(() => !feed.loading);
    const unwatch = feed.watch();
    await until(() => feed.activity?.elapsed === "3s", 3000);
    const before = m.calls.filter((c) => c === "read").length;
    await new Promise((r) => setTimeout(r, 2200));
    expect(m.calls.filter((c) => c === "read").length - before).toBeGreaterThanOrEqual(2);
    expect(tries).toBe(1); // not tried again at once
    unwatch();
    feed.close();
  }, 10000);

  test("no transcript: not available", async () => {
    const m = fakeMachine();
    const term: HcTerminal = { address: "srv/t4", cwd: "/", state: "running", pid: 1, foreground: { name: "claude", pid: 999, cwd: "/" }, status: { app: "claude-code", state: "idle" } };
    const feed = new AgentChat("srv/t4", { hc: () => m.hc as any, terminal: () => term });
    await until(() => m.calls.includes("find"));
    await until(() => !feed.loading);
    expect(feed.available).toBe(false);
    expect(feed.messages).toEqual([]);
    feed.close();
  });
});
