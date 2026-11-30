import { describe, expect, test } from "bun:test";
import { enrichPrompt, keysOnScreen, parseActivity, parsePartial, parsePrompt } from "../../src/core/prompt";

// Synthetic screens, shaped like Claude Code / Codex menus.
const boxed = `
 > run the tests

● Bash(npm test)
  ⎿  Running…

╭──────────────────────────────────────────────────────────────╮
│ Bash command                                                 │
│                                                              │
│   npm test                                                   │
│   Run the test suite                                         │
│                                                              │
│ Do you want to proceed?                                      │
│ ❯ 1. Yes                                                     │
│   2. Yes, and don't ask again for npm test commands in /app  │
│   3. No, and tell Claude what to do differently (esc)        │
╰──────────────────────────────────────────────────────────────╯
`;

const plain = `
Steps:
1. first thing
2. second thing

────────────────────────────────────────
 Edit file
 src/a.ts
 Do you want to make this edit to a.ts?
   1. Yes
 ❯ 2. Yes, allow all edits during this session (shift+tab)
   3. No, and tell Claude what to do differently (esc)
`;

const question = `
 ☐ Database

Which database should we use?

❯ 1. Postgres
     Relational, the default
  2. SQLite
     One file
  3. Type something.
──────────
  4. Chat about this

Enter to select · ↑/↓ to navigate · Esc to cancel
`;

const codex = `
  Would you like to run the following command?

  $ git push origin main

› 1. Yes, proceed (y)
  2. Yes, and don't ask again for this command (a)
  3. No, and tell Codex what to do differently (esc)

  Press enter to confirm or esc to cancel
`;

const twelve = ["Pick one?", ...Array.from({ length: 12 }, (_, i) => `${i === 1 ? "❯ " : "  "}${i + 1}. opt ${i + 1}`)].join("\n");

describe("parsePrompt", () => {
  test("boxed permission prompt", () => {
    expect(parsePrompt(boxed)).toEqual({
      question: "Do you want to proceed?",
      options: [
        { label: "Yes", keys: ["1"] },
        { label: "Yes, and don't ask again for npm test commands in /app", keys: ["2"] },
        { label: "No, and tell Claude what to do differently", keys: ["3"] },
      ],
    });
  });
  test("plain prompt; an earlier numbered list is not the menu", () => {
    const p = parsePrompt(plain)!;
    expect(p.question).toBe("Do you want to make this edit to a.ts?");
    expect(p.options.map((o) => o.keys[0])).toEqual(["1", "2", "3"]);
    expect(p.options[1]!.label).toBe("Yes, allow all edits during this session (shift+tab)");
  });
  test("question with descriptions and a separator", () => {
    const p = parsePrompt(question)!;
    expect(p.question).toBe("Which database should we use?");
    expect(p.options.map((o) => o.label)).toEqual(["Postgres", "SQLite", "Type something.", "Chat about this", "Cancel"]);
    expect(p.options.at(-1)!.keys).toEqual(["esc"]);
  });
  test("codex approval", () => {
    const p = parsePrompt(codex)!;
    expect(p.question).toBe("Would you like to run the following command?");
    expect(p.options.map((o) => o.label)).toEqual(["Yes, proceed", "Yes, and don't ask again for this command", "No, and tell Codex what to do differently"]);
  });
  test("more than nine options use arrows from the highlighted one", () => {
    const p = parsePrompt(twelve)!;
    expect(p.options[0]!.keys).toEqual(["1"]);
    expect(p.options[9]!.keys).toEqual([...Array(8).fill("down"), "enter"]);
  });
  test("no menu", () => {
    expect(parsePrompt("just output\n$ ")).toBeNull();
  });
});

// Synthetic working screens.
const claudeWorking = `
● I'll run the tests now.

● Bash(npm test -- --watch=false)
  ⎿  Running…

✻ Herding… (13s · ↓ 1.3k tokens · esc to interrupt)

──────────────────────────────────────────────
> 
──────────────────────────────────────────────
  ⏵⏵ accept edits on (shift+tab to cycle)
`;

