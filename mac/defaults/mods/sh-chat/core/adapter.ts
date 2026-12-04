// The chat core talks to herdr-core through an HcClient (src/core/hc.ts: a framed connection with
// `call(method, params)`). A mod has no connection of its own: it has `hc(args)`, which runs the
// core's CLI. ModHc is the HcClient look-alike on top of that: each API method chat.ts uses becomes
// one `hc <command> --json`, whose JSON answer is the API result as it is (`hc exec --json` gives
// stdout / stderr as base64, exactly like machine.exec, so transcript bytes arrive untouched; the
// mod API's own `exec` decodes output as text and would break a read that ends inside a character).
//
// Not here: streams (`open`, terminal.attach). The live screen needs them and xterm; without them
// chat.ts reads the screen with terminal.read, as it does on a core that refuses the attach.

import { HcError } from "../../../../../src/core/hc";

export type HcRun = (args: string[]) => Promise<{ code: number; stdout: string; stderr: string }>;

/** `hc()` in a mod is stopped after 30 s: an exec is asked to end before that, so its answer still arrives. */
export const MAX_EXEC_S = 25;

const flag = (name: string, v: unknown) => (v === undefined || v === null || v === "" ? [] : [name, String(v)]);

/** The `hc` arguments of an API call; throws for a method the CLI adapter does not carry. */
export function hcArgs(method: string, p: Record<string, any> = {}): string[] {
  switch (method) {
    case "machine.exec": {
      if (!Array.isArray(p.argv) || !p.argv.length) throw new HcError("bad_request", "machine.exec needs argv");
      const timeout = typeof p.timeout === "number" ? Math.max(1, Math.min(MAX_EXEC_S, p.timeout)) : undefined;
      const env = Object.entries((p.env ?? {}) as Record<string, string>).flatMap(([k, v]) => ["--env", `${k}=${v}`]);
      return ["exec", "--json", ...flag("--on", p.on), ...flag("--cwd", p.cwd), ...flag("--timeout", timeout), ...env, "--", ...p.argv.map(String)];
    }
    case "terminal.read":
      return ["read", "--json", "--lines", String(p.lines ?? 0), "--", String(p.terminal)];
    case "terminal.keys":
      return ["keys", "--json", "--", String(p.terminal), ...((p.keys ?? []) as unknown[]).map(String)];
    case "terminal.send":
      return ["send", "--json", ...(p.force ? ["--force"] : []), ...flag("--if", p.if), "--", String(p.terminal), String(p.text ?? "")];
    case "terminal.list":
      return ["ls", "--json", ...(p.all ? ["--all"] : [])];
    default:
      throw new HcError("unsupported", `${method} is not available in a mod`);
  }
}

function parse(text: string): any {
  const s = text.trim();
  if (!s) return undefined;
  try {
    return JSON.parse(s);
  } catch {
    return undefined;
  }
}

export class ModHc {
  /** chat.ts reads only while this is true; a mod's core is always there (a failed call just rejects) */
  alive = true;
  /** calls made, for measuring */
  calls = 0;

  constructor(private run: HcRun) {}

  async call<T = any>(method: string, params: Record<string, unknown> = {}, _opts: { timeoutMs?: number } = {}): Promise<T> {
    if (!this.alive) throw new HcError("closed", "closed");
    const args = hcArgs(method, params);
    this.calls++;
    const r = await this.run(args);
    // hc prints its JSON on stdout, an error object too (exit code 3)
    const v = parse(r.stdout) ?? parse(r.stderr);
    if (v && typeof v === "object" && v.error) throw new HcError(String(v.error.kind ?? "error"), String(v.error.message ?? "hc failed"));
    if (v === undefined || v === null || typeof v !== "object") throw new HcError("bad_answer", (r.stderr || r.stdout).trim().split("\n").pop() || `hc ${args[0]}: exit ${r.code}`);
    return v as T;
  }

  /** Streams need the framed connection. */
  async open(method: string): Promise<never> {
    throw new HcError("unsupported", `${method} is not available in a mod`);
  }

  async ping(): Promise<boolean> {
    return this.alive;
  }

  close() {
    this.alive = false;
  }
}
