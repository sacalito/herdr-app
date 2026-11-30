// What this phone remembers besides the profiles: theme, lock, alerts, machine order.
import { useSyncExternalStore } from "react";
import { getJson, setJson } from "./storage";

export type Prefs = {
  /** a theme name from themes.json, or "system" (graphite dark / paper light, like the Herdr app) */
  theme: string;
  /** also ask for Face ID / fingerprint when the app opens (each connect asks for the key anyway) */
  lock: boolean;
  /** play the Needs you / Done sounds while the app is open */
  sound: boolean;
  haptics: boolean;
  /** terminal font size (pinch to change) */
  termFontSize: number;
  /** remote machine names in the order shown, per profile id */
  machineOrder: Record<string, string[]>;
  /** Android: the folder picked for "Save to folder" (a Storage Access Framework uri), remembered */
  saveDir: string | null;
  /** Home: the Agents section is folded, only the spaces show */
  agentsCollapsed: boolean;
  /** the profile opened last */
  lastProfile: string | null;
  /** profile ids that stay connected next to the one in use; Home shows them together */
  keepConnected: string[];
  /** notify when an agent needs you or is done (push; asked in Settings > Notifications) */
  push: boolean;
  /** Android: when GitHub was last asked for a newer release (ms epoch), and the version the user said "later" to */
  updateCheckedAt: number;
  updateSkipped: string | null;
  /** Android: the newer release found by the last check */
  updateFound: { version: string; url: string } | null;
};

const KEY = "sacherd.prefs";
const DEFAULTS: Prefs = { theme: "atom-one-dark", lock: false, sound: true, haptics: true, termFontSize: 12, machineOrder: {}, saveDir: null, agentsCollapsed: false, lastProfile: null, keepConnected: [], push: false, updateCheckedAt: 0, updateSkipped: null, updateFound: null };

let current: Prefs = DEFAULTS;
let loaded = false;
const listeners = new Set<() => void>();

export async function loadPrefs(): Promise<Prefs> {
  if (!loaded) {
    current = { ...DEFAULTS, ...(await getJson<Partial<Prefs>>(KEY, {})) };
    loaded = true;
    for (const fn of listeners) fn();
  }
  return current;
}

export const prefs = () => current;

export function setPrefs(patch: Partial<Prefs>) {
  current = { ...current, ...patch };
  for (const fn of listeners) fn();
  setJson(KEY, current).catch(() => {});
}

const subscribe = (fn: () => void) => (listeners.add(fn), () => void listeners.delete(fn));

export function usePrefs(): Prefs {
  return useSyncExternalStore(subscribe, prefs, prefs);
}
