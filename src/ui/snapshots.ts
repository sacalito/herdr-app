// Instant start: what a session looked like last time (its World and each agent's last messages), kept in a
// file per profile (Documents/snapshots/<profile id>.json). The next open paints it at once, marked as
// updating, while the host connects. It never leaves the phone; deleting a host deletes its file.
import { Directory, File, Paths } from "expo-file-system";
import { Platform } from "react-native";
import type { SessionSnapshot } from "../core/contract";

const web = Platform.OS === "web";
/** older than this is not worth painting */
const MAX_AGE_MS = 14 * 24 * 3600_000;
/** an inline image this long (base64 chars) is left out of the file */
const MAX_INLINE = 24_000;

const safe = (id: string) => id.replace(/[^\w.-]+/g, "_");

function file(profileId: string, make = false): File | null {
  if (web) return null;
  try {
    const dir = new Directory(Paths.document, "snapshots");
    if (make && !dir.exists) dir.create({ intermediates: true, idempotent: true });
    return new File(dir, `${safe(profileId)}.json`);
  } catch {
    return null;
  }
}

const valid = (s: unknown): s is SessionSnapshot => {
  const x = s as Partial<SessionSnapshot> | null;
  return !!x && typeof x.savedAt === "number" && !!x.world && Array.isArray(x.world.machines) && Array.isArray(x.world.spaces) && Array.isArray(x.world.agents) && Array.isArray(x.world.panes) && !!x.chats && typeof x.chats === "object";
};

/** The snapshot saved for this profile, or null (none, too old, unreadable). */
export function readSnapshot(profileId: string): SessionSnapshot | null {
  try {
    const f = file(profileId);
    if (!f?.exists) return null;
    const snap: unknown = JSON.parse(f.textSync());
    if (!valid(snap) || Date.now() - snap.savedAt > MAX_AGE_MS) return null;
    return snap;
  } catch {
    return null;
  }
}

export function writeSnapshot(profileId: string, snap: SessionSnapshot): void {
  try {
    const f = file(profileId, true);
    if (!f) return;
    // big pasted images are fetched again when the chat opens: they would make every save slow
    const text = JSON.stringify(snap, (key, value) => (key === "base64" && typeof value === "string" && value.length > MAX_INLINE ? undefined : value));
    if (!f.exists) f.create({ overwrite: true });
    f.write(text);
  } catch {}
}

export function deleteSnapshot(profileId: string): void {
  try {
    const f = file(profileId);
    if (f?.exists) f.delete();
  } catch {}
}
