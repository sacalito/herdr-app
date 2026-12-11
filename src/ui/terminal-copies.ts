// Each terminal's last screen, kept on the phone (Documents/terminals/<profile id>/<terminal address>.json): shown
// at once when the terminal opens, until its history replay is in (src/terminal: page "copy"). It never leaves the
// phone; deleting a host deletes its folder, and a copy not written for 30 days is removed. Like chat-copies.ts.
import { Directory, File, Paths } from "expo-file-system";
import { Platform } from "react-native";
import type { TermCopies } from "../terminal";

const web = Platform.OS === "web";
const MAX_AGE_MS = 30 * 24 * 3600_000;
/** a screen bigger than this (HTML chars) is not kept */
const MAX_HTML = 512 * 1024;
const VERSION = 1;
type Copy = { v: number; savedAt: number; html: string };

const safe = (id: string) => id.replace(/[^\w.-]+/g, "_");

function folder(profileId: string, make = false): Directory | null {
  if (web) return null;
  try {
    const dir = new Directory(Paths.document, "terminals", safe(profileId));
    if (make && !dir.exists) dir.create({ intermediates: true, idempotent: true });
    return dir;
  } catch {
    return null;
  }
}

const pruned = new Set<string>();
/** Once per start and profile, a moment later: copies of terminals long gone. */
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
  }, 20_000);
}

/** The screen copies of one profile's terminals. Synchronous, never throws. */
export function terminalCopies(profileId: string): TermCopies {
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
        const c = JSON.parse(f.textSync()) as Copy;
        if (!c || c.v !== VERSION || typeof c.html !== "string" || typeof c.savedAt !== "number" || Date.now() - c.savedAt > MAX_AGE_MS) return null;
        return c.html;
      } catch {
        return null;
      }
    },
    save(address, html) {
      try {
        if (html.length > MAX_HTML) return;
        const f = file(address, true);
        if (!f) return;
        if (!f.exists) f.create({ overwrite: true });
        f.write(JSON.stringify({ v: VERSION, savedAt: Date.now(), html } satisfies Copy));
      } catch {}
    },
  };
}

export function deleteTerminalCopies(profileId: string): void {
  try {
    const dir = folder(profileId);
    if (dir?.exists) dir.delete();
  } catch {}
}
