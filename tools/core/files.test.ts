import { describe, expect, test } from "bun:test";
import { DownloadStopped, cacheHash, readInPieces } from "../../src/ui/files/pieces";

/** a machine file of n bytes (i % 251) read in pieces, like session.readFile */
function machineFile(n: number, opts: { shortAt?: number } = {}) {
  const data = Uint8Array.from({ length: n }, (_, i) => i % 251);
  const asked: (number | undefined)[] = [];
  const read = async (at?: { offset: number; length: number }) => {
    asked.push(at?.offset);
    if (!at) return data.slice();
    if (opts.shortAt !== undefined && at.offset >= opts.shortAt) return data.slice(at.offset, at.offset + Math.floor(at.length / 2));
    return data.slice(at.offset, at.offset + at.length);
  };
  return { data, read, asked };
}

const join = (parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};

describe("downloads streamed to disk (hardening item 7)", () => {
  test("every piece is written as it comes, in order, with progress", async () => {
    const f = machineFile(10_000);
    const parts: Uint8Array[] = [];
    const progress: number[] = [];
    const n = await readInPieces(10_000, f.read, (p) => void parts.push(p), { piece: 4096, onProgress: (d) => progress.push(d) });
    expect(n).toBe(10_000);
    expect(parts.map((p) => p.length)).toEqual([4096, 4096, 1808]);
    expect(join(parts)).toEqual(f.data);
    expect(f.asked).toEqual([0, 4096, 8192]);
    expect(progress[progress.length - 1]).toBe(1);
  });

  test("a small file is one read", async () => {
    const f = machineFile(100);
    const parts: Uint8Array[] = [];
    await readInPieces(100, f.read, (p) => void parts.push(p), { piece: 4096 });
    expect(f.asked).toEqual([undefined]);
    expect(join(parts)).toEqual(f.data);
  });

  test("a short piece before the end = Download cut off (no zero padding)", async () => {
    const f = machineFile(10_000, { shortAt: 4096 });
    const parts: Uint8Array[] = [];
    await expect(readInPieces(10_000, f.read, (p) => void parts.push(p), { piece: 4096 })).rejects.toThrow("Download cut off");
    expect(parts.length).toBe(1);
  });

  test("a small file shorter than its listed size = Download cut off", async () => {
    const f = machineFile(50);
    await expect(readInPieces(100, f.read, () => {}, { piece: 4096 })).rejects.toThrow("Download cut off");
  });

  test("stop (leaving the screen) ends the loop", async () => {
    const f = machineFile(20_000);
    const stop = { aborted: false };
    const parts: Uint8Array[] = [];
    const run = readInPieces(20_000, f.read, (p) => {
      parts.push(p);
      if (parts.length === 2) stop.aborted = true;
    }, { piece: 4096, stop });
    await expect(run).rejects.toBeInstanceOf(DownloadStopped);
    expect(parts.length).toBe(2);
  });

  test("an empty file writes nothing and finishes", async () => {
    const parts: Uint8Array[] = [];
    expect(await readInPieces(0, async () => new Uint8Array(0), (p) => void parts.push(p))).toBe(0);
    expect(parts.length).toBe(0);
  });

  test("cache folder: same machine + path = same name; two README.md never meet", () => {
    expect(cacheHash("m1", "/a/README.md")).toBe(cacheHash("m1", "/a/README.md"));
    expect(cacheHash("m1", "/a/README.md")).not.toBe(cacheHash("m1", "/b/README.md"));
    expect(cacheHash("m1", "/a/README.md")).not.toBe(cacheHash("m2", "/a/README.md"));
    expect(cacheHash(null, "/x")).toMatch(/^[0-9a-f]{14}$/);
  });
});
