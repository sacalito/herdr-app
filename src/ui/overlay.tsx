// Things that float above every screen: action sheets, confirm and rename dialogs, toasts.
// Called from anywhere: `sheet({...})`, `await confirm({...})`, `await prompt({...})`, `toast("...")`.
// <OverlayHost /> at the root draws them.
import { type LucideIcon } from "lucide-react-native";
import { useEffect, useState, useSyncExternalStore } from "react";
import { Keyboard, Modal, Platform, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import Animated, { FadeIn, FadeInDown, FadeOut, FadeOutDown, SlideInDown, SlideOutDown } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useEscape } from "./escape";
import * as haptics from "./haptics";
import { Button, Tap } from "./kit";
import { isDesktop } from "./platform";
import { alpha, font, radius, themed, useTheme } from "./theme";

export type SheetAction = { label: string; icon?: LucideIcon; danger?: boolean; disabled?: boolean; hint?: string; onPress: () => void };
type SheetSpec = { kind: "sheet"; title?: string; message?: string; actions: SheetAction[] };
type ConfirmSpec = { kind: "confirm"; title: string; message?: string; confirm: string; danger?: boolean; resolve: (ok: boolean) => void };
type PromptSpec = { kind: "prompt"; title: string; message?: string; value?: string; placeholder?: string; confirm: string; mono?: boolean; resolve: (v: string | null) => void };
type Spec = SheetSpec | ConfirmSpec | PromptSpec;
type Toast = { id: number; text: string; kind: "error" | "info" | "ok" };

let current: Spec | null = null;
let toasts: Toast[] = [];
let n = 0;
const listeners = new Set<() => void>();
const emit = () => {
  for (const fn of listeners) fn();
};
const subscribe = (fn: () => void) => (listeners.add(fn), () => void listeners.delete(fn));

export function sheet(spec: Omit<SheetSpec, "kind">) {
  haptics.tap();
  current = { kind: "sheet", ...spec };
  emit();
}

export function confirm(spec: Omit<ConfirmSpec, "kind" | "resolve">): Promise<boolean> {
  return new Promise((resolve) => {
    current = { kind: "confirm", ...spec, resolve };
    emit();
  });
}

export function prompt(spec: Omit<PromptSpec, "kind" | "resolve">): Promise<string | null> {
  return new Promise((resolve) => {
    current = { kind: "prompt", ...spec, resolve };
    emit();
  });
}

export function toast(text: string, kind: Toast["kind"] = "error") {
  const id = ++n;
  toasts = [...toasts.slice(-2), { id, text, kind }];
  if (kind === "error") haptics.fail();
  emit();
  setTimeout(() => {
    toasts = toasts.filter((t) => t.id !== id);
    emit();
  }, kind === "error" ? 5000 : 2200);
}

/** Runs a session call; a failure becomes a toast ("Rename: <why>") instead of an unhandled rejection. */
export async function attempt<T>(what: string, run: () => Promise<T>): Promise<T | undefined> {
  try {
    return await run();
  } catch (e) {
    toast(`${what}: ${e instanceof Error ? e.message : String(e)}`);
    return undefined;
  }
}

function close() {
  current = null;
  emit();
}

// A sheet action runs only when the sheet's Modal is really gone. iOS will not present anything (the photo
// library, the file picker, the camera, another Modal) over a view controller that is still being dismissed:
// it refuses without an error, so the action looked dead. iOS tells when the Modal is gone (onDismiss); a
// timer covers the other platforms and a missed event.
let afterDismiss: (() => void) | null = null;
let afterTimer: ReturnType<typeof setTimeout> | null = null;
function runAfterDismiss() {
  if (afterTimer) clearTimeout(afterTimer);
  afterTimer = null;
  const fn = afterDismiss;
  afterDismiss = null;
  fn?.();
}
function closeThen(fn: () => void) {
  afterDismiss = fn;
  close();
  if (afterTimer) clearTimeout(afterTimer);
  afterTimer = setTimeout(runAfterDismiss, Platform.OS === "ios" ? 700 : 80);
}

