// What another app shared to Sac Herd (text, a link, images, files). The native side is targets/share.ts
// (expo-share-intent: iOS share extension, Android ACTION_SEND); in a build without it nothing ever arrives.
// The "Send to agent" screen (src/app/share.tsx) shows it; a preview can put one in with setPreviewShare().
import { useSyncExternalStore } from "react";
import { addSharedPayloadListener, clearSharedPayload, getSharedPayload, startShareListener, type SharedFile, type SharedPayload } from "../../targets/share";

export type { SharedFile, SharedPayload };

let preview: SharedPayload | null = null;
let started = false;
const listeners = new Set<() => void>();
const emit = () => {
  for (const fn of listeners) fn();
};

/** Starts listening for shares; `onArrive` runs for each one (the root opens the screen). */
export function watchShares(onArrive: () => void): () => void {
  if (!started) {
    started = true;
    startShareListener();
  }
  const sub = addSharedPayloadListener(() => {
    emit();
    onArrive();
  });
  if (getSharedPayload()) onArrive();
  return () => sub.remove();
}

const current = () => preview ?? getSharedPayload();

export function useSharedPayload(): SharedPayload | null {
  return useSyncExternalStore((fn) => (listeners.add(fn), () => void listeners.delete(fn)), current, () => null);
}

/** Sent or dismissed. */
export function dropShare() {
  preview = null;
  clearSharedPayload();
  emit();
}

/** Development / the web preview: a made-up share, to see the screen. */
export function setPreviewShare(p: Omit<SharedPayload, "receivedAt"> | null) {
  preview = p ? { ...p, receivedAt: Date.now() } : null;
  emit();
}

/** The message text a share becomes: its text, its link when the text does not already have it. */
export function shareText(p: SharedPayload): string {
  const text = p.text?.trim() ?? "";
  const url = p.url?.trim() ?? "";
  if (url && !text.includes(url)) return [p.title?.trim() && p.title.trim() !== text ? p.title.trim() : "", text, url].filter(Boolean).join("\n");
  return text;
}

// development only: `__sacherdShare({ text, url, title, files })` in the debugger shows the screen with a share
if (__DEV__) (globalThis as { __sacherdShare?: typeof setPreviewShare }).__sacherdShare = setPreviewShare;
