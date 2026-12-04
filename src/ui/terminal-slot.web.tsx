// The terminal on the WEB PREVIEW only (react-native-webview has no web build): the pane's screen as text
// (session.read), refreshed every few seconds, read only. Phones use terminal-slot.tsx.
import { useEffect, useState } from "react";
import { ScrollView, Text, View } from "react-native";
import type { HerdrSession } from "../core/contract";
import { Spinner } from "./bits";
import { font, themed, useTheme } from "./theme";

const useStyles = themed((t) => ({
  wrap: { flex: 1, backgroundColor: t.colors.background },
  text: { color: t.colors.terminal_foreground, fontFamily: font.monoMedium, fontSize: 12, lineHeight: 17.5 },
  note: { color: t.colors.dim, fontFamily: font.regular, fontSize: 12, textAlign: "center", paddingVertical: 10, borderTopWidth: 1, borderTopColor: t.colors.border },
}));

export function TerminalSlot({ address, session }: { address: string; session: HerdrSession; active: boolean }) {
  const s = useStyles();
  const t = useTheme();
  const [screen, setScreen] = useState<string | null>(null);
  useEffect(() => {
    let stop = false;
    const read = () =>
      session
        .read(address, 200)
        .then((text) => !stop && setScreen(text))
        .catch(() => !stop && setScreen((old) => old ?? ""));
    read();
    const id = setInterval(read, 3000);
    return () => {
      stop = true;
      clearInterval(id);
    };
  }, [session, address]);

  return (
    <View style={s.wrap}>
      {screen === null ? (
        <View style={{ flex: 1, alignItems: "center", justifyContent: "center" }}>
          <Spinner size={20} color={t.colors.dim} />
        </View>
      ) : (
        <ScrollView contentContainerStyle={{ padding: 12 }}>
          <ScrollView horizontal showsHorizontalScrollIndicator={false}>
            <Text style={s.text} selectable>{screen}</Text>
          </ScrollView>
        </ScrollView>
      )}
      <Text style={s.note}>Web preview: a read-only copy of the screen. The live terminal runs on the phone.</Text>
    </View>
  );
}

/** Phones keep their terminals in a pool at the root (terminal-slot.tsx); the web preview has none. */
export function TerminalPool() {
  return null;
}

// The same names as terminal-slot.tsx exports for Settings and the pane menu; the stores work, nothing reads them here.
export { getMacros, setMacros, useMacros, type Macro } from "../terminal/macros";
export { setViewOnly as setTerminalViewOnly, useViewOnly as useTerminalViewOnly } from "../terminal/view-only";
export const openMacroEditor = () => {};
export const getPoolMax = () => 0;
export const setPoolMax = (_n: number | null) => {};
export const preloadTerminals = (_addresses: string[]) => {};
