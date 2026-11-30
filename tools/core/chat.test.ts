import { describe, expect, test } from "bun:test";
import { AgentChat } from "../../src/core/chat";
import type { HcTerminal } from "../../src/core/world-builder";
import { base64Encode, concat, utf8Decode, utf8Encode } from "../../src/core/bytes";
import { toLines, turn } from "./fixtures/claude";

/** A machine with one growing Claude transcript, reached through a fake machine.exec. */
function fakeMachine() {
  let file: Uint8Array = new Uint8Array(0);
  let screen = "";
  const calls: string[] = [];
  const ok = (b: Uint8Array | string) => ({ code: 0, stdout: base64Encode(typeof b === "string" ? utf8Encode(b) : b), stderr: "" });
  const hc = {
    alive: true,
    async call(method: string, p: any) {
      if (method === "terminal.read") return { text: screen };
      if (method !== "machine.exec") throw new Error(method);
      expect(p.on).toBe("srv");
      const [, , script, , ...args] = p.argv as string[];
      if (script!.includes(".claude/sessions")) {
        calls.push("session");
        return args.includes("4242") ? ok(JSON.stringify({ pid: 4242, sessionId: "abc-123", cwd: "/home/user/my.app" })) : { code: 3, stdout: "", stderr: "" };
      }
      if (script!.includes(".claude/projects")) {
        calls.push("find");
        expect(args).toEqual(["-home-user-my-app", "abc-123"]);
        return ok(`/home/user/.claude/projects/-home-user-my-app/abc-123.jsonl\n${file.length}\n`);
      }
      const from = Number(script!.startsWith("wc") ? args[1] : args[1]) - 1;
      const len = Number(args[2]);
      const slice = file.slice(from, from + len);
      if (script!.startsWith("wc")) {
        calls.push("new");
        return ok(concat([utf8Encode(`${file.length}\n`), slice]));
      }
      calls.push(`range ${from} ${len}`);
      return ok(slice);
    },
  };
  return {
    hc,
    calls,
    append: (s: string | Uint8Array) => (file = concat([file, typeof s === "string" ? utf8Encode(s) : s])),
    size: () => file.length,
    setScreen: (s: string) => (screen = s),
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
    let fired = 0;
    feed.subscribe(() => fired++);
    await until(() => feed.messages.length >= 200);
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
    expect(shape).toEqual(["text", "thinking+tool", "text", "text+img3", "text", "thinking+tool", "text", "text", "thinking+tool", "text", "text+img2"]);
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

  test("no transcript: not available", async () => {
    const m = fakeMachine();
    const term: HcTerminal = { address: "srv/t4", cwd: "/", state: "running", pid: 1, foreground: { name: "claude", pid: 999, cwd: "/" }, status: { app: "claude-code", state: "idle" } };
    const feed = new AgentChat("srv/t4", { hc: () => m.hc as any, terminal: () => term });
    await until(() => m.calls.includes("session"));
    await new Promise((r) => setTimeout(r, 20));
    expect(feed.available).toBe(false);
    expect(feed.messages).toEqual([]);
    feed.close();
  });
});
