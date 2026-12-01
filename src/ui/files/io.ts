// Moving file bytes between a machine and the phone: read in pieces with progress, each piece written straight
// into the app's cache (cache/files/<profile>/<hash of machine+path>/<name>; no whole file in memory), then that
// file is shown, handed to the share sheet (iOS: Save to Files, AirDrop...; Android: any app that takes it) or
// copied into a folder. The web build (a preview) keeps the pieces in memory and makes a blob: URL.
import { Directory, File, FileMode, Paths } from "expo-file-system";
import * as Sharing from "expo-sharing";
import { Platform } from "react-native";
import type { HerdrSession } from "../../core/contract";
import { prefs, setPrefs } from "../prefs";
import { PIECE, cacheHash, readInPieces, type Stop } from "./pieces";

export { DownloadStopped, type Stop } from "./pieces";

const web = Platform.OS === "web";

export const IMAGE = /\.(png|jpe?g|gif|webp|svg|bmp|ico|avif|heic)$/i;
export const VIDEO = /\.(mp4|webm|mov|mkv|m4v)$/i;
export const AUDIO = /\.(mp3|wav|ogg|m4a|flac|aac)$/i;
export const PDF = /\.pdf$/i;
export const BINARY = /\.(zip|gz|tgz|xz|bz2|7z|rar|tar|iso|img|qcow2|vmdk|exe|dll|so|o|a|bin|deb|rpm|jar|class|pyc|woff2?|ttf|otf|sqlite|db|psd|xlsx?|docx?|pptx?)$/i;
export const TEXT_MAX = 2 * 1024 * 1024;

export type FileKind = "image" | "video" | "audio" | "pdf" | "text" | "other";
export function kindOf(name: string, size: number): FileKind {
  if (IMAGE.test(name)) return "image";
  if (VIDEO.test(name)) return "video";
  if (AUDIO.test(name)) return "audio";
  if (PDF.test(name)) return "pdf";
  if (BINARY.test(name) || size > TEXT_MAX) return "other";
  return "text";
}

const MIME: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", svg: "image/svg+xml", pdf: "application/pdf", mp4: "video/mp4", mov: "video/quicktime", mp3: "audio/mpeg", wav: "audio/wav", m4a: "audio/mp4", zip: "application/zip", txt: "text/plain", json: "application/json", md: "text/markdown" };
export const mimeOf = (name: string) => MIME[(/\.([a-z0-9]+)$/i.exec(name)?.[1] ?? "").toLowerCase()] ?? "application/octet-stream";

const safeName = (name: string) => name.replace(/[^\w.\- ()]+/g, "_") || "file";
const safeId = (id: string) => id.replace(/[^\w.-]+/g, "_") || "_";

/** Every cached download of one profile (deleted with the profile). */
const profileCache = (profile: string) => new Directory(Paths.cache, "files", safeId(profile));

export function deleteFileCache(profile: string): void {
  if (web) return;
  try {
    const dir = profileCache(profile);
    if (dir.exists) dir.delete();
  } catch {}
}

export type FetchOptions = {
  /** the profile the session belongs to (the cache folder) */
  profile: string;
  machine: string | null;
  path: string;
  /** the name to keep it under (default: the path's last part) */
  name?: string;
  /** known size; else the machine is asked */
  size?: number;
  /** fraction 0..1 */
  onProgress?: (done: number) => void;
  /** set aborted to stop the loop (leaving the screen); the half-written file is deleted */
  stop?: Stop;
};

/**
 * Reads a whole file from its machine a piece at a time, each piece written straight into the cache. Resolves a
 * uri a viewer, the share sheet or saveToFolder() can take (a blob: URL on web). A piece shorter than asked before
 * the end throws "Download cut off"; a stopped or failed download leaves no file behind.
 */
export async function fetchFile(session: HerdrSession, o: FetchOptions): Promise<string> {
  const name = safeName(o.name ?? o.path.split("/").filter(Boolean).pop() ?? "file");
  const total = o.size ?? (await session.fileSize(o.machine, o.path));
  const read = (at?: { offset: number; length: number }) => session.readFile(o.machine, o.path, at);
  if (web) {
    const parts: Uint8Array[] = [];
    await readInPieces(total, read, (p) => void parts.push(p), { onProgress: o.onProgress, stop: o.stop });
    return URL.createObjectURL(new Blob(parts as BlobPart[], { type: mimeOf(name) }));
  }
  const dir = new Directory(profileCache(o.profile), cacheHash(o.machine, o.path));
  dir.create({ intermediates: true, idempotent: true });
  // written beside the final name and moved over it at the end: a viewer of the last copy never sees half a file
  const part = new File(dir, `.${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}.part`);
  part.create({ overwrite: true });
  try {
    const handle = part.open(FileMode.WriteOnly);
    try {
      await readInPieces(total, read, (p) => handle.writeBytes(p), { onProgress: o.onProgress, stop: o.stop });
    } finally {
      handle.close();
    }
    const file = new File(dir, name);
    part.moveSync(file, { overwrite: true });
    return file.uri;
  } catch (e) {
    try {
      if (part.exists) part.delete();
    } catch {}
    throw e;
  }
}

