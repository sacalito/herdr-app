// What the app keeps on the phone. Secrets (a profile's SSH key, Cloudflare token: setProtected below) live in the
// iOS Keychain / Android Keystore (expo-secure-store). Everything else (getJson / setJson / removeItem) is a JSON
// file in Documents/state (state-files.ts); older builds kept it in the Keychain too, and each such item moves to
// its file the first time it is read. The web build is only a preview: it uses localStorage, nothing secret belongs there.
import * as LocalAuthentication from "expo-local-authentication";
import * as SecureStore from "expo-secure-store";
import { AppState, Platform } from "react-native";
import { readState, removeState, writeState } from "./state-files";

const web = Platform.OS === "web";
const OPTS: SecureStore.SecureStoreOptions = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };

// --- Keychain / Keystore items (only protected ones are written here now) ---

async function secureGet(key: string): Promise<string | null> {
  try {
    if (web) return globalThis.localStorage?.getItem(key) ?? null;
    return await SecureStore.getItemAsync(key, OPTS);
  } catch {
    return null;
  }
}

/**
 * A protected item as it is: null only when it is really not there. A read that fails (the phone locked, the app
 * woken in the background: the item is kept "when unlocked") throws a "failed" ProtectedReadError, never "gone".
 * 2026-12-03: a failed read used to come back as null and the app said the key was gone from the phone.
 */
async function secureGetOrThrow(key: string): Promise<string | null> {
  if (web) return globalThis.localStorage?.getItem(key) ?? null;
  try {
    return await SecureStore.getItemAsync(key, OPTS);
  } catch (e) {
    throw new ProtectedReadError("failed", `The key could not be read just now (${e instanceof Error ? e.message : String(e)}). It is still saved: try again with the phone unlocked.`);
  }
}

/** Resolves once the app is in front: a key is never read in the background (locked phone, a push waking the app). */
export function inFront(): Promise<void> {
  if (web || AppState.currentState !== "background") return Promise.resolve();
  return new Promise((resolve) => {
    const sub = AppState.addEventListener("change", (st) => {
      if (st !== "active") return;
      sub.remove();
      resolve();
    });
  });
}

async function secureSet(key: string, value: string): Promise<void> {
  if (web) {
    try {
      globalThis.localStorage?.setItem(key, value);
    } catch {}
    return;
  }
  await SecureStore.setItemAsync(key, value, OPTS);
}

async function secureRemove(key: string): Promise<void> {
  try {
    if (web) globalThis.localStorage?.removeItem(key);
    else await SecureStore.deleteItemAsync(key, OPTS);
  } catch {}
}

// --- Non-secret state: JSON files (web: localStorage) ---

/** keys whose old Keychain item is known to be gone this run (moved, or never there) */
const moved = new Set<string>();

/** The old Keychain item of a key, moved into its file: written first, deleted only once the file is there. */
async function migrate(key: string): Promise<string | null> {
  if (moved.has(key)) return null;
  const old = await secureGet(key);
  if (old !== null) {
    writeState(key, old);
    await secureRemove(key);
  }
  moved.add(key);
  return old;
}

