// First run, and the door when no session is open: add a host, pick a saved one, or try the demo.
import { router } from "expo-router";
import { ChevronRight, KeyRound, MessagesSquare, Plus, Server, SquareTerminal } from "lucide-react-native";
import { Platform, ScrollView, StyleSheet, Text, View } from "react-native";
import Animated, { FadeInDown } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Button, Center, Screen, Tap } from "../ui/kit";
import { PRIVACY_URL, openLink } from "../ui/links";
import { Logo } from "../ui/logo";
import { DEMO_PROFILE, useProfiles } from "../ui/profiles";
import { useSessionControl } from "../ui/session-context";
import { font, radius, themed, useTheme } from "../ui/theme";
import * as haptics from "../ui/haptics";

const useStyles = themed((t) => ({
  body: { flexGrow: 1, paddingHorizontal: 24 },
  hero: { alignItems: "center", marginTop: 36 },
  title: { color: t.colors.foreground, fontFamily: font.bold, fontSize: 36, letterSpacing: -0.8, marginTop: 22 },
  tagline: { color: t.colors.muted, fontFamily: font.regular, fontSize: 17, lineHeight: 24, textAlign: "center", marginTop: 8 },
  features: { marginTop: 36, gap: 18 },
  feature: { flexDirection: "row", alignItems: "center", gap: 14 },
  featureIcon: { width: 42, height: 42, borderRadius: 13, backgroundColor: t.colors.hover, borderWidth: StyleSheet.hairlineWidth, borderColor: t.colors.border, alignItems: "center", justifyContent: "center" },
  featureTitle: { color: t.colors.foreground, fontFamily: font.semibold, fontSize: 15.5 },
  featureText: { color: t.colors.dim, fontFamily: font.regular, fontSize: 13.5, marginTop: 2, lineHeight: 19 },
  hosts: { marginTop: 32, backgroundColor: t.colors.background, borderRadius: radius.lg, borderWidth: StyleSheet.hairlineWidth, borderColor: t.colors.border, overflow: "hidden" },
  host: { flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 14, height: 62 },
  hostName: { color: t.colors.foreground, fontFamily: font.semibold, fontSize: 16 },
  hostSub: { color: t.colors.dim, fontFamily: font.mono, fontSize: 12, marginTop: 2 },
  sep: { height: StyleSheet.hairlineWidth, backgroundColor: t.colors.border, marginLeft: 56 },
  note: { color: t.colors.dim, fontFamily: font.regular, fontSize: 12, lineHeight: 17, textAlign: "center", marginTop: 16 },
  noteLink: { color: t.colors.muted, textDecorationLine: "underline" },
}));

const FEATURES = [
  { icon: MessagesSquare, title: "Chat with every agent", text: "Read what Claude Code is doing and answer it, like a chat app." },
  { icon: SquareTerminal, title: "The live terminal, too", text: "Every pane of every space, on all your machines." },
  { icon: KeyRound, title: "Your keys stay on this phone", text: "Straight to your own host over SSH. No server in between." },
] as const;

export default function Welcome() {
  const s = useStyles();
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const saved = useProfiles();
  const { open } = useSessionControl();

  const start = async (profile: typeof DEMO_PROFILE) => {
    haptics.bump();
    await open(profile);
    router.replace("/");
  };

  return (
    <Screen>
      <ScrollView contentContainerStyle={[s.body, { paddingTop: insets.top + 12, paddingBottom: insets.bottom + 16 }]} showsVerticalScrollIndicator={false}>
        <Center style={{ flex: 1, maxWidth: 460 }}>
          <Animated.View entering={FadeInDown.duration(420)} style={s.hero}>
            <Logo size={104} />
            <Text style={s.title}>Sac Herd</Text>
            <Text style={s.tagline}>Your coding agents, in your pocket.</Text>
          </Animated.View>

          {saved.length > 0 ? (
            <Animated.View entering={FadeInDown.delay(80).duration(420)} style={s.hosts}>
              {saved.map((p, i) => (
                <View key={p.id}>
                  {i > 0 && <View style={s.sep} />}
                  <Tap style={s.host} scale={0.985} onPress={() => start(p)}>
                    <View style={[s.featureIcon, { width: 32, height: 32, borderRadius: 10 }]}>
                      <Server size={16} color={t.colors.muted} />
                    </View>
                    <View style={{ flex: 1, minWidth: 0 }}>
                      <Text style={s.hostName} numberOfLines={1}>{p.name || p.host}</Text>
                      <Text style={s.hostSub} numberOfLines={1}>{p.user}@{p.transport === "cloudflare" ? p.cfHostname : p.host}</Text>
                    </View>
                    <ChevronRight size={18} color={t.colors.dim} />
                  </Tap>
                </View>
              ))}
            </Animated.View>
          ) : (
            <Animated.View entering={FadeInDown.delay(80).duration(420)} style={s.features}>
              {FEATURES.map((f) => (
                <View key={f.title} style={s.feature}>
                  <View style={s.featureIcon}>
                    <f.icon size={20} color={t.colors.accent} strokeWidth={2} />
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={s.featureTitle}>{f.title}</Text>
                    <Text style={s.featureText}>{f.text}</Text>
                  </View>
                </View>
              ))}
            </Animated.View>
          )}

          <View style={{ flex: 1, minHeight: 32 }} />

          <Animated.View entering={FadeInDown.delay(160).duration(420)} style={{ gap: 10 }}>
            <Button label={saved.length ? "Add another host" : "Add a host"} icon={Plus} onPress={() => router.push("/profile")} />
            {(saved.length === 0 || Platform.OS === "web") && <Button label="Try the demo" kind="ghost" onPress={() => start(DEMO_PROFILE)} />}
            <Text style={s.note}>
              Unofficial. Not made by or affiliated with the Herdr team.{"\n"}Herdr, its name and logo belong to them.{" "}
              <Text style={s.noteLink} accessibilityRole="link" onPress={() => openLink(PRIVACY_URL)}>
                Privacy
              </Text>
            </Text>
          </Animated.View>
        </Center>
      </ScrollView>
    </Screen>
  );
}
