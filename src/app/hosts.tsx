// The saved hosts: switch to one, edit or delete it, add another, or open the demo.
import { router } from "expo-router";
import { Check, FlaskConical, Pencil, Plus, Server, Trash2 } from "lucide-react-native";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { Profile } from "../core/contract";
import * as haptics from "../ui/haptics";
import { Button, Card, Center, Header, IconButton, Screen, SectionTitle, Separator, Tap } from "../ui/kit";
import { confirm, sheet } from "../ui/overlay";
import { DEMO_PROFILE, deleteProfile, useProfiles } from "../ui/profiles";
import { useSessionControl } from "../ui/session-context";
import { GUTTER, font, themed, useTheme } from "../ui/theme";

const useStyles = themed((t) => ({
  row: { flexDirection: "row", alignItems: "center", gap: 12, paddingLeft: 14, paddingRight: 6, minHeight: 64 },
  icon: { width: 36, height: 36, borderRadius: 11, backgroundColor: t.colors.hover, borderWidth: StyleSheet.hairlineWidth, borderColor: t.colors.border, alignItems: "center", justifyContent: "center" },
  name: { color: t.colors.foreground, fontFamily: font.semibold, fontSize: 16 },
  sub: { color: t.colors.dim, fontFamily: font.mono, fontSize: 12, marginTop: 2 },
  empty: { color: t.colors.dim, fontFamily: font.regular, fontSize: 14, lineHeight: 20, padding: 16 },
}));

export default function Hosts() {
  const s = useStyles();
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const saved = useProfiles();
  const { profile: active, open, close } = useSessionControl();

  const use = async (p: Profile) => {
    haptics.bump();
    if (active?.id !== p.id) await open(p);
    router.dismissTo("/");
  };

  const remove = async (p: Profile) => {
    if (!(await confirm({ title: `Delete ${p.name}?`, message: "The host and its key are removed from this phone. Nothing changes on the host.", confirm: "Delete", danger: true }))) return;
    await deleteProfile(p.id);
    if (active?.id === p.id) {
      close();
      router.dismissTo("/");
    }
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
      <View style={s.icon}>{demo ? <FlaskConical size={17} color={t.colors.muted} /> : <Server size={17} color={t.colors.muted} />}</View>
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
          <SectionTitle>Demo</SectionTitle>
          <Card>{row(DEMO_PROFILE, true)}</Card>
        </Center>
      </ScrollView>
    </Screen>
  );
}
