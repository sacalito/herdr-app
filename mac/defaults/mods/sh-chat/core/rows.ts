// The bare message list: one row per message, role + plain text.

import type { ChatMessage } from "../../../../../src/core/contract";

export type Row = { id: string; role: ChatMessage["role"]; time: number; text: string };

/** Text and tool calls of each message, in order; thinking is left out, messages with nothing to show too. */
export function rowsOf(messages: readonly ChatMessage[]): Row[] {
  const rows: Row[] = [];
  for (const m of messages) {
    const parts: string[] = [];
    for (const b of m.blocks) {
      if (b.kind === "text") {
        if (b.text.trim()) parts.push(b.text.trim());
      } else if (b.kind === "tool") parts.push(`[${b.name}] ${b.summary}`.trim());
      else if (b.kind === "image") parts.push("[image]");
    }
    if (parts.length) rows.push({ id: m.id, role: m.role, time: m.time, text: parts.join("\n") });
  }
  return rows;
}
