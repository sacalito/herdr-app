// The last crash, kept on the phone for Settings > About (TestFlight crash reports leave the reason out).
//   last-crash.txt          a fatal JS error, written here before React Native turns it into a native abort
//   last-crash-native.txt   any uncaught Objective-C exception (modules/sacherd-ssh/ios/CrashLog.swift)
import { File, Paths } from "expo-file-system";
import { Platform } from "react-native";

const NAMES = ["last-crash.txt", "last-crash-native.txt"];

type Handler = (e: unknown, isFatal?: boolean) => void;
type ErrorUtilsT = { getGlobalHandler(): Handler; setGlobalHandler(h: Handler): void };

function file(name: string): File | null {
  try {
    return new File(Paths.document, name);
  } catch {
    return null;
  }
}

let installed = false;

export function installCrashLog() {
  if (installed || Platform.OS === "web") return;
  const eu = (globalThis as { ErrorUtils?: ErrorUtilsT }).ErrorUtils;
  if (!eu) return;
  installed = true;
  const previous = eu.getGlobalHandler();
  eu.setGlobalHandler((e, isFatal) => {
    // A lost or slow connection (HcError "closed" / "timeout") that escaped a caller is never worth killing the app:
    // the session reconnects by itself. Keep a note of it, but do not hand it to React Native's fatal handler.
    const kind = (e as { kind?: unknown } | null)?.kind;
    if (kind === "closed" || kind === "timeout") {
      try {
        const err = e as { message?: string; stack?: string };
        file("last-survived.txt")?.writeSync(`survived ${kind} at ${new Date().toISOString()}\nmessage: ${err.message}\nstack:\n${err.stack ?? "-"}`);
      } catch {}
      return;
    }
    if (isFatal) {
      try {
        const err = (e ?? {}) as { name?: string; message?: string; stack?: string; componentStack?: string };
        const text = [
          `js ${err.name || "Error"} at ${new Date().toISOString()}`,
          `message: ${err.message ?? String(e)}`,
          `stack:\n${err.stack ?? "-"}`,
          err.componentStack ? `component stack:${err.componentStack}` : "",
        ].join("\n");
        file(NAMES[0]!)?.writeSync(text);
      } catch {}
    }
    previous(e, isFatal);
  });
}

/** The saved crash reports, newest first (a JS crash writes both: its JS error, then the native abort), or null. */
export function lastCrash(): string | null {
  if (Platform.OS === "web") return null;
  const found: { text: string; at: number }[] = [];
  for (const name of NAMES) {
    try {
      const f = file(name);
      if (f?.exists) found.push({ text: f.textSync(), at: f.modificationTime ?? 0 });
    } catch {}
  }
  if (!found.length) return null;
  return found
    .sort((a, b) => b.at - a.at)
    .map((x) => x.text)
    .join("\n\n");
}

export function clearCrash() {
  for (const name of NAMES) {
    try {
      const f = file(name);
      if (f?.exists) f.delete();
    } catch {}
  }
}
