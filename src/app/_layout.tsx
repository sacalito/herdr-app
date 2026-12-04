// Root: fonts, theme, providers, the lock in front, and the stack every screen is pushed on.
// On a wide window (iPad, a wide Stage Manager window) Home is a sidebar on the left of that stack.
// On a Mac it is the desktop layout whatever the window's size (src/ui/desktop): a denser sidebar with
// Settings at its bottom left, the space's tabs across the top, Settings as a pop-up.
import { Geist_400Regular } from "@expo-google-fonts/geist/400Regular";
import { Geist_500Medium } from "@expo-google-fonts/geist/500Medium";
import { Geist_600SemiBold } from "@expo-google-fonts/geist/600SemiBold";
import { Geist_700Bold } from "@expo-google-fonts/geist/700Bold";
import { JetBrainsMono_400Regular } from "@expo-google-fonts/jetbrains-mono/400Regular";
import { JetBrainsMono_500Medium } from "@expo-google-fonts/jetbrains-mono/500Medium";
import { JetBrainsMono_700Bold } from "@expo-google-fonts/jetbrains-mono/700Bold";
import { useFonts } from "expo-font";
import { DarkTheme, DefaultTheme, Stack, ThemeProvider, router, useGlobalSearchParams, usePathname } from "expo-router";
import * as SplashScreen from "expo-splash-screen";
import { StatusBar } from "expo-status-bar";
import * as SystemUI from "expo-system-ui";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { Platform, StyleSheet, View, useWindowDimensions } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { KeyboardProvider } from "react-native-keyboard-controller";
import { SafeAreaInsetsContext, SafeAreaProvider, useSafeAreaInsets } from "react-native-safe-area-context";
import { useAgentAlerts } from "../ui/alerts";
import { installCrashLog } from "../ui/crash-log";
import { sendLastCrash } from "../ui/crash-report";
import { SidebarResizer } from "../ui/desktop/Resizer";
import { SettingsDialog } from "../ui/desktop/SettingsDialog";
import { DesktopSidebar } from "../ui/desktop/Sidebar";
import { DesktopTabs } from "../ui/desktop/Tabs";
import { HomeBody } from "../ui/home";
import { LockGate } from "../ui/lock";
import { OverlayHost } from "../ui/overlay";
import { isDesktop } from "../ui/platform";
import { loadPrefs, setPrefs, usePrefs } from "../ui/prefs";
import { SIDEBAR_MIN, sidebarMax, sidebarWidth, useWide } from "../ui/nav";
import { loadProfiles } from "../ui/profiles";
import { PushBridge } from "../ui/push";
import { SessionProvider, useHosts, useSessionControl } from "../ui/session-context";
import { watchShares } from "../ui/share";
import { useLooking } from "../ui/looking";
import { TerminalPool } from "../ui/terminal-slot";
import { UpdateBanner } from "../ui/update-banner";
import { WidgetSync } from "../ui/widget-sync";
import { useTheme } from "../ui/theme";
import { checkForUpdateDaily } from "../ui/update";

installCrashLog();
sendLastCrash();
SplashScreen.preventAutoHideAsync().catch(() => {});

export default function RootLayout() {
  const [fonts] = useFonts({ Geist_400Regular, Geist_500Medium, Geist_600SemiBold, Geist_700Bold, JetBrainsMono_400Regular, JetBrainsMono_500Medium, JetBrainsMono_700Bold });
  const [stored, setStored] = useState(false);
  const t = useTheme();

  useEffect(() => {
    Promise.all([loadPrefs(), loadProfiles()]).finally(() => setStored(true));
  }, []);

  const ready = fonts && stored;
  useEffect(() => {
    if (ready) SplashScreen.hideAsync().catch(() => {});
  }, [ready]);

  useEffect(() => {
    if (Platform.OS !== "web") SystemUI.setBackgroundColorAsync(t.colors.chrome).catch(() => {});
  }, [t]);

  if (!ready) return null;

  const base = t.light ? DefaultTheme : DarkTheme;
  const nav = { ...base, colors: { ...base.colors, background: t.colors.chrome, card: t.colors.chrome, text: t.colors.foreground, border: t.colors.border, primary: t.colors.accent } };

  return (
    <GestureHandlerRootView style={{ flex: 1, backgroundColor: t.colors.chrome }}>
      <SafeAreaProvider>
        <KeyboardProvider>
          <ThemeProvider value={nav}>
            <SessionProvider>
              <LockGate>
                <Alerts />
                <Bridges />
                <Columns>
                  <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: t.colors.chrome }, animation: isDesktop ? "none" : Platform.OS === "android" ? "ios_from_right" : "default" }}>
                    <Stack.Screen name="index" />
                    <Stack.Screen name="welcome" options={{ animation: isDesktop ? "none" : "fade" }} />
                    <Stack.Screen name="profile" options={{ presentation: "modal" }} />
                    <Stack.Screen name="machine-add" options={{ presentation: "modal" }} />
                    <Stack.Screen name="agent-new" options={{ presentation: "modal" }} />
                    <Stack.Screen name="share" options={{ presentation: "modal" }} />
                  </Stack>
                </Columns>
                {/* the live terminals, drawn over the pane screen's slot; under the lock */}
                <TerminalPool />
                <WidgetSync />
                {/* over the terminals too */}
                {isDesktop && <SettingsDialog />}
              </LockGate>
              <OverlayHost />
              <UpdateBanner />
            </SessionProvider>
          </ThemeProvider>
        </KeyboardProvider>
      </SafeAreaProvider>
      <StatusBar style={t.light ? "dark" : "light"} />
    </GestureHandlerRootView>
  );
}

