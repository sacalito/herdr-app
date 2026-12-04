// What the desktop layout remembers while the app runs: is the Settings pop-up open (and on which section),
// and the tab and pane looked at last in each space, so a click on a space or a tab goes back to it.
import { useSyncExternalStore } from "react";
import Native from "../../../modules/sacherd-ssh/src/SacherdSshModule";
import type { LayoutNode, Tab, World } from "../../core/contract";

import type { SettingsSection } from "../settings-body";

let settings: SettingsSection | null = null;
const listeners = new Set<() => void>();
const subscribe = (fn: () => void) => (listeners.add(fn), () => void listeners.delete(fn));

export function openSettings(section: SettingsSection = "host") {
  settings = section;
  for (const fn of listeners) fn();
}

export function closeSettings() {
  settings = null;
  for (const fn of listeners) fn();
}

/** The section the Settings pop-up shows, null = closed. */
export function useSettingsOpen(): SettingsSection | null {
  return useSyncExternalStore(subscribe, () => settings, () => null);
}

/** Desktop: every pane of every tab of the active host, the space shown first (Tabs.tsx). Their terminals and chats are kept ready. */
let preloadPanes: string[] = [];
const panesListeners = new Set<() => void>();
export function setPreloadPanes(list: string[]) {
  if (list.join("\n") === preloadPanes.join("\n")) return;
  preloadPanes = list;
  for (const fn of panesListeners) fn();
}
export const usePreloadPanes = (): string[] =>
  useSyncExternalStore((fn) => (panesListeners.add(fn), () => void panesListeners.delete(fn)), () => preloadPanes, () => preloadPanes);

/** Desktop: a new terminal tab in the space shown, opened at once (the strip's +, Cmd+T). The tab strip does it. */
const newTabListeners = new Set<() => void>();
export const newTab = () => newTabListeners.forEach((fn) => fn());
export const onNewTab = (fn: () => void) => (newTabListeners.add(fn), () => void newTabListeners.delete(fn));
/** The build has the native Cmd+T (KeyCommands.swift): it works wherever the focus is, and the terminal's own
 * Cmd+T is left to it (one new tab, not two). Builds before 2026-12-04: only the terminal's. */
export const nativeNewTab = typeof Native?.setNewTabArmed === "function";
/** Arms the native Cmd+T while the tab strip is up. */
export function armNewTab(on: boolean) {
  if (nativeNewTab) Native!.setNewTabArmed!(on);
}
Native?.addListener?.("onNewTab", newTab);

const lastTab = new Map<string, string>(); // profile \n space -> tab id
const lastPane = new Map<string, string>(); // profile \n tab -> terminal address

export function leaves(n: LayoutNode): string[] {
  return n.terminal ? [n.terminal] : (n.children ?? []).flatMap(leaves);
}

export function rememberPane(profile: string, space: string, tab: string, address: string) {
  lastTab.set(`${profile}\n${space}`, tab);
  lastPane.set(`${profile}\n${tab}`, address);
}

/** The pane a click on a tab opens: the one looked at last, else its agent's, else its first. */
export function paneOfTab(world: World, profile: string, tab: Tab): string | undefined {
  const ids = leaves(tab.root);
  const last = lastPane.get(`${profile}\n${tab.id}`);
  if (last && ids.includes(last)) return last;
  const agent = world.agents.filter((a) => a.tab === tab.id).sort((a, b) => b.since - a.since)[0];
  return agent?.address ?? ids[0];
}

/** The pane a click on a space opens: in the tab looked at last, else in its first tab. */
export function paneOfSpace(world: World, profile: string, spaceId: string): string | undefined {
  const space = world.spaces.find((x) => x.id === spaceId);
  if (!space) return undefined;
  const last = lastTab.get(`${profile}\n${spaceId}`);
  const tab = space.tabs.find((x) => x.id === last) ?? space.tabs[0];
  return tab && paneOfTab(world, profile, tab);
}
