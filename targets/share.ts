// Content shared to Sac Herd from another app (iOS Share Extension / Android ACTION_SEND), via expo-share-intent.
//
// The app shows "Send to agent" (agent picker + composer prefilled) when a payload arrives:
//   const p = getSharedPayload();                  // what is waiting now (null = nothing)
//   const sub = addSharedPayloadListener((p) => …); // later shares while the app runs; sub.remove()
//   clearSharedPayload();                           // once it is sent or dismissed
// Files are local copies (file:// paths) the app can read with expo-file-system and send with terminal.put.
//
// Expo Router: iOS opens the app with sacherd://dataUrl=sacherdShareKey. Add src/app/+native-intent.tsx:
//   export { redirectSystemPath } from "../../targets/share";
// so that URL lands on "/" (Home) instead of an unmatched route.

import { AppState, Linking, Platform } from "react-native";

export type SharedFile = {
  /** file:// path of the app's own copy */
  path: string;
  name: string;
  mimeType: string;
  size: number | null;
  width: number | null;
  height: number | null;
};

export type SharedPayload = {
  /** shared text (for a link: the text around it, or the link itself) */
  text: string | null;
  /** the link, when one was shared */
  url: string | null;
  /** page title sent by the other app, when it gave one */
  title: string | null;
  files: SharedFile[];
  receivedAt: number;
};

const SHARE_URL = "dataUrl=";

type Native = {
  getShareIntent(url: string): string;
  clearShareIntent(key: string): Promise<void>;
  addListener(event: "onChange", cb: (e: { value: unknown }) => void): { remove(): void };
};

let native: Native | null = null;
let parse: ((value: unknown, options: object) => {
  text?: string | null;
  webUrl: string | null;
  meta?: { title?: string } | null;
  files: { path: string; fileName: string; mimeType: string; size: number | null; width: number | null; height: number | null }[] | null;
}) | null = null;
let shareKey = "sacherdShareKey";
let current: SharedPayload | null = null;
const listeners = new Set<(p: SharedPayload) => void>();
let started = false;

/** Start listening for shares (call once at app start, e.g. in the root layout; the getters call it too). */
export function startShareListener(): void {
  start();
}

function start() {
  if (started || Platform.OS === "web") return;
  started = true;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const lib = require("expo-share-intent");
    native = lib.ShareIntentModule as Native | null;
    parse = lib.parseShareIntent;
    shareKey = lib.getShareExtensionKey();
  } catch {
    native = null; // not in this build
  }
  if (!native) return;

  native.addListener("onChange", (e) => {
    if (!parse) return;
    const s = parse(e.value, {});
    if (!s.text && !s.webUrl && !(s.files && s.files.length)) return;
    current = {
      text: s.text ?? null,
      url: s.webUrl ?? null,
      title: s.meta?.title ?? null,
      files: (s.files ?? []).map((f) => ({
        path: f.path,
        name: f.fileName,
        mimeType: f.mimeType,
        size: f.size,
        width: f.width,
        height: f.height,
      })),
      receivedAt: Date.now(),
    };
    for (const cb of listeners) cb(current);
  });

  const check = (url: string | null | undefined) => {
    if (!native) return;
    if (Platform.OS === "android") native.getShareIntent("");
    else if (url && url.includes(SHARE_URL)) native.getShareIntent(url);
  };
  Linking.getInitialURL().then(check, () => {});
  Linking.addEventListener("url", ({ url }) => check(url));
  AppState.addEventListener("change", (state) => {
    if (state === "active" && Platform.OS === "android") check(null);
  });
}

/** The payload waiting to be sent, or null. */
export function getSharedPayload(): SharedPayload | null {
  start();
  return current;
}

/** Called for every new share while the app runs (also the one that launched it, once native answers). */
export function addSharedPayloadListener(cb: (p: SharedPayload) => void): { remove(): void } {
  start();
  listeners.add(cb);
  return { remove: () => listeners.delete(cb) };
}

/** Drop the payload (sent or dismissed). */
export function clearSharedPayload(): void {
  current = null;
  native?.clearShareIntent(shareKey).catch(() => {});
}

/** For src/app/+native-intent.tsx: the share URL opens Home instead of an unknown route. */
export function redirectSystemPath({ path }: { path: string; initial: boolean }): string {
  return path.includes(SHARE_URL) ? "/" : path;
}
