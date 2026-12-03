// What Settings holds: the host in use, machines, the look, alerts, notifications (push), the lock, about.
// The phone and the iPad show all of it on one page (src/app/settings.tsx); the desktop pop-up shows one
// section at a time (`only`, src/ui/desktop/SettingsDialog.tsx).
import * as Clipboard from "expo-clipboard";
import { router, type Href } from "expo-router";
import { ArrowDown, ArrowUp, Bell, BellRing, Bug, Check, Copy, Download, Ellipsis, Fingerprint, Globe, LifeBuoy, LogOut, Pencil, Play, Plus, Scale, Send, Server, ShieldCheck, Trash2, Vibrate } from "lucide-react-native";
import { useEffect, useState } from "react";
import { Platform, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { FONT_SIZE_MAX, FONT_SIZE_MIN } from "../terminal";
import type { Machine } from "../core/contract";
import { playSound } from "./alerts";
import { clearCrash, lastCrash } from "./crash-log";
import * as haptics from "./haptics";
import { Card, IconButton, Row, SectionTitle, Separator, Tap } from "./kit";
import { isDesktop, isMac } from "./platform";
import { PRIVACY_URL, SUPPORT_URL, WEBSITE_URL, openLink } from "./links";
import { authenticate, canLock } from "./lock";
import { Logo } from "./logo";
import { machineLabel, moveMachine, orderedMachines, renameInOrder } from "./machines";
import { attempt, confirm, prompt, sheet, toast } from "./overlay";
import { fetchOta, otaLabel, restartIntoOta } from "./ota";
import { setPrefs, usePrefs } from "./prefs";
import { pushSummary, sendTestNotification, setPush, usePushStatus } from "./push";
import { useHosts, useSession, useSessionControl, useSessionState, useWorld } from "./session-context";
import { GUTTER, TEXT_SCALE_MAX, TEXT_SCALE_MIN, THEMES, font, themed, useTheme, type Theme } from "./theme";
import { appVersion, checkForUpdate, openUpdate } from "./update";

const useStyles = themed((t) => ({
  themes: { paddingHorizontal: GUTTER, gap: 10 },
  swatch: { width: 104, borderRadius: 14, borderWidth: 1.5, borderColor: t.colors.border, overflow: "hidden" },
  swatchOn: { borderColor: t.colors.accent },
  swatchName: { color: t.colors.foreground, fontFamily: font.medium, fontSize: 12.5, textTransform: "capitalize", paddingHorizontal: 9, paddingVertical: 7, backgroundColor: t.colors.background },
  about: { alignItems: "center", paddingTop: 34, paddingHorizontal: 32, gap: 6 },
  aboutName: { color: t.colors.foreground, fontFamily: font.semibold, fontSize: 17, marginTop: 8 },
  aboutText: { color: t.colors.dim, fontFamily: font.regular, fontSize: 12.5, lineHeight: 18, textAlign: "center" },
  play: { flexDirection: "row", alignItems: "center", gap: 5, height: 32, paddingHorizontal: 11, borderRadius: 9, backgroundColor: t.colors.hover },
  playText: { color: t.colors.muted, fontFamily: font.medium, fontSize: 12.5 },
  dot: { width: 8, height: 8, borderRadius: 4, marginHorizontal: 5 },
  sizes: { flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 14, paddingVertical: 12 },
  sizesLabel: { flex: 1, color: t.colors.foreground, fontFamily: font.medium, fontSize: 15.5 },
  size: { minWidth: 58, height: 32, borderRadius: 8, alignItems: "center", justifyContent: "center", backgroundColor: t.colors.hover, borderWidth: 1, borderColor: "transparent" },
  sizeOn: { borderColor: t.colors.accent },
  sizeText: { color: t.colors.muted, fontFamily: font.medium, fontSize: 13, fontVariant: ["tabular-nums"] },
}));

/** A theme as a tiny window: chrome bar, a pane, a line of "text", its accent and status colors. */
function Swatch({ theme, system, on, onPress }: { theme: Theme; system?: boolean; on: boolean; onPress: () => void }) {
  const s = useStyles();
  const c = theme.colors;
  return (
    <Tap style={[s.swatch, on && s.swatchOn]} onPress={onPress} scale={0.95}>
      <View style={{ height: 66, backgroundColor: c.chrome, padding: 8, gap: 5 }}>
        <View style={{ flexDirection: "row", gap: 4 }}>
          <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: c.blocked }} />
          <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: c.working }} />
          <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: c.done }} />
        </View>
        <View style={{ flex: 1, borderRadius: 6, backgroundColor: c.background, borderWidth: StyleSheet.hairlineWidth, borderColor: c.border, padding: 6, gap: 4 }}>
          <View style={{ width: "70%", height: 4, borderRadius: 2, backgroundColor: c.foreground, opacity: 0.85 }} />
          <View style={{ width: "45%", height: 4, borderRadius: 2, backgroundColor: c.accent }} />
        </View>
      </View>
      <View style={{ flexDirection: "row", alignItems: "center", backgroundColor: s.swatchName.backgroundColor }}>
        <Text style={[s.swatchName, { flex: 1 }]} numberOfLines={1}>{system ? "System" : theme.name.replace(/-/g, " ")}</Text>
        {on && <Check size={14} color={s.swatchOn.borderColor as string} strokeWidth={3} style={{ marginRight: 8 }} />}
      </View>
    </Tap>
  );
}

