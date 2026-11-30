// The key bar's macro editor: a sheet with the user's own keys (a label and what it types). Opened from the
// terminal's "more" menu; Settings can open it too: `openMacroEditor()`. <MacroEditor /> is drawn once, by
// <TerminalPool />. The macros themselves live in src/terminal/macros.ts.
import { Plus, X } from "lucide-react-native";
import { useState, useSyncExternalStore } from "react";
import { Modal, ScrollView, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { getMacros, newMacroId, setMacros, type Macro } from "../terminal/macros";
import { Button, Field, Hint, IconButton } from "./kit";
import { font, themed, useTheme } from "./theme";

let open = false;
const listeners = new Set<() => void>();
function setOpen(on: boolean) {
  open = on;
  for (const fn of listeners) fn();
}
export const openMacroEditor = () => setOpen(true);

const useStyles = themed((t) => ({
  wrap: { flex: 1, backgroundColor: t.colors.chrome },
  head: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 16, paddingBottom: 10 },
  title: { color: t.colors.foreground, fontFamily: font.semibold, fontSize: 17 },
  row: { flexDirection: "row", alignItems: "flex-start", gap: 8 },
  empty: { color: t.colors.muted, fontFamily: font.regular, fontSize: 14.5, textAlign: "center", paddingVertical: 28 },
}));

export function MacroEditor() {
  const shown = useSyncExternalStore(
    (fn) => (listeners.add(fn), () => void listeners.delete(fn)),
    () => open,
    () => false,
  );
  // mounted only while open: every opening starts from the saved list
  return shown ? <Editor /> : null;
}

function Editor() {
  const s = useStyles();
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const [list, setList] = useState<Macro[]>(() => getMacros().map((m) => ({ ...m, text: m.text ?? (m.keys ?? []).join(" ") })));
  const change = (id: string, patch: Partial<Macro>) => setList((l) => l.map((m) => (m.id === id ? { ...m, ...patch } : m)));
  const done = () => {
    // rows left empty are dropped; a macro made of key names (set from code) keeps them unless its text was edited
    const before = new Map(getMacros().map((m) => [m.id, m]));
    setMacros(
      list.map((m) => {
        const old = before.get(m.id);
        return old?.keys && !old.text && m.text === old.keys.join(" ") ? { ...old, label: m.label } : { id: m.id, label: m.label.trim(), text: m.text };
      }),
    );
    setOpen(false);
  };

  return (
    <Modal visible animationType="slide" presentationStyle="pageSheet" onRequestClose={done}>
      <View style={[s.wrap, { paddingTop: 16, paddingBottom: insets.bottom }]}>
        <View style={s.head}>
          <Text style={s.title}>Key bar macros</Text>
          <Button label="Done" small onPress={done} />
        </View>
        <ScrollView keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 24 }}>
          <Hint style={{ marginBottom: 16 }}>
            {'Your own keys on the terminal\'s key bar. In "Types": \\n is Enter, \\t is Tab, \\e is Esc, ^C is Ctrl+C (^ and any letter). Without \\n the text is only typed.'}
          </Hint>
          {list.length === 0 && <Text style={s.empty}>No macros yet.</Text>}
          {list.map((m) => (
            <View key={m.id} style={s.row}>
              <Field label="Key" value={m.label} onChangeText={(label) => change(m.id, { label })} maxLength={12} placeholder="gs" style={{ width: 92 }} />
              <View style={{ flex: 1 }}>
                <Field label="Types" mono value={m.text ?? ""} onChangeText={(text) => change(m.id, { text })} placeholder={"git status\\n"} />
              </View>
              <IconButton icon={X} label="Remove macro" color={t.colors.muted} style={{ marginTop: 26 }} onPress={() => setList((l) => l.filter((x) => x.id !== m.id))} />
            </View>
          ))}
          <Button label="Add a macro" kind="ghost" icon={Plus} onPress={() => setList((l) => [...l, { id: newMacroId(), label: "", text: "" }])} />
        </ScrollView>
      </View>
    </Modal>
  );
}
