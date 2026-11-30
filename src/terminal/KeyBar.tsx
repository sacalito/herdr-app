// Keys a phone keyboard lacks, in a bar that sits on top of the keyboard: Esc, Tab, Shift+Tab, Ctrl (sticky:
// tap it, then a letter), arrows (hold to repeat), Paste, Enter, and a key that hides / shows the keyboard.
// Like herdr-web's web/components/KeyBar.tsx. The keys never take focus, so the keyboard stays open.
import * as Haptics from "expo-haptics";
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, ClipboardPaste, CornerDownLeft, Keyboard as KeyboardIcon, KeyboardOff } from "lucide-react-native";
import { useEffect, useRef, type ReactNode } from "react";
import { Platform, Pressable, ScrollView, StyleSheet, Text, View, type StyleProp, type ViewStyle } from "react-native";
import { ATOM_ONE_DARK, type KeyName } from "./protocol";

export type KeyBarColors = {
  chrome: string;
  raised: string;
  border: string;
  foreground: string;
  accent: string;
  accent_foreground: string;
};

export type KeyBarProps = {
  /** a key was pressed. Arrows are sent by name: the terminal page turns them into ESC [ A or ESC O A, following the program's cursor mode */
  onKey: (key: KeyName) => void;
  /** Ctrl is armed: the next typed character becomes its control code */
  ctrl: boolean;
  onCtrl: (on: boolean) => void;
  onPaste: () => void;
  /** the phone keyboard is up: the last key hides it, else it shows it */
  keyboardShown: boolean;
  onToggleKeyboard: () => void;
  /** default atom-one-dark */
  colors?: KeyBarColors;
  /** the label font, e.g. "JetBrainsMono_500Medium" once the app has loaded it */
  fontFamily?: string;
  /** a tick on every key (default true) */
  haptics?: boolean;
  style?: StyleProp<ViewStyle>;
};

const MONO = Platform.select({ ios: "Menlo", default: "monospace" });
const REPEAT_AFTER = 380;
const REPEAT_EVERY = 70;

export function tick() {
  if (Platform.OS === "web") return;
  Haptics.selectionAsync().catch(() => {});
}

export function KeyBar({ onKey, ctrl, onCtrl, onPaste, keyboardShown, onToggleKeyboard, colors = ATOM_ONE_DARK, fontFamily = MONO, haptics = true, style }: KeyBarProps) {
  const c = colors;
  const repeat = useRef<{ wait?: ReturnType<typeof setTimeout>; every?: ReturnType<typeof setInterval> }>({});
  const stop = () => {
    clearTimeout(repeat.current.wait);
    clearInterval(repeat.current.every);
  };
  useEffect(() => stop, []);

  const key = (id: string, label: ReactNode, act: () => void, opts: { on?: boolean; repeats?: boolean; wide?: boolean; a11y: string }) => (
    <Pressable
      key={id}
      accessibilityRole="button"
      accessibilityLabel={opts.a11y}
      accessibilityState={opts.on === undefined ? undefined : { selected: opts.on }}
      // the key acts when the finger lands, as a keyboard key does
      onPressIn={() => {
        if (haptics) tick();
        act();
        if (!opts.repeats) return;
        stop();
        repeat.current.wait = setTimeout(() => {
          repeat.current.every = setInterval(act, REPEAT_EVERY);
        }, REPEAT_AFTER);
      }}
      onPressOut={stop}
      style={({ pressed }) => [
        styles.key,
        { backgroundColor: c.raised, borderColor: c.border },
        opts.wide && styles.wide,
        opts.on && { backgroundColor: c.accent, borderColor: c.accent },
        pressed && !opts.on && styles.pressed,
      ]}
    >
      {typeof label === "string" ? <Text style={[styles.label, { color: opts.on ? c.accent_foreground : c.foreground, fontFamily }]}>{label}</Text> : label}
    </Pressable>
  );
  const icon = { size: 17, color: c.foreground, strokeWidth: 2 };

  return (
    <View style={[styles.bar, { backgroundColor: c.chrome, borderTopColor: c.border }, style]}>
      {/* "always": a tap on a key must not close the keyboard */}
      <ScrollView horizontal keyboardShouldPersistTaps="always" showsHorizontalScrollIndicator={false} bounces={false} contentContainerStyle={styles.keys}>
        {key("esc", "esc", () => onKey("esc"), { a11y: "Escape" })}
        {key("tab", "tab", () => onKey("tab"), { a11y: "Tab" })}
        {key("shift+tab", "⇧tab", () => onKey("shift+tab"), { a11y: "Shift Tab" })}
        {key("ctrl", "ctrl", () => onCtrl(!ctrl), { on: ctrl, a11y: "Control" })}
        {key("left", <ArrowLeft {...icon} />, () => onKey("left"), { repeats: true, a11y: "Left" })}
        {key("up", <ArrowUp {...icon} />, () => onKey("up"), { repeats: true, a11y: "Up" })}
        {key("down", <ArrowDown {...icon} />, () => onKey("down"), { repeats: true, a11y: "Down" })}
        {key("right", <ArrowRight {...icon} />, () => onKey("right"), { repeats: true, a11y: "Right" })}
        {key("paste", <ClipboardPaste {...icon} />, onPaste, { a11y: "Paste" })}
        {key("enter", <CornerDownLeft {...icon} />, () => onKey("enter"), { wide: true, a11y: "Enter" })}
        {key("keyboard", keyboardShown ? <KeyboardOff {...icon} /> : <KeyboardIcon {...icon} />, onToggleKeyboard, { a11y: keyboardShown ? "Hide keyboard" : "Show keyboard" })}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  bar: { borderTopWidth: StyleSheet.hairlineWidth },
  keys: { flexGrow: 1, gap: 5, paddingHorizontal: 6, paddingVertical: 6 },
  key: { flexGrow: 1, minWidth: 40, height: 38, paddingHorizontal: 9, borderRadius: 8, borderWidth: StyleSheet.hairlineWidth, alignItems: "center", justifyContent: "center" },
  wide: { minWidth: 52 },
  pressed: { opacity: 0.6 },
  label: { fontSize: 13, fontWeight: "500", letterSpacing: -0.2 },
});