export type SettingsSection = "host" | "machines" | "look" | "alerts" | "notifications" | "security" | "about";
export const SETTINGS_SECTIONS: { id: SettingsSection; label: string }[] = [
  { id: "host", label: "Host" },
  { id: "machines", label: "Machines" },
  { id: "look", label: "Theme" },
  { id: "alerts", label: "Alerts" },
  { id: "notifications", label: "Notifications" },
  { id: "security", label: "Security" },
  { id: "about", label: "About" },
];

/**
 * `only`: just that section, without its title (the pop-up has its own). `go`: how a row opens another
 * screen (the pop-up closes itself first).
 */
export function SettingsBody({ only, go = router.push }: { only?: SettingsSection; go?: (href: Href) => void }) {
  const s = useStyles();
  const t = useTheme();
  const p = usePrefs();
  const session = useSession();
  const world = useWorld();
  const state = useSessionState();
  const { profile, close } = useSessionControl();
  const hosts = useHosts();
  const push = usePushStatus();
  const [checking, setChecking] = useState(false);
  const [lockable, setLockable] = useState(false);
  const [crash, setCrash] = useState(lastCrash);
  useEffect(() => {
    canLock().then(setLockable);
  }, []);

  const machines = orderedMachines(world, profile ? p.machineOrder[profile.id] : undefined);
  const remotes = machines.filter((m) => m.name);

  const machineMenu = (m: Machine) => {
    if (!session || !profile) return;
    const name = m.name!;
    const at = remotes.findIndex((x) => x.name === name);
    sheet({
      title: name,
      actions: [
        {
          label: "Rename",
          icon: Pencil,
          onPress: async () => {
            const to = await prompt({ title: "Rename machine", message: "Only this host's name for it. Its terminal addresses change with it.", value: name, confirm: "Rename" });
            if (to && to !== name && (await attempt("Rename", () => session.machineRename(name, to).then(() => true)))) renameInOrder(profile.id, name, to);
          },
        },
        { label: "Move up", icon: ArrowUp, disabled: at <= 0, onPress: () => moveMachine(profile.id, world, name, -1) },
        { label: "Move down", icon: ArrowDown, disabled: at === remotes.length - 1, onPress: () => moveMachine(profile.id, world, name, 1) },
        {
          label: "Remove",
          icon: Trash2,
          danger: true,
          onPress: async () => {
            if (await confirm({ title: `Remove ${name}?`, message: "Its terminals keep running there. Adding it again brings its spaces back.", confirm: "Remove", danger: true })) attempt("Remove", () => session.machineRemove(name));
          },
        },
      ],
    });
  };

  const crashMenu = () => {
    if (!crash) return;
    sheet({
      title: "Last crash",
      message: crash.length > 700 ? `${crash.slice(0, 700)}…` : crash,
      actions: [
        { label: "Copy", icon: Copy, onPress: () => Clipboard.setStringAsync(crash).then(() => toast("Copied", "ok"), () => {}) },
        { label: "Clear", icon: Trash2, danger: true, onPress: () => (clearCrash(), setCrash(null)) },
      ],
    });
  };

  const toggleLock = async (on: boolean) => {
    // turning the lock off (or on) takes the same proof as opening the app
    if (await authenticate(on ? "Turn on the lock" : "Turn off the lock")) setPrefs({ lock: on });
  };

  const checkUpdate = async () => {
    setChecking(true);
    try {
      // Android: a new APK first (new native code), then an over-the-air update of this build's JS
      const found = Platform.OS === "android" ? await checkForUpdate() : null;
      if (found) {
        if (await confirm({ title: `Sac Herd ${found.version} is out`, message: "Download the new APK and open it to update. Your hosts and keys stay.", confirm: "Download" })) openUpdate(found.url);
      } else if (!(await fetchOta())) toast(`Sac Herd ${appVersion()} is the latest.`, "ok");
      else if (await confirm({ title: "Update downloaded", message: "Restart Sac Herd now to use it? Otherwise it is used the next time the app starts.", confirm: "Restart" })) restartIntoOta();
    } catch (e) {
      toast(`Updates: ${e instanceof Error ? e.message : String(e)}`);
    }
    setChecking(false);
  };

  const swatches = (
    <>
      {THEMES.map((th) => (
        <Swatch key={th.name} theme={th} on={p.theme === th.name} onPress={() => (haptics.select(), setPrefs({ theme: th.name }))} />
      ))}
      <Swatch theme={THEMES.find((x) => x.name === "graphite") ?? THEMES[0]!} system on={p.theme === "system"} onPress={() => (haptics.select(), setPrefs({ theme: "system" }))} />
    </>
  );
  const show = (id: SettingsSection) => !only || only === id;
  const stateText = state.kind === "connected" ? `Connected · herdr-core ${state.version}` : state.kind === "connecting" ? "Connecting…" : state.kind === "reconnecting" ? "Reconnecting…" : state.kind === "failed" ? "Could not connect" : "Not connected";

  return (
    <>
      {show("host") && (
        <>
          {!only && <SectionTitle>Host</SectionTitle>}
          <Card>
            <Row icon={Server} title={profile?.name ?? "No host"} subtitle={hosts.length > 1 ? `${stateText} · ${hosts.length - 1} more kept connected` : stateText} chevron onPress={() => go("/hosts")} />
            <Separator inset={45} />
            <Row
              icon={LogOut}
              title="Disconnect"
              onPress={() => {
                close();
                if (only) go("/");
                else router.dismissTo("/");
              }}
            />
          </Card>
        </>
      )}

      {show("machines") && (
        <>
          {!only && <SectionTitle>Machines</SectionTitle>}
          <Card>
            {machines.map((m, i) => (
              <View key={m.name ?? ""}>
                {i > 0 && <Separator inset={45} />}
                <Row
                  left={<View style={[s.dot, { backgroundColor: m.connected ? t.colors.ansi2 : t.colors.idle }]} />}
                  title={machineLabel(m)}
                  subtitle={m.name === null ? "The host itself" : m.connected ? `${world.spaces.filter((x) => x.machine === m.name).length} spaces` : "Offline"}
                  right={m.name ? <IconButton icon={Ellipsis} size={20} label={`More for ${m.name}`} onPress={() => machineMenu(m)} style={{ marginRight: -8 }} /> : undefined}
                  onLongPress={m.name ? () => machineMenu(m) : undefined}
                />
              </View>
            ))}
            {machines.length > 0 && <Separator inset={45} />}
            <Row icon={Plus} iconColor={t.colors.accent} title="Add a machine" titleStyle={{ color: t.colors.accent }} onPress={() => go("/machine-add")} />
          </Card>
        </>
      )}

      {show("look") && (
        <>
          {!only && <SectionTitle>Theme</SectionTitle>}
          {only ? <View style={[s.themes, { flexDirection: "row", flexWrap: "wrap" }]}>{swatches}</View> : <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.themes}>{swatches}</ScrollView>}
          {/* desktop layout (Mac) only: the app's text (chat, sidebar, tabs) as a percent, the terminal's font in px */}
          {isDesktop && (
            <Card style={{ marginTop: 16 }}>
              <View style={s.sizes}>
                <Text style={s.sizesLabel}>App text size</Text>
                <NumberField kind="app" />
              </View>
              <Separator inset={14} />
              <View style={s.sizes}>
                <Text style={s.sizesLabel}>Terminal text size</Text>
                <NumberField kind="terminal" />
              </View>
            </Card>
          )}
        </>
      )}

      {show("alerts") && (
        <>
          {!only && <SectionTitle>Alerts</SectionTitle>}
          <Card>
            <Row icon={Bell} title="Sounds" subtitle="When an agent needs you or finishes, while the app is open" toggle={p.sound} onToggle={(sound) => setPrefs({ sound })} />
            <Separator inset={45} />
            <View style={{ flexDirection: "row", gap: 8, paddingLeft: 45, paddingRight: 14, paddingVertical: 10 }}>
              {(["blocked", "done"] as const).map((kind) => (
                <Tap key={kind} style={s.play} onPress={() => Platform.OS !== "web" && playSound(kind)}>
                  <Play size={12} color={t.colors.muted} fill={t.colors.muted} />
                  <Text style={s.playText}>{kind === "blocked" ? "Needs you" : "Done"}</Text>
                </Tap>
              ))}
            </View>
            {isMac ? null : (
              <>
                <Separator inset={45} />
                <Row icon={Vibrate} title="Haptics" toggle={p.haptics} onToggle={(v) => setPrefs({ haptics: v })} />
              </>
            )}
          </Card>
        </>
      )}

      {show("notifications") && (
        <>
          {!only && <SectionTitle>Notifications</SectionTitle>}
          <Card>
            <Row icon={BellRing} title="Notify me" subtitle={pushSummary(push, hosts, p.push)} toggle={p.push} onToggle={(on) => void setPush(on)} />
            <Separator inset={45} />
            <Row icon={Send} title="Send a test notification" subtitle="Arrives in 3 seconds, with its Approve, Deny and Reply buttons" onPress={() => void sendTestNotification(hosts)} />
          </Card>
        </>
      )}

      {show("security") && (
        <>
          {!only && <SectionTitle>Security</SectionTitle>}
          <Card>
            <Row
              icon={Fingerprint}
              title={Platform.OS === "ios" ? "Lock the app with Face ID" : "Lock the app with fingerprint"}
              subtitle={lockable ? "Also asked when the app opens. Every connect already asks before your key is read, with this on or off." : "Set up Face ID or a fingerprint on this phone to use the lock."}
              toggle={lockable && p.lock}
              onToggle={lockable ? toggleLock : undefined}
            />
          </Card>
        </>
      )}

      {show("about") && (
        <>
          {!only && <SectionTitle>About</SectionTitle>}
          <Card>
            <Row icon={Globe} title="Website" chevron onPress={() => openLink(WEBSITE_URL)} />
            <Separator inset={45} />
            <Row icon={ShieldCheck} title="Privacy policy" chevron onPress={() => openLink(PRIVACY_URL)} />
            <Separator inset={45} />
            <Row icon={LifeBuoy} title="Support" chevron onPress={() => openLink(SUPPORT_URL)} />
            <Separator inset={45} />
            <Row icon={Scale} title="Licenses" chevron onPress={() => go("/licenses")} />
            {Platform.OS !== "web" && (
              <>
                <Separator inset={45} />
                <Row icon={Download} title="Check for updates" value={checking ? "Checking…" : `${appVersion()} · ${otaLabel()}`} onPress={checking ? undefined : checkUpdate} />
              </>
            )}
            {crash && (
              <>
                <Separator inset={45} />
                <Row icon={Bug} title="Last crash" subtitle={crash.split("\n").slice(0, 2).join(" · ")} chevron onPress={crashMenu} />
              </>
            )}
          </Card>

          <View style={s.about}>
            <Logo size={52} />
            <Text style={s.aboutName}>Sac Herd {appVersion()}</Text>
            <Text style={s.aboutText}>Unofficial. Not made by or affiliated with the Herdr team. Herdr, its name and logo belong to them.</Text>
          </View>
        </>
      )}
    </>
  );
}

