import { describe, expect, test } from "bun:test";
import { Transcript, claudeProjectDir, clipJsonLine, parseLines, toolSummary } from "../../src/core/transcript";
import { utf8Encode } from "../../src/core/bytes";
import { assistant, noise, toLines, toolResult, turn, user, userBlocks } from "./fixtures/claude";
import { applySubagents } from "../../src/core/chat";
import { codexLines } from "./fixtures/codex";

const entries = (xs: unknown[]) => parseLines(utf8Encode(toLines(xs)), 0).entries;

describe("claude transcript", () => {
  test("turns: blocks merged per API message, results attached, noise skipped", () => {
    const t = new Transcript("claude");
    t.append(entries([...noise, ...turn(1), ...turn(2)]));
    const m = t.messages;
    expect(m.map((x) => x.role)).toEqual(["user", "assistant", "assistant", "user", "assistant", "assistant"]);
    expect(m[1]!.blocks.map((b) => b.kind)).toEqual(["thinking", "tool"]);
    const tool = m[1]!.blocks[1]!;
    expect(tool.kind === "tool" && tool.summary).toBe("echo 1 …");
    expect(tool.kind === "tool" && tool.result).toEqual({ text: "out 1", isError: false });
    expect(m[0]!.time).toBeGreaterThan(0);
  });

  test("pasted text: the <pasted_content> wrapper is not shown, typed text around it stays", () => {
    const t = new Transcript("claude");
    t.append(
      entries([
        { type: "attachment", uuid: "p1", timestamp: "2026-01-01T11:00:00Z", isSidechain: false, attachment: { type: "queued_command", prompt: '<pasted_content id="9cc3">\nAlso this one\n\n\nsecond line\n</pasted_content id="9cc3">', commandMode: "prompt", origin: { kind: "human" } } },
        user('save this \n\n<pasted_content id="7667">\n1234\n5678\n</pasted_content id="7667">'),
      ]),
    );
    expect(t.messages.map((m) => (m.blocks[0]!.kind === "text" ? m.blocks[0]!.text : ""))).toEqual(["Also this one\n\n\nsecond line", "save this \n\n1234\n5678"]);
  });

  test("slash commands, task notifications, queued prompts, interrupts, images", () => {
    const t = new Transcript("claude");
    t.append(
      entries([
        user("<command-name>/model</command-name>\n<command-message>model</command-message>\n<command-args>opus</command-args>"),
        user("<local-command-stdout>Set model to \u001b[1mopus\u001b[22m</local-command-stdout>"),
        user("<task-notification>\n<task-id>a</task-id>\n<summary>Agent \"x\" finished</summary>\n</task-notification>", { origin: { kind: "task-notification" } }),
        { type: "attachment", uuid: "q1", timestamp: "2026-01-01T11:00:00Z", isSidechain: false, attachment: { type: "queued_command", prompt: "also do this", commandMode: "prompt", origin: { kind: "human" } } },
        { type: "attachment", uuid: "q2", timestamp: "2026-01-01T11:00:00Z", isSidechain: false, attachment: { type: "queued_command", prompt: "from a peer", origin: { kind: "peer" } } },
        userBlocks([{ type: "text", text: "[Request interrupted by user]" }]),
        userBlocks([{ type: "text", text: "look" }, { type: "image", source: { type: "base64", media_type: "image/png", data: "AAAA" } }]),
      ]),
    );
    expect(t.messages.map((m) => [m.role, m.blocks[0]!.kind === "text" ? m.blocks[0]!.text : m.blocks[0]!.kind])).toEqual([
      ["user", "/model opus"],
      ["system", "Set model to opus"],
      ["system", 'Agent "x" finished'],
      ["user", "also do this"],
      ["system", "Request interrupted by user"],
      ["user", "look"],
    ]);
    expect(t.messages.at(-1)!.blocks[1]).toEqual({ kind: "image", mediaType: "image/png", base64: "AAAA" });
  });

  test("prepend: older page, result before its call, message split across pages", () => {
    const all = [...turn(1), ...turn(2)];
    const t = new Transcript("claude");
    // newer page starts in the middle of msg-2a (after its thinking line) and holds tool-2's result
    t.append(entries(all.slice(7)));
    expect(t.messages[0]!.blocks.map((b) => b.kind)).toEqual(["tool"]);
    t.takeChanged();
    t.prepend(entries(all.slice(0, 7)));
    expect(t.messages.map((m) => m.role)).toEqual(["user", "assistant", "assistant", "user", "assistant", "assistant"]);
    expect(t.messages[4]!.blocks.map((b) => b.kind)).toEqual(["thinking", "tool"]);
    const late = new Transcript("claude");
    late.append(entries([toolResult("tool-9", [{ type: "text", text: "r" }], true)]));
    late.prepend(entries([assistant("m9", { type: "tool_use", id: "tool-9", name: "Read", input: { file_path: "/a/b.ts" } })]));
    const b = late.messages[0]!.blocks[0]!;
    expect(b.kind === "tool" && [b.summary, b.result]).toEqual(["/a/b.ts", { text: "r", isError: true }]);
  });

  test("dump / restore: the copy goes on where it stopped (a late tool result, a split message, the newest N)", () => {
    const t = new Transcript("claude");
    const [q, think, call, result, answer] = turn(7);
    t.append(entries([...turn(1), ...turn(2), q, think, call]));
    const state = JSON.parse(JSON.stringify(t.dump()));
    const r = Transcript.restore(state)!;
    expect(r.messages).toEqual(t.messages);
    expect(r.takeChanged().size).toBe(0);
    expect(r.pendingTool()?.id).toBe("tool-7");
    r.append(entries([result, answer]));
    t.append(entries([result, answer]));
    expect(r.messages).toEqual(t.messages);
    expect((r.messages[7]!.blocks[1] as any).result.text).toBe("out 7");
    expect(r.meta).toEqual(t.meta);
    // the newest 2 only, and where reading back starts again
    const cut = t.dump(2);
    expect(cut.messages.map((m) => m.id)).toEqual(t.messages.slice(-2).map((m) => m.id));
    expect(t.startOf(2)).toBe(cut.at[0]!);
    expect(t.startOf(100)).toBe(null);
    expect(Transcript.restore({ ...state, at: [] })).toBe(null);
    expect(Transcript.restore(null)).toBe(null);
  });

  test("takeChanged reports touched messages", () => {
    const t = new Transcript("claude");
    t.append(entries(turn(1).slice(0, 3)));
    t.takeChanged();
    t.append(entries(turn(1).slice(3)));
    const ch = t.takeChanged();
    expect(ch.has("msg-1a")).toBe(true); // got its tool result
    expect(ch.has("msg-1b")).toBe(true);
  });
});

