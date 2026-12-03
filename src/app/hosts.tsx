// The saved hosts: switch to one, edit or delete it, add another, or open the demo. "Keep connected" holds a
// host open next to the one in use; Home then shows them together.
import { router } from "expo-router";
import { Check, FlaskConical, Laptop, Pencil, Plus, Server, Trash2 } from "lucide-react-native";
import { Platform, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { Profile } from "../core/contract";
import * as haptics from "../ui/haptics";
import { Button, Card, Center, Header, Hint, IconButton, Row, Screen, SectionTitle, Separator, Tap } from "../ui/kit";
import { attempt, confirm, sheet } from "../ui/overlay";
import { isDesktop } from "../ui/platform";
import { usePrefs } from "../ui/prefs";
import { DEMO_PROFILE, deleteProfile, useProfiles } from "../ui/profiles";
import { useHosts, useSessionControl } from "../ui/session-context";
import { GUTTER, font, themed, useTheme } from "../ui/theme";

const useStyles = themed((t) => ({
  row: { flexDirection: "row", alignItems: "center", gap: 12, paddingLeft: 14, paddingRight: 6, minHeight: 64 },
  icon: { width: 36, height: 36, borderRadius: 11, backgroundColor: t.colors.hover, borderWidth: StyleSheet.hairlineWidth, borderColor: t.colors.border, alignItems: "center", justifyContent: "center" },
  name: { color: t.colors.foreground, fontFamily: font.semibold, fontSize: 16 },
  sub: { color: t.colors.dim, fontFamily: font.mono, fontSize: 12, marginTop: 2 },
  dot: { position: "absolute", right: -3, bottom: -3, width: 11, height: 11, borderRadius: 6, borderWidth: 2 },
  empty: { color: t.colors.dim, fontFamily: font.regular, fontSize: 14, lineHeight: 20, padding: 16 },
}));

export default function Hosts() {
  const s = useStyles();
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const saved = useProfiles();
  const { profile: active, open, close, setKeep } = useSessionControl();
  const hosts = useHosts();
  const { keepConnected } = usePrefs();
  const dotOf = (id: string) => {
    const state = hosts.find((h) => h.profile.id === id)?.state;
    return !state ? null : state.kind === "connected" ? t.colors.ansi2 : state.kind === "failed" || state.kind === "closed" ? t.colors.blocked : t.colors.working;
  };

  const use = async (p: Profile) => {
    haptics.bump();
    if (active?.id !== p.id) await open(p);
    router.dismissTo("/");
  };

  const remove = async (p: Profile) => {
    if (!(await confirm({ title: `Delete ${p.name}?`, message: "The host and its key are removed from this phone. Nothing changes on the host.", confirm: "Delete", danger: true }))) return;
    await deleteProfile(p.id);
    if (hosts.some((h) => h.profile.id === p.id)) close(p.id);
    if (active?.id === p.id) router.dismissTo("/");
  };

  const menu = (p: Profile) =>
    sheet({
      title: p.name,
      actions: [
        { label: "Edit", icon: Pencil, onPress: () => router.push({ pathname: "/profile", params: { id: p.id } }) },
        { label: "Delete", icon: Trash2, danger: true, onPress: () => void remove(p) },
      ],
    });

  const row = (p: Profile, demo = false) => (
    <Tap key={p.id} style={s.row} scale={0.985} onPress={() => use(p)} onLongPress={demo ? undefined : () => menu(p)}>
      <View style={s.icon}>
        {demo ? <FlaskConical size={17} color={t.colors.muted} /> : <Server size={17} color={t.colors.muted} />}
        {!!dotOf(p.id) && <View style={[s.dot, { backgroundColor: dotOf(p.id)!, borderColor: t.colors.background }]} />}
      </View>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={s.name} numberOfLines={1}>{p.name}</Text>
        <Text style={[s.sub, demo && { fontFamily: font.regular, fontSize: 13 }]} numberOfLines={1}>{demo ? "Made-up machines and agents to look around" : `${p.user}@${p.transport === "cloudflare" ? p.cfHostname : p.host}${p.port !== 22 ? `:${p.port}` : ""}`}</Text>
      </View>
      {active?.id === p.id && <Check size={19} color={t.colors.accent} strokeWidth={2.4} style={{ marginRight: demo ? 12 : 0 }} />}
      {!demo && <IconButton icon={Pencil} size={17} label={`Edit ${p.name}`} onPress={() => router.push({ pathname: "/profile", params: { id: p.id } })} />}
    </Tap>
  );

  return (
    <Screen>
      <Header title="Hosts" />
      <ScrollView contentContainerStyle={{ paddingBottom: insets.bottom + 32 }}>
        <Center>
          <SectionTitle>Your hosts</SectionTitle>
          <Card>
            {saved.length === 0 && <Text style={s.empty}>No host yet. Add the machine that runs herdr-core, and your agents show up here.</Text>}
            {saved.map((p, i) => (
              <View key={p.id}>
                {i > 0 && <Separator inset={62} />}
                {row(p)}
              </View>
            ))}
          </Card>
          <Button label="Add a host" icon={Plus} kind="ghost" onPress={() => router.push("/profile")} style={{ marginHorizontal: GUTTER, marginTop: 12, height: 48 }} />
          {/* Mac: its own terminals, as one more host (SSH to itself: an iPad app cannot start a shell) */}
          {isDesktop && !saved.some((p) => p.host === "127.0.0.1" || p.host === "localhost") && (
            <>
              <Button label="Add this Mac" icon={Laptop} kind="ghost" onPress={() => router.push({ pathname: "/profile", params: { preset: "this-mac" } })} style={{ marginHorizontal: GUTTER, marginTop: 8, height: 48 }} />
              <Hint style={{ marginHorizontal: GUTTER + 4 }}>Its own spaces and terminals, next to your other hosts and not shared with them. On this Mac: System Settings &gt; General &gt; Sharing &gt; Remote Login on, and herdr-core installed.</Hint>
            </>
          )}
          {saved.length > 1 && (
            <>
              <SectionTitle>Keep connected</SectionTitle>
              <Card>
                {saved.map((p, i) => (
                  <View key={p.id}>
                    {i > 0 && <Separator />}
                    <Row title={p.name} toggle={keepConnected.includes(p.id)} onToggle={(on) => void attempt(p.name, () => setKeep(p.id, on))} />
                  </View>
                ))}
              </Card>
              <Hint style={{ paddingHorizontal: GUTTER + 4 }}>These stay connected next to the host you are on. Home shows their machines, spaces and agents together, each with its host&apos;s name. Each one asks for its key when the app opens.</Hint>
            </>
          )}
          {(saved.length === 0 || Platform.OS === "web") && (
            <>
              <SectionTitle>Demo</SectionTitle>
              <Card>{row(DEMO_PROFILE, true)}</Card>
            </>
          )}
        </Center>
      </ScrollView>
    </Screen>
  );
}
