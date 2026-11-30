import { describe, expect, test } from "bun:test";
import { FRAME, FrameReader, HcClient, frame, u32 } from "../../src/core/hc";
import { base64Decode, base64Encode, concat, utf8Decode, utf8Encode, Utf8Stream } from "../../src/core/bytes";
import type { ByteTransport } from "../../src/core/contract";

/** A fake hc on the other end of a ByteTransport. */
function fakeHc() {
  let onData: (b: Uint8Array) => void = () => {};
  let onClose: (r: string) => void = () => {};
  const sent: Uint8Array[] = [];
  const transport: ByteTransport = {
    write: (b) => sent.push(b.slice()),
    onData: (cb) => (onData = cb),
    onClose: (cb) => (onClose = cb),
    close: () => onClose("closed"),
  };
  const frames: { channel: number; kind: number; payload: Uint8Array }[] = [];
  const reader = new FrameReader((channel, kind, payload) => frames.push({ channel, kind, payload }));
  let helloSeen = false;
  const drain = () => {
    for (let b of sent.splice(0)) {
      if (!helloSeen) {
        const nl = b.indexOf(0x0a);
        helloSeen = true;
        b = b.subarray(nl + 1);
      }
      reader.push(b);
    }
  };
  return {
    transport,
    frames,
    drain,
    push: (b: Uint8Array) => onData(b),
    close: (r: string) => onClose(r),
    answer: (id: number, result: unknown) => onData(frame(0, FRAME.DATA, JSON.stringify({ jsonrpc: "2.0", id, result }))),
  };
}

const HELLO = JSON.stringify({ jsonrpc: "2.0", id: 0, result: { generation: 1, framed: true, version: "0.1.21", core: { id: "c", name: "hub" }, methods: [], features: [] } }) + "\n";
const tick = () => new Promise((r) => setTimeout(r, 0));

describe("bytes", () => {
  test("utf8 round trip and split characters", () => {
    const s = "héllo – 日本 🐑 end";
    const b = utf8Encode(s);
    expect(utf8Decode(b)).toBe(s);
    const st = new Utf8Stream();
    let out = "";
    for (let i = 0; i < b.length; i++) out += st.push(b.subarray(i, i + 1));
    expect(out).toBe(s);
    expect(utf8Decode(new Uint8Array([0x61, 0xff, 0x62]))).toBe("a�b");
  });
  test("base64 round trip", () => {
    for (const n of [0, 1, 2, 3, 4, 100, 70000]) {
      const b = new Uint8Array(n).map((_, i) => (i * 37) & 255);
      const e = base64Encode(b);
      expect(e).toBe(Buffer.from(b).toString("base64"));
      expect([...base64Decode(e)]).toEqual([...b]);
    }
  });
});

