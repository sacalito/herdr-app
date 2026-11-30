// Native SSH for Sac Herd: SSH (plain TCP, or inside Cloudflare Access WebSocket) to the host, runs the
// profile's command in an exec channel and gives its stdin/stdout as a ByteTransport (src/core/contract.ts).
//
// Errors thrown by connect() start with:
//   "auth: "    the key was refused, or cannot be read (wrong passphrase, unsupported type)
//   "hostkey: " the host key is not the one saved in the profile
//   "net: "     cannot reach the host, or the connection dropped
//   "cf: "      Cloudflare Access refused the service token (HTTP 401/403/redirect on the upgrade)

import type { ByteTransport, Connect, ConnectResult } from "../../src/core/contract";
import Native, { type NativeConnectOptions } from "./src/SacherdSshModule";

export type { NativeConnectOptions };

const PREFIX = /\b(auth|hostkey|net|cf): [^\n]*/;

function nativeOrThrow() {
  if (!Native) throw new Error("net: SSH module not available on this platform");
  return Native;
}

/** Native errors arrive wrapped ("Call to function ... rejected. Caused by: ..."): keep our prefixed part. */
function normalizeError(e: unknown): Error {
  const err = e as { message?: unknown; code?: unknown } | null;
  const message = String(err?.message ?? e);
  const m = message.match(PREFIX);
  if (m) return new Error(m[0]);
  const code = typeof err?.code === "string" ? err.code : "";
  if (code === "auth" || code === "hostkey" || code === "net" || code === "cf") {
    return new Error(`${code}: ${message}`);
  }
  return new Error(`net: ${message}`);
}

// ---------------------------------------------------------------------------------------------
// One listener per event for every connection; data waits in a buffer until onData() is set, so
// nothing written by the host between connect() and onData() is lost.

type Conn = {
  buffered: Uint8Array[];
  dataCbs: ((bytes: Uint8Array) => void)[];
  closeCbs: ((reason: string) => void)[];
  closedReason: string | null;
  done: boolean;
};

const conns = new Map<string, Conn>();
let listening = false;
let seq = 0;

function listen() {
  if (listening) return;
  const native = nativeOrThrow();
  listening = true;
  native.addListener("onData", ({ id, data }) => {
    const c = conns.get(id);
    if (!c || c.done) return;
    if (c.dataCbs.length === 0) c.buffered.push(data);
    else for (const cb of c.dataCbs) cb(data);
  });
  native.addListener("onClose", ({ id, reason }) => {
    const c = conns.get(id);
    if (!c || c.done) return;
    c.closedReason = reason;
    maybeFinish(id, c);
  });
}

function maybeFinish(id: string, c: Conn) {
  if (c.done || c.closedReason === null || c.closeCbs.length === 0) return;
  // data before close: wait for onData() if there is buffered output
  if (c.buffered.length > 0 && c.dataCbs.length === 0) return;
  c.done = true;
  conns.delete(id);
  for (const cb of c.closeCbs) cb(c.closedReason);
}

function makeTransport(id: string, c: Conn): ByteTransport {
  return {
    write(bytes: Uint8Array) {
      if (c.done || c.closedReason !== null || bytes.length === 0) return;
      // the bridge takes the whole underlying buffer on some platforms: pass an exact copy for views
      const exact =
        bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength ? bytes : bytes.slice();
      nativeOrThrow().write(id, exact);
    },
    onData(cb) {
      c.dataCbs.push(cb);
      if (c.buffered.length > 0) {
        const pending = c.buffered;
        c.buffered = [];
        for (const chunk of pending) cb(chunk);
      }
      maybeFinish(id, c);
    },
    onClose(cb) {
      c.closeCbs.push(cb);
      maybeFinish(id, c);
    },
    close() {
      if (c.done) return;
      nativeOrThrow().close(id);
    },
  };
}

export const connect: Connect = async (profile, secrets): Promise<ConnectResult> => {
  const native = nativeOrThrow();
  if (profile.transport === "cloudflare") {
    if (!profile.cfHostname) throw new Error("cf: no Cloudflare hostname in this profile");
    if (!secrets.cfClientId || !secrets.cfClientSecret) {
      throw new Error("cf: no Cloudflare service token (client id + secret) for this profile");
    }
  }
  if (!secrets.privateKey) throw new Error("auth: no private key for this profile");
  listen();

  const id = `c${Date.now().toString(36)}${(seq++).toString(36)}`;
  const c: Conn = { buffered: [], dataCbs: [], closeCbs: [], closedReason: null, done: false };
  conns.set(id, c);

  const options: NativeConnectOptions = {
    host: profile.host,
    port: profile.port || 22,
    user: profile.user,
    command: profile.command || "hc connect",
    transport: profile.transport,
    cfHostname: profile.cfHostname ?? null,
    hostKey: profile.hostKey || null,
    privateKey: secrets.privateKey,
    passphrase: secrets.passphrase || null,
    cfClientId: secrets.cfClientId ?? null,
    cfClientSecret: secrets.cfClientSecret ?? null,
  };

  try {
    const hostKey = await native.connect(id, options);
    return { transport: makeTransport(id, c), hostKey };
  } catch (e) {
    conns.delete(id);
    throw normalizeError(e);
  }
};

/** New ed25519 key: OpenSSH private key (unencrypted) + "ssh-ed25519 AAAA... comment". */
export async function generateKey(comment = "sacherd"): Promise<{ privateKey: string; publicKey: string }> {
  try {
    return await nativeOrThrow().generateKey(comment);
  } catch (e) {
    throw normalizeError(e);
  }
}

/** The "type AAAA... comment" public line of an OpenSSH private key. Checks the passphrase when given. */
export async function publicKeyOf(privateKey: string, passphrase?: string): Promise<string> {
  try {
    return await nativeOrThrow().publicKeyOf(privateKey, passphrase || null);
  } catch (e) {
    throw normalizeError(e);
  }
}