const claudeThinking = `
● Read(src/a.ts)
  ⎿  Read 120 lines

✶ Pondering… (esc to interrupt · ctrl+t to show todos)
  ⎿  Next: write the tests

──────────────────────────────────────────────
> 
`;

const claudeLong = `
● Edit(src/b.ts)
  ⎿  Updated src/b.ts with 2 additions

✳ Cogitating… (1m 05s · ↑ 4.2k tokens · thought for 7s)
──────────────
> 
`;

const claudeWaiting = `
● Agent(Review the code)
  ⎿  Backgrounded agent

✻ Waiting for 3 background agents to finish
──────────────
> 
`;

const codexWorking = `
• Ran git status
  └ clean

• Working (12s • esc to interrupt)

› Ask Codex to do anything
`;

describe("parseActivity", () => {
  test("Claude Code spinner with a running tool", () => {
    expect(parseActivity(claudeWorking)).toEqual({ line: "Herding…", elapsed: "13s", detail: "↓ 1.3k tokens", tool: "Bash(npm test -- --watch=false)" });
  });
  test("hints dropped; a finished tool is not running", () => {
    expect(parseActivity(claudeThinking)).toEqual({ line: "Pondering…" });
    expect(parseActivity(claudeLong)).toEqual({ line: "Cogitating…", elapsed: "1m 05s", detail: "↑ 4.2k tokens · thought for 7s" });
  });
  test("a status without brackets", () => {
    expect(parseActivity(claudeWaiting)).toEqual({ line: "Waiting for 3 background agents to finish" });
  });
  test("Codex", () => {
    expect(parseActivity(codexWorking)).toEqual({ line: "Working", elapsed: "12s" });
  });
  test("nothing to show", () => {
    expect(parseActivity("$ ls\na b\n$ ")).toBeNull();
    expect(parseActivity("● Done. All tests pass.\n> ")).toBeNull();
  });
});

describe("partial answer (item 27)", () => {
  test("the text block above the spinner", () => {
    const screen = `
> why is it slow

● The world is rebuilt every 5 s because
  each refresh calls doc.get per machine.

  A cache would fix it.

✻ Herding… (8s · ↓ 300 tokens · esc to interrupt)
──────────
> `;
    expect(parsePartial(screen)).toBe("The world is rebuilt every 5 s because\neach refresh calls doc.get per machine.\n\nA cache would fix it.");
  });
  test("a tool call or no answer yet: null", () => {
    expect(parsePartial(claudeWorking)).toBeNull();
    expect(parsePartial("> hi\n\n✻ Herding… (1s · esc to interrupt)\n")).toBeNull();
    expect(parsePartial("● Done.\n> ")).toBeNull();
  });
});

describe("enrichPrompt / keysOnScreen (items 3, 19, 24)", () => {
  const tool = { kind: "tool" as const, id: "q1", name: "AskUserQuestion", summary: "", input: { questions: [{ question: "Which?", multiSelect: true, options: [] }] } };
  test("AskUserQuestion multi-select: submit option taken out, tell-instead = Type something", () => {
    const p = enrichPrompt(
      { question: "Which?", options: [{ label: "A", keys: ["1"] }, { label: "B", keys: ["2"] }, { label: "Type something.", keys: ["3"] }, { label: "Submit", keys: ["4"] }, { label: "Cancel", keys: ["esc"] }] },
      tool,
    );
    expect([p.multiSelect, p.submitKeys, p.tellInsteadKeys, p.options.length, p.tool?.id]).toEqual([true, ["4"], ["3"], 4, "q1"]);
  });
  test("keys follow the label on the new screen", () => {
    const seen = { question: "q", options: [{ label: "Yes", keys: ["1"] }, { label: "No", keys: ["2"] }] };
    expect(keysOnScreen(seen, 1, { question: "q", options: [{ label: "Maybe", keys: ["1"] }, { label: "Yes", keys: ["2"] }, { label: "No", keys: ["3"] }] })).toEqual(["3"]);
    expect(keysOnScreen(seen, 1, null)).toBeNull();
    expect(keysOnScreen(seen, 0, { question: "other", options: [{ label: "Z", keys: ["1"] }] })).toBeNull();
  });
});