const useStyles = themed((t) => ({
  scrim: { position: "absolute", top: 0, left: 0, right: 0, bottom: 0, backgroundColor: "rgba(0,0,0,0.5)" },
  sheetWrap: { flex: 1, justifyContent: "flex-end" },
  sheet: { backgroundColor: t.colors.popover, borderTopLeftRadius: 22, borderTopRightRadius: 22, borderWidth: StyleSheet.hairlineWidth, borderColor: t.colors.border, paddingTop: 8, paddingHorizontal: 10, width: "100%", maxWidth: 560, alignSelf: "center" },
  grab: { width: 38, height: 5, borderRadius: 3, backgroundColor: t.colors.border, alignSelf: "center", marginBottom: 8 },
  title: { color: t.colors.foreground, fontFamily: font.semibold, fontSize: 16, paddingHorizontal: 10, paddingTop: 6 },
  message: { color: t.colors.muted, fontFamily: font.regular, fontSize: 13.5, lineHeight: 19, paddingHorizontal: 10, paddingTop: 4 },
  action: { minHeight: 52, flexDirection: "row", alignItems: "center", gap: 14, paddingHorizontal: 12, borderRadius: radius.md },
  actionText: { color: t.colors.foreground, fontFamily: font.medium, fontSize: 16, flex: 1 },
  menu: { width: "100%", maxWidth: 320, backgroundColor: t.colors.popover, borderRadius: 12, borderWidth: StyleSheet.hairlineWidth, borderColor: t.colors.border, padding: 6, shadowColor: "#000", shadowOpacity: 0.35, shadowRadius: 20, shadowOffset: { width: 0, height: 8 } },
  menuAction: { minHeight: 34, gap: 10, paddingHorizontal: 10, borderRadius: 7 },
  actionHint: { color: t.colors.dim, fontFamily: font.regular, fontSize: 13 },
  dialogWrap: { flex: 1, alignItems: "center", justifyContent: "center", padding: 24 },
  dialog: { width: "100%", maxWidth: 380, backgroundColor: t.colors.popover, borderRadius: 20, borderWidth: StyleSheet.hairlineWidth, borderColor: t.colors.border, padding: 18 },
  dialogTitle: { color: t.colors.foreground, fontFamily: font.semibold, fontSize: 17.5 },
  dialogMsg: { color: t.colors.muted, fontFamily: font.regular, fontSize: 14.5, lineHeight: 21, marginTop: 6 },
  input: { height: 48, marginTop: 14, borderRadius: radius.md, borderWidth: 1, borderColor: t.colors.accent, backgroundColor: t.colors.background, color: t.colors.foreground, fontFamily: font.regular, fontSize: 16, paddingHorizontal: 14 },
  buttons: { flexDirection: "row", gap: 10, marginTop: 18 },
  toastWrap: { position: "absolute", left: 0, right: 0, alignItems: "center", gap: 8, paddingHorizontal: 16 },
  toast: { maxWidth: 520, flexDirection: "row", alignItems: "center", gap: 10, paddingHorizontal: 14, paddingVertical: 11, borderRadius: 14, backgroundColor: t.colors.raised, borderWidth: StyleSheet.hairlineWidth, borderColor: t.colors.border, shadowColor: "#000", shadowOpacity: 0.35, shadowRadius: 16, shadowOffset: { width: 0, height: 6 }, elevation: 8 },
  toastText: { fontFamily: font.medium, fontSize: 14, flexShrink: 1 },
  toastDot: { width: 7, height: 7, borderRadius: 4 },
}));

const dismissCurrent = () => dismiss(current);

