// The first screen. With a host open it is Home (src/ui/home.tsx); on a wide window Home is the sidebar on the
// left (src/app/_layout.tsx), so this side waits for a pick. Without one: the key that stayed locked, or Welcome.
import { Redirect, router } from "expo-router";
import { KeyRound, Lock } from "lucide-react-native";
import { useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { HomeBody } from "../ui/home";
import { Button, Center, Screen } from "../ui/kit";
import { Logo } from "../ui/logo";
import { useWide } from "../ui/nav";
import { useHosts, useSessionControl } from "../ui/session-context";
import { alpha, font, themed, useTheme } from "../ui/theme";

const useStyles = themed((t) => ({
  lockWrap: { flex: 1, paddingHorizontal: 28 },
  lockIcon: { width: 76, height: 76, borderRadius: 24, backgroundColor: t.colors.hover, borderWidth: StyleSheet.hairlineWidth, borderColor: t.colors.border, alignItems: "center", justifyContent: "center", marginBottom: 6 },
  lockTitle: { color: t.colors.foreground, fontFamily: font.semibold, fontSize: 22, letterSpacing: -0.3, textAlign: "center" },
  lockText: { color: t.colors.muted, fontFamily: font.regular, fontSize: 15, lineHeight: 22, textAlign: "center", maxWidth: 420 },
  pick: { flex: 1, alignItems: "center", justifyContent: "center", gap: 8, padding: 32 },
  pickTitle: { color: t.colors.foreground, fontFamily: font.semibold, fontSize: 20, letterSpacing: -0.2, marginTop: 14 },
  pickText: { color: t.colors.dim, fontFamily: font.regular, fontSize: 14.5, lineHeight: 21, textAlign: "center", maxWidth: 360 },
}));

export default function Home() {
  const { session, locked, booting } = useSessionControl();
  const wide = useWide();
  if (!session && locked) return <KeyLocked />;
  // no session yet: the host used last is still being opened (cold start), else the welcome screen
  if (!session) return booting ? <Screen><View /></Screen> : <Redirect href="/welcome" />;
  return wide ? <Pick /> : <HomeBody />;
}

/** Wide window, nothing picked yet: the right side says so. */
function Pick() {
  const s = useStyles();
  const hosts = useHosts();
  const agents = hosts.flatMap((h) => h.world.agents);
  const needs = agents.filter((a) => a.status === "blocked").length;
  const working = agents.filter((a) => a.status === "working").length;
  return (
    <Screen tone="background">
      <View style={s.pick}>
        <Logo size={64} />
        <Text style={s.pickTitle}>{needs ? (needs === 1 ? "1 agent needs you" : `${needs} agents need you`) : working ? `${working} working` : "All quiet"}</Text>
        <Text style={s.pickText}>Pick an agent or a space on the left. Its chat and terminal open here.</Text>
      </View>
    </Screen>
  );
}

/** The host could not be opened because its key stayed locked, or cannot be read any more. */
function KeyLocked() {
  const s = useStyles();
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const { locked, reconnect } = useSessionControl();
  const [busy, setBusy] = useState(false);
  if (!locked) return null;
  const { profile, kind, message } = locked;
  const retry = async () => {
    setBusy(true);
    await reconnect();
    setBusy(false);
  };
  const gone = kind === "invalidated";
  return (
    <Screen>
      <View style={[s.lockWrap, { paddingTop: insets.top + 24, paddingBottom: insets.bottom + 20 }]}>
        <View style={{ flex: 1, alignItems: "center", justifyContent: "center", gap: 12 }}>
          <View style={[s.lockIcon, gone && { backgroundColor: alpha(t.colors.blocked, 0.12), borderColor: alpha(t.colors.blocked, 0.35) }]}>
            {gone ? <KeyRound size={30} color={t.colors.blocked} /> : <Lock size={30} color={t.colors.muted} />}
          </View>
          <Text style={s.lockTitle}>{gone ? "Import the key again" : kind === "cancelled" ? `${profile.name} is locked` : "Could not read the key"}</Text>
          <Text style={s.lockText}>
            {message}
            {gone ? "\n\nNothing changed on the host. Open this host's key screen and paste, pick or generate a key again." : kind === "cancelled" ? "\n\nNot connected. Each connect asks, so the key is never read without you." : ""}
          </Text>
        </View>
        <Center style={{ gap: 10, maxWidth: 460 }}>
          {gone ? <Button label="Open the key screen" icon={KeyRound} onPress={() => router.push({ pathname: "/profile", params: { id: profile.id } })} /> : <Button label={kind === "cancelled" ? "Unlock and connect" : "Retry"} onPress={retry} busy={busy} />}
          {gone && <Button label="Retry" kind="ghost" onPress={retry} busy={busy} />}
          <Button label="Other hosts" kind="plain" onPress={() => router.push("/hosts")} />
        </Center>
      </View>
    </Screen>
  );
}
