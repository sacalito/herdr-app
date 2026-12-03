import { describe, expect, test } from "bun:test";
import { enrichPrompt, keysOnScreen, parseActivity, parseContinue, parseLogin, parsePartial, parseMode, parsePrompt, parseSelectMenu, parseSetup } from "../../src/core/prompt";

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

describe("AskUserQuestion with a wrapped question (seen 2026-12-02)", () => {
  const screen = `
 +17869813611 None {'MMS': True, 'SMS': True, 'voice': True}
────────────────────────────────────────────────────────────
 ☐ Area code

 ▎ The new MB office is in Fort Lauderdale (1 E Broward Blvd), not
 ▎ Miami. Twilio has no 954 or 305 numbers left. Which area code
 ▎ should I buy (about $1.15/month)?

 ❯ 1. 754 Fort Lauderdale (Recommended)
      Matches the office address. Example: +1 754 256 6671.
   2. 786 Miami
      Miami overlay. Example: +1 786 869 5799.
   3. Type something.
────────────────────────────────────────────────────────────
   4. Chat about this

 Enter to select · ↑/↓ to navigate · Esc to cancel
`;
  const full = "The new MB office is in Fort Lauderdale (1 E Broward Blvd), not Miami. Twilio has no 954 or 305 numbers left. Which area code should I buy (about $1.15/month)?";
  test("the whole question, not its last row", () => {
    const p = parsePrompt(screen)!;
    expect(p.question).toBe(full);
    expect(p.options.map((o) => o.label)).toEqual(["754 Fort Lauderdale (Recommended)", "786 Miami", "Type something.", "Chat about this", "Cancel"]);
  });
  test("question text and option descriptions from the transcript", () => {
    const tool = {
      kind: "tool" as const, id: "q2", name: "AskUserQuestion", summary: "",
      input: { questions: [
        { header: "Other", question: "Something else?", options: [{ label: "X", description: "x" }] },
        { header: "Area code", question: full, options: [{ label: "754 Fort Lauderdale (Recommended)", description: "Matches the office." }, { label: "786 Miami", description: "Miami overlay." }] },
      ] },
    };
    const p = enrichPrompt(parsePrompt(screen)!, tool);
    expect(p.question).toBe(full);
    expect(p.options.map((o) => o.description)).toEqual(["Matches the office.", "Miami overlay.", undefined, undefined, undefined]);
  });
  test("a one-row question keeps the command above it out", () => {
    expect(parsePrompt(boxed)!.question).toBe("Do you want to proceed?");
  });
});

describe("wrapped rows on a narrow screen", () => {
  test("a long option label keeps its wrapped row, (esc) included", () => {
    const perm = `
 Bash command

   npm test --workspace packages/api
   Run the API tests

 Do you want to proceed?
 ❯ 1. Yes
   2. Yes, and don't ask again for npm test
      commands in /root/github/sacalito/app
   3. No, and tell Claude what to do
      differently (esc)
`;
    const p = parsePrompt(perm)!;
    expect(p.options.map((o) => o.label)).toEqual(["Yes", "Yes, and don't ask again for npm test commands in /root/github/sacalito/app", "No, and tell Claude what to do differently"]);
  });
  test("a menu without numbers: the whole question", () => {
    const trust = `
 Quick safety check: Is this a project you created
 or one you trust? (Like your own code, a well-known
 open source project, or work from your team)

 ❯ No, exit
   Yes, I trust this folder

 Enter to confirm · Esc to cancel
`;
    expect(parseSelectMenu(trust)!.question).toBe("Quick safety check: Is this a project you created or one you trust?");
  });
  test("a question with no ? mark: every row of it", () => {
    const noq = `
 Claude wants to run this command and it needs your
 approval before it goes ahead

 ❯ 1. Yes
   2. No
`;
    expect(parsePrompt(noq)!.question).toBe("Claude wants to run this command and it needs your approval before it goes ahead");
  });
});

