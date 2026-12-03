// Settings on the desktop layout (Mac): a pop-up over the window, like the Herdr desktop app's. Sections on
// the left, the one picked on the right. A click outside or the x closes it. It is a plain view over the
// app, not a native Modal, so the menus, confirms and prompts it opens (overlay.tsx) come up above it.
import { router, type Href } from "expo-router";
import { Bell, BellRing, Info, Palette, Server, ShieldCheck, Monitor, X, type LucideIcon } from "lucide-react-native";
import { Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions } from "react-native";
import Animated, { FadeIn, FadeInDown, FadeOut } from "react-native-reanimated";
import { SETTINGS_SECTIONS, SettingsBody, type SettingsSection } from "../settings-body";
import { font, themed, useTheme } from "../theme";
import { Click, IconClick } from "./click";
import { useEscape } from "../escape";
import { closeSettings, openSettings, useSettingsOpen } from "./state";

const ICONS: Record<SettingsSection, LucideIcon> = { host: Server, machines: Monitor, look: Palette, alerts: Bell, notifications: BellRing, security: ShieldCheck, about: Info };

const useStyles = themed((t) => ({
  scrim: { ...StyleSheet.absoluteFill, backgroundColor: "rgba(0,0,0,0.45)" },
  wrap: { ...StyleSheet.absoluteFill, alignItems: "center", justifyContent: "center", padding: 24 },
  card: { flexDirection: "row", backgroundColor: t.colors.chrome, borderRadius: 14, borderWidth: StyleSheet.hairlineWidth, borderColor: t.colors.border, overflow: "hidden", shadowColor: "#000", shadowOpacity: 0.4, shadowRadius: 30, shadowOffset: { width: 0, height: 12 } },
  nav: { paddingHorizontal: 8, paddingVertical: 12, gap: 2, backgroundColor: t.colors.background, borderRightWidth: StyleSheet.hairlineWidth, borderRightColor: t.colors.border },
  navTitle: { color: t.colors.dim, fontFamily: font.medium, fontSize: t.z(11.5), paddingHorizontal: 8, paddingBottom: 8, paddingTop: 2 },
  item: { height: t.z(30), flexDirection: "row", alignItems: "center", gap: 9, paddingHorizontal: 8, borderRadius: 7 },
  itemOn: { backgroundColor: t.colors.selected },
  itemText: { color: t.colors.muted, fontFamily: font.medium, fontSize: t.z(13) },
  head: { height: t.z(46), flexDirection: "row", alignItems: "center", paddingLeft: 20, paddingRight: 10 },
  title: { flex: 1, color: t.colors.foreground, fontFamily: font.semibold, fontSize: t.z(15) },
}));

export function SettingsDialog() {
  const s = useStyles();
  const t = useTheme();
  const section = useSettingsOpen();
  const { width, height } = useWindowDimensions();
  useEscape(!!section, closeSettings);
  if (!section) return null;
  const compact = width < 720;
  // a row that opens another screen: the pop-up gets out of its way first
  const go = (href: Href) => {
    closeSettings();
    if (href === "/") router.dismissTo("/");
    else router.push(href);
  };
  return (
    <View style={StyleSheet.absoluteFill} accessibilityViewIsModal>
      <Animated.View entering={FadeIn.duration(140)} exiting={FadeOut.duration(120)} style={s.scrim}>
        <Pressable style={{ flex: 1 }} onPress={closeSettings} accessibilityLabel="Close settings" />
      </Animated.View>
      <View style={s.wrap} pointerEvents="box-none">
        <Animated.View entering={FadeInDown.duration(180)} exiting={FadeOut.duration(120)} style={[s.card, { width: Math.min(860, width - 48), height: Math.min(640, height - 48) }]}>
          <View style={[s.nav, { width: compact ? 148 : 190 }]}>
            <Text style={s.navTitle}>Settings</Text>
            {SETTINGS_SECTIONS.map(({ id, label }) => {
              const Icon = ICONS[id];
              const on = id === section;
              return (
                <Click key={id} style={[s.item, on && s.itemOn]} onPress={() => openSettings(id)} accessibilityRole="tab" accessibilityState={{ selected: on }}>
                  <Icon size={15} color={on ? t.colors.foreground : t.colors.muted} />
                  <Text style={[s.itemText, on && { color: t.colors.foreground }]} numberOfLines={1}>{label}</Text>
                </Click>
              );
            })}
          </View>
          <View style={{ flex: 1, minWidth: 0 }}>
            <View style={s.head}>
              <Text style={s.title}>{SETTINGS_SECTIONS.find((x) => x.id === section)?.label}</Text>
              <IconClick icon={X} label="Close settings" size={16} onPress={closeSettings} />
            </View>
            <ScrollView key={section} contentContainerStyle={{ paddingBottom: 24, paddingHorizontal: 4 }}>
              <SettingsBody only={section} go={go} />
            </ScrollView>
          </View>
        </Animated.View>
      </View>
    </View>
  );
}