/** The text of a cached file if it looks like text and is at most TEXT_MAX bytes, else null. */
export async function readText(uri: string): Promise<string | null> {
  let bytes: Uint8Array;
  if (web) {
    bytes = new Uint8Array(await (await fetch(uri)).arrayBuffer());
  } else {
    const file = new File(uri);
    if (file.size > TEXT_MAX) return null;
    bytes = await file.bytes();
  }
  return bytes.length > TEXT_MAX ? null : asText(bytes);
}

/** "Download": the share sheet with the file (web: a normal download). */
export async function shareFile(name: string, uri: string): Promise<void> {
  if (Platform.OS === "web") {
    const a = document.createElement("a");
    a.href = uri;
    a.download = name;
    a.click();
    return;
  }
  if (!(await Sharing.isAvailableAsync())) throw new Error("Sharing is not available on this phone");
  await Sharing.shareAsync(uri, { mimeType: mimeOf(name), dialogTitle: name });
}

/** Text if the bytes look like text (no NUL in the first 8 KB), else null. */
export function asText(bytes: Uint8Array): string | null {
  const head = bytes.subarray(0, 8192);
  for (let i = 0; i < head.length; i++) if (head[i] === 0) return null;
  try {
    return new TextDecoder().decode(bytes);
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------------------------
// "Save to folder": straight into a folder the user picks, no share sheet.
// Android: the Storage Access Framework. The folder is picked once and remembered (prefs.saveDir);
// "Choose another folder" picks again. iOS: the Files folder picker each time (its access to a picked folder
// does not outlive the app run, so there is nothing to remember).

/** The remembered folder's name, for menus ("Save to Download"). null = none yet (or not Android). */
export function savedFolderName(): string | null {
  const uri = Platform.OS === "android" ? prefs().saveDir : null;
  return uri ? folderName(uri) : null;
}

function folderName(uri: string): string {
  const last = decodeURIComponent(uri.replace(/\/+$/, "")).split(/[/:]/).filter(Boolean).pop();
  return last || "the folder";
}

const cancelled = (e: unknown) => /cancel|dismiss|no directory|not selected/i.test(e instanceof Error ? e.message : String(e));

/** Thrown when the copy itself failed (not the folder): the folder is not asked for again. */
class CopyFailed extends Error {}

/** Copies the cached file into `target` a piece at a time, through the same writes a whole-file write uses. */
async function copyInto(from: File, target: File) {
  const src = from.open(FileMode.ReadOnly);
  try {
    for (let append = false; ; append = true) {
      const piece = await src.readBytes(PIECE);
      if (!piece.length && append) break;
      await target.write(piece, { append });
      if (!piece.length) break;
    }
  } finally {
    src.close();
  }
}

async function writeInto(dir: Directory, name: string, from: File) {
  const dot = name.lastIndexOf(".");
  let lastError: unknown;
  // never overwrite: a taken name gets -2, -3... (Android renames by itself; iOS refuses)
  for (let i = 1; i <= 20; i++) {
    const candidate = i === 1 ? name : dot > 0 ? `${name.slice(0, dot)}-${i}${name.slice(dot)}` : `${name}-${i}`;
    let file: File;
    try {
      file = dir.createFile(candidate, mimeOf(name));
    } catch (e) {
      lastError = e;
      if (!/exist/i.test(e instanceof Error ? e.message : String(e))) break;
      continue;
    }
    try {
      await copyInto(from, file);
    } catch (e) {
      try {
        file.delete();
      } catch {}
      throw new CopyFailed(`Could not write ${candidate}: ${e instanceof Error ? e.message : String(e)}`);
    }
    return file.name || candidate;
  }
  throw lastError;
}

/**
 * Writes the file into a folder on the phone. Resolves "Saved to <folder>" text, or null when the user backed
 * out of the folder picker. choose = pick a folder even when one is remembered.
 */
export async function saveToFolder(name: string, uri: string, choose = false): Promise<string | null> {
  if (web) {
    await shareFile(name, uri);
    return "Downloaded";
  }
  const from = new File(uri);
  const pick = async (): Promise<Directory | null> => {
    try {
      const dir = await Directory.pickDirectoryAsync(Platform.OS === "android" ? prefs().saveDir ?? undefined : undefined);
      if (Platform.OS === "android") setPrefs({ saveDir: dir.uri });
      return dir;
    } catch (e) {
      if (cancelled(e)) return null;
      throw e;
    }
  };
  const remembered = Platform.OS === "android" && !choose ? prefs().saveDir : null;
  if (remembered) {
    try {
      const saved = await writeInto(new Directory(remembered), name, from);
      return `Saved ${saved} to ${folderName(remembered)}`;
    } catch (e) {
      // the copy itself failed (not the folder): say so instead of asking for a folder again
      if (e instanceof CopyFailed) throw e;
      // the folder is gone or its permission was taken back: ask again
      setPrefs({ saveDir: null });
    }
  }
  const dir = await pick();
  if (!dir) return null;
  const saved = await writeInto(dir, name, from);
  return `Saved ${saved} to ${folderName(dir.uri)}`;
}
