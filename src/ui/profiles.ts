// The host profiles on this phone. The list (nothing secret) and each profile's secrets are separate
// Keychain / Keystore items; the secrets are only read when a session opens.
import { useSyncExternalStore } from "react";
import { DEFAULT_COMMAND, type Profile, type ProfileSecrets } from "../core/contract";
import { getJson, removeItem, setJson } from "./storage";

const LIST_KEY = "sacherd.profiles";
const secretKey = (id: string) => `sacherd.secrets.${id}`;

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

/** Adds or replaces a profile; secrets are replaced only when given. */
export async function saveProfile(profile: Profile, secrets?: ProfileSecrets): Promise<void> {
  const at = list.findIndex((p) => p.id === profile.id);
  list = at < 0 ? [...list, profile] : list.map((p) => (p.id === profile.id ? profile : p));
  await setJson(LIST_KEY, list);
  if (secrets) await setJson(secretKey(profile.id), secrets);
  changed();
}

export async function deleteProfile(id: string): Promise<void> {
  list = list.filter((p) => p.id !== id);
  await setJson(LIST_KEY, list);
  await removeItem(secretKey(id));
  changed();
}

export async function loadSecrets(id: string): Promise<ProfileSecrets> {
  if (id === DEMO_PROFILE.id) return { privateKey: "" };
  return getJson<ProfileSecrets>(secretKey(id), { privateKey: "" });
}
