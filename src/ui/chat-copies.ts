// Local-first chat: each conversation's copy on the phone, one file per agent
// (Documents/chats/<profile id>/<terminal address>.json). It holds the parsed messages and the byte
// offset of the agent's transcript they go up to, so a chat opens from it at once and only what was
// written since is read from the machine (src/core/chat.ts). It never leaves the phone; deleting a
// host deletes its folder, and a copy not written for 30 days is removed.
import { Directory, File, Paths } from "expo-file-system";
import { Platform } from "react-native";
import type { ChatCopy, ChatStore } from "../core";

const web = Platform.OS === "web";
const MAX_AGE_MS = 30 * 24 * 3600_000;
/** an inline image this long (base64 chars) is left out of the copy: it shows as "Image" */
const MAX_INLINE = 200_000;

const safe = (id: string) => id.replace(/[^\w.-]+/g, "_");

function folder(profileId: string, make = false): Directory | null {
  if (web) return null;
  try {
    const dir = new Directory(Paths.document, "chats", safe(profileId));
    if (make && !dir.exists) dir.create({ intermediates: true, idempotent: true });
    return dir;
  } catch {
    return null;
  }
}

const pruned = new Set<string>();
/** Once per start and profile, a moment later: copies of agents long gone. */
function prune(profileId: string) {
  if (pruned.has(profileId)) return;
  pruned.add(profileId);
  setTimeout(() => {
    try {
      const dir = folder(profileId);
      if (!dir?.exists) return;
      for (const f of dir.list()) {
        if (!(f instanceof File)) continue;
        const at = f.modificationTime;
        if (typeof at === "number" && Date.now() - at > MAX_AGE_MS) f.delete();
      }
    } catch {}
  }, 15_000);
}

/** The copies of one profile's chats. */
export function chatCopies(profileId: string): ChatStore {
  const file = (address: string, make = false) => {
    const dir = folder(profileId, make);
    return dir ? new File(dir, `${safe(address)}.json`) : null;
  };
  prune(profileId);
  return {
    load(address) {
      try {
        const f = file(address);
        if (!f?.exists) return null;
        const copy = JSON.parse(f.textSync()) as ChatCopy;
        if (!copy || typeof copy.savedAt !== "number" || Date.now() - copy.savedAt > MAX_AGE_MS) return null;
        return copy;
      } catch {
        return null;
      }
    },
    save(address, copy) {
      try {
        const f = file(address, true);
        if (!f) return;
        const text = JSON.stringify(copy, (key, value) => (key === "base64" && typeof value === "string" && value.length > MAX_INLINE ? undefined : value));
        if (!f.exists) f.create({ overwrite: true });
        f.write(text);
      } catch {}
    },
    remove(address) {
      try {
        const f = file(address);
        if (f?.exists) f.delete();
      } catch {}
    },
  };
}

export function deleteChatCopies(profileId: string): void {
  try {
    const dir = folder(profileId);
    if (dir?.exists) dir.delete();
  } catch {}
}
