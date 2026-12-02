// Sends the saved crash (crash-log.ts) to sacherd.sacal.dev/crashes once, at the next launch after it
// (site repo workers/crashes.ts; what a report holds is in the site's privacy policy: keep both true).
// The token comes from the build (Actions secret SACHERD_CRASH_TOKEN -> EXPO_PUBLIC_SACHERD_CRASH_TOKEN in
// ota.yml, testflight.yml, android-release.yml), never from this public repo. No token (local builds) = nothing sent.
import * as Device from "expo-device";
import { File, Paths } from "expo-file-system";
import * as Updates from "expo-updates";
import { Platform } from "react-native";
import { lastCrash } from "./crash-log";
import { appVersion } from "./update";

const ENDPOINT = "https://sacherd.sacal.dev/crashes";
const TOKEN = process.env.EXPO_PUBLIC_SACHERD_CRASH_TOKEN ?? "";
// The server takes 256 KB; 60k characters stay under it even at 4 bytes each. A real report is a few KB.
const MAX_CHARS = 60_000;
const SENT = "last-crash-sent.txt";

/** djb2 of the report: which report was already sent (the saved files stay for Settings > About). */
function signature(text: string): string {
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) | 0;
  return `${text.length}:${(h >>> 0).toString(16)}`;
}

let started = false;

export function sendLastCrash() {
  if (started || Platform.OS === "web" || !TOKEN) return;
  started = true;
  void (async () => {
    try {
      const report = lastCrash();
      if (!report) return;
      const sig = signature(report);
      const sent = new File(Paths.document, SENT);
      if (sent.exists && sent.textSync() === sig) return;
      const res = await fetch(ENDPOINT, {
        method: "POST",
        headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          report: report.length > MAX_CHARS ? `${report.slice(0, MAX_CHARS)}\n[cut at ${MAX_CHARS} characters]` : report,
          platform: Platform.OS,
          appVersion: appVersion(),
          runtimeVersion: Updates.runtimeVersion ?? "",
          updateId: Updates.isEmbeddedLaunch ? "embedded" : (Updates.updateId ?? ""),
          os: Device.osName ?? "",
          osVersion: Device.osVersion ?? "",
          model: Device.modelName ?? "",
        }),
      });
      // Sent, or refused for good (bad token, too big): do not try again. Rate limit / server error: next launch.
      if (res.ok || (res.status >= 400 && res.status < 500 && res.status !== 429)) sent.writeSync(sig);
    } catch {}
  })();
}