export async function getJson<T>(key: string, fallback: T): Promise<T> {
  let raw: string | null;
  try {
    if (web) raw = globalThis.localStorage?.getItem(key) ?? null;
    else raw = readState(key) ?? (await migrate(key));
  } catch {
    return fallback;
  }
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export async function setJson(key: string, value: unknown): Promise<void> {
  const text = JSON.stringify(value);
  if (web) {
    try {
      globalThis.localStorage?.setItem(key, text);
    } catch {}
    return;
  }
  writeState(key, text);
  // the file wins from now on: an old Keychain copy (never read yet this run) would only linger
  if (!moved.has(key)) {
    moved.add(key);
    await secureRemove(key);
  }
}

export async function removeItem(key: string): Promise<void> {
  if (web) {
    try {
      globalThis.localStorage?.removeItem(key);
    } catch {}
    return;
  }
  try {
    removeState(key);
  } catch {}
  moved.add(key);
  await secureRemove(key);
}

// ---------------------------------------------------------------------------------------------
// Protected items: a profile's secrets (SSH key, Cloudflare token). Every read asks who is holding the phone.

/**
 * How an item is guarded:
 * - "biometric": the Keychain / Keystore itself asks Face ID / fingerprint on every read (requireAuthentication).
 *   Changing or removing the phone's biometrics makes the item unreadable for good: the key must be imported again.
 * - "passcode": no biometrics on this phone, but a screen lock: the app asks for the device passcode before a read.
 * - "none": the phone has no screen lock at all; nothing to ask.
 */
export type Protection = "biometric" | "passcode" | "none";

/** Why a protected read gave nothing. */
export class ProtectedReadError extends Error {
  constructor(
    public kind: "cancelled" | "invalidated" | "failed",
    message: string,
  ) {
    super(message);
  }
}

const bio = (prompt: string): SecureStore.SecureStoreOptions => ({ ...OPTS, requireAuthentication: true, authenticationPrompt: prompt });

/** The strongest guard this phone can give right now. */
export async function bestProtection(): Promise<Protection> {
  if (web) return "none";
  try {
    if (SecureStore.canUseBiometricAuthentication()) return "biometric";
    const level = await LocalAuthentication.getEnrolledLevelAsync();
    return level === LocalAuthentication.SecurityLevel.NONE ? "none" : "passcode";
  } catch {
    return "none";
  }
}

/**
 * Stores a protected item; resolves how it ended up guarded (keep it: a read needs to know).
 * `guard` false = the owner turned the prompt off for this item: stored as "none" (Keychain, this device, no prompt).
 */
export async function setProtected(key: string, value: string, prompt: string, guard = true): Promise<Protection> {
  const mode = guard ? await bestProtection() : "none";
  // a fresh item, so replacing one never asks for the old one first, and never keeps the old guard
  await secureRemove(key);
  if (!web) await SecureStore.deleteItemAsync(key, bio(prompt)).catch(() => {});
  if (mode === "biometric") await SecureStore.setItemAsync(key, value, bio(prompt));
  else await secureSet(key, value);
  return mode;
}

/** Reads a protected item, asking first. Throws ProtectedReadError when it cannot be had. */
export async function getProtected(key: string, mode: Protection, prompt: string): Promise<string> {
  await inFront();
  if (web || mode === "none") {
    const v = await secureGetOrThrow(key);
    if (v === null) throw new ProtectedReadError("invalidated", "The saved key is gone from this phone.");
    return v;
  }
  if (mode === "passcode") {
    const r = await LocalAuthentication.authenticateAsync({ promptMessage: prompt }).catch(() => null);
    if (!r?.success) {
      // "not_enrolled" / "passcode_not_set": the screen lock was removed since; the item itself is still readable
      const gone = r && !r.success && (r.error === "not_enrolled" || r.error === "passcode_not_set" || r.error === "not_available");
      if (!gone) throw new ProtectedReadError("cancelled", "The key stays locked until you confirm it is you.");
    }
    const v = await secureGetOrThrow(key);
    if (v === null) throw new ProtectedReadError("invalidated", "The saved key is gone from this phone.");
    return v;
  }
  let v: string | null;
  try {
    v = await SecureStore.getItemAsync(key, bio(prompt));
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (/invalidat|decrypt|unrecoverable|no longer/i.test(msg)) throw new ProtectedReadError("invalidated", "Face ID or the fingerprints on this phone changed, so the saved key can no longer be read.");
    if (/cancel|dismiss|negative|fallback/i.test(msg)) throw new ProtectedReadError("cancelled", "The key stays locked until you confirm it is you.");
    throw new ProtectedReadError("failed", msg);
  }
  // the system drops an item whose biometrics changed: it reads as missing
  if (v === null) throw new ProtectedReadError("invalidated", "Face ID or the fingerprints on this phone changed, so the saved key can no longer be read.");
  return v;
}

export async function removeProtected(key: string): Promise<void> {
  await secureRemove(key);
  if (!web) await SecureStore.deleteItemAsync(key, { ...OPTS, requireAuthentication: true }).catch(() => {});
}
