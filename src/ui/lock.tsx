// Face ID / fingerprint when the app opens (and when it comes back after a while), if turned on in Settings.
// The secrets themselves live in the Keychain / Keystore (storage.ts); this is the door in front of them.
import * as LocalAuthentication from "expo-local-authentication";
import { Lock } from "lucide-react-native";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { AppState, Platform, StyleSheet, Text, View } from "react-native";
import Animated, { FadeIn, FadeOut } from "react-native-reanimated";
import { Button } from "./kit";
import { prefs, usePrefs } from "./prefs";
import { DEMO_PROFILE, profiles } from "./profiles";
import { useSessionControl } from "./session-context";
import { font, useTheme } from "./theme";
import { keyReadPending, onKeyRead } from "./unlock";

/** Away longer than this = locked again. */
const RELOCK_MS = 60_000;

export async function canLock(): Promise<boolean> {
  if (Platform.OS === "web") return false;
  try {
    return (await LocalAuthentication.hasHardwareAsync()) && (await LocalAuthentication.isEnrolledAsync());
  } catch {
    return false;
  }
}

export async function authenticate(reason = "Unlock Sac Herd"): Promise<boolean> {
  if (!(await canLock())) return true;
  try {
    const r = await LocalAuthentication.authenticateAsync({ promptMessage: reason, cancelLabel: "Cancel" });
    return r.success;
  } catch {
    return false;
  }
}

/** Cold start: how long the lock waits for the host's key prompt to show up before it asks by itself. */
const KEY_PROMPT_WAIT_MS = 1500;

export function LockGate({ children }: { children: ReactNode }) {
  const { lock } = usePrefs();
  const t = useTheme();
  const { reconnect, locked: keyLocked } = useSessionControl();
  // nothing to protect before the first profile exists
  const needed = lock && Platform.OS !== "web" && profiles().length > 0;
  const [locked, setLocked] = useState(needed);
  const busy = useRef(false);
  const leftAt = useRef(0);
  /** true until the first unlock: the app is opening its host, whose key prompt is the same question */
  const cold = useRef(true);

  const ask = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    const ok = await authenticate();
    busy.current = false;
    if (ok) setLocked(false);
  }, []);

  // the button: when the host's key stayed locked, one prompt opens both (the key read unlocks the app too)
  const unlock = useCallback(() => (keyLocked && keyLocked.kind === "cancelled" ? void reconnect() : void ask()), [keyLocked, reconnect, ask]);

  // One Face ID at a cold start: reading the host's key already asks who holds the phone (the Keychain /
  // Keystore prompt), so that answer opens the lock too. The lock only asks by itself when no key is being
  // read: a host whose key has no guard, the demo, or coming back after a while with the session still open.
  useEffect(() => onKeyRead((e) => e === "ok" && setLocked(false)), []);
  useEffect(() => {
    if (!locked) {
      cold.current = false;
      return;
    }
    const first = prefs().lastProfile ?? prefs().keepConnected[0];
    if (!cold.current || !first || first === DEMO_PROFILE.id) {
      cold.current = false;
      const id = setTimeout(ask, 0);
      return () => clearTimeout(id);
    }
    cold.current = false;
    // the key prompt comes a moment after the app starts: give it that moment, then ask here instead
    const id = setTimeout(() => !keyReadPending() && ask(), KEY_PROMPT_WAIT_MS);
    const off = onKeyRead((e) => e === "start" && clearTimeout(id));
    return () => {
      clearTimeout(id);
      off();
    };
  }, [locked, ask]);

  useEffect(() => {
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "background") leftAt.current = Date.now();
      if (state === "active" && leftAt.current && Date.now() - leftAt.current > RELOCK_MS && lock && profiles().length > 0) setLocked(true);
    });
    return () => sub.remove();
  }, [lock]);

  return (
    <View style={{ flex: 1 }}>
      {children}
      {locked && (
        <Animated.View entering={FadeIn.duration(0)} exiting={FadeOut.duration(220)} style={[StyleSheet.absoluteFill, { backgroundColor: t.colors.chrome, alignItems: "center", justifyContent: "center", padding: 32, gap: 18 }]}>
          <View style={{ width: 72, height: 72, borderRadius: 22, backgroundColor: t.colors.hover, alignItems: "center", justifyContent: "center" }}>
            <Lock size={30} color={t.colors.muted} />
          </View>
          <Text style={{ color: t.colors.foreground, fontFamily: font.semibold, fontSize: 20 }}>Sac Herd is locked</Text>
          <Text style={{ color: t.colors.dim, fontFamily: font.regular, fontSize: 14.5, textAlign: "center", lineHeight: 21 }}>Your hosts and keys stay on this phone, behind Face ID or your fingerprint.</Text>
          <Button label="Unlock" onPress={unlock} style={{ alignSelf: "stretch", marginTop: 8 }} />
        </Animated.View>
      )}
    </View>
  );
}