export function OverlayHost() {
  const spec = useSyncExternalStore(subscribe, () => current, () => null);
  useEscape(!!spec, dismissCurrent);
  const list = useSyncExternalStore(subscribe, () => toasts, () => toasts);
  const s = useStyles();
  const t = useTheme();
  const insets = useSafeAreaInsets();

  return (
    <>
      <Modal visible={!!spec} transparent animationType="none" statusBarTranslucent navigationBarTranslucent onRequestClose={() => dismiss(spec)} onDismiss={runAfterDismiss}>
        {spec && (
          <View style={{ flex: 1 }}>
            <Animated.View entering={FadeIn.duration(160)} exiting={FadeOut.duration(140)} style={s.scrim}>
              <Pressable style={{ flex: 1 }} onPress={() => dismiss(spec)} accessibilityLabel="Close" />
            </Animated.View>
            {spec.kind === "sheet" ? (
              <View style={isDesktop ? s.dialogWrap : s.sheetWrap} pointerEvents="box-none">
                {/* desktop layout (Mac): a menu in the middle of the window, not a sheet from the bottom edge */}
                <Animated.View entering={isDesktop ? FadeInDown.duration(160) : SlideInDown.springify().damping(22).stiffness(240).mass(0.8)} exiting={isDesktop ? FadeOut.duration(120) : SlideOutDown.duration(160)} style={isDesktop ? s.menu : [s.sheet, { paddingBottom: Math.max(insets.bottom, 12) + 4 }]}>
                  {!isDesktop && <View style={s.grab} />}
                  {!!spec.title && <Text style={s.title} numberOfLines={2}>{spec.title}</Text>}
                  {!!spec.message && <Text style={s.message}>{spec.message}</Text>}
                  <View style={{ height: spec.title || spec.message ? 10 : 0 }} />
                  {spec.actions.map((a) => {
                    const Icon = a.icon;
                    const color = a.danger ? t.colors.blocked : t.colors.foreground;
                    return (
                      <Tap
                        key={a.label}
                        style={[s.action, isDesktop && s.menuAction]}
                        disabled={a.disabled}
                        scale={0.98}
                        onPress={() => closeThen(a.onPress)}
                      >
                        {Icon && <Icon size={isDesktop ? 16 : 20} color={a.danger ? t.colors.blocked : t.colors.muted} strokeWidth={2} />}
                        <Text style={[s.actionText, isDesktop && { fontSize: 13.5 }, { color }]} numberOfLines={1}>{a.label}</Text>
                        {!!a.hint && <Text style={s.actionHint}>{a.hint}</Text>}
                      </Tap>
                    );
                  })}
                </Animated.View>
              </View>
            ) : (
              <View style={[s.dialogWrap, spec.kind === "prompt" && { justifyContent: "flex-start", paddingTop: insets.top + 90 }]} pointerEvents="box-none">
                <Animated.View entering={FadeInDown.duration(200)} exiting={FadeOutDown.duration(120)} style={s.dialog}>
                  {spec.kind === "confirm" ? <ConfirmBody spec={spec} /> : <PromptBody spec={spec} />}
                </Animated.View>
              </View>
            )}
          </View>
        )}
      </Modal>
      <View style={[s.toastWrap, { top: insets.top + 8 }]} pointerEvents="none">
        {list.map((x) => (
          <Animated.View key={x.id} entering={FadeInDown.duration(180)} exiting={FadeOut.duration(160)} style={s.toast}>
            <View style={[s.toastDot, { backgroundColor: x.kind === "error" ? t.colors.blocked : x.kind === "ok" ? t.colors.ansi2 : t.colors.accent }]} />
            <Text style={[s.toastText, { color: x.kind === "error" ? t.colors.blocked : t.colors.foreground }]}>{x.text}</Text>
          </Animated.View>
        ))}
      </View>
    </>
  );
}

function dismiss(spec: Spec | null) {
  if (!spec) return;
  if (spec.kind === "confirm") spec.resolve(false);
  if (spec.kind === "prompt") spec.resolve(null);
  Keyboard.dismiss();
  close();
}

function ConfirmBody({ spec }: { spec: ConfirmSpec }) {
  const s = useStyles();
  const done = (ok: boolean) => {
    spec.resolve(ok);
    close();
  };
  return (
    <>
      <Text style={s.dialogTitle}>{spec.title}</Text>
      {!!spec.message && <Text style={s.dialogMsg}>{spec.message}</Text>}
      <View style={s.buttons}>
        <Button label="Cancel" kind="ghost" small style={{ flex: 1, height: 46 }} onPress={() => done(false)} />
        <Button label={spec.confirm} kind={spec.danger ? "danger" : "solid"} small style={{ flex: 1, height: 46 }} onPress={() => done(true)} />
      </View>
    </>
  );
}

function PromptBody({ spec }: { spec: PromptSpec }) {
  const s = useStyles();
  const t = useTheme();
  const [value, setValue] = useState(spec.value ?? "");
  const [focus, setFocus] = useState(false);
  // Android shows the keyboard only when focus comes after the modal is up
  useEffect(() => {
    const id = setTimeout(() => setFocus(true), Platform.OS === "android" ? 120 : 0);
    return () => clearTimeout(id);
  }, []);
  const done = (v: string | null) => {
    spec.resolve(v);
    Keyboard.dismiss();
    close();
  };
  const ok = value.trim().length > 0;
  return (
    <>
      <Text style={s.dialogTitle}>{spec.title}</Text>
      {!!spec.message && <Text style={s.dialogMsg}>{spec.message}</Text>}
      {focus && (
        <TextInput
          style={[s.input, spec.mono && { fontFamily: font.mono, fontSize: 14 }]}
          value={value}
          onChangeText={setValue}
          autoFocus
          selectTextOnFocus
          autoCapitalize="none"
          autoCorrect={false}
          placeholder={spec.placeholder}
          placeholderTextColor={t.colors.dim}
          selectionColor={alpha(t.colors.accent, 0.5)}
          keyboardAppearance={t.light ? "light" : "dark"}
          returnKeyType="done"
          onSubmitEditing={() => ok && done(value.trim())}
        />
      )}
      <View style={s.buttons}>
        <Button label="Cancel" kind="ghost" small style={{ flex: 1, height: 46 }} onPress={() => done(null)} />
        <Button label={spec.confirm} kind="solid" small disabled={!ok} style={{ flex: 1, height: 46 }} onPress={() => done(value.trim())} />
      </View>
    </>
  );
}
