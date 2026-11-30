import { describe, expect, test } from "bun:test";
import { Transcript, claudeProjectDir, parseLines, toolSummary } from "../../src/core/transcript";
import { utf8Encode } from "../../src/core/bytes";
import { assistant, noise, toLines, toolResult, turn, user, userBlocks } from "./fixtures/claude";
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
