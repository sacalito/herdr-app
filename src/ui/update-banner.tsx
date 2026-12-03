// "Update ready · Restart": a bar at the top once a JS update has been downloaded. The app looks for one when it
// starts (expo-updates) and again each time it comes to the front (at most once a minute), so an update published
// while the app was open (sacherd.sacal.dev also sends a push for it) is one tap away.
import * as Updates from "expo-updates";
import { RotateCw, X } from "lucide-react-native";
import { useEffect, useRef, useState } from "react";
import { AppState, Text, View } from "react-native";
import Animated, { FadeInUp, FadeOutUp } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Tap } from "./kit";
import { fetchOta, restartIntoOta } from "./ota";
import { font, themed, useTheme } from "./theme";

const CHECK_EVERY_MS = 60_000;

const useStyles = themed((t) => ({
  wrap: { position: "absolute", left: 0, right: 0, alignItems: "center", zIndex: 1000 },
  bar: { flexDirection: "row", alignItems: "center", gap: 10, paddingLeft: 14, paddingRight: 6, height: 42, borderRadius: 21, backgroundColor: t.colors.popover, borderWidth: 0.5, borderColor: t.colors.border, shadowColor: "#000", shadowOpacity: 0.3, shadowRadius: 14, shadowOffset: { width: 0, height: 6 } },
  text: { color: t.colors.foreground, fontFamily: font.medium, fontSize: 14 },
  restart: { flexDirection: "row", alignItems: "center", gap: 6, height: 30, paddingHorizontal: 12, borderRadius: 15, backgroundColor: t.colors.accent },
  restartText: { color: t.colors.background, fontFamily: font.semibold, fontSize: 13.5 },
  close: { width: 30, height: 30, alignItems: "center", justifyContent: "center" },
}));

export function UpdateBanner() {
  const s = useStyles();
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const { isUpdatePending, downloadedUpdate } = Updates.useUpdates();
  const [dismissed, setDismissed] = useState<string | null>(null);
  const lastCheck = useRef(0);

  useEffect(() => {
    if (!Updates.isEnabled) return;
    const look = () => {
      if (Date.now() - lastCheck.current < CHECK_EVERY_MS) return;
      lastCheck.current = Date.now();
      fetchOta().catch(() => {});
    };
    look();
    const sub = AppState.addEventListener("change", (st) => st === "active" && look());
    return () => sub.remove();
  }, []);

  const id = downloadedUpdate?.updateId ?? "pending";
  if (!Updates.isEnabled || !isUpdatePending || dismissed === id) return null;
  return (
    <View style={[s.wrap, { top: insets.top + 8 }]} pointerEvents="box-none">
      <Animated.View entering={FadeInUp.duration(220)} exiting={FadeOutUp.duration(160)} style={s.bar}>
        <Text style={s.text}>Update ready</Text>
        <Tap style={s.restart} onPress={restartIntoOta} accessibilityRole="button" accessibilityLabel="Restart to update">
          <RotateCw size={14} color={t.colors.background} strokeWidth={2.4} />
          <Text style={s.restartText}>Restart</Text>
        </Tap>
        <Tap style={s.close} onPress={() => setDismissed(id)} accessibilityRole="button" accessibilityLabel="Later" hitSlop={6}>
          <X size={16} color={t.colors.muted} />
        </Tap>
      </Animated.View>
    </View>
  );
}
