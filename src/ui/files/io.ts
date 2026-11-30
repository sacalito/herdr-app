// Moving file bytes between a machine and the phone: read in pieces with progress, keep a copy in the
// app's cache, hand it to the share sheet (iOS: Save to Files, AirDrop...; Android: any app that takes it).
import { Directory, File, Paths } from "expo-file-system";
import * as Sharing from "expo-sharing";
import { Platform } from "react-native";
import type { HerdrSession } from "../../core/contract";
import { prefs, setPrefs } from "../prefs";

const PIECE = 512 * 1024;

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

/** Reads a whole file from its machine, a piece at a time. onProgress = fraction 0..1. */
export async function fetchFile(session: HerdrSession, machine: string | null, path: string, onProgress?: (done: number) => void, size?: number): Promise<Uint8Array> {
  const total = size ?? (await session.fileSize(machine, path));
  if (total <= PIECE) {
    const all = await session.readFile(machine, path);
    onProgress?.(1);
    return all;
  }
  const out = new Uint8Array(total);
  for (let at = 0; at < total; ) {
    const piece = await session.readFile(machine, path, { offset: at, length: Math.min(PIECE, total - at) });
    if (!piece.length) break;
    out.set(piece, at);
    at += piece.length;
    onProgress?.(at / total);
  }
  return out;
}

/** Writes bytes into the cache; returns a uri a viewer or the share sheet can open (a blob: URL on web). */
export function toCache(name: string, bytes: Uint8Array): string {
  if (Platform.OS === "web") return URL.createObjectURL(new Blob([bytes as BlobPart], { type: mimeOf(name) }));
  const safe = name.replace(/[^\w.\- ()]+/g, "_") || "file";
  const file = new File(Paths.cache, safe);
  if (file.exists) file.delete();
  file.create();
  file.write(bytes);
  return file.uri;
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

function writeInto(dir: Directory, name: string, bytes: Uint8Array) {
  const dot = name.lastIndexOf(".");
  let lastError: unknown;
  // never overwrite: a taken name gets -2, -3... (Android renames by itself; iOS refuses)
  for (let i = 1; i <= 20; i++) {
    const candidate = i === 1 ? name : dot > 0 ? `${name.slice(0, dot)}-${i}${name.slice(dot)}` : `${name}-${i}`;
    try {
      const file = dir.createFile(candidate, mimeOf(name));
      file.write(bytes);
      return file.name || candidate;
    } catch (e) {
      lastError = e;
      if (!/exist/i.test(e instanceof Error ? e.message : String(e))) break;
    }
  }
  throw lastError;
}

/**
 * Writes the file into a folder on the phone. Resolves "Saved to <folder>" text, or null when the user backed
 * out of the folder picker. choose = pick a folder even when one is remembered.
 */
export async function saveToFolder(name: string, bytes: Uint8Array, choose = false): Promise<string | null> {
  if (Platform.OS === "web") {
    await shareFile(name, toCache(name, bytes));
    return "Downloaded";
  }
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
      const saved = writeInto(new Directory(remembered), name, bytes);
      return `Saved ${saved} to ${folderName(remembered)}`;
    } catch {
      // the folder is gone or its permission was taken back: ask again
      setPrefs({ saveDir: null });
    }
  }
  const dir = await pick();
  if (!dir) return null;
  const saved = writeInto(dir, name, bytes);
  return `Saved ${saved} to ${folderName(dir.uri)}`;
}
