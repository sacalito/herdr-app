// Makes an ed25519 SSH key on the phone and writes it in OpenSSH's own formats:
// the private key file (-----BEGIN OPENSSH PRIVATE KEY-----, no passphrase) and the public key line.
// Random bytes come from the system (expo-crypto); the math is tweetnacl.
import * as Crypto from "expo-crypto";
import nacl from "tweetnacl";
import { base64ToBytes, bytesToBase64 } from "./format";

const enc = new TextEncoder();

function u32(n: number) {
  return new Uint8Array([(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]);
}
function concat(...parts: Uint8Array[]) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}
const str = (b: Uint8Array | string) => {
  const bytes = typeof b === "string" ? enc.encode(b) : b;
  return concat(u32(bytes.length), bytes);
};

export type GeneratedKey = {
  /** OpenSSH private key text */
  privateKey: string;
  /** "ssh-ed25519 AAAA... comment" */
  publicKey: string;
};

export function generateKey(comment = "sacherd"): GeneratedKey {
  const pair = nacl.sign.keyPair.fromSeed(Crypto.getRandomBytes(32));
  const type = "ssh-ed25519";
  const pubBlob = concat(str(type), str(pair.publicKey));
  const check = Crypto.getRandomBytes(4);

  let priv = concat(check, check, str(type), str(pair.publicKey), str(pair.secretKey), str(comment));
  const pad: number[] = [];
  for (let i = 1; (priv.length + pad.length) % 8 !== 0; i++) pad.push(i);
  priv = concat(priv, new Uint8Array(pad));

  const file = concat(enc.encode("openssh-key-v1\0"), str("none"), str("none"), str(""), u32(1), str(pubBlob), str(priv));
  const body = bytesToBase64(file).replace(/(.{70})/g, "$1\n").trimEnd();
  return {
    privateKey: `-----BEGIN OPENSSH PRIVATE KEY-----\n${body}\n-----END OPENSSH PRIVATE KEY-----\n`,
    publicKey: `${type} ${bytesToBase64(pubBlob)} ${comment}`,
  };
}

/** The line for ~/.ssh/authorized_keys that locks the key to the herdr-core API. */
export function authorizedKeysLine(publicKey: string, command: string) {
  return `command="${command.replace(/"/g, '\\"')}",restrict ${publicKey}`;
}

/** Looks like a private key file (OpenSSH or PEM)? */
export const looksLikePrivateKey = (text: string) => /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]+-----END [A-Z ]*PRIVATE KEY-----/.test(text);

/**
 * The public key line of a private key, without unlocking it: an OpenSSH private key file carries its public
 * half in the clear, passphrase or not. null for other formats (PEM "BEGIN RSA PRIVATE KEY"...).
 * TODO(wiring): modules/sacherd-ssh will export publicKeyOf(privateKey, passphrase) for every format; call it
 * here as the fallback.
 */
export function publicKeyOf(privateKey: string, comment = ""): string | null {
  const m = /-----BEGIN OPENSSH PRIVATE KEY-----([\s\S]+?)-----END OPENSSH PRIVATE KEY-----/.exec(privateKey);
  if (!m) return null;
  try {
    const b = base64ToBytes(m[1]!.replace(/\s+/g, ""));
    const magic = "openssh-key-v1\0";
    for (let i = 0; i < magic.length; i++) if (b[i] !== magic.charCodeAt(i)) return null;
    let at = magic.length;
    const len = () => ((b[at]! << 24) | (b[at + 1]! << 16) | (b[at + 2]! << 8) | b[at + 3]!) >>> 0;
    const skip = () => void (at += 4 + len());
    skip(); // cipher
    skip(); // kdf
    skip(); // kdf options
    if (len() < 1) return null;
    at += 4;
    const n = len();
    const blob = b.subarray(at + 4, at + 4 + n);
    if (blob.length !== n || n < 8) return null;
    const typeLen = ((blob[0]! << 24) | (blob[1]! << 16) | (blob[2]! << 8) | blob[3]!) >>> 0;
    const type = String.fromCharCode(...blob.subarray(4, 4 + typeLen));
    if (!/^[a-z0-9@.-]+$/.test(type)) return null;
    return `${type} ${bytesToBase64(blob)}${comment ? ` ${comment}` : ""}`;
  } catch {
    return null;
  }
}
