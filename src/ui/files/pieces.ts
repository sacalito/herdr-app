// The download loop with nothing native in it (io.ts gives it the reads and the writes), so tools/core tests it.

export const PIECE = 512 * 1024;

/** Stops a download: the file screen sets it when it is left (an AbortSignal fits). */
export type Stop = { readonly aborted: boolean };

export class DownloadStopped extends Error {
  constructor() {
    super("Download stopped");
  }
}

/**
 * Reads `total` bytes a piece at a time and hands each piece to `write` as it comes: nothing is kept.
 * A piece shorter than asked before the end = the file shrank or the link dropped: "Download cut off".
 * read(offset, length) with no offset/length (small file) = the whole file in one go.
 */
export async function readInPieces(
  total: number,
  read: (at?: { offset: number; length: number }) => Promise<Uint8Array>,
  write: (piece: Uint8Array) => Promise<void> | void,
  opts: { onProgress?: (done: number) => void; stop?: Stop; piece?: number } = {},
): Promise<number> {
  const size = opts.piece ?? PIECE;
  const stopped = () => {
    if (opts.stop?.aborted) throw new DownloadStopped();
  };
  stopped();
  if (total <= size) {
    const all = await read();
    stopped();
    if (all.length < total) throw new Error("Download cut off");
    if (all.length) await write(all);
    opts.onProgress?.(1);
    return all.length;
  }
  let at = 0;
  while (at < total) {
    const length = Math.min(size, total - at);
    const piece = await read({ offset: at, length });
    stopped();
    if (piece.length < length) throw new Error("Download cut off");
    await write(piece.length > length ? piece.slice(0, length) : piece);
    at += length;
    opts.onProgress?.(at / total);
  }
  return at;
}

/** A short, stable name for a machine + path (53-bit cyrb53 hash, hex): the cache folder of one remote file. */
export function cacheHash(machine: string | null, path: string): string {
  const s = `${machine ?? ""}\u0000${path}`;
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(14, "0");
}