describe("codex transcript", () => {
  test("messages, reasoning, tool calls with outputs", () => {
    const t = new Transcript("codex");
    t.append(entries(codexLines));
    expect(t.messages.map((m) => m.role)).toEqual(["user", "assistant"]);
    expect(t.messages[0]!.blocks).toEqual([{ kind: "text", text: "list the files" }]);
    const a = t.messages[1]!.blocks;
    expect(a.map((b) => b.kind)).toEqual(["thinking", "tool", "tool", "text"]);
    expect(a[1]!.kind === "tool" && [a[1]!.summary, a[1]!.result?.text]).toEqual(["ls -la …", "a\nb"]);
    expect(a[2]!.kind === "tool" && [a[2]!.summary, a[2]!.result?.text]).toEqual(["git status", "clean"]);
  });
});

describe("helpers", () => {
  test("parseLines keeps byte offsets and leaves an unfinished line", () => {
    const b = utf8Encode('{"a":"é"}\n\n{"b":2}\n{"c":');
    const { entries: e, consumed } = parseLines(b, 100);
    expect(e.map((x) => x.at)).toEqual([100, 112]);
    expect(consumed).toBe(b.length - 5);
  });
  test("project dir and summaries", () => {
    expect(claudeProjectDir("/home/user/my.repo_x")).toBe("-home-user-my-repo-x");
    expect(toolSummary("Grep", { pattern: "foo", path: "src" })).toBe("foo in src");
    expect(toolSummary("mcp__x__search", { query: "q" })).toBe("q");
    expect(toolSummary("TodoWrite", { todos: [1, 2] })).toBe("2 todos");
    expect(toolSummary("Bash", { command: "x".repeat(300) }).length).toBe(160);
  });
});

describe("clipJsonLine", () => {
  test("cuts long strings, keeps escapes whole, drops a big data string, stays valid JSON", () => {
    const v = { a: "x".repeat(50) + '\\"q\\"' + "y".repeat(100), data: "D".repeat(30), other: ["\u00e9".repeat(80)], short: "ok" };
    const clipped = clipJsonLine(JSON.stringify(v), 52);
    const back = JSON.parse(clipped);
    expect(back.short).toBe("ok");
    expect(back.a.startsWith("x".repeat(50))).toBe(true);
    expect(back.a.endsWith("… truncated")).toBe(true);
    expect(back.data).toBe("D".repeat(30));
    const big = JSON.parse(clipJsonLine(JSON.stringify({ source: { data: "Z".repeat(1024 * 1024 + 1) } })));
    expect(big.source.data).toBe("");
  });
});

