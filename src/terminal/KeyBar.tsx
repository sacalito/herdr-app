// Keys a phone keyboard lacks, in a bar that sits on top of the keyboard. Scrolls sideways: Esc, Tab,
// Shift+Tab, Ctrl (sticky: tap it, then a letter), arrows (hold to repeat), ^C, Enter, Paste, the user's
// macros, ^D, ^R, | ~ /, PgUp, PgDn, Home, End. Fixed at the right: "more" and the key that hides / shows the
// keyboard. Like herdr-web's web/components/KeyBar.tsx. The keys never take focus, so the keyboard stays open.
import * as Haptics from "expo-haptics";
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, ClipboardPaste, CornerDownLeft, Ellipsis, Keyboard as KeyboardIcon, KeyboardOff } from "lucide-react-native";
import { useEffect, useRef, type ReactNode } from "react";
import { Platform, Pressable, ScrollView, StyleSheet, Text, View, type StyleProp, type ViewStyle } from "react-native";
import type { Macro } from "./macros";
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
  /** a character key (| ~ /): typed through the terminal, so an armed Ctrl applies to it */
  onType: (text: string) => void;
  /** bytes sent as they are: ^C, ^D, ^R */
  onRaw: (text: string) => void;
  /** the user's own keys, after the fixed ones */
  macros?: readonly Macro[];
  onMacro?: (macro: Macro) => void;
  /** shows a "more" key, fixed at the right: search, copy last output, edit macros (the app's sheet) */
  onMore?: () => void;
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

type KeyOptions = { on?: boolean; repeats?: boolean; wide?: boolean; fixed?: boolean; macro?: boolean; a11y: string };

/** One key. It acts when the finger lands, as a keyboard key does; `repeats` = again and again while held. */
function BarKey({ label, act, opts, colors: c, fontFamily, haptics }: { label: ReactNode; act: () => void; opts: KeyOptions; colors: KeyBarColors; fontFamily?: string; haptics: boolean }) {
  const repeat = useRef<{ wait?: ReturnType<typeof setTimeout>; every?: ReturnType<typeof setInterval> }>({});
  const stop = () => {
    clearTimeout(repeat.current.wait);
    clearInterval(repeat.current.every);
  };
  useEffect(
    () => () => {
      clearTimeout(repeat.current.wait);
      clearInterval(repeat.current.every);
    },
    [],
  );
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={opts.a11y}
      accessibilityState={opts.on === undefined ? undefined : { selected: opts.on }}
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
        opts.fixed && styles.fixed,
        opts.macro && { borderColor: c.accent },
        opts.on && { backgroundColor: c.accent, borderColor: c.accent },
        pressed && !opts.on && styles.pressed,
      ]}
    >
      {typeof label === "string" ? <Text style={[styles.label, { color: opts.on ? c.accent_foreground : c.foreground, fontFamily }]}>{label}</Text> : label}
    </Pressable>
  );
}

export function KeyBar({ onKey, onType, onRaw, macros, onMacro, onMore, ctrl, onCtrl, onPaste, keyboardShown, onToggleKeyboard, colors = ATOM_ONE_DARK, fontFamily = MONO, haptics = true, style }: KeyBarProps) {
  const c = colors;
  const key = (id: string, label: ReactNode, act: () => void, opts: KeyOptions) => <BarKey key={id} label={label} act={act} opts={opts} colors={c} fontFamily={fontFamily} haptics={haptics} />;
  const icon = { size: 17, color: c.foreground, strokeWidth: 2 };

  return (
    <View style={[styles.bar, { backgroundColor: c.chrome, borderTopColor: c.border }, style]}>
      {/* "always": a tap on a key must not close the keyboard */}
      <ScrollView horizontal keyboardShouldPersistTaps="always" showsHorizontalScrollIndicator={false} bounces={false} style={styles.scroll} contentContainerStyle={styles.keys}>
        {key("esc", "esc", () => onKey("esc"), { a11y: "Escape" })}
        {key("tab", "tab", () => onKey("tab"), { a11y: "Tab" })}
        {key("shift+tab", "⇧tab", () => onKey("shift+tab"), { a11y: "Shift Tab" })}
        {key("ctrl", "ctrl", () => onCtrl(!ctrl), { on: ctrl, a11y: "Control" })}
        {key("left", <ArrowLeft {...icon} />, () => onKey("left"), { repeats: true, a11y: "Left" })}
        {key("up", <ArrowUp {...icon} />, () => onKey("up"), { repeats: true, a11y: "Up" })}
        {key("down", <ArrowDown {...icon} />, () => onKey("down"), { repeats: true, a11y: "Down" })}
        {key("right", <ArrowRight {...icon} />, () => onKey("right"), { repeats: true, a11y: "Right" })}
        {key("ctrl+c", "^C", () => onRaw("\x03"), { a11y: "Control C" })}
        {key("enter", <CornerDownLeft {...icon} />, () => onKey("enter"), { wide: true, a11y: "Enter" })}
        {key("paste", <ClipboardPaste {...icon} />, onPaste, { a11y: "Paste" })}
        {(macros ?? []).map((m) => key(`macro-${m.id}`, m.label.slice(0, 12), () => onMacro?.(m), { macro: true, a11y: `Macro ${m.label}` }))}
        {key("ctrl+d", "^D", () => onRaw("\x04"), { a11y: "Control D" })}
        {key("ctrl+r", "^R", () => onRaw("\x12"), { a11y: "Control R" })}
        {key("pipe", "|", () => onType("|"), { a11y: "Pipe" })}
        {key("tilde", "~", () => onType("~"), { a11y: "Tilde" })}
        {key("slash", "/", () => onType("/"), { a11y: "Slash" })}
        {key("pgup", "pgup", () => onKey("pgup"), { repeats: true, a11y: "Page up" })}
        {key("pgdn", "pgdn", () => onKey("pgdn"), { repeats: true, a11y: "Page down" })}
        {key("home", "home", () => onKey("home"), { a11y: "Home" })}
        {key("end", "end", () => onKey("end"), { a11y: "End" })}
      </ScrollView>
      {/* always in reach, whatever the bar is scrolled to */}
      <View style={[styles.pinned, { borderLeftColor: c.border }]}>
        {onMore ? key("more", <Ellipsis {...icon} />, onMore, { fixed: true, a11y: "More: search, copy output, macros" }) : null}
        {key("keyboard", keyboardShown ? <KeyboardOff {...icon} /> : <KeyboardIcon {...icon} />, onToggleKeyboard, { fixed: true, a11y: keyboardShown ? "Hide keyboard" : "Show keyboard" })}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  bar: { borderTopWidth: StyleSheet.hairlineWidth, flexDirection: "row" },
  scroll: { flex: 1 },
  keys: { flexGrow: 1, gap: 5, paddingHorizontal: 6, paddingVertical: 6 },
  pinned: { flexDirection: "row", gap: 5, paddingHorizontal: 6, paddingVertical: 6, borderLeftWidth: StyleSheet.hairlineWidth },
  fixed: { flexGrow: 0, minWidth: 40, paddingHorizontal: 0, width: 40 },
  key: { flexGrow: 1, minWidth: 40, height: 38, paddingHorizontal: 9, borderRadius: 8, borderWidth: StyleSheet.hairlineWidth, alignItems: "center", justifyContent: "center" },
  wide: { minWidth: 52 },
  pressed: { opacity: 0.6 },
  label: { fontSize: 13, fontWeight: "500", letterSpacing: -0.2 },
});
