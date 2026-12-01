// The outbox on the phone, one file per host (Documents/outbox/<profile id>.json): written before each send
// and on every change, so a message survives the app being killed. It never leaves the phone.
// The web preview keeps it in localStorage.
import { Directory, File, Paths } from "expo-file-system";
import { Platform } from "react-native";
import type { Out } from "./outbox-logic";

/** terminal address -> its outbox, oldest first */
export type SavedOutbox = Record<string, Out[]>;

const web = Platform.OS === "web";
const VERSION = 1;
const safe = (id: string) => id.replace(/[^\w.-]+/g, "_");
const webKey = (profileId: string) => `sacherd.outbox.${safe(profileId)}`;

function file(profileId: string, make = false): File | null {
  try {
    const dir = new Directory(Paths.document, "outbox");
    if (make && !dir.exists) dir.create({ intermediates: true, idempotent: true });
    return new File(dir, `${safe(profileId)}.json`);
  } catch {
    return null;
  }
}

export function readOutbox(profileId: string): SavedOutbox {
  try {
    let raw: string | null = null;
    if (web) raw = globalThis.localStorage?.getItem(webKey(profileId)) ?? null;
    else {
      const f = file(profileId);
      if (f?.exists) raw = f.textSync();
    }
    if (!raw) return {};
    const data = JSON.parse(raw) as { v?: number; chats?: SavedOutbox };
    return data?.v === VERSION && data.chats && typeof data.chats === "object" ? data.chats : {};
  } catch {
    return {};
  }
}

export function writeOutbox(profileId: string, chats: SavedOutbox): void {
  const empty = Object.keys(chats).length === 0;
  const text = JSON.stringify({ v: VERSION, chats });
  try {
    if (web) {
      if (empty) globalThis.localStorage?.removeItem(webKey(profileId));
      else globalThis.localStorage?.setItem(webKey(profileId), text);
      return;
    }
    const f = file(profileId, !empty);
    if (!f) return;
    if (empty) {
      if (f.exists) f.delete();
      return;
    }
    if (!f.exists) f.create({ overwrite: true });
    f.write(text);
  } catch {}
}

/** A host deleted: its outbox goes with it. */
export const deleteOutbox = (profileId: string) => writeOutbox(profileId, {});
