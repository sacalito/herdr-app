// Synthetic Codex rollout lines (made up; shaped like ~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl).
const t = (s: number) => new Date(Date.parse("2026-01-01T10:00:00Z") + s * 1000).toISOString();
export const codexLines = [
  { timestamp: t(0), type: "session_meta", payload: { id: "x", cwd: "/home/user/project" } },
  { timestamp: t(1), type: "response_item", payload: { type: "message", role: "developer", content: [{ type: "input_text", text: "instructions" }] } },
  { timestamp: t(2), type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "<environment_context>\n</environment_context>" }] } },
  { timestamp: t(3), type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "list the files" }] } },
  { timestamp: t(4), type: "event_msg", payload: { type: "task_started" } },
  { timestamp: t(5), type: "response_item", payload: { type: "reasoning", summary: [{ type: "summary_text", text: "plan" }], encrypted_content: "zz" } },
  { timestamp: t(6), type: "response_item", payload: { type: "custom_tool_call", call_id: "c1", name: "exec", input: "ls -la\nmore" } },
  { timestamp: t(7), type: "response_item", payload: { type: "custom_tool_call_output", call_id: "c1", output: [{ type: "input_text", text: "a\nb" }] } },
  { timestamp: t(8), type: "response_item", payload: { type: "function_call", call_id: "c2", name: "shell", arguments: JSON.stringify({ command: ["git", "status"] }) } },
  { timestamp: t(9), type: "response_item", payload: { type: "function_call_output", call_id: "c2", output: JSON.stringify({ output: "clean", metadata: {} }) } },
  { timestamp: t(10), type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "two files" }] } },
];
