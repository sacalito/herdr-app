// Face ID / fingerprint when the app opens (and when it comes back after a while), if turned on in Settings.
// The secrets themselves live in the Keychain / Keystore (storage.ts); this is the door in front of them.
import * as LocalAuthentication from "expo-local-authentication";
import { Lock } from "lucide-react-native";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { AppState, Platform, StyleSheet, Text, View } from "react-native";
import Animated, { FadeIn, FadeOut } from "react-native-reanimated";
import { Button } from "./kit";
import { usePrefs } from "./prefs";
import { profiles } from "./profiles";
import { font, useTheme } from "./theme";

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

export function LockGate({ children }: { children: ReactNode }) {
  const { lock } = usePrefs();
  const t = useTheme();
  // nothing to protect before the first profile exists
  const needed = lock && Platform.OS !== "web" && profiles().length > 0;
  const [locked, setLocked] = useState(needed);
  const busy = useRef(false);
  const leftAt = useRef(0);

  const unlock = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    const ok = await authenticate();
    busy.current = false;
    if (ok) setLocked(false);
  }, []);

  useEffect(() => {
    if (!locked) return;
    const id = setTimeout(unlock, 0);
    return () => clearTimeout(id);
  }, [locked, unlock]);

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
