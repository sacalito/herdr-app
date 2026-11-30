// Android: the app is installed from an APK on GitHub, so nothing updates it by itself. Once a day at start
// it asks GitHub for the latest release and, when that is newer than this build, Home offers the download.
// iOS updates through TestFlight / the App Store: nothing to do there.
import Constants from "expo-constants";
import { Linking, Platform } from "react-native";
import { prefs, setPrefs, usePrefs } from "./prefs";

const LATEST = "https://api.github.com/repos/sacalito/herdr-app/releases/latest";
const DAY_MS = 24 * 3600_000;

export const appVersion = () => Constants.expoConfig?.version ?? "0.0.0";

/** "v1.2.3" / "1.2.3" -> [1, 2, 3]; null when it is not a version */
function parse(tag: string): number[] | null {
  const m = /^v?(\d+)\.(\d+)(?:\.(\d+))?/.exec(tag.trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3] ?? 0)] : null;
}

export function isNewer(tag: string, than: string): boolean {
  const a = parse(tag);
  const b = parse(than);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i]! > b[i]!;
  return false;
}

type Release = { tag_name?: string; html_url?: string; draft?: boolean; prerelease?: boolean; assets?: { name?: string; browser_download_url?: string }[] };

/**
 * Asks GitHub now. Resolves the newer release (also kept for Home), or null when this build is current.
 * Throws when GitHub cannot be reached (only Settings > "Check for updates" shows that).
 */
export async function checkForUpdate(): Promise<{ version: string; url: string } | null> {
  const res = await fetch(LATEST, { headers: { Accept: "application/vnd.github+json" } });
  // no release published yet
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
  const r = (await res.json()) as Release;
  setPrefs({ updateCheckedAt: Date.now() });
  const tag = r.tag_name ?? "";
  if (r.draft || r.prerelease || !isNewer(tag, appVersion())) {
    if (prefs().updateFound) setPrefs({ updateFound: null });
    return null;
  }
  const apk = r.assets?.find((a) => /\.apk$/i.test(a.name ?? ""))?.browser_download_url;
  const url = apk ?? r.html_url;
  if (!url) return null;
  const found = { version: tag.replace(/^v/, ""), url };
  setPrefs({ updateFound: found });
  return found;
}

/** At app start: Android only, at most once a day, silent when it fails. */
export function checkForUpdateDaily() {
  if (Platform.OS !== "android") return;
  if (Date.now() - prefs().updateCheckedAt < DAY_MS) return;
  checkForUpdate().catch(() => {});
}

/** The update Home should offer: found, still newer than this build, and not put off. */
export function useUpdate(): { version: string; url: string } | null {
  const { updateFound, updateSkipped } = usePrefs();
  if (Platform.OS !== "android" || !updateFound) return null;
  if (!isNewer(updateFound.version, appVersion()) || updateSkipped === updateFound.version) return null;
  return updateFound;
}

export const openUpdate = (url: string) => {
  Linking.openURL(url).catch(() => {});
};
export const skipUpdate = (version: string) => setPrefs({ updateSkipped: version });
