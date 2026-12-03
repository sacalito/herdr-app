// Registers this phone's push token with the update server while notifications are on, so it hears "Sac Herd
// update ready" when an OTA update is published (rules: src/core/update-push.ts; server: site repo workers/push.ts).
// Same token as the crash reports (EXPO_PUBLIC_SACHERD_CRASH_TOKEN, inlined at build time, never in this public
// repo): no token (local builds), web or no expo-updates = nothing is sent. What is sent is in the site's privacy policy.
import * as Updates from "expo-updates";
import { Platform } from "react-native";
import { readSavedUpdateDevice, settled, updatePushStep, type UpdateDevice } from "../core/update-push";
import { readState, removeState, writeState } from "./state-files";

const ENDPOINT = "https://sacherd.sacal.dev/updates/devices";
const TOKEN = process.env.EXPO_PUBLIC_SACHERD_CRASH_TOKEN ?? "";
const SAVED = "update-push";
const REQUEST_MS = 15_000;

/** This phone as the update server should know it, or null when it cannot be registered. */
function wanted(token: string | null): UpdateDevice | null {
  if (!token || !Updates.isEnabled || !Updates.runtimeVersion) return null;
  return { token, platform: Platform.OS === "ios" ? "ios" : "android", runtimeVersion: Updates.runtimeVersion, channel: Updates.channel || "main" };
}

async function call(method: "POST" | "DELETE", body: object): Promise<number> {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), REQUEST_MS);
  try {
    const res = await fetch(ENDPOINT, {
      method,
      headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: stop.signal,
    });
    return res.status;
  } catch {
    return 0;
  } finally {
    clearTimeout(timer);
  }
}

let running = false;
let again: { on: boolean; token: string | null } | null = null;

/** Brings the server in line with the switch: on + token = registered (again every few days), off = removed.
 *  Safe to call often (launch, token change, foreground): it only sends when something changed. */
export function syncUpdatePush(on: boolean, token: string | null): void {
  if ((Platform.OS !== "ios" && Platform.OS !== "android") || !TOKEN) return;
  if (running) {
    again = { on, token };
    return;
  }
  running = true;
  void (async () => {
    try {
      // at most a few steps: an old token goes, then the new one is registered
      for (let i = 0; i < 3; i++) {
        const saved = readSavedUpdateDevice(readState(SAVED));
        const want = on ? wanted(token) : null;
        // on, but no token yet (still being read) or no update runtime: leave the server as it is
        if (on && !want) return;
        const step = updatePushStep(saved, want);
        if (!step) return;
        if (step === "unregister") {
          if (!settled(await call("DELETE", { token: saved!.token, platform: saved!.platform }))) return;
          removeState(SAVED);
        } else {
          if (!settled(await call("POST", want!))) return;
          writeState(SAVED, JSON.stringify({ ...want!, at: Date.now() }));
        }
      }
    } catch {
    } finally {
      running = false;
      const next = again;
      again = null;
      if (next) syncUpdatePush(next.on, next.token);
    }
  })();
}
