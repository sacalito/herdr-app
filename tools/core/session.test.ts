import { describe, expect, test } from "bun:test";
import { createSession } from "../../src/core/session";
import { FRAME, FrameReader, frame } from "../../src/core/hc";
import { utf8Decode, utf8Encode } from "../../src/core/bytes";
import type { ByteTransport, Connect, Profile } from "../../src/core/contract";

const HELLO = JSON.stringify({ jsonrpc: "2.0", id: 0, result: { generation: 1, framed: true, version: "0.1.21", core: { id: "c", name: "hub" }, methods: [], features: [] } }) + "\n";

/** A fake `hc connect` that answers the calls the world builder makes (an empty hub by default). */
function fakeLine(opts: { results?: Record<string, unknown>; noHello?: boolean } = {}) {
  let onData: (b: Uint8Array) => void = () => {};
  let onClose: (r: string) => void = () => {};
  let hello = false;
  const state = { mute: false, calls: [] as { method: string; params: any }[] };
  const reader = new FrameReader((ch, kind, payload) => {
    if (ch !== 0 || kind !== FRAME.DATA) return;
    const req = JSON.parse(utf8Decode(payload));
    state.calls.push({ method: req.method, params: req.params });
    if (state.mute) return; // a dead link: nothing comes back
    const results: Record<string, unknown> = {
      "terminal.list": { terminals: [] },
      "machine.list": { machines: [{ name: "server-1", state: "connected" }] },
      "doc.get": { value: null, version: 0 },
      "events.subscribe": { channel: 9, seq: 0, terminals: [] },
      "machine.exec": { code: 0, stdout: "", stderr: "" },
      "server.status": { version: "0.1.21" },
      ...(opts.results ?? {}),
    };
    setTimeout(() => onData(frame(0, FRAME.DATA, JSON.stringify({ jsonrpc: "2.0", id: req.id, result: results[req.method] ?? {} }))), 0);
  });
  const transport: ByteTransport = {
    write: (b) => {
      if (!hello) {
        hello = true;
        if (!opts.noHello) setTimeout(() => onData(utf8Encode(HELLO)), 0);
        return;
      }
      reader.push(b);
    },
    onData: (cb) => (onData = cb),
    onClose: (cb) => (onClose = cb),
    close: () => onClose("closed"),
  };
  return { transport, drop: (why: string) => onClose(why), state };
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

    // chat(): one shared feed per address; a view's close() drops only its own subscriptions and watch
    const v1 = s.chat("t1");
    const v2 = s.chat("t1");
    const feeds = (s as any).feeds as Map<string, { watched: boolean; loading: boolean }>;
    expect(feeds.size).toBe(1);
    v1.subscribe(() => {});
    v2.subscribe(() => {});
    // subscribing alone (a Home row) does not watch: only a view on screen does (hardening item 4)
    expect(feeds.get("t1")!.watched).toBe(false);
    v1.watch(true);
    v1.watch(true); // twice from one view counts once
    v2.watch(true);
    v1.close();
    expect(feeds.get("t1")!.watched).toBe(true);
    v2.watch(false);
    expect(feeds.get("t1")!.watched).toBe(false);
    v2.watch(true);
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

describe("session: waking, timeouts, features", () => {
  test("wake() on a dead link redials at once with the backoff reset (item 2)", async () => {
    const lines: ReturnType<typeof fakeLine>[] = [];
    const s = createSession(profile, { privateKey: "k" }, async () => {
      const l = fakeLine();
      lines.push(l);
      return { transport: l.transport, hostKey: "SHA256:abc" };
    });
    await until(() => s.world.connected);
    lines[0]!.state.mute = true; // the phone slept, the link died silently
    const t0 = Date.now();
    s.wake();
    await until(() => lines.length === 2 && s.state.kind === "connected", 6000);
    expect(Date.now() - t0).toBeLessThan(4500); // 3 s ping + redial, no backoff wait
    expect(lines[0]!.state.calls.some((c) => c.method === "server.status")).toBe(true);
    s.wake(); // a live link: just a ping
    await new Promise((r) => setTimeout(r, 100));
    expect(lines.length).toBe(2);
    s.close();
  }, 15000);

  test("a connect that hangs is given up after 20 s and retried (item 20)", async () => {
    let n = 0;
    const s = createSession(profile, { privateKey: "k" }, async () => {
      n++;
      if (n === 1) return new Promise(() => {}); // SSH stuck in the handshake
      return { transport: fakeLine().transport, hostKey: "SHA256:abc" };
    }, { dialTimeoutMs: 300 });
    await until(() => s.state.kind === "reconnecting", 2_000);
    expect((s.state as { reason: string }).reason).toBe("connect timed out");
    await until(() => s.state.kind === "connected", 5000);
    expect(n).toBe(2);
    s.close();
  }, 10000);

  test("an unchanged world is not published again (item 11); markSeen labels herdr.seen = turn (item 4)", async () => {
    const terminals = [{ address: "server-1/t1", cwd: "/w", state: "running", turn: 7, status: { app: "claude-code", state: "done" }, labels: {} }];
    const doc = { spaces: [{ id: "sp1", name: "w", tabs: [{ id: "tb1", name: "", root: { id: "tb1", type: "row", children: [{ id: "p1", type: "block", content: { terminal: "t1" } }] } }] }] };
    let line!: ReturnType<typeof fakeLine>;
    const s = createSession(profile, { privateKey: "k" }, async () => {
      line = fakeLine({ results: { "terminal.list": { terminals }, "doc.get": { value: doc, version: 1 } } });
      return { transport: line.transport, hostKey: "SHA256:abc" };
    });
    let events = 0;
    s.subscribe(() => events++);
    await until(() => s.world.agents.length === 1);
    await new Promise((r) => setTimeout(r, 300));
    const before = events;
    await s.refresh();
    await s.refresh();
    expect(events).toBe(before);
    await s.markSeen("server-1/t1");
    expect(line.state.calls.filter((c) => c.method === "terminal.label").map((c) => c.params)).toEqual([{ terminal: "server-1/t1", labels: { "herdr.seen": "7" } }]);
    // snapshot: world + chats; a new session starts from it, not connected
    const snap = s.snapshot();
    expect(snap.world.agents.length).toBe(1);
    s.close();
    const s2 = createSession(profile, { privateKey: "k" }, () => new Promise(() => {}), { snapshot: { ...snap, chats: { "server-1/t1": [{ id: "m", role: "user", time: 1, blocks: [{ kind: "text", text: "saved" }] }] } } });
    expect([s2.world.connected, s2.world.agents.length]).toEqual([false, 1]);
    const v = s2.chat("server-1/t1");
    expect([v.loading, v.messages.length]).toEqual([false, 1]);
    s2.close();
  }, 15000);
});