/**
 * One column on a phone. Two on a wide window: Home on the left as a sidebar, the stack (the pane, space or
 * settings picked there) on the right. The stack is the same one either way, so resizing the window (Stage
 * Manager, Split View) keeps what is open; the terminal pool measures its slot in window coordinates.
 * Desktop (Mac): the desktop sidebar instead of Home, and the tab strip over the stack.
 */
function Columns({ children }: { children: ReactNode }) {
  const t = useTheme();
  const wide = useWide();
  const { width } = useWindowDimensions();
  const { session } = useSessionControl();
  const path = usePathname();
  const side = wide && !!session && path !== "/welcome";
  const insets = useSafeAreaInsets();
  // the tab strip takes the top inset: the screens under it must not add it again
  const under = useMemo(() => ({ ...insets, top: 0 }), [insets]);
  // desktop: the sidebar is as wide as it was dragged (kept), within what this window allows
  const saved = usePrefs().sidebarWidth;
  const [dragDx, setDragDx] = useState<number | null>(null);
  if (isDesktop && side) {
    const fit = (w: number) => Math.round(Math.min(sidebarMax(width), Math.max(SIDEBAR_MIN, w)));
    const base = fit(saved ?? sidebarWidth(width));
    const shown = dragDx === null ? base : fit(base + dragDx);
    return (
      <View style={{ flex: 1, flexDirection: "row", backgroundColor: t.colors.chrome }}>
        <View style={{ width: shown, zIndex: 1, borderRightWidth: StyleSheet.hairlineWidth, borderRightColor: t.colors.border }}>
          <DesktopSidebar />
          <SidebarResizer
            active={dragDx !== null}
            onDrag={setDragDx}
            onDrop={() => {
              setPrefs({ sidebarWidth: shown });
              setDragDx(null);
            }}
            onReset={() => setPrefs({ sidebarWidth: null })}
          />
        </View>
        <View style={{ flex: 1 }}>
          <DesktopTabs />
          <SafeAreaInsetsContext.Provider value={under}>
            <View style={{ flex: 1 }}>{children}</View>
          </SafeAreaInsetsContext.Provider>
        </View>
      </View>
    );
  }
  return (
    <View style={{ flex: 1, flexDirection: "row", backgroundColor: t.colors.chrome }}>
      {side && (
        <View style={{ width: sidebarWidth(width), borderRightWidth: StyleSheet.hairlineWidth, borderRightColor: t.colors.border }}>
          <HomeBody sidebar />
        </View>
      )}
      <View style={{ flex: 1 }}>{children}</View>
    </View>
  );
}

/** What listens at the root and draws nothing: push, shares from other apps, the Android update check, the route's host. */
function Bridges() {
  const { focus, entries } = useSessionControl();
  const { profile } = useGlobalSearchParams<{ profile?: string }>();
  const path = usePathname();
  const pathRef = useRef(path);
  useEffect(() => {
    pathRef.current = path;
  }, [path]);

  // a pane, space or folder route names its host: that one is the active one while it is shown
  useEffect(() => {
    if (profile && (path === "/pane" || path === "/space" || path === "/files")) focus(profile);
  }, [profile, path, focus, entries]);

  useEffect(() => {
    checkForUpdateDaily();
    return watchShares(() => pathRef.current !== "/share" && router.push("/share"));
  }, []);

  return <PushBridge />;
}

/** Sounds + haptics when an agent of any connected host turns Needs you / Done (not for the pane on screen). */
function Alerts() {
  const hosts = useHosts();
  const looking = useLooking();
  // one list for all hosts: an address is only unique on its own host
  const world = useMemo(
    () => ({ machines: [], spaces: [], panes: [], connected: hosts.some((h) => h.world.connected), agents: hosts.flatMap((h) => h.world.agents.map((a) => ({ ...a, address: `${h.profile.id}\n${a.address}` }))) }),
    [hosts],
  );
  const active = hosts.find((h) => h.active)?.profile.id;
  useAgentAlerts(world, looking && active ? `${active}\n${looking}` : null);
  return null;
}
