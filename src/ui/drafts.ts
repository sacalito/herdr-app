// What is typed but not sent, per terminal address. The composer keeps its text here, so it survives
// leaving the screen; other screens add to it (Files: "Insert path").
import { useSyncExternalStore } from "react";

const drafts = new Map<string, string>();
const listeners = new Set<() => void>();
const emit = () => {
  for (const fn of listeners) fn();
};

export const getDraft = (address: string) => drafts.get(address) ?? "";

export function setDraft(address: string, text: string) {
  if (text) drafts.set(address, text);
  else drafts.delete(address);
  emit();
}

/** Adds text to the draft with a space between, as herdr-web pastes paths (no Enter). */
export function insertIntoDraft(address: string, text: string) {
  const now = getDraft(address);
  setDraft(address, now && !/\s$/.test(now) ? `${now} ${text} ` : `${now}${text} `);
}

export function useDraft(address: string): string {
  return useSyncExternalStore(
    (fn) => (listeners.add(fn), () => void listeners.delete(fn)),
    () => getDraft(address),
    () => "",
  );
}

// Paths waiting to be typed into a terminal (Files > "Insert path into the terminal"); the terminal takes them
// when it is on screen.
const inserts = new Map<string, string[]>();

export function queueTerminalInsert(address: string, path: string) {
  inserts.set(address, [...(inserts.get(address) ?? []), path]);
  emit();
}

export function takeTerminalInserts(address: string): string[] {
  const list = inserts.get(address) ?? [];
  if (list.length) {
    inserts.delete(address);
    emit();
  }
  return list;
}

/** How many paths wait for this terminal. */
export function useTerminalInserts(address: string): number {
  return useSyncExternalStore(
    (fn) => (listeners.add(fn), () => void listeners.delete(fn)),
    () => inserts.get(address)?.length ?? 0,
    () => 0,
  );
}
