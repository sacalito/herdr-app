// Getting things from the phone to a machine: an image on the clipboard, photos, files.
// Each one becomes { name, bytes }; the caller sends it (session.put / session.upload) and uses the path.
import * as Clipboard from "expo-clipboard";
import * as DocumentPicker from "expo-document-picker";
import { File } from "expo-file-system";
import * as ImagePicker from "expo-image-picker";
import { Platform } from "react-native";
import { base64ToBytes, screenshotName } from "../format";

export type Picked = { name: string; bytes: Uint8Array; /** something an <Image> can show */ preview?: string };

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
export async function clipboardImage(): Promise<Picked | null> {
  try {
    const img = await Clipboard.getImageAsync({ format: "png" });
    if (!img?.data) return null;
    return { name: screenshotName("png"), bytes: base64ToBytes(img.data), preview: img.data };
  } catch {
    return null;
  }
}

const IMAGE = /\.(png|jpe?g|gif|webp|heic|heif|bmp|avif)$/i;

export async function pickPhotos(): Promise<Picked[]> {
  const r = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ["images", "videos"], allowsMultipleSelection: true, quality: 0.9, selectionLimit: 10 });
  if (r.canceled) return [];
  return Promise.all(
    r.assets.map(async (a, i) => {
      const ext = (/\.([a-z0-9]+)$/i.exec(a.fileName ?? a.uri)?.[1] ?? (a.type === "video" ? "mp4" : "jpg")).toLowerCase();
      const name = a.fileName && !/^(image|IMG_\d+)\./i.test(a.fileName) ? a.fileName : screenshotName(ext).replace("screenshot-", a.type === "video" ? "video-" : "photo-").replace(`.${ext}`, `${r.assets.length > 1 ? `-${i + 1}` : ""}.${ext}`);
      return { name, bytes: await readUri(a.uri, a.file), preview: a.type === "video" ? undefined : a.uri };
    }),
  );
}

export async function takePhoto(): Promise<Picked[]> {
  const perm = await ImagePicker.requestCameraPermissionsAsync();
  if (!perm.granted) throw new Error("The camera is not allowed for Sac Herd. Turn it on in Settings.");
  const r = await ImagePicker.launchCameraAsync({ mediaTypes: ["images"], quality: 0.9 });
  if (r.canceled || !r.assets[0]) return [];
  const a = r.assets[0];
  return [{ name: screenshotName("jpg").replace("screenshot-", "photo-"), bytes: await readUri(a.uri, a.file), preview: a.uri }];
}

export async function pickFiles(): Promise<Picked[]> {
  const r = await DocumentPicker.getDocumentAsync({ multiple: true, copyToCacheDirectory: true });
  if (r.canceled) return [];
  return Promise.all(r.assets.map(async (a) => ({ name: a.name, bytes: await readUri(a.uri, a.file), preview: IMAGE.test(a.name) ? a.uri : undefined })));
}
