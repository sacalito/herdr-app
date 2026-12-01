// Non-secret state on the phone: one JSON file per key (Documents/state/<name>.json): prefs, the profile
// list, key meta, message history, snippets, macros, view-only lists. The Keychain / Keystore keeps only
// the secrets (storage.ts setProtected). Synchronous on purpose: writes land in the order they were made.
// Each write goes to a .tmp file first and is then moved over the old one, so a crash never leaves half a file.
import { Directory, File, Paths } from "expo-file-system";

/** A key as a file name: letters, digits, "." and "-" stay; anything else is "_" + its hex code (so no two keys meet). */
export const stateName = (key: string) => key.replace(/[^A-Za-z0-9.-]/g, (c) => `_${c.charCodeAt(0).toString(16).padStart(4, "0")}`);

function folder(make = false): Directory {
  const dir = new Directory(Paths.document, "state");
  if (make && !dir.exists) dir.create({ intermediates: true, idempotent: true });
  return dir;
}

const fileOf = (key: string, make = false) => new File(folder(make), `${stateName(key)}.json`);

/** The saved text, or null when there is no file for this key. */
export function readState(key: string): string | null {
  const f = fileOf(key);
  return f.exists ? f.textSync() : null;
}

/** Saves the text; throws when it could not be written. */
export function writeState(key: string, text: string): void {
  const dir = folder(true);
  const name = `${stateName(key)}.json`;
  const tmp = new File(dir, `${name}.tmp`);
  tmp.create({ overwrite: true });
  tmp.writeSync(text);
  tmp.moveSync(new File(dir, name), { overwrite: true });
}

export function removeState(key: string): void {
  const f = fileOf(key);
  if (f.exists) f.delete();
}
