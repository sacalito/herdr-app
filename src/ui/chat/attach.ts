// Getting things from the phone to a machine: an image on the clipboard, photos, files.
// Each one becomes { name, bytes }; the caller sends it (session.put / session.upload) and uses the path.
import * as Clipboard from "expo-clipboard";
import * as DocumentPicker from "expo-document-picker";
import { File } from "expo-file-system";
import * as ImagePicker from "expo-image-picker";
import { Platform } from "react-native";
import type { HerdrSession } from "../../core/contract";
import { base64ToBytes, screenshotName } from "../format";

/** Something picked to send. Its bytes are read when it is sent (one file at a time: a video can be large). */
export type Picked = { name: string; /** bytes, when the picker told */ size?: number; /** something an <Image> can show */ preview?: string; read(): Promise<Uint8Array> };
/** The clipboard's image is already in memory. */
export type PickedNow = Picked & { bytes: Uint8Array };

async function readUri(uri: string, webFile?: globalThis.File | null): Promise<Uint8Array> {
  if (Platform.OS === "web") {
    const buf = webFile ? await webFile.arrayBuffer() : await (await fetch(uri)).arrayBuffer();
    return new Uint8Array(buf);
  }
  return new File(uri).bytes();
}

/** Is there an image on the clipboard? (asks nothing on iOS; reading it does) */
export async function clipboardHasImage(): Promise<boolean> {
  try {
    return await Clipboard.hasImageAsync();
  } catch {
    return false;
  }
}

/** The clipboard's image as a PNG named screenshot-<time>.png, like herdr-web names pasted images. */
export async function clipboardImage(): Promise<PickedNow | null> {
  try {
    const img = await Clipboard.getImageAsync({ format: "png" });
    if (!img?.data) return null;
    const bytes = base64ToBytes(img.data);
    return { name: screenshotName("png"), bytes, size: bytes.length, preview: img.data, read: async () => bytes };
  } catch {
    return null;
  }
}

/** An image the system handed over (Apple's paste button, the text box's Paste): a data URL or bare base64. */
export function pastedImage(data: string): PickedNow {
  const bytes = base64ToBytes(data);
  const preview = data.startsWith("data:") ? data : `data:image/png;base64,${data}`;
  return { name: screenshotName("png"), bytes, size: bytes.length, preview, read: async () => bytes };
}

const IMAGE = /\.(png|jpe?g|gif|webp|heic|heif|bmp|avif)$/i;

export async function pickPhotos(): Promise<Picked[]> {
  // photos and videos; a video is taken as it is (Current): the default re-encodes it first, which takes minutes
  const r = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: ["images", "videos"],
    allowsMultipleSelection: true,
    quality: 0.9,
    selectionLimit: 10,
    preferredAssetRepresentationMode: ImagePicker.UIImagePickerPreferredAssetRepresentationMode.Current,
  });
  if (r.canceled) return [];
  return r.assets.map((a, i) => {
    const ext = (/\.([a-z0-9]+)$/i.exec(a.fileName ?? a.uri)?.[1] ?? (a.type === "video" ? "mp4" : "jpg")).toLowerCase();
    const name = a.fileName && !/^(image|IMG_\d+)\./i.test(a.fileName) ? a.fileName : screenshotName(ext).replace("screenshot-", a.type === "video" ? "video-" : "photo-").replace(`.${ext}`, `${r.assets.length > 1 ? `-${i + 1}` : ""}.${ext}`);
    return { name, size: a.fileSize, preview: a.type === "video" ? undefined : a.uri, read: () => readUri(a.uri, a.file) };
  });
}

export async function takePhoto(): Promise<Picked[]> {
  const perm = await ImagePicker.requestCameraPermissionsAsync();
  if (!perm.granted) throw new Error("The camera is not allowed for Sac Herd. Turn it on in Settings.");
  // photo or video (the camera's own Photo / Video switch); a video goes like one picked from Photos (sendBeside
  // uploads it in pieces), its sound needs the microphone permission (in the build since 1.0.3)
  const r = await ImagePicker.launchCameraAsync({ mediaTypes: ["images", "videos"], quality: 0.9 });
  if (r.canceled || !r.assets[0]) return [];
  const a = r.assets[0];
  if (a.type === "video") {
    const ext = (/\.([a-z0-9]+)$/i.exec(a.uri)?.[1] ?? "mov").toLowerCase();
    return [{ name: screenshotName(ext).replace("screenshot-", "video-"), size: a.fileSize, read: () => readUri(a.uri, a.file) }];
  }
  return [{ name: screenshotName("jpg").replace("screenshot-", "photo-"), size: a.fileSize, preview: a.uri, read: () => readUri(a.uri, a.file) }];
}

export function voiceNote(uri: string): Picked {
  const name = screenshotName("m4a").replace("screenshot-", "voice-");
  const file = new File(uri);
  if (!file.size) throw new Error("The recording is empty");
  return { name, size: file.size, read: () => file.bytes() };
}

export async function pickFiles(): Promise<Picked[]> {
  const r = await DocumentPicker.getDocumentAsync({ multiple: true, copyToCacheDirectory: true });
  if (r.canceled) return [];
  return r.assets.map((a) => ({ name: a.name, size: a.size, preview: IMAGE.test(a.name) ? a.uri : undefined, read: () => readUri(a.uri, a.file) }));
}

/** Above this a file does not go through terminal.put (one call, 8 MB at most): it is uploaded in pieces. */
const PUT_SMALL = 6 * 1024 * 1024;
/** The whole file is held in memory while it is sent: past this the phone may run out. */
const SEND_MAX = 500 * 1024 * 1024;

/**
 * Sends a picked file beside an agent's terminal and resolves the path it landed at.
 * Small files: session.put. Large ones (videos): session.upload in pieces with progress, into the same folder
 * put uses (found by putting a one-byte marker there first). onProgress = fraction 0..1.
 */
export async function sendBeside(session: HerdrSession, address: string, picked: Picked, onProgress?: (done: number) => void): Promise<string> {
  if (picked.size !== undefined && picked.size > SEND_MAX) throw new Error("it is over 500 MB: too large to send from the phone");
  const bytes = await picked.read();
  if (bytes.length > SEND_MAX) throw new Error("it is over 500 MB: too large to send from the phone");
  if (bytes.length <= PUT_SMALL) return session.put(address, picked.name, bytes);
  const machine = address.includes("/") ? address.split("/")[0]! : null;
  const marker = await session.put(address, ".sacherd-upload", new Uint8Array([10]));
  const dir = marker.replace(/\/[^/]*$/, "") || "/";
  try {
    return await session.upload(machine, dir, picked.name, bytes, (sent) => onProgress?.(bytes.length ? sent / bytes.length : 1));
  } finally {
    session.remove(machine, marker).catch(() => {});
  }
}
