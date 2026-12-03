// The app's building blocks: pressables, buttons, headers, fields, list rows. All follow the theme.
import { router } from "expo-router";
import { ChevronLeft, ChevronRight, type LucideIcon } from "lucide-react-native";
import { type ReactNode, useEffect } from "react";
import { ActivityIndicator, Platform, Pressable, StyleSheet, Switch, Text, TextInput, View, type PressableProps, type StyleProp, type TextInputProps, type TextStyle, type ViewStyle } from "react-native";
import Animated, { useAnimatedStyle, useSharedValue, withSpring, withTiming } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { isDesktop } from "./platform";
import * as haptics from "./haptics";
import { GUTTER, MAX_WIDTH, alpha, font, radius, themed, useTheme } from "./theme";

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

/** A pressable that dips slightly while held, with a light haptic. */
export function Tap({ style, onPress, onLongPress, scale = 0.97, haptic = true, children, disabled, ...rest }: Omit<PressableProps, "style" | "children"> & { style?: StyleProp<ViewStyle>; scale?: number; haptic?: boolean; children?: ReactNode }) {
  const pressed = useSharedValue(0);
  const anim = useAnimatedStyle(() => ({ transform: [{ scale: 1 - (1 - scale) * pressed.value }], opacity: 1 - 0.18 * pressed.value }));
  return (
    <AnimatedPressable
      {...rest}
      disabled={disabled}
      onPressIn={() => (pressed.value = withTiming(1, { duration: 80 }))}
      onPressOut={() => (pressed.value = withSpring(0, { damping: 18, stiffness: 320 }))}
      onPress={(e) => {
        if (haptic) haptics.tap();
        onPress?.(e);
      }}
      onLongPress={
        onLongPress
          ? (e) => {
              haptics.bump();
              onLongPress(e);
            }
          : undefined
      }
      style={[style, anim, disabled && { opacity: 0.45 }, isDesktop && !disabled && (onPress || onLongPress) && { cursor: "pointer" }]}
    >
      {children}
    </AnimatedPressable>
  );
}

const useKit = themed((t) => ({
  screen: { flex: 1, backgroundColor: t.colors.chrome },
  center: { width: "100%", maxWidth: MAX_WIDTH, alignSelf: "center" },
  header: { backgroundColor: t.colors.chrome, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: t.colors.border },
  headerRow: { height: 52, flexDirection: "row", alignItems: "center", paddingHorizontal: 6, gap: 2 },
  headerTitle: { color: t.colors.foreground, fontFamily: font.semibold, fontSize: 16.5 },
  headerSub: { color: t.colors.dim, fontFamily: font.regular, fontSize: 12.5, marginTop: 1 },
  iconBtn: { width: 42, height: 42, borderRadius: 21, alignItems: "center", justifyContent: "center" },
  btn: { height: 52, borderRadius: radius.lg, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 9, paddingHorizontal: 20 },
  btnSmall: { height: 38, borderRadius: radius.md, paddingHorizontal: 14, gap: 7 },
  btnText: { fontFamily: font.semibold, fontSize: 16 },
  btnTextSmall: { fontSize: 14 },
  sectionTitle: { color: t.colors.dim, fontFamily: font.medium, fontSize: 12.5, letterSpacing: 0.3, textTransform: "uppercase", paddingHorizontal: GUTTER + 4, paddingTop: 22, paddingBottom: 8 },
  card: { backgroundColor: t.colors.background, borderRadius: radius.lg, borderWidth: StyleSheet.hairlineWidth, borderColor: t.colors.border, overflow: "hidden", marginHorizontal: GUTTER },
  row: { minHeight: 52, flexDirection: "row", alignItems: "center", gap: 12, paddingHorizontal: 14, paddingVertical: 10 },
  rowTitle: { color: t.colors.foreground, fontFamily: font.medium, fontSize: 15.5 },
  rowSub: { color: t.colors.dim, fontFamily: font.regular, fontSize: 13, marginTop: 2 },
  rowValue: { color: t.colors.muted, fontFamily: font.regular, fontSize: 14.5 },
  sep: { height: StyleSheet.hairlineWidth, backgroundColor: t.colors.border, marginLeft: 14 },
  fieldLabel: { color: t.colors.muted, fontFamily: font.medium, fontSize: 13, marginBottom: 7 },
  input: { minHeight: 48, borderRadius: radius.md, borderWidth: 1, borderColor: t.colors.border, backgroundColor: t.colors.background, color: t.colors.foreground, fontFamily: font.regular, fontSize: 16, paddingHorizontal: 14, paddingVertical: 12 },
  hint: { color: t.colors.dim, fontFamily: font.regular, fontSize: 12.5, lineHeight: 18, marginTop: 7 },
  seg: { flexDirection: "row", backgroundColor: t.colors.hover, borderRadius: 11, padding: 3, borderWidth: StyleSheet.hairlineWidth, borderColor: t.colors.border },
  segThumb: { position: "absolute", top: 3, bottom: 3, left: 3, borderRadius: 8.5, backgroundColor: t.colors.raised, borderWidth: StyleSheet.hairlineWidth, borderColor: t.colors.border, shadowColor: "#000", shadowOpacity: t.light ? 0.08 : 0.3, shadowRadius: 4, shadowOffset: { width: 0, height: 1 } },
  segItem: { flex: 1, height: 32, flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6 },
  segText: { fontFamily: font.medium, fontSize: 14 },
}));