describe("framing", () => {
  test("frames split anywhere come out whole", () => {
    const a = frame(0, FRAME.DATA, '{"a":1}');
    const b = frame(7, FRAME.CLOSE, new Uint8Array(0));
    const c = frame(3, FRAME.DATA, new Uint8Array(1000).fill(9));
    const all = concat([a, b, c]);
    const got: [number, number, number][] = [];
    const r = new FrameReader((ch, k, p) => got.push([ch, k, p.length]));
    for (let i = 0; i < all.length; i += 5) r.push(all.subarray(i, i + 5));
    expect(got).toEqual([
      [0, FRAME.DATA, 7],
      [7, FRAME.CLOSE, 0],
      [3, FRAME.DATA, 1000],
    ]);
  });

  test("hello after login noise, calls, stream channel with credit", async () => {
    const f = fakeHc();
    const hc = new HcClient(f.transport);
    f.push(utf8Encode("Welcome to the box\n"));
    f.push(utf8Encode(HELLO.slice(0, 20)));
    f.push(utf8Encode(HELLO.slice(20)));
    const hello = await hc.ready;
    expect(hello.version).toBe("0.1.21");

    const p = hc.call("terminal.list");
    await tick();
    f.drain();
    const req = JSON.parse(utf8Decode(f.frames.at(-1)!.payload));
    expect(req.method).toBe("terminal.list");
    f.answer(req.id, { terminals: [] });
    expect(await p).toEqual({ terminals: [] });

    // a stream: data that arrives before the answer is held, then delivered; every DATA is credited
    const seen: string[] = [];
    const o = hc.open("events.subscribe", {}, { onData: (b) => seen.push(utf8Decode(b)), onClose: () => seen.push("closed") });
    await tick();
    f.drain();
    const sub = JSON.parse(utf8Decode(f.frames.at(-1)!.payload));
    f.push(frame(5, FRAME.DATA, "early\n"));
    f.answer(sub.id, { channel: 5, seq: 1, terminals: [] });
    const { channel } = await o;
    f.push(frame(5, FRAME.DATA, "late\n"));
    expect(seen).toEqual(["early\n", "late\n"]);
    f.drain();
    const credits = f.frames.filter((x) => x.channel === 5 && x.kind === FRAME.CREDIT);
    expect(credits.map((c) => new DataView(c.payload.buffer).getUint32(0, true))).toEqual([6, 5]);
    channel.resize(80, 24);
    f.drain();
    const rz = f.frames.at(-1)!;
    expect([rz.kind, new DataView(rz.payload.buffer).getUint16(0, true), new DataView(rz.payload.buffer).getUint16(2, true)]).toEqual([FRAME.RESIZE, 80, 24]);
    expect([...u32(258)]).toEqual([2, 1, 0, 0]);

    // errors carry hc's kind; a lost line fails pending calls and closes streams
    const bad = hc.call("doc.get", { name: "x" });
    await tick();
    f.drain();
    const breq = JSON.parse(utf8Decode(f.frames.at(-1)!.payload));
    f.push(frame(0, FRAME.DATA, JSON.stringify({ jsonrpc: "2.0", id: breq.id, error: { code: 1, message: "nope", data: { kind: "not_found" } } })));
    await expect(bad).rejects.toMatchObject({ kind: "not_found", message: "nope" });
    const pending = hc.call("terminal.list");
    await tick();
    f.close("network down");
    await expect(pending).rejects.toMatchObject({ kind: "closed" });
    expect(seen.at(-1)).toBe("closed");
    expect(await hc.closed).toBe("network down");
  });

  test("refused hello closes", async () => {
    const f = fakeHc();
    const hc = new HcClient(f.transport);
    f.push(utf8Encode(JSON.stringify({ jsonrpc: "2.0", id: 0, error: { message: "old" } }) + "\n"));
    await expect(hc.ready).rejects.toBeTruthy();
    expect(await hc.closed).toContain("refused hello");
  });
});

describe("channels (item 22) and suspect calls (item 2)", () => {
  test("frames of a closed channel are dropped; a late answer to a timed-out attach is closed", async () => {
    const f = fakeHc();
    const hc = new HcClient(f.transport);
    f.push(utf8Encode(HELLO));
    await hc.ready;
    let suspect = "";
    hc.onSuspect = (m) => (suspect = m);
    // attach that times out
    const late = hc.call("terminal.attach", { terminal: "t1" }, { timeoutMs: 30, handlers: { onData: () => {}, onClose: () => {} } });
    await tick();
    f.drain();
    const req = JSON.parse(utf8Decode(f.frames.at(-1)!.payload));
    await expect(late).rejects.toMatchObject({ kind: "timeout" });
    expect(suspect).toBe("terminal.attach");
    f.answer(req.id, { channel: 77 });
    f.drain();
    const closeFrame = f.frames.at(-1)!;
    expect([closeFrame.channel, closeFrame.kind]).toEqual([77, FRAME.CLOSE]);
    // its frames are dropped, not held forever
    f.push(frame(77, FRAME.DATA, "late output"));
    expect((hc as any).early.has(77)).toBe(false);
    // a channel closed by hc: same
    const seen: string[] = [];
    const o = hc.open("events.subscribe", {}, { onData: (b) => seen.push(utf8Decode(b)), onClose: () => seen.push("closed") });
    await tick();
    f.drain();
    f.answer(JSON.parse(utf8Decode(f.frames.at(-1)!.payload)).id, { channel: 78 });
    await o;
    f.push(frame(78, FRAME.CLOSE, new Uint8Array(0)));
    f.push(frame(78, FRAME.DATA, "after close"));
    expect(seen).toEqual(["closed"]);
    expect((hc as any).early.has(78)).toBe(false);
  });

  test("a 2 MB frame in 1 KB chunks is assembled once (item 12)", () => {
    const big = new Uint8Array(2 * 1024 * 1024).map((_, i) => i & 255);
    const all = frame(3, FRAME.DATA, big);
    let got: Uint8Array | null = null;
    const r = new FrameReader((_c, _k, p) => (got = p));
    const t0 = performance.now();
    for (let i = 0; i < all.length; i += 1024) r.push(all.subarray(i, i + 1024));
    const ms = performance.now() - t0;
    expect(got!.length).toBe(big.length);
    expect(got![123456]).toBe(big[123456]!);
    expect(ms).toBeLessThan(500);
  });
});

