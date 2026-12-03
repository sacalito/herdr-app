// "Select text" from a message's long-press menu: the whole message in a sheet where any part of it can be
// selected and copied. A read-only text box, because a selectable <Text> on iOS only offers "Copy" of all of it.
import * as Clipboard from "expo-clipboard";
import { X } from "lucide-react-native";
import { useSyncExternalStore } from "react";
import { Modal, Platform, ScrollView, Text, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import * as haptics from "../haptics";
import { IconButton, Tap } from "../kit";
import { toast } from "../overlay";
import { font, themed, useTheme } from "../theme";

let open: string | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((fn) => fn());
const subscribe = (fn: () => void) => (listeners.add(fn), () => void listeners.delete(fn));

export function openSelectText(text: string) {
  open = text;
  emit();
}
const close = () => {
  open = null;
  emit();
};

const useStyles = themed((t) => ({
  wrap: { flex: 1, backgroundColor: t.colors.background },
  bar: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 12, paddingVertical: 8, borderBottomWidth: 0.5, borderBottomColor: t.colors.border },
  title: { color: t.colors.foreground, fontFamily: font.semibold, fontSize: 16 },
  copyAll: { paddingHorizontal: 12, height: 34, justifyContent: "center" },
  copyAllText: { color: t.colors.accent, fontFamily: font.semibold, fontSize: 15 },
  hint: { color: t.colors.dim, fontFamily: font.regular, fontSize: 12.5, paddingHorizontal: 18, paddingTop: 10 },
  text: { color: t.colors.foreground, fontFamily: font.regular, fontSize: 16, lineHeight: 23, paddingHorizontal: 18, paddingTop: 8, paddingBottom: 24 },
}));

export function SelectText() {
  const text = useSyncExternalStore(subscribe, () => open, () => null);
  const s = useStyles();
  const t = useTheme();
  const insets = useSafeAreaInsets();
  if (text === null) return null;
  const copyAll = () =>
    Clipboard.setStringAsync(text).then(() => {
      haptics.success();
      toast("Copied", "ok");
    });
  return (
    <Modal visible animationType="slide" presentationStyle={Platform.OS === "ios" ? "pageSheet" : undefined} onRequestClose={close}>
      <View style={[s.wrap, Platform.OS !== "ios" && { paddingTop: insets.top }]}>
        <View style={s.bar}>
          <IconButton icon={X} label="Close" color={t.colors.foreground} onPress={close} />
          <Text style={s.title}>Select text</Text>
          <Tap style={s.copyAll} onPress={copyAll} accessibilityRole="button">
            <Text style={s.copyAllText}>Copy all</Text>
          </Tap>
        </View>
        <Text style={s.hint}>Hold on a word, then drag the handles to pick the part you want.</Text>
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingBottom: insets.bottom }}>
          {/* iOS: not editable but selectable. Android: a non-editable box cannot be selected, so it stays
              "editable" with no keyboard and every change thrown away. */}
          <TextInput
            value={text}
            onChangeText={() => {}}
            editable={Platform.OS !== "ios"}
            showSoftInputOnFocus={false}
            multiline
            scrollEnabled={false}
            style={s.text}
            selectionColor={t.colors.accent}
          />
        </ScrollView>
      </View>
    </Modal>
  );
}