describe("first run / sign-in screens (parseSetup)", () => {
  const signIn = `
 Welcome to Claude Code v2.1.334

  Browser didn't open? Use the url below to sign in (c to copy)

https://claude.ai/oauth/authorize?code=true&client_id=abc-123&state=z-bcUjVgqRGlQAgkEwF
_akAX7_wnLHvs9Zr5IRfrqoHSI

  Paste code here if prompted >

  Esc to go back
`;
  test("the link is joined back from its wrapped rows; the code is asked for", () => {
    const p = parseSetup(signIn)!;
    expect(p.login).toEqual({ url: "https://claude.ai/oauth/authorize?code=true&client_id=abc-123&state=z-bcUjVgqRGlQAgkEwF_akAX7_wnLHvs9Zr5IRfrqoHSI", code: true });
    expect(p.options).toEqual([{ label: "Cancel", keys: ["esc"] }]);
    expect(parseLogin(signIn)?.question).toBe("Sign in to Claude");
  });
  test("login method menu (highlighted option)", () => {
    const p = parseSetup(`
 Claude Code can be used with your Claude subscription or billed based on API usage through your Console account.

 Select login method:

 ❯ 1. Claude account with subscription · Pro, Max, Team, or Enterprise

   2. Anthropic Console account · API usage billing

   3. 3rd-party platform · Amazon Bedrock, Microsoft Foundry, or Vertex AI
`)!;
    expect(p.question).toBe("Select login method:");
    expect(p.options.map((o) => o.keys[0])).toEqual(["1", "2", "3", "esc"]);
    expect(p.login).toBeUndefined();
  });
  test("press Enter to continue", () => {
    expect(parseSetup("\n Login successful. Press Enter to continue…\n")).toEqual({ question: "Login successful.", options: [{ label: "Continue", keys: ["enter"] }] });
    expect(parseContinue(" Security notes:\n\n 1. Claude can make mistakes\n 2. Due to prompt injection risks\n\n Press Enter to continue…\n")?.question).toBe("Security notes:");
  });
  test("a fresh start's tips list is no question", () => {
    expect(parseSetup(" Tips for getting started:\n\n 1. Run /init to create a CLAUDE.md file\n 2. Use Claude to help with file analysis\n\n> \n")).toBeNull();
  });
});

describe("menu without numbers (folder trust)", () => {
  const trust = ` Accessing workspace:

 /tmp/cc-trust-test

 Quick safety check: Is this a project you created or one you trust? (Like your own code, a well-known open source project, or work from your team). If not, take a moment to review what's in this
 folder first.

 Claude Code'll be able to read, edit, and execute files here.

 Security guide

 ❯ No, exit
   Yes, I trust this folder

 Enter to confirm · Esc to cancel
`;
  test("options, arrows from the highlighted one, question up to the ?", () => {
    const p = parseSelectMenu(trust)!;
    expect(p.question).toBe("Quick safety check: Is this a project you created or one you trust?");
    expect(p.options).toEqual([{ label: "No, exit", keys: ["enter"] }, { label: "Yes, I trust this folder", keys: ["down", "enter"] }]);
    expect(parseSetup(trust)?.options.length).toBe(2);
  });
  test("an arrow line with no hint under it is no menu", () => {
    expect(parseSelectMenu(" ❯ fix the bug\n   ok\n")).toBeNull();
  });
});

describe("parseMode", () => {
  test("the line under the input box", () => {
    expect(parseMode("> \n  ⏵⏵ bypass permissions on (shift+tab to cycle) · ← for agents\n")).toBe("bypassPermissions");
    expect(parseMode("> \n  ⏸ plan mode on (shift+tab to cycle)\n")).toBe("plan");
    expect(parseMode("> \n  ⏸ manual mode on\n")).toBe("default");
    expect(parseMode("> \n  ⏵⏵ auto mode on (shift+tab to cycle)\n")).toBe("auto");
    expect(parseMode("> \n  ? for shortcuts\n")).toBe("default");
    // a question open (the menu replaced the input box): no mode, the picker must not press shift+tab
    expect(parseMode("❯ fix it\n Do you want to make this edit?\n ❯ 1. Yes\n   2. Yes, allow all edits\n   3. No\n")).toBeNull();
    expect(parseMode(" ❯ No, exit\n   Yes, I trust this folder\n Enter to confirm · Esc to cancel\n")).toBeNull();
    // "plan mode on" in the conversation above the input box is not the mode
    expect(parseMode("● plan mode on is what you want\n❯ \n  ⏵⏵ accept edits on\n")).toBe("acceptEdits");
  });
});

describe("table rows as options (/model)", () => {
  test("the first column is the label", () => {
    const p = parsePrompt(` Select model
 ❯ 1. Default (recommended)  Opus 5.5 · Best for everyday, complex tasks
   2. Opus 5.5 ✔             For complex work and everyday tasks
   3. Sonnet 5.5             Most efficient for simpler tasks
`)!;
    expect(p.options.slice(0, 3).map((o) => o.label)).toEqual(["Default (recommended)  Opus 5.5 · Best for everyday, complex tasks", "Opus 5.5 ✔", "Sonnet 5.5"]);
  });
});

describe("no bogus cards from the conversation (review 2026-12-02)", () => {
  test("an OAuth link in a permission prompt keeps the menu", () => {
    const scr = " Bash command\n   curl https://github.com/login/oauth/authorize?client_id=x\n Do you want to proceed?\n ❯ 1. Yes\n   2. No\n";
    expect(parseLogin(scr)).toBeNull();
    expect(parsePrompt(scr)?.options[0]?.label).toBe("Yes");
  });
  test("press Enter to continue inside the conversation", () => {
    expect(parseContinue("● Then press Enter to continue the install.\n  more text\n  and more\n\n❯ \n  ? for shortcuts\n")).toBeNull();
  });
  test("a numbered message above the input box", () => {
    expect(parseSetup("❯ 1. fix the login bug\n  2. add a test\n\n● On it.\n\n❯ \n  ? for shortcuts\n")).toBeNull();
  });
});
