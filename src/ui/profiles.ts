// The host profiles on this phone. The list and each key's meta (nothing secret) are state files (storage.ts);
// each profile's secrets are a Keychain / Keystore item, only read when a session opens.
// Secrets sit in numbered slots (sacherd.secrets.<id>.<n>; slot 0 = plain sacherd.secrets.<id>, from older builds)
// and the meta names the slot in use: replacing a key writes a new slot, then the meta, then deletes the old slot,
// so a failed or interrupted replace leaves the old key working.
import { useSyncExternalStore } from "react";
import { DEFAULT_COMMAND, type Profile, type ProfileSecrets } from "../core/contract";
import { publicKeyOf } from "./keygen";
import { prefs, setPrefs } from "./prefs";
import { deleteOutbox } from "./chat/outbox-file";
import { deleteChatCopies } from "./chat-copies";
import { deleteTerminalCopies } from "./terminal-copies";
import { deleteFileCache } from "./files/io";
import { deleteSnapshot } from "./snapshots";
import { keyRead } from "./unlock";
import { ProtectedReadError, getJson, getProtected, inFront, removeItem, removeProtected, setJson, setProtected, type Protection } from "./storage";

const LIST_KEY = "sacherd.profiles";
const secretKey = (id: string) => `sacherd.secrets.${id}`;
/** the Keychain item of one slot; slot 0 (or none) = the plain name older builds used */
export const slotKey = (id: string, slot: number | undefined) => (slot ? `${secretKey(id)}.${slot}` : secretKey(id));

/** The built-in demo: no host, no key. Opens the mock session (also what app reviewers use). */
export const DEMO_PROFILE: Profile = {
  id: "demo",
  name: "Demo",
  host: "demo",
  port: 22,
  user: "demo",
  command: DEFAULT_COMMAND,
  transport: "ssh",
};

let list: Profile[] = [];
let loaded = false;
const listeners = new Set<() => void>();
const changed = () => {
  for (const fn of listeners) fn();
};

export async function loadProfiles(): Promise<Profile[]> {
  if (!loaded) {
    list = await getJson<Profile[]>(LIST_KEY, []);
    loaded = true;
    changed();
  }
  return list;
}

export const profiles = () => list;
export const profileById = (id: string) => (id === DEMO_PROFILE.id ? DEMO_PROFILE : list.find((p) => p.id === id));

export function useProfiles(): Profile[] {
  return useSyncExternalStore(
    (fn) => (listeners.add(fn), () => void listeners.delete(fn)),
    profiles,
    profiles,
  );
}

export const newProfileId = () => `p${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;

export function blankProfile(): Profile {
  return { id: newProfileId(), name: "", host: "", port: 22, user: "", command: DEFAULT_COMMAND, transport: "ssh" };
}

/** What is known about a profile's saved key without unlocking it. */
export type KeyMeta = {
  protection: Protection;
  /** "ssh-ed25519 AAAA... sacherd", when it could be worked out */
  publicKey: string | null;
  /** the secrets' slot (slotKey); missing = 0, saved by an older build */
  slot?: number;
};
const metaKey = (id: string) => `sacherd.keymeta.${id}`;
export const keyMeta = (id: string) => getJson<KeyMeta | null>(metaKey(id), null);

const unlockPrompt = (profile: Profile | undefined) => `Unlock your key for ${profile?.name || profile?.host || "this host"}`;

/**
 * Adds or replaces a profile; secrets are replaced only when given. Order: the secrets (a new slot), the meta
 * pointing to it, the old slot deleted, then the list. A failed secrets or meta write throws and changes nothing.
 * `guard` false = no Face ID / passcode before each read of these secrets (the owner's choice, per host).
 */
export async function saveProfile(profile: Profile, secrets?: ProfileSecrets, guard = true): Promise<void> {
  if (secrets) {
    const old = await keyMeta(profile.id);
    const slot = (old?.slot ?? 0) + 1;
    const key = slotKey(profile.id, slot);
    const protection = await setProtected(key, JSON.stringify(secrets), unlockPrompt(profile), guard);
    try {
      await setJson(metaKey(profile.id), { protection, publicKey: publicKeyOf(secrets.privateKey, "sacherd"), slot } satisfies KeyMeta);
    } catch (e) {
      await removeProtected(key).catch(() => {});
      throw e;
    }
    // the old key is no longer pointed to; a delete that fails only leaves an unused item
    if (old) await removeProtected(slotKey(profile.id, old.slot)).catch(() => {});
  }
  const at = list.findIndex((p) => p.id === profile.id);
  list = at < 0 ? [...list, profile] : list.map((p) => (p.id === profile.id ? profile : p));
  await setJson(LIST_KEY, list);
  changed();
}

export async function deleteProfile(id: string): Promise<void> {
  list = list.filter((p) => p.id !== id);
  await setJson(LIST_KEY, list);
  const meta = await keyMeta(id);
  if (meta?.slot) await removeProtected(slotKey(id, meta.slot));
  await removeProtected(secretKey(id));
  await removeItem(metaKey(id));
  deleteFileCache(id);
  deleteSnapshot(id);
  deleteChatCopies(id);
  deleteTerminalCopies(id);
  deleteOutbox(id);
  if (prefs().keepConnected.includes(id)) setPrefs({ keepConnected: prefs().keepConnected.filter((x) => x !== id) });
  changed();
}

/**
 * A profile's secrets. Asks Face ID / fingerprint (or the device passcode) EVERY time: each connect does.
 * Throws ProtectedReadError: "cancelled" (try again), "invalidated" (biometrics changed: import the key again).
 */
export async function loadSecrets(id: string): Promise<ProfileSecrets> {
  if (id === DEMO_PROFILE.id) return { privateKey: "" };
  // never in the background: files and Keychain items can be out of reach there, and read as missing
  await inFront();
  const meta = await keyMeta(id);
  if (!meta) throw new ProtectedReadError("invalidated", "No key is saved for this host.");
  // the system's own prompt counts as the app's unlock (lock.tsx): tell it how the read went
  const asks = meta.protection !== "none";
  if (asks) keyRead("start");
  let raw: string;
  try {
    raw = await getProtected(slotKey(id, meta.slot), meta.protection, unlockPrompt(profileById(id)));
  } catch (e) {
    if (asks) keyRead("fail");
    throw e;
  }
  if (asks) keyRead("ok");
  try {
    return JSON.parse(raw) as ProfileSecrets;
  } catch {
    throw new ProtectedReadError("invalidated", "The saved key could not be read.");
  }
}
