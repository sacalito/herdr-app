// Bytes to base64 for the terminal's output path (every chunk of output crosses to the WebView as base64).
// Written for speed: the codes go into a byte array and become a string 12 KB at a time, with no
// per-character string building.
const CODES = new Uint8Array(64);
for (let i = 0; i < 64; i++) CODES[i] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/".charCodeAt(i);
/** bytes per piece: a multiple of 3, small enough for String.fromCharCode.apply's argument limit */
const PIECE = 9216;
const buf = new Uint8Array((PIECE / 3) * 4);

export function encodeBase64(b: Uint8Array): string {
  let out = "";
  for (let at = 0; at < b.length; at += PIECE) {
    const end = Math.min(b.length, at + PIECE);
    let o = 0;
    let i = at;
    for (; i + 2 < end; i += 3) {
      const n = (b[i]! << 16) | (b[i + 1]! << 8) | b[i + 2]!;
      buf[o++] = CODES[n >> 18]!;
      buf[o++] = CODES[(n >> 12) & 63]!;
      buf[o++] = CODES[(n >> 6) & 63]!;
      buf[o++] = CODES[n & 63]!;
    }
    if (i < end) {
      // the tail (only in the last piece: PIECE is a multiple of 3)
      const n = (b[i]! << 16) | ((i + 1 < end ? b[i + 1]! : 0) << 8);
      buf[o++] = CODES[n >> 18]!;
      buf[o++] = CODES[(n >> 12) & 63]!;
      buf[o++] = i + 1 < end ? CODES[(n >> 6) & 63]! : 61;
      buf[o++] = 61;
    }
    out += String.fromCharCode.apply(null, (o === buf.length ? buf : buf.subarray(0, o)) as unknown as number[]);
  }
  return out;
}
