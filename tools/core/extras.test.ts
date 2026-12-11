/// <reference types="node" />
import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { COMMANDS, SEARCH, parseCommands, parseSearch, registerPushDoc, unregisterPushDoc, startAgent, builtinCommands } from "../../src/core/extras";
import { CLAUDE_FIND, CODEX_SINCE, READ_NEW } from "../../src/core/chat";
import type { Caller } from "../../src/core/layout";
import { toLines, turn, user } from "./fixtures/claude";

const sh = (script: string, args: string[], home: string) => spawnSync("sh", ["-c", script, "sh", ...args], { encoding: "utf8", env: { ...process.env, HOME: home } });

describe("search (item 31)", () => {
  test("grep on the machine, snippets on the phone, tool output skipped", () => {
    const home = mkdtempSync(join(tmpdir(), "sacherd-search-"));
    try {
      const dir = join(home, ".claude/projects/-w");
      mkdirSync(dir, { recursive: true });
      const a = "11111111-0000-4000-8000-000000000001";
      writeFileSync(
        join(dir, `${a}.jsonl`),
        toLines([
          { type: "ai-title", aiTitle: "Flaky deploy", sessionId: a },
          user("why does the DEPLOY script fail on monday?"),
          ...turn(1).slice(1, 3),
          { type: "user", uuid: "x", timestamp: "2026-01-01T10:00:00Z", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "t", content: "deploy log" }] } },
        ]),
      );
      writeFileSync(join(dir, "22222222-0000-4000-8000-000000000002.jsonl"), toLines([user("nothing here")]));
      const r = sh(SEARCH, ["deploy", "50"], home);
      expect(r.status).toBe(0);
      const hits = parseSearch(r.stdout, "deploy", "server-1", new Map([[a, "server-1/t4"]]));
      expect(hits.length).toBe(1);
      expect(hits[0]).toMatchObject({ address: "server-1/t4", sessionId: a, title: "Flaky deploy", machine: "server-1" });
      expect(hits[0]!.text).toContain("DEPLOY script");
      // limited to one folder
      expect(parseSearch(sh(SEARCH, ["deploy", "50", join(home, "nowhere")], home).stdout, "deploy", null, new Map())).toEqual([]);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe("commands (item 33)", () => {
  test("user / project commands and skills with descriptions, plus built-ins", () => {
    const home = mkdtempSync(join(tmpdir(), "sacherd-cmd-"));
    try {
      mkdirSync(join(home, ".claude/commands/git"), { recursive: true });
      writeFileSync(join(home, ".claude/commands/git/pr.md"), "---\ndescription: Open a pull request\n---\nbody");
      mkdirSync(join(home, ".claude/skills/deploy"), { recursive: true });
      writeFileSync(join(home, ".claude/skills/deploy/SKILL.md"), '---\nname: deploy\ndescription: "Ship it"\n---\n');
      const proj = join(home, "proj");
      mkdirSync(join(proj, ".claude/commands"), { recursive: true });
      writeFileSync(join(proj, ".claude/commands/test.md"), "Run the tests");
      const r = sh(COMMANDS, [proj], home);
      expect(r.status).toBe(0);
      expect(parseCommands(r.stdout).sort((a, b) => a.name.localeCompare(b.name))).toEqual([
        { name: "deploy", description: "Ship it", source: "skill" },
        { name: "git:pr", description: "Open a pull request", source: "user" },
        { name: "test", source: "project" },
      ]);
      expect(builtinCommands("claude").some((c) => c.name === "compact")).toBe(true);
      expect(builtinCommands("codex").some((c) => c.name === "new")).toBe(true);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe("codex /new (item 18)", () => {
  test("CODEX_SINCE prefers this folder's newest rollout (cwd quoting)", () => {
    const home = mkdtempSync(join(tmpdir(), "sacherd-codex-"));
    try {
      const d = join(home, ".codex/sessions/2026/01/01");
      mkdirSync(d, { recursive: true });
      const meta = (cwd: string) => JSON.stringify({ type: "session_meta", payload: { id: "x", cwd } }) + "\n";
      writeFileSync(join(d, "rollout-a.jsonl"), meta("/w/app"));
      writeFileSync(join(d, "rollout-b.jsonl"), meta("/w/other"));
      const now = Date.now() / 1000;
      utimesSync(join(d, "rollout-a.jsonl"), now - 5, now - 5);
      utimesSync(join(d, "rollout-b.jsonl"), now, now);
      const r = sh(CODEX_SINCE, ["/w/app", String(Math.floor(now - 60))], home);
      expect(r.status).toBe(0);
      expect(r.stdout.split("\n")[0]).toEndWith("rollout-a.jsonl");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe("codex /clear typed anywhere", () => {
  test("READ_NEW names this folder's newer rollout on line 1, nothing when there is none", () => {
    const home = mkdtempSync(join(tmpdir(), "sacherd-codex-"));
    try {
      const d = join(home, ".codex/sessions/2026/01/01");
      mkdirSync(d, { recursive: true });
      const meta = (cwd: string) => JSON.stringify({ type: "session_meta", payload: { id: "x", cwd } }) + "\n";
      const old = join(d, "rollout-old.jsonl");
      writeFileSync(old, meta("/w/app"));
      const now = Date.now() / 1000;
      utimesSync(old, now - 60, now - 60);
      const read = () => sh(READ_NEW, [old, "1", "4096", "0", "codex:/w/app"], home).stdout.split("\n");
      expect(read()[0]).toBe("");
      // another folder's new session is not ours
      writeFileSync(join(d, "rollout-other.jsonl"), meta("/w/other"));
      expect(read()[0]).toBe("");
      writeFileSync(join(d, "rollout-new.jsonl"), meta("/w/app"));
      const lines = read();
      expect(lines[0]).toEndWith("rollout-new.jsonl");
      expect(Number(lines[1])).toBeGreaterThan(0);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe("claude /clear typed anywhere", () => {
  test("the top-level sessionId is read, not one in formerNames (Claude Code 2.1.345)", () => {
    const home = mkdtempSync(join(tmpdir(), "sacherd-claude-"));
    try {
      const cfg = join(home, ".claude");
      const proj = join(cfg, "projects/-w-app");
      mkdirSync(join(cfg, "sessions"), { recursive: true });
      mkdirSync(proj, { recursive: true });
      const now = "22222222-0000-4000-8000-000000000002";
      const old = "11111111-0000-4000-8000-000000000001";
      const renamed = "33333333-0000-4000-8000-000000000003";
      writeFileSync(join(proj, `${old}.jsonl`), "{}\n");
      writeFileSync(join(proj, `${now}.jsonl`), "{}\n{}\n");
      writeFileSync(join(proj, `${renamed}.jsonl`), "{}\n");
      writeFileSync(
        join(cfg, "sessions/42.json"),
        JSON.stringify({ pid: 42, sessionId: now, cwd: "/w/app", status: "idle", formerNames: [{ name: "x", until: 1, sessionId: renamed, cwd: "/w/other" }] }),
      );
      const env = { CLAUDE_CONFIG_DIR: "" };
      const find = spawnSync("sh", ["-c", CLAUDE_FIND, "sh", cfg, "42"], { encoding: "utf8", env: { ...process.env, ...env, HOME: home } });
      expect(find.stdout.split("\n")[0]).toBe(join(proj, `${now}.jsonl`));
      // following the old file: line 1 names the new session
      const read = sh(READ_NEW, [join(proj, `${old}.jsonl`), "4", "4096", "0", old, "42"], home).stdout.split("\n");
      expect(read[0]).toBe(now);
      // not written yet: the path it will have comes from the top-level cwd
      rmSync(join(proj, `${now}.jsonl`));
      const later = spawnSync("sh", ["-c", CLAUDE_FIND, "sh", cfg, "42"], { encoding: "utf8", env: { ...process.env, HOME: home } });
      expect(later.status).toBe(4);
      expect(later.stdout.split("\n")[0]).toBe(join(proj, `${now}.jsonl`));
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe("push document (item 1) and startAgent (item 9)", () => {
  test("devices merged by token, compare-and-set retried", async () => {
    let doc: any = { value: { devices: { old: { platform: "ios", name: "old", updatedAt: 1 } }, other: 1 }, version: 3 };
    let race = true;
    const hc: Caller = {
      async call(method: string, p: any = {}): Promise<any> {
        expect(p.name).toBe("sacherd-push-test");
        if (method === "doc.get") return structuredClone(doc);
        if (race) {
          race = false;
          doc = { value: { ...doc.value, devices: { ...doc.value.devices, mid: { platform: "android", name: "mid", updatedAt: 2 } } }, version: 4 };
          throw new Error("version mismatch");
        }
        if (p.version !== doc.version) throw new Error("version mismatch");
        doc = { value: p.value, version: doc.version + 1 };
        return { version: doc.version };
      },
    };
    await registerPushDoc(hc, { platform: "ios", token: "tok", name: "phone" }, "sacherd-push-test");
    expect(Object.keys(doc.value.devices).sort()).toEqual(["mid", "old", "tok"]);
    expect(doc.value.other).toBe(1);
    expect(doc.value.devices.tok).toMatchObject({ platform: "ios", name: "phone" });
    await unregisterPushDoc(hc, "old", "sacherd-push-test");
    expect(Object.keys(doc.value.devices).sort()).toEqual(["mid", "tok"]);
  });

  test("a new tab running claude in the folder, then the prompt once it is ready", async () => {
    const calls: [string, any][] = [];
    let gets = 0;
    const hc: Caller = {
      async call(method: string, p: any = {}): Promise<any> {
        calls.push([method, p]);
        if (method === "terminal.run") return { address: "server-1/t9" };
        if (method === "doc.get") return { value: { spaces: [{ id: "sp1", name: "", tabs: [] }] }, version: 1 };
        if (method === "terminal.get") return { status: ++gets < 3 ? null : { state: "idle" } };
        return {};
      },
    };
    const address = await startAgent(hc, { space: "server-1/sp1", folder: "/w/app", program: "claude", prompt: "hello" });
    expect(address).toBe("server-1/t9");
    const run = calls.find((c) => c[0] === "terminal.run")![1];
    expect(run).toMatchObject({ argv: ["claude"], cwd: "/w/app", on: "server-1", keep: true });
    expect(run.labels["herdr.space"]).toBe("sp1");
    expect(calls.at(-1)).toEqual(["terminal.send", { terminal: "server-1/t9", text: "hello" }]);
    expect(gets).toBe(3);
  });
});
