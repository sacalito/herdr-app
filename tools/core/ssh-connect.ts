/// <reference types="node" />
// Tests only: a `Connect` that runs the system `ssh` (instead of the app's native module).
// Target from the environment, never written in the repo:
//   HERDR_TEST_SSH = ssh arguments up to the host ("-i <key> user@host")
//   HERDR_TEST_CMD = the remote command (default "hc connect")
import { spawn } from "node:child_process";
import type { ByteTransport, Connect } from "../../src/core/contract";

export function sshArgs(): string[] {
  const raw = process.env.HERDR_TEST_SSH;
  if (!raw) throw new Error("set HERDR_TEST_SSH (ssh arguments up to the host) and HERDR_TEST_CMD");
  return raw.trim().split(/\s+/);
}

export const testCommand = () => process.env.HERDR_TEST_CMD || "hc connect";

/** Same error convention as the native module: "auth: ..." / "hostkey: ..." never retried. */
export const sshConnect: Connect = async () => {
  const p = spawn("ssh", ["-T", "-o", "BatchMode=yes", "-o", "ConnectTimeout=10", ...sshArgs(), testCommand()], { stdio: ["pipe", "pipe", "pipe"] });
  let err = "";
  let gotData = false;
  const dataCbs: ((b: Uint8Array) => void)[] = [];
  const closeCbs: ((r: string) => void)[] = [];
  let closed = false;
  const finish = (why: string) => {
    if (closed) return;
    closed = true;
    for (const cb of closeCbs) cb(why);
  };
  p.stdout.on("data", (b: Buffer) => {
    gotData = true;
    const u = new Uint8Array(b.buffer, b.byteOffset, b.byteLength).slice();
    for (const cb of dataCbs) cb(u);
  });
  p.stderr.on("data", (b: Buffer) => (err += b.toString()).slice(-4000));
  p.on("exit", (code) => {
    const e = err.trim().split("\n").pop() ?? "";
    if (!gotData && /Permission denied/.test(err)) finish(`auth: ${e}`);
    else if (!gotData && /Host key verification failed|REMOTE HOST IDENTIFICATION HAS CHANGED/.test(err)) finish(`hostkey: ${e}`);
    else finish(`ssh exited ${code}${e ? `: ${e}` : ""}`);
  });
  const transport: ByteTransport = {
    write: (bytes) => {
      if (!closed) p.stdin.write(bytes);
    },
    onData: (cb) => dataCbs.push(cb),
    onClose: (cb) => closeCbs.push(cb),
    close: () => {
      try {
        p.kill();
      } catch {}
    },
  };
  return { transport, hostKey: "SHA256:test" };
};