export function Screen({ children, style, tone = "chrome" }: { children: ReactNode; style?: StyleProp<ViewStyle>; tone?: "chrome" | "background" | "canvas" }) {
  const s = useKit();
  const t = useTheme();
  return <View style={[s.screen, { backgroundColor: t.colors[tone] }, style]}>{children}</View>;
}

/** Keeps content at a readable width on tablets. */
export function Center({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  const s = useKit();
  return <View style={[s.center, style]}>{children}</View>;
}

export function IconButton({ icon: Icon, onPress, color, size = 22, disabled, label, style }: { icon: LucideIcon; onPress?: () => void; color?: string; size?: number; disabled?: boolean; label: string; style?: StyleProp<ViewStyle> }) {
  const s = useKit();
  const t = useTheme();
  return (
    <Tap onPress={onPress} disabled={disabled} style={[s.iconBtn, style]} scale={0.88} hitSlop={4} accessibilityRole="button" accessibilityLabel={label}>
      <Icon size={size} color={color ?? t.colors.muted} strokeWidth={2} />
    </Tap>
  );
}

/** The bar on top of a pushed screen: back, title (+ subtitle or a custom middle), actions. */
export function Header({ title, subtitle, left, middle, right, back = true, tone = "chrome", border = true }: { title?: string; subtitle?: string; left?: ReactNode; middle?: ReactNode; right?: ReactNode; back?: boolean; tone?: "chrome" | "background" | "canvas"; border?: boolean }) {
  const s = useKit();
  const t = useTheme();
  const insets = useSafeAreaInsets();
  return (
    <View style={[s.header, { paddingTop: insets.top, backgroundColor: t.colors[tone] }, !border && { borderBottomWidth: 0 }]}>
      <Center>
        <View style={s.headerRow}>
          {left ?? (back ? <IconButton icon={ChevronLeft} size={26} label="Back" color={t.colors.foreground} onPress={() => (router.canGoBack() ? router.back() : router.replace("/"))} /> : <View style={{ width: 10 }} />)}
          <View style={{ flex: 1, minWidth: 0, paddingHorizontal: 4 }}>
            {middle ?? (
              <>
                <Text style={s.headerTitle} numberOfLines={1}>{title}</Text>
                {!!subtitle && <Text style={s.headerSub} numberOfLines={1}>{subtitle}</Text>}
              </>
            )}
          </View>
          {right}
        </View>
      </Center>
    </View>
  );
}

type ButtonKind = "solid" | "accent" | "ghost" | "danger" | "plain";
export function Button({ label, onPress, kind = "solid", icon: Icon, small, busy, disabled, style }: { label: string; onPress?: () => void; kind?: ButtonKind; icon?: LucideIcon; small?: boolean; busy?: boolean; disabled?: boolean; style?: StyleProp<ViewStyle> }) {
  const s = useKit();
  const t = useTheme();
  const c = t.colors;
  const look: Record<ButtonKind, { bg: string; fg: string; border?: string }> = {
    solid: { bg: c.solid, fg: c.solid_foreground },
    accent: { bg: c.accent, fg: c.accent_foreground },
    ghost: { bg: c.hover, fg: c.foreground, border: c.border },
    danger: { bg: alpha(c.blocked, 0.14), fg: c.blocked },
    plain: { bg: "transparent", fg: c.muted },
  };
  const l = look[kind];
  return (
    <Tap onPress={onPress} disabled={disabled || busy} accessibilityRole="button" accessibilityLabel={label} style={[s.btn, small && s.btnSmall, { backgroundColor: l.bg }, l.border ? { borderWidth: StyleSheet.hairlineWidth, borderColor: l.border } : null, style]}>
      {busy ? <ActivityIndicator color={l.fg} /> : Icon ? <Icon size={small ? 16 : 19} color={l.fg} strokeWidth={2.2} /> : null}
      <Text style={[s.btnText, small && s.btnTextSmall, { color: l.fg }]} numberOfLines={1}>{label}</Text>
    </Tap>
  );
}

export function SectionTitle({ children, right, style }: { children: ReactNode; right?: ReactNode; style?: StyleProp<TextStyle> }) {
  const s = useKit();
  if (!right) return <Text style={[s.sectionTitle, style]}>{children}</Text>;
  return (
    <View style={{ flexDirection: "row", alignItems: "flex-end", justifyContent: "space-between", paddingRight: GUTTER }}>
      <Text style={[s.sectionTitle, style]}>{children}</Text>
      <View style={{ paddingBottom: 2 }}>{right}</View>
    </View>
  );
}

export function Card({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  const s = useKit();
  return <View style={[s.card, style]}>{children}</View>;
}

export function Separator({ inset = 14 }: { inset?: number }) {
  const s = useKit();
  return <View style={[s.sep, { marginLeft: inset }]} />;
}

/** One settings-style row: icon, title (+ subtitle), then a value, a switch or a chevron. */
export function Row({ icon: Icon, iconColor, left, title, subtitle, value, chevron, toggle, onToggle, onPress, onLongPress, danger, right, titleStyle }: { icon?: LucideIcon; iconColor?: string; left?: ReactNode; title: string; subtitle?: string; value?: string; chevron?: boolean; toggle?: boolean; onToggle?: (v: boolean) => void; onPress?: () => void; onLongPress?: () => void; danger?: boolean; right?: ReactNode; titleStyle?: StyleProp<TextStyle> }) {
  const s = useKit();
  const t = useTheme();
  const body = (
    <View style={s.row}>
      {left ?? (Icon ? <Icon size={19} color={danger ? t.colors.blocked : iconColor ?? t.colors.muted} strokeWidth={2} /> : null)}
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={[s.rowTitle, danger && { color: t.colors.blocked }, titleStyle]} numberOfLines={1}>{title}</Text>
        {!!subtitle && <Text style={s.rowSub} numberOfLines={2}>{subtitle}</Text>}
      </View>
      {!!value && <Text style={s.rowValue} numberOfLines={1}>{value}</Text>}
      {right}
      {toggle !== undefined && (
        <Switch
          value={toggle}
          onValueChange={(v) => {
            haptics.select();
            onToggle?.(v);
          }}
          trackColor={{ true: t.colors.accent, false: t.colors.raised }}
          thumbColor={Platform.OS === "android" ? t.colors.solid : undefined}
          ios_backgroundColor={t.colors.raised}
          {...(Platform.OS === "web" ? ({ activeThumbColor: "#fff" } as object) : null)}
        />
      )}
      {chevron && <ChevronRight size={18} color={t.colors.dim} />}
    </View>
  );
  if (!onPress && !onLongPress) return body;
  return <Tap onPress={onPress} onLongPress={onLongPress} scale={0.985}>{body}</Tap>;
}

export function Field({ label, hint, mono, style, ...input }: TextInputProps & { label?: string; hint?: string; mono?: boolean }) {
  const s = useKit();
  const t = useTheme();
  return (
    <View style={{ marginBottom: 16 }}>
      {!!label && <Text style={s.fieldLabel}>{label}</Text>}
      <TextInput
        placeholderTextColor={t.colors.dim}
        selectionColor={t.colors.accent}
        keyboardAppearance={t.light ? "light" : "dark"}
        autoCapitalize="none"
        autoCorrect={false}
        {...input}
        style={[s.input, mono && { fontFamily: font.mono, fontSize: 13.5, lineHeight: 19 }, input.multiline && { minHeight: 110, textAlignVertical: "top" }, style]}
      />
      {!!hint && <Text style={s.hint}>{hint}</Text>}
    </View>
  );
}

export function Hint({ children, style }: { children: ReactNode; style?: StyleProp<TextStyle> }) {
  const s = useKit();
  return <Text style={[s.hint, style]}>{children}</Text>;
}

/** iOS-style segmented control with a sliding thumb. */
export function Segmented<T extends string>({ options, value, onChange, style }: { options: { value: T; label: string; icon?: LucideIcon; badge?: ReactNode }[]; value: T; onChange: (v: T) => void; style?: StyleProp<ViewStyle> }) {
  const s = useKit();
  const t = useTheme();
  const index = Math.max(0, options.findIndex((o) => o.value === value));
  const width = useSharedValue(0);
  const pos = useSharedValue(index);
  useEffect(() => {
    pos.value = withSpring(index, { damping: 22, stiffness: 260, mass: 0.7 });
  }, [index, pos]);
  const thumb = useAnimatedStyle(() => {
    const w = (width.value - 6) / options.length;
    return { width: w, transform: [{ translateX: w * pos.value }], opacity: width.value ? 1 : 0 };
  });
  return (
    <View style={[s.seg, style]} onLayout={(e) => (width.value = e.nativeEvent.layout.width)}>
      <Animated.View style={[s.segThumb, thumb]} />
      {options.map((o) => {
        const on = o.value === value;
        const Icon = o.icon;
        return (
          <Pressable
            key={o.value}
            style={s.segItem}
            accessibilityRole="tab"
            accessibilityState={{ selected: on }}
            onPress={() => {
              if (on) return;
              haptics.select();
              onChange(o.value);
            }}
          >
            {Icon && <Icon size={15} color={on ? t.colors.foreground : t.colors.muted} strokeWidth={2.1} />}
            <Text style={[s.segText, { color: on ? t.colors.foreground : t.colors.muted }]}>{o.label}</Text>
            {o.badge}
          </Pressable>
        );
      })}
    </View>
  );
}
