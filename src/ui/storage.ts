// Key-value storage on the phone: iOS Keychain / Android Keystore (expo-secure-store).
// The web build is only a preview: it uses localStorage, nothing secret belongs there.
import * as LocalAuthentication from "expo-local-authentication";
import * as SecureStore from "expo-secure-store";
import { Platform } from "react-native";

const web = Platform.OS === "web";
const OPTS: SecureStore.SecureStoreOptions = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };

export async function getItem(key: string): Promise<string | null> {
  try {
    if (web) return globalThis.localStorage?.getItem(key) ?? null;
    return await SecureStore.getItemAsync(key, OPTS);
  } catch {
    return null;
  }
}

export async function setItem(key: string, value: string): Promise<void> {
  if (web) {
    try {
      globalThis.localStorage?.setItem(key, value);
    } catch {}
    return;
  }
  await SecureStore.setItemAsync(key, value, OPTS);
}

export async function removeItem(key: string): Promise<void> {
  try {
    if (web) globalThis.localStorage?.removeItem(key);
    else await SecureStore.deleteItemAsync(key, OPTS);
  } catch {}
}

export async function getJson<T>(key: string, fallback: T): Promise<T> {
  const raw = await getItem(key);
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export const setJson = (key: string, value: unknown) => setItem(key, JSON.stringify(value));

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

/** Stores a protected item; resolves how it ended up guarded (keep it: a read needs to know). */
export async function setProtected(key: string, value: string, prompt: string): Promise<Protection> {
  const mode = await bestProtection();
  // a fresh item, so replacing one never asks for the old one first, and never keeps the old guard
  await removeItem(key);
  if (!web) await SecureStore.deleteItemAsync(key, bio(prompt)).catch(() => {});
  if (mode === "biometric") await SecureStore.setItemAsync(key, value, bio(prompt));
  else await setItem(key, value);
  return mode;
}

/** Reads a protected item, asking first. Throws ProtectedReadError when it cannot be had. */
export async function getProtected(key: string, mode: Protection, prompt: string): Promise<string> {
  if (web || mode === "none") {
    const v = await getItem(key);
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
    const v = await getItem(key);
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
  await removeItem(key);
  if (!web) await SecureStore.deleteItemAsync(key, { ...OPTS, requireAuthentication: true }).catch(() => {});
}
