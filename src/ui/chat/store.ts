// What the chat keeps per agent outside React, so it survives leaving the screen:
// attachment chips, the outbox (messages sent but not yet in the transcript), the prompt history
// (last 50, saved on the phone) and the saved snippets (saved on the phone).
import { useSyncExternalStore } from "react";
import type { ChatFeed, ChatMessage, HerdrSession } from "../../core/contract";
import { getJson, setJson } from "../storage";

const listeners = new Set<() => void>();
const emit = () => {
  for (const fn of listeners) fn();
};
const subscribe = (fn: () => void) => (listeners.add(fn), () => void listeners.delete(fn));
const EMPTY: never[] = [];

// ---------------------------------------------------------------------------------------------
// Attachment chips

export type Chip = { id: number; name: string; preview?: string; /** 0..1 while a large file goes up in pieces */ progress?: number; /** quoted path on the agent's machine, once sent */ path?: string; failed?: boolean };
const chips = new Map<string, Chip[]>();
let chipId = 0;
export const nextChipId = () => ++chipId;

export function setChips(address: string, update: (now: Chip[]) => Chip[]) {
  const next = update(chips.get(address) ?? EMPTY);
  if (next.length) chips.set(address, next);
  else chips.delete(address);
  emit();
}
export const useChips = (address: string): Chip[] => useSyncExternalStore(subscribe, () => chips.get(address) ?? EMPTY, () => EMPTY);

// ---------------------------------------------------------------------------------------------
// Outbox: a message shows as a bubble the moment it is sent, with its state, until the transcript has it

export type OutState = "sending" | "queued" | "sent" | "failed";
export type Out = { id: string; text: string; time: number; state: OutState; error?: string; /** sent while a menu was open: goes through feed.choose */ viaPrompt?: boolean };
const outbox = new Map<string, Out[]>();
let outId = 0;

const patchOut = (address: string, id: string, patch: Partial<Out>) => {
  outbox.set(address, (outbox.get(address) ?? []).map((o) => (o.id === id ? { ...o, ...patch } : o)));
  emit();
};

export const useOutbox = (address: string): Out[] => useSyncExternalStore(subscribe, () => outbox.get(address) ?? EMPTY, () => EMPTY);

export function dropOut(address: string, id: string) {
  outbox.set(address, (outbox.get(address) ?? []).filter((o) => o.id !== id));
  emit();
}

async function push(session: HerdrSession, feed: ChatFeed, address: string, out: Out, busy: boolean) {
  try {
    if (out.viaPrompt) await feed.choose(null, out.text);
    else await session.send(address, out.text);
    // an agent in the middle of a turn takes it when the turn ends
    patchOut(address, out.id, { state: busy ? "queued" : "sent" });
  } catch (e) {
    patchOut(address, out.id, { state: "failed", error: e instanceof Error ? e.message : String(e) });
  }
}

/** Sends a message: it is in the outbox (and on screen) at once. busy = the agent is working (it will queue). */
export function sendMessage(session: HerdrSession, feed: ChatFeed, address: string, text: string, opts: { busy: boolean; viaPrompt?: boolean }) {
  const out: Out = { id: `out-${++outId}`, text, time: Date.now(), state: "sending", viaPrompt: opts.viaPrompt };
  outbox.set(address, [...(outbox.get(address) ?? []), out]);
  emit();
  remember(address, text);
  return push(session, feed, address, out, opts.busy);
}

export function retryOut(session: HerdrSession, feed: ChatFeed, address: string, id: string, busy: boolean) {
  const out = (outbox.get(address) ?? []).find((o) => o.id === id);
  if (!out) return;
  patchOut(address, id, { state: "sending", error: undefined, time: Date.now() });
  return push(session, feed, address, { ...out, viaPrompt: false }, busy);
}

const norm = (s: string) => s.replace(/\s+/g, " ").trim().slice(0, 160);

/** Drops outbox entries the transcript now has (a user message with the same words, written after it was sent). */
export function reconcile(address: string, messages: ChatMessage[]) {
  const list = outbox.get(address);
  if (!list?.length) return;
  const users = messages.filter((m) => m.role === "user").slice(-12);
  const left = list.filter((o) => {
    if (o.state === "failed" || o.state === "sending") return true;
    const want = norm(o.text);
    return !users.some((m) => m.time >= o.time - 15_000 && norm(m.blocks.map((b) => (b.kind === "text" ? b.text : "")).join(" ")).startsWith(want.slice(0, 80)));
  });
  if (left.length !== list.length) {
    outbox.set(address, left);
    emit();
  }
}

// ---------------------------------------------------------------------------------------------
// Prompt history (per agent) and snippets, kept on the phone

const HISTORY_MAX = 50;
const history = new Map<string, string[]>();
const loadedHistory = new Set<string>();
const historyKey = (address: string) => `sacherd.history.${address.replace(/[^\w.-]/g, "_")}`;

function remember(address: string, text: string) {
  const body = text.trim();
  if (!body || body.startsWith("/")) return;
  const list = [body, ...(history.get(address) ?? []).filter((x) => x !== body)].slice(0, HISTORY_MAX);
  history.set(address, list);
  emit();
  setJson(historyKey(address), list).catch(() => {});
}

export function loadHistory(address: string) {
  if (loadedHistory.has(address)) return;
  loadedHistory.add(address);
  getJson<string[]>(historyKey(address), []).then((saved) => {
    const now = history.get(address) ?? [];
    history.set(address, [...now, ...saved.filter((x) => !now.includes(x))].slice(0, HISTORY_MAX));
    emit();
  });
}
export const useHistory = (address: string): string[] => useSyncExternalStore(subscribe, () => history.get(address) ?? EMPTY, () => EMPTY);

const SNIPPETS_KEY = "sacherd.snippets";
let snippets: string[] = [];
let snippetsLoaded = false;
export function loadSnippets() {
  if (snippetsLoaded) return;
  snippetsLoaded = true;
  getJson<string[]>(SNIPPETS_KEY, []).then((saved) => {
    snippets = [...snippets, ...saved.filter((x) => !snippets.includes(x))];
    emit();
  });
}
export function saveSnippet(text: string) {
  const body = text.trim();
  if (!body || snippets.includes(body)) return;
  snippets = [body, ...snippets];
  emit();
  setJson(SNIPPETS_KEY, snippets).catch(() => {});
}
export function removeSnippet(text: string) {
  snippets = snippets.filter((x) => x !== text);
  emit();
  setJson(SNIPPETS_KEY, snippets).catch(() => {});
}
export const useSnippets = (): string[] => useSyncExternalStore(subscribe, () => snippets, () => EMPTY);

// ---------------------------------------------------------------------------------------------
// Things one part of the chat asks another to show: the image viewer, the in-chat search

let image: string | null = null;
export function openImage(uri: string) {
  image = uri;
  emit();
}
export function closeImage() {
  image = null;
  emit();
}
export const useOpenImage = () => useSyncExternalStore(subscribe, () => image, () => null);

const searching = new Set<string>();
export function setSearching(address: string, on: boolean) {
  if (on) searching.add(address);
  else searching.delete(address);
  emit();
}
export const useSearching = (address: string) => useSyncExternalStore(subscribe, () => searching.has(address), () => false);