/** Desktop: a size typed in. "app" = the app's text as a percent (its scale); "terminal" = the terminal's font in px. */
function NumberField({ kind }: { kind: "app" | "terminal" }) {
  const t = useTheme();
  const { termFontSize } = usePrefs();
  const shown = () => String(kind === "app" ? Math.round(t.scale * 100) : termFontSize);
  const [v, setV] = useState(shown);
  const apply = () => {
    const n = Number(v.replace(/[^0-9.]/g, ""));
    if (!Number.isFinite(n) || n <= 0) return setV(shown());
    if (kind === "app") {
      const scale = Math.min(TEXT_SCALE_MAX, Math.max(TEXT_SCALE_MIN, n / 100));
      setV(String(Math.round(scale * 100)));
      setPrefs({ textScale: scale });
    } else {
      const size = Math.min(FONT_SIZE_MAX, Math.max(FONT_SIZE_MIN, Math.round(n)));
      setV(String(size));
      setPrefs({ termFontSize: size });
    }
  };
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
      <TextInput
        value={v}
        onChangeText={setV}
        onBlur={apply}
        onSubmitEditing={apply}
        keyboardType="number-pad"
        returnKeyType="done"
        selectTextOnFocus
        maxLength={3}
        accessibilityLabel={kind === "app" ? "App text size in percent" : "Terminal text size in points"}
        style={{ width: 64, height: 30, paddingHorizontal: 8, borderRadius: 7, borderWidth: StyleSheet.hairlineWidth, borderColor: t.colors.border, backgroundColor: t.colors.hover, color: t.colors.foreground, fontFamily: font.medium, fontSize: 14, textAlign: "right" }}
      />
      <Text style={{ color: t.colors.muted, fontFamily: font.medium, fontSize: 14, width: 18 }}>{kind === "app" ? "%" : "px"}</Text>
    </View>
  );
}
