// "View only", per terminal: this phone looks and may type, but never sizes or focuses the shared terminal,
// so the desktop viewer keeps its columns. Kept in memory here; the app loads and saves the list
// (src/ui/terminal-slot.tsx).
import { useSyncExternalStore } from "react";

let on: ReadonlySet<string> = new Set();
const listeners = new Set<() => void>();

export const isViewOnly = (address: string) => on.has(address);
export const getViewOnly = () => [...on];
export function setViewOnly(address: string, value: boolean) {
  if (on.has(address) === value) return;
  const next = new Set(on);
  if (value) next.add(address);
  else next.delete(address);
  on = next;
  for (const fn of listeners) fn();
}
/** Replaces the whole list (the app after loading what it stored). */
export function setViewOnlyList(addresses: string[]) {
  on = new Set(addresses);
  for (const fn of listeners) fn();
}
export const subscribeViewOnly = (fn: () => void) => (listeners.add(fn), () => void listeners.delete(fn));
export const useViewOnly = (address: string) => useSyncExternalStore(subscribeViewOnly, () => on.has(address), () => false);
