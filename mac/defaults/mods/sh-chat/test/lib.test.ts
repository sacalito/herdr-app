// lib.js: what the chat view works out before it draws (ported from the phone's src/ui/chat/).

import { describe, expect, test } from "bun:test";
// @ts-ignore plain JS module of the mod
import * as L from "../lib.js";

const colors = { terminal_foreground: "#fg", ansi1: "#1", ansi2: "#2", ansi3: "#3", ansi4: "#4", ansi5: "#5", ansi6: "#6", ansi8: "#8" };
const tool = (name: string, input: unknown, result?: { text: string; isError: boolean }) => ({ kind: "tool", id: name + JSON.stringify(input).length, name, summary: "", input, result });

describe("lib", () => {
  test("segments: prose and fenced code apart, single line breaks kept", () => {
    expect(L.segments("one\ntwo\n\n```ts\nconst a = 1;\n```\nafter")).toEqual([
      { kind: "md", text: "one  \ntwo" },
      { kind: "code", lang: "ts", code: "const a = 1;" },
      { kind: "md", text: "after" },
    ]);
    // a fence never closed takes the rest
    expect(L.segments("~~~\nx\ny")).toEqual([{ kind: "code", lang: "", code: "x\ny" }]);
  });

  test("codeLines: lines of colored spans, capped", () => {
    const r = L.codeLines('const a = "x"; // note\nfoo(1)', "ts", colors);
    expect(r.lines.length).toBe(2);
    expect(r.lines[0].map((s: any) => s.color)).toEqual(["#5", "#fg", "#2", "#fg", "#8"]);
    expect(r.lines[1][0]).toEqual({ text: "foo", color: "#4" });
    expect(L.codeLines("a\nb\nc", "", colors, 2)).toMatchObject({ more: 1, longest: 1 });
  });

  test("lineDiff, patchLines and the +/- count", () => {
    const d = L.lineDiff("a\nb\nc", "a\nB\nc");
    expect(d.map((l: any) => l.kind + l.text)).toEqual([" a", "-b", "+B", " c"]);
    expect(L.diffCount(d)).toEqual({ added: 1, removed: 1 });
    expect(L.patchLines("*** Begin Patch\n*** Update File: x.ts\n@@ fn @@\n-a\n+b\n c\n*** End Patch").map((l: any) => l.kind)).toEqual(["@", "@", "-", "+", " "]);
  });

  test("tool edits, runs and folding", () => {
    expect(L.toolDiffs(tool("Write", { file_path: "/a", content: "x\ny" }))[0]).toMatchObject({ path: "/a" });
    const multi = L.toolDiffs(tool("MultiEdit", { file_path: "/a", edits: [{ old_string: "a", new_string: "b" }, { old_string: "c", new_string: "d" }] }));
    expect(multi.length).toBe(2);
    expect(L.diffCount(multi[0].head)).toEqual({ added: 2, removed: 2 });
    expect(multi[1].head).toBe(null);
    expect(L.toolDiffs(tool("Bash", { command: "ls" }))).toEqual([]);
    expect(L.runLabel([{ name: "Bash" }, { name: "Bash" }])).toBe("2 Bash calls");
    expect(L.runLabel([{ name: "Bash" }, { name: "Read" }, { name: "Bash" }])).toBe("3 tool calls: Bash x2, Read");
    expect(L.toolRunning(tool("Bash", {}))).toBe(true);
    expect(L.toolRunning(tool("Bash", {}, { text: "", isError: false }))).toBe(false);
  });

  test("rows: gaps, time dividers; parts join tool runs", () => {
    const m = (id: string, role: string, time: number) => ({ id, role, time, blocks: [{ kind: "text", text: id }] });
    const rows = L.rowsFor([m("a", "user", 0), m("b", "assistant", 1000), m("c", "assistant", 2000), m("d", "user", 2000 + L.GAP_FOR_TIME + 1)]);
    expect(rows.map((r: any) => r.gap)).toEqual([0, 12, 6, 12]);
    expect(rows.map((r: any) => Boolean(r.divider))).toEqual([false, false, false, true]);
    expect(L.rowsFor([m("a", "user", 0), m("b", "user", 1)], 1).map((r: any) => r.key)).toEqual(["b"]);
    const parts = L.partsOf([{ kind: "text", text: " " }, tool("Bash", 1), tool("Read", 2), { kind: "text", text: "x" }]);
    expect(parts.map((p: any) => (p.kind === "tools" ? p.tools.length : p.block.kind))).toEqual([2, "text"]);
  });

  test("search: newest match first, ranges for the highlight", () => {
    const m = (id: string, text: string) => ({ id, role: "assistant", time: 0, blocks: [{ kind: "text", text }] });
    expect(L.findMatches([m("a", "Hello"), m("b", "nope"), m("c", "hello again")], "HEL")).toEqual(["c", "a"]);
    expect(L.findMatches([m("a", "Hello")], "h")).toEqual([]);
    expect(L.rangesOf("ab AB ab", "ab")).toEqual([[0, 2], [3, 5], [6, 8]]);
  });

  test("meta bar, todos, times", () => {
    expect(L.modelName("claude-opus-5-5")).toBe("Opus 5.5");
    expect(L.modelName("gpt-6")).toBe("gpt-6");
    expect(L.effortTitle("xhigh")).toBe("Extra high");
    expect(L.modeOf("plan")).toMatchObject({ label: "Plan mode", tone: "working" });
    expect(L.modeOf("odd")).toMatchObject({ label: "odd" });
    expect(L.ringStep(42)).toBe(40);
    expect(L.todoState([{ text: "a", status: "completed" }, { text: "b", status: "in_progress" }])).toMatchObject({ done: 1, total: 2, current: { text: "b" } });
    expect(L.todoState([{ text: "a", status: "completed" }])).toBe(null);
    expect(L.elapsedText(42_000)).toBe("42s");
    expect(L.alpha("#ff0000", 0.5)).toBe("#ff000080");
    const now = new Date(2026, 11, 4, 10, 0).getTime();
    expect(L.clockText(new Date(2026, 11, 4, 9, 5).getTime(), now)).toBe("09:05");
    expect(L.clockText(new Date(2026, 11, 3, 9, 5).getTime(), now)).toBe("Dec 3");
  });
});
