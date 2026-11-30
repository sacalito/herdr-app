/// <reference types="node" />
import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { LIST_SESSIONS, isSessionId, parseSessions } from "../../src/core/sessions";
import { parsePrompt, parseResumePicker } from "../../src/core/prompt";
import { toLines, turn, user } from "./fixtures/claude";

describe("past sessions", () => {
  test("the listing script + parser on a synthetic project folder", () => {
    const dir = mkdtempSync(join(tmpdir(), "sacherd-sessions-"));
    try {
      const a = "11111111-aaaa-4bbb-8ccc-000000000001";
      const b = "22222222-aaaa-4bbb-8ccc-000000000002";
      const c = "33333333-aaaa-4bbb-8ccc-000000000003";
      // a: titled, with last-prompt; b: no title (first typed prompt, after a command and a caveat); c: only a command
      writeFileSync(
        join(dir, `${a}.jsonl`),
        toLines([
          ...turn(1),
          { type: "ai-title", aiTitle: "Old title", sessionId: a },
          ...turn(2),
          { type: "ai-title", aiTitle: 'Fix the "login" bug', sessionId: a },
          { type: "last-prompt", lastPrompt: "make it " + "x".repeat(300), leafUuid: "u", sessionId: a },
        ]),
      );
      writeFileSync(
        join(dir, `${b}.jsonl`),
        toLines([
          user("<local-command-caveat>Caveat</local-command-caveat>", { isMeta: true }),
          user("<command-name>/model</command-name>\n<command-args>opus</command-args>"),
          user("add parser tests\nplease"),
          ...turn(5).slice(1),
        ]),
      );
      writeFileSync(join(dir, `${c}.jsonl`), toLines([user("<command-name>/login</command-name>")]));
      writeFileSync(join(dir, "empty.jsonl"), "");
      mkdirSync(join(dir, a)); // <session>/subagents folders are not sessions
      writeFileSync(join(dir, a, "agent.jsonl"), toLines(turn(9)));
      utimesSync(join(dir, `${a}.jsonl`), 1_700_000_300, 1_700_000_300);
      utimesSync(join(dir, `${b}.jsonl`), 1_700_000_200, 1_700_000_200);
      utimesSync(join(dir, `${c}.jsonl`), 1_700_000_100, 1_700_000_100);
      const r = spawnSync("sh", ["-c", LIST_SESSIONS, "sh", dir, "50"], { encoding: "utf8" });
      expect(r.status).toBe(0);
      const list = parseSessions(r.stdout, b);
      expect(list.map((x) => [x.id, x.title, x.messages, !!x.current])).toEqual([
        [a, 'Fix the "login" bug', 8, false],
        [b, "add parser tests please", 6, true],
      ]);
      expect(list[0]!.mtime).toBe(1_700_000_300_000);
      expect(list[0]!.lastPrompt!.length).toBe(160);
      expect(list[1]!.lastPrompt).toBe("add parser tests please");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("session ids", () => {
    expect(isSessionId("11111111-aaaa-4bbb-8ccc-000000000001")).toBe(true);
    expect(isSessionId("abc; rm -rf /")).toBe(false);
    expect(isSessionId("")).toBe(false);
  });
});

describe("Claude Code's /resume picker", () => {
  test("titles with a metadata line, arrows from the highlighted one", () => {
    const screen = `
Resume Session
 ⌕ Search…

   Fix the login bug
   2 hours ago · 45 messages · main
 ❯ Add parser tests
   1 day ago · 12 messages · feature/x
   Untitled
   3 days ago · 2 messages

 ↑/↓ to navigate · Enter to select · Esc to cancel`;
    const p = parseResumePicker(screen)!;
    expect(p.question).toBe("Resume which session?");
    expect(p.options.map((o) => [o.label, o.keys.join(" ")])).toEqual([
      ["Fix the login bug", "up enter"],
      ["Add parser tests", "enter"],
      ["Untitled", "down enter"],
      ["Cancel", "esc"],
    ]);
    expect(parsePrompt(screen)).toEqual(p);
  });
  test("older numbered table: the summary column, never number keys", () => {
    const screen = `
Resume a conversation

     Modified     Created      # Messages  Git Branch  Summary
 ❯ 1. 2m ago      1h ago       45          main        Fix the login bug
   2. 1d ago      2d ago       12          main        Add parser tests
`;
    const p = parseResumePicker(screen)!;
    expect(p.options.map((o) => [o.label, o.keys.join(" ")])).toEqual([
      ["Fix the login bug", "enter"],
      ["Add parser tests", "down enter"],
      ["Cancel", "esc"],
    ]);
  });
  test("not a picker", () => {
    expect(parseResumePicker("> /resume is a command\n")).toBeNull();
  });
});
