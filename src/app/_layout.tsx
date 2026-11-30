// Root: fonts, theme, providers, the lock in front, and the stack every screen is pushed on.
import { Geist_400Regular } from "@expo-google-fonts/geist/400Regular";
import { Geist_500Medium } from "@expo-google-fonts/geist/500Medium";
import { Geist_600SemiBold } from "@expo-google-fonts/geist/600SemiBold";
import { Geist_700Bold } from "@expo-google-fonts/geist/700Bold";
import { JetBrainsMono_400Regular } from "@expo-google-fonts/jetbrains-mono/400Regular";
import { JetBrainsMono_500Medium } from "@expo-google-fonts/jetbrains-mono/500Medium";
import { JetBrainsMono_700Bold } from "@expo-google-fonts/jetbrains-mono/700Bold";
import { useFonts } from "expo-font";
import { DarkTheme, DefaultTheme, Stack, ThemeProvider } from "expo-router";
import * as SplashScreen from "expo-splash-screen";
import { StatusBar } from "expo-status-bar";
import * as SystemUI from "expo-system-ui";
import { useEffect, useState } from "react";
import { Platform } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { KeyboardProvider } from "react-native-keyboard-controller";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { useAgentAlerts } from "../ui/alerts";
import { installCrashLog } from "../ui/crash-log";
import { LockGate } from "../ui/lock";
import { OverlayHost } from "../ui/overlay";
import { loadPrefs } from "../ui/prefs";
import { loadProfiles } from "../ui/profiles";
import { SessionProvider, useWorld } from "../ui/session-context";
import { useLooking } from "../ui/looking";
import { TerminalPool } from "../ui/terminal-slot";
import { useTheme } from "../ui/theme";

installCrashLog();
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
                <Stack screenOptions={{ headerShown: false, contentStyle: { backgroundColor: t.colors.chrome }, animation: Platform.OS === "android" ? "ios_from_right" : "default" }}>
                  <Stack.Screen name="index" />
                  <Stack.Screen name="welcome" options={{ animation: "fade" }} />
                  <Stack.Screen name="profile" options={{ presentation: "modal" }} />
                  <Stack.Screen name="machine-add" options={{ presentation: "modal" }} />
                </Stack>
                {/* the live terminals, drawn over the pane screen's slot; under the lock */}
                <TerminalPool />
              </LockGate>
              <OverlayHost />
            </SessionProvider>
          </ThemeProvider>
        </KeyboardProvider>
      </SafeAreaProvider>
      <StatusBar style={t.light ? "dark" : "light"} />
    </GestureHandlerRootView>
  );
}

/** Sounds + haptics when an agent turns Needs you / Done (not for the pane on screen). */
function Alerts() {
  useAgentAlerts(useWorld(), useLooking());
  return null;
}
