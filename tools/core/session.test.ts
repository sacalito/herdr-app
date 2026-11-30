import { describe, expect, test } from "bun:test";
import { createSession } from "../../src/core/session";
import { FRAME, FrameReader, frame } from "../../src/core/hc";
import { utf8Decode, utf8Encode } from "../../src/core/bytes";
import type { ByteTransport, Connect, Profile } from "../../src/core/contract";

const HELLO = JSON.stringify({ jsonrpc: "2.0", id: 0, result: { generation: 1, framed: true, version: "0.1.21", core: { id: "c", name: "hub" }, methods: [], features: [] } }) + "\n";

/** A fake `hc connect` that answers the calls the world builder makes, with an empty hub. */
function fakeLine() {
  let onData: (b: Uint8Array) => void = () => {};
  let onClose: (r: string) => void = () => {};
  let hello = false;
  const reader = new FrameReader((ch, kind, payload) => {
    if (ch !== 0 || kind !== FRAME.DATA) return;
    const req = JSON.parse(utf8Decode(payload));
    const results: Record<string, unknown> = {
      "terminal.list": { terminals: [] },
      "machine.list": { machines: [{ name: "server-1", state: "connected" }] },
      "doc.get": { value: null, version: 0 },
      "events.subscribe": { channel: 9, seq: 0, terminals: [] },
      "machine.exec": { code: 0, stdout: "", stderr: "" },
    };
    setTimeout(() => onData(frame(0, FRAME.DATA, JSON.stringify({ jsonrpc: "2.0", id: req.id, result: results[req.method] ?? {} }))), 0);
  });
  const transport: ByteTransport = {
    write: (b) => {
      if (!hello) {
        hello = true;
        setTimeout(() => onData(utf8Encode(HELLO)), 0);
        return;
      }
      reader.push(b);
    },
    onData: (cb) => (onData = cb),
    onClose: (cb) => (onClose = cb),
    close: () => onClose("closed"),
  };
  return { transport, drop: (why: string) => onClose(why) };
}

const profile: Profile = { id: "p", name: "home", host: "server-1", port: 22, user: "user", command: "hc connect", transport: "ssh" };
const until = async (ok: () => boolean, ms = 5000) => {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 10));
  }
};

describe("session", () => {
  test("connects, builds the world, reconnects after a drop, fails on auth", async () => {
    const lines: ReturnType<typeof fakeLine>[] = [];
    let mode: "ok" | "auth" = "ok";
    const connect: Connect = async () => {
      if (mode === "auth") throw new Error("auth: key refused");
      const l = fakeLine();
      lines.push(l);
      return { transport: l.transport, hostKey: "SHA256:abc" };
    };
    const s = createSession(profile, { privateKey: "k" }, connect);
    const states: string[] = [];
    s.subscribe(() => states.push(s.state.kind));
    await until(() => s.world.connected);
    expect(s.state).toEqual({ kind: "connected", version: "0.1.21" });
    expect(s.hostKey).toBe("SHA256:abc");
    // the hub's own core has no spaces: hidden; the remote machine is listed
    expect(s.world.machines).toEqual([{ name: "server-1", connected: true }]);

    // chat(): one shared feed per address; a view's close() drops only its own subscriptions
    const v1 = s.chat("t1");
    const v2 = s.chat("t1");
    const feeds = (s as any).feeds as Map<string, { watched: boolean; loading: boolean }>;
    expect(feeds.size).toBe(1);
    v1.subscribe(() => {});
    v2.subscribe(() => {});
    v1.close();
    expect(feeds.get("t1")!.watched).toBe(true);
    v2.close();
    expect(feeds.get("t1")!.watched).toBe(false);

    lines[0]!.drop("network down");
    await until(() => s.state.kind === "reconnecting");
    expect(s.state).toMatchObject({ kind: "reconnecting", reason: "network down", attempt: 1 });
    expect(s.world.connected).toBe(false);
    await until(() => s.state.kind === "connected", 4000);
    expect(lines.length).toBe(2);

    mode = "auth";
    lines[1]!.drop("network down");
    await until(() => s.state.kind === "failed", 4000);
    expect(s.state).toEqual({ kind: "failed", reason: "auth: key refused" });
    await expect(s.read("t1")).rejects.toBeTruthy();
    s.close();
    expect(s.state.kind).toBe("closed");
    expect(states).toContain("reconnecting");
  }, 15000);

  test("a changed host key fails without retry", async () => {
    let n = 0;
    const s = createSession({ ...profile, hostKey: "SHA256:old" }, { privateKey: "k" }, async () => {
      n++;
      return { transport: fakeLine().transport, hostKey: "SHA256:new" };
    });
    await until(() => s.state.kind === "failed");
    expect((s.state as { reason: string }).reason.startsWith("hostkey:")).toBe(true);
    await new Promise((r) => setTimeout(r, 1200));
    expect(n).toBe(1);
    s.close();
  });
});
