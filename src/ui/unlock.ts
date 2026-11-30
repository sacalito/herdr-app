// The Keychain / Keystore asking who holds the phone before a host's key is read (profiles.ts loadSecrets).
// The app lock (lock.tsx) listens: at a cold start that one prompt is the unlock, so Face ID is asked once.
export type KeyReadEvent = "start" | "ok" | "fail";

const listeners = new Set<(e: KeyReadEvent) => void>();
let reading = 0;

export function keyRead(e: KeyReadEvent) {
  reading = Math.max(0, reading + (e === "start" ? 1 : -1));
  for (const fn of [...listeners]) fn(e);
}

/** true while a key prompt is on screen (or about to be) */
export const keyReadPending = () => reading > 0;

export function onKeyRead(fn: (e: KeyReadEvent) => void): () => void {
  listeners.add(fn);
  return () => void listeners.delete(fn);
}