describe("meta, todos, pending tool, subagents (items 10, 29, 3)", () => {
  test("model, context, mode, todos from the newest entries, even when older pages come later", () => {
    const usage = (n: number) => ({ input_tokens: 10, cache_creation_input_tokens: 0, cache_read_input_tokens: n });
    const lines = [
      { type: "permission-mode", permissionMode: "default", sessionId: "s" },
      { ...assistant("a1", { type: "text", text: "old" }), message: { id: "a1", role: "assistant", model: "claude-old", usage: usage(1000), content: [{ type: "text", text: "old" }] } },
      { ...assistant("a2", { type: "tool_use", id: "td", name: "TodoWrite", input: { todos: [{ content: "write tests", status: "completed" }, { content: "ship", status: "in_progress", activeForm: "Shipping" }] } }) },
      { type: "permission-mode", permissionMode: "plan", sessionId: "s" },
      { ...assistant("a3", { type: "text", text: "new" }), message: { id: "a3", role: "assistant", model: "claude-new", usage: usage(99_990), content: [{ type: "text", text: "new" }] } },
    ];
    const all = entries(lines);
    const t = new Transcript("claude");
    t.append(all.slice(3));
    t.prepend(all.slice(0, 3));
    expect(t.meta).toEqual({ mode: "plan", model: "claude-new", contextPct: 50 });
    expect(t.todos).toEqual([
      { text: "write tests", status: "completed" },
      { text: "ship", status: "in_progress" },
    ]);
    // more than 200k used once: a 1M window
    t.append(parseLines(utf8Encode(toLines([{ ...assistant("a4", { type: "text", text: "x" }), message: { id: "a4", role: "assistant", model: "claude-new", usage: usage(400_000), content: [] } }])), 1_000_000).entries);
    expect(t.meta!.contextPct).toBe(40);
  });

  test("Opus 5.5: a 1M window, the last answer's tokens only", () => {
    const t = new Transcript("claude");
    t.append(parseLines(utf8Encode(toLines([{ ...assistant("o1", { type: "text", text: "hi" }), message: { id: "o1", role: "assistant", model: "claude-opus-5-5", usage: { input_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 48_000 }, content: [] } }])), 1_000_000).entries);
    expect(t.meta!.contextPct).toBe(5);
    // the session of 2026-12-03: Claude Code's status line said 21%
    t.append(parseLines(utf8Encode(toLines([{ ...assistant("o2", { type: "text", text: "hi" }), message: { id: "o2", role: "assistant", model: "claude-opus-5-5", usage: { input_tokens: 2, cache_creation_input_tokens: 749, cache_read_input_tokens: 215_191, output_tokens: 117 }, content: [] } }])), 2_000_000).entries);
    expect(t.meta!.contextPct).toBe(22);
  });

  test("effort from the last answer", () => {
    const t = new Transcript("claude");
    t.append(parseLines(utf8Encode(toLines([{ ...assistant("e1", { type: "text", text: "hi" }), effort: "xhigh" }])), 1_000_000).entries);
    expect(t.meta!.effort).toBe("xhigh");
  });

  test("codex: model, approval policy, context from token_count", () => {
    const t = new Transcript("codex");
    t.append(
      entries([
        { type: "turn_context", payload: { model: "gpt-x", approval_policy: "on-request" } },
        { type: "event_msg", payload: { type: "token_count", info: { last_token_usage: { input_tokens: 64_000 }, model_context_window: 256_000 } } },
      ]),
    );
    expect(t.meta).toEqual({ model: "gpt-x", mode: "on-request", contextPct: 25 });
  });

  test("the pending tool call and subagent progress", () => {
    const t = new Transcript("claude");
    t.append(entries([...turn(1), assistant("m9", { type: "tool_use", id: "ag", name: "Agent", input: { description: "explore" } }), assistant("m9", { type: "tool_use", id: "p", name: "Bash", input: { command: "ls" } })]));
    expect(t.pendingTool()?.id).toBe("p");
    expect(t.openSubagents()).toEqual(["ag"]);
    applySubagents(t, "ag\t0\t12\tRead\nunknown\t1\t3\t\n");
    const ag = t.messages.at(-1)!.blocks[0] as any;
    expect(ag.subagent).toEqual({ messages: 12, lastTool: "Read", done: false });
    applySubagents(t, "ag\t1\t20\tBash\n");
    expect(t.openSubagents()).toEqual([]);
    t.append(entries([toolResult("p", "ok")]));
    expect(t.pendingTool()).toBeNull();
  });
});
