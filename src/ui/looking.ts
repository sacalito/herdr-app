// The pane on screen right now (its terminal address), so alerts skip it. The pane screen sets it.
import { useSyncExternalStore } from "react";

let looking: string | null = null;
const listeners = new Set<() => void>();

export function setLooking(address: string | null) {
  if (looking === address) return;
  looking = address;
  for (const fn of listeners) fn();
}

export function useLooking() {
  return useSyncExternalStore(
    (fn) => (listeners.add(fn), () => void listeners.delete(fn)),
    () => looking,
    () => null,
  );
}

/** The pane on screen right now, read outside React (the notification handler). */
export const lookingAt = () => looking;
