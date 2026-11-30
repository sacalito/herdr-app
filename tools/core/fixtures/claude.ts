// Synthetic Claude Code transcript lines (made up; shaped like ~/.claude/projects/*/<session>.jsonl).
const base = { isSidechain: false, userType: "external", cwd: "/home/user/project", sessionId: "s-1", version: "2.0.0", gitBranch: "main" };
let clock = Date.parse("2026-01-01T10:00:00Z");
const ts = () => new Date((clock += 1000)).toISOString();
let n = 0;
const uuid = () => `u-${++n}`;

export const user = (text: string, extra: Record<string, unknown> = {}) => ({ ...base, type: "user", uuid: uuid(), timestamp: ts(), message: { role: "user", content: text }, ...extra });
export const userBlocks = (content: unknown[], extra: Record<string, unknown> = {}) => ({ ...base, type: "user", uuid: uuid(), timestamp: ts(), message: { role: "user", content }, ...extra });
export const assistant = (msgId: string, block: unknown) => ({ ...base, type: "assistant", uuid: uuid(), timestamp: ts(), message: { id: msgId, role: "assistant", model: "m", content: [block] } });
export const toolResult = (id: string, content: unknown, isError = false) =>
  userBlocks([{ type: "tool_result", tool_use_id: id, content, is_error: isError }], { toolUseResult: { stdout: "" } });

/** One turn: prompt, thinking, a tool call, its result, an answer. */
export function turn(i: number, pad = "") {
  return [
    user(`question ${i}${pad}`),
    assistant(`msg-${i}a`, { type: "thinking", thinking: `thinking ${i}` }),
    assistant(`msg-${i}a`, { type: "tool_use", id: `tool-${i}`, name: "Bash", input: { command: `echo ${i}\nsecond line`, description: "say it" } }),
    toolResult(`tool-${i}`, `out ${i}`),
    assistant(`msg-${i}b`, { type: "text", text: `answer ${i}` }),
  ];
}

export const noise = [
  { type: "mode", mode: "normal", sessionId: "s-1" },
  { type: "file-history-snapshot", messageId: "x", snapshot: {}, isSnapshotUpdate: false },
  user("<local-command-caveat>Caveat: ignore</local-command-caveat>", { isMeta: true }),
  user("<system-reminder>hidden</system-reminder>"),
  { ...base, type: "system", subtype: "turn_duration", uuid: uuid(), timestamp: ts(), durationMs: 5 },
  { ...base, type: "attachment", uuid: uuid(), timestamp: ts(), attachment: { type: "hook_success", content: "" } },
  { ...assistant("side", { type: "text", text: "sidechain" }), isSidechain: true },
];

export const toLines = (entries: unknown[]) => entries.map((e) => JSON.stringify(e)).join("\n") + "\n";
