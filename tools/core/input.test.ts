/// <reference types="node" />
// The chat <-> terminal input sync (src/core/input.ts, screen.ts inputBox): Claude Code's box read from real screens
// (fixtures/input-box: v2.1.346 at 80 columns, `tmux capture-pane -e`), and the keys that change it.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { clearKeys, inputEdit, joinInputRows, PIECE, sameInput, typable } from "../../src/core/input";
import { headless, inputBox, inputBoxHeld } from "../../src/core/screen";

const screen = async (name: string) => {
  const Term = headless()!;
  // a 80 x 30 pane, captured whole
  const term = new Term({ cols: 80, rows: 30, scrollback: 0, allowProposedApi: true });
  const text = readFileSync(join(__dirname, "fixtures/input-box", `${name}.ans`), "utf8").replace(/\s+$/, "").replace(/\n/g, "\r\n");
  await new Promise<void>((r) => term.write(text, r));
  return term;
};

describe("input box on screen", () => {
  test("an image in the box: not followed for sync, but seen so it is emptied before a send", async () => {
    const Term = headless()!;
    const term = new Term({ cols: 80, rows: 10, scrollback: 0, allowProposedApi: true });
    const rule = "─".repeat(80);
    await new Promise<void>((r) => term.write(`\r\n\r\n${rule}\r\n❯ [Image #3] can tou see\r\n${rule}\r\n`, r));
    expect(inputBox(term)).toBeNull();
    expect(inputBoxHeld(term)).toBe("[Image #3] can tou see");
  });
  test("the dim placeholder is no text", async () => {
    expect(inputBox(await screen("empty"))).toBe("");
  });
  test("a wrapped line comes back as one line", async () => {
    expect(inputBox(await screen("wrap"))).toBe("hello world this is a long typed prompt that should wrap past the eighty column width of the box ok");
  });
  test("a real line break stays", async () => {
    expect(inputBox(await screen("multi"))).toBe("hello world this is a long typed prompt that should wrap past the eighty column width of the box ok\nsecond line");
  });
  test("no box (a question is open) = unknown", async () => {
    const Term = headless()!;
    const term = new Term({ cols: 80, rows: 6, scrollback: 0, allowProposedApi: true });
    await new Promise<void>((r) => term.write("Do you want to proceed?\r\n❯ 1. Yes\r\n  2. No\r\n", r));
    expect(inputBox(term)).toBeNull();
  });
});

describe("rows back to text", () => {
  test("wrap, hard cut, line break (80 columns: a break is real when the next word fits in 68)", () => {
    const row = "x".repeat(60) + " end";
    expect(joinInputRows([row, "longword"], 80)).toBe(row + " longword"); // 64 + 1 + 8 > 68: a wrap
    expect(joinInputRows(["short", "next"], 80)).toBe("short\nnext"); // it would have fit: a real break
    const url = "https://" + "a".repeat(70);
    expect(joinInputRows([url, "bcd"], 80)).toBe(url + "bcd"); // one word longer than the row
    expect(joinInputRows(["one", "", "three"], 80)).toBe("one\n\nthree");
  });
});

describe("keys that change the box", () => {
  test("typing on: only the new end", () => {
    expect(inputEdit("hello", "hello world")).toEqual([" world"]);
  });
  test("a few characters off the end: Backspaces", () => {
    expect(inputEdit("hello world", "hello wo")).toEqual(["\x7f\x7f\x7f"]);
    expect(inputEdit("hello", "help")).toEqual(["\x7f\x7f", "p"]);
  });
  test("a change far back or across lines: cleared and typed again", () => {
    const e = inputEdit("a\nb", "x");
    expect(e[0]).toBe(clearKeys("a\nb"));
    expect(e[1]).toBe("x");
    expect(inputEdit("x".repeat(100), "y")[1]).toBe("y");
  });
  test("newlines as Alt+Enter, control characters dropped, pieces of PIECE characters", () => {
    expect(inputEdit("", "a\nb\tc\x07")).toEqual(["a\x1b\rb c"]);
    const long = inputEdit("", "é".repeat(PIECE * 2 + 5));
    expect(long.map((p) => [...p].length)).toEqual([PIECE, PIECE, 5]);
  });
  test("what is never typed into the box", () => {
    expect(typable("fix it")).toBe(true);
    expect(typable("/clear")).toBe(false);
    expect(typable("!ls")).toBe(false);
    expect(typable("[Pasted text #1 +20 lines]")).toBe(false);
    expect(sameInput("a  b\nc", "a b c ")).toBe(true);
  });
});
