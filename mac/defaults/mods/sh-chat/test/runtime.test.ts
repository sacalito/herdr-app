// The bundle in a bare JavaScript realm: only the language's own globals, as in the mod runtime
// (no setTimeout, no TextEncoder / TextDecoder, no atob, no require, no process).
// It must load, parse a transcript and run a whole chat read on the Clock alone.

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { OUT } from "../../../../scripts/build-sh-chat";
import { toLines, turn } from "../../../../../tools/core/fixtures/claude";

/** The module as a script: its closing `export { a, b as c };` becomes the script's value. */
function asScript(source: string): string {
  const at = source.lastIndexOf("\nexport {");
  const names = source
    .slice(at + "\nexport {".length, source.lastIndexOf("}"))
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => {
      const [local, , exported] = s.split(/\s+/);
      return exported ? `${exported}: ${local}` : local;
    });
  return `(function () {\n${source.slice(0, at)}\nreturn { ${names.join(", ")} };\n})()`;
}

describe("the bundle with no host globals", () => {
  test("loads, parses, and reads a chat with timers from the Clock only", async () => {
    const realm = vm.createContext({});
    expect(vm.runInContext("[typeof setTimeout, typeof TextDecoder, typeof atob, typeof require, typeof process].join()", realm)).toBe("undefined,undefined,undefined,undefined,undefined");
    const core = vm.runInContext(asScript(readFileSync(OUT, "utf8")), realm);
    expect(typeof core.AgentChat).toBe("function");

    // bytes in, messages out, all inside the realm
    const jsonl = toLines([...turn(1), ...turn(2, " é🐑")]);
    const tr = new core.Transcript("claude");
    tr.append(core.parseLines(core.utf8Encode(jsonl), 0).entries);
    expect(core.rowsOf(tr.messages).map((r: any) => r.text)).toEqual(["question 1", "[Bash] echo 1 …", "answer 1", "question 2 é🐑", "[Bash] echo 2 …", "answer 2"]);

    // a chat read end to end: hc answers come from here, every timer from the realm's clock
    const file = "/c/projects/-w/abc.jsonl";
    const bytes: Uint8Array = core.utf8Encode(jsonl);
    const ok = (b: Uint8Array | string) => ({ code: 0, stdout: JSON.stringify({ code: 0, stdout: core.base64Encode(typeof b === "string" ? core.utf8Encode(b) : b), stderr: "" }), stderr: "" });
    const hc = async (args: string[]) => {
      const [, , script, , ...a] = args.slice(args.indexOf("--") + 1);
      if (script!.includes('lab="$1"; shift')) return ok(`${file}\n${bytes.length}\n`);
      if (script!.startsWith('f="$1"')) return ok(core.concat([core.utf8Encode(`abc\n${bytes.length}\n`), bytes.slice(Number(a[1]) - 1, Number(a[1]) - 1 + Number(a[2]))]));
      return ok(bytes.slice(Number(a[1]) - 1, Number(a[1]) - 1 + Number(a[2]))); // READ_RANGE
    };
    const record = { address: "t1", cwd: "/w", state: "running", pid: 1, foreground: { name: "claude", pid: 2, cwd: "/w" }, status: "idle", report: { app: "claude-code", state: "idle" } };
    const hub = new core.ChatHub({ hc, terminals: () => [record] });
    const feed = hub.show("t1");
    expect(core.clock.pending).toBeGreaterThan(0);
    const end = Date.now() + 5000;
    while (feed.loading || feed.backfilling) {
      if (Date.now() > end) throw new Error("timed out");
      core.clock.run();
      await new Promise((r) => setTimeout(r, 5));
    }
    expect([feed.available, feed.readError, feed.messages.length]).toEqual([true, null, 6]);
    hub.close();
    expect(core.clock.pending).toBe(0);
  });
});
