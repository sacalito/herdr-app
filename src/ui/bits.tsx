// The small marks herdr-web draws (web/components/bits.tsx): status marks, the spinner, program icons, space avatars.
import { useEffect } from "react";
import { StyleSheet, Text, View, type StyleProp, type ViewStyle } from "react-native";
import Animated, { Easing, cancelAnimation, useAnimatedStyle, useSharedValue, withRepeat, withTiming } from "react-native-reanimated";
import Svg, { Circle, Path, SvgXml } from "react-native-svg";
import type { Program, Status } from "../core/contract";
import { PROGRAM_ICONS } from "./program-icons.gen";
import { alpha, font, spaceFill, useTheme } from "./theme";

/** The Herdr app's spinner: a faint ring with a turning quarter arc. */
export function Spinner({ size = 14, color }: { size?: number; color?: string }) {
  const t = useTheme();
  const turn = useSharedValue(0);
  useEffect(() => {
    turn.value = withRepeat(withTiming(1, { duration: 900, easing: Easing.linear }), -1, false);
    return () => cancelAnimation(turn);
  }, [turn]);
  const style = useAnimatedStyle(() => ({ transform: [{ rotate: `${turn.value * 360}deg` }] }));
  const c = color ?? t.colors.working;
  return (
    <Animated.View style={[{ width: size, height: size }, style]}>
      <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
        <Circle cx={12} cy={12} r={9.4} stroke={c} strokeOpacity={0.24} strokeWidth={3.2} />
        <Path d="M12 2.6a9.4 9.4 0 0 1 9.4 9.4" stroke={c} strokeWidth={3.2} strokeLinecap="round" />
      </Svg>
    </Animated.View>
  );
}

export const STATUS_LABEL: Record<Status, string> = { blocked: "Needs you", working: "Working", done: "Done", idle: "Idle" };

export function statusColor(t: ReturnType<typeof useTheme>, status?: Status) {
  return status === "working" ? t.colors.working : status === "blocked" ? t.colors.blocked : status === "done" ? t.colors.done : t.colors.idle;
}

/** working: spinner, blocked: "Needs you" pill, done: dot, idle: ring. */
export function StatusMark({ status, size = 14 }: { status?: Status; size?: number }) {
  const t = useTheme();
  if (status === "working") return <Spinner size={size} />;
  if (status === "blocked")
    return (
      <View style={[styles.pill, { backgroundColor: alpha(t.colors.blocked, 0.15) }]}>
        <Text style={[styles.pillText, { color: t.colors.blocked }]}>Needs you</Text>
      </View>
    );
  const d = Math.round(size * 0.6);
  const box = { width: size, height: size, alignItems: "center", justifyContent: "center" } as const;
  if (status === "done") return <View style={box}><View style={{ width: d, height: d, borderRadius: d / 2, backgroundColor: t.colors.done }} /></View>;
  if (status === "idle") return <View style={box}><View style={{ width: d, height: d, borderRadius: d / 2, borderWidth: 1.5, borderColor: t.colors.idle }} /></View>;
  return null;
}

/** A small dot for a status (headers, tab chips). */
export function StatusDot({ status, size = 8 }: { status?: Status; size?: number }) {
  const t = useTheme();
  if (!status) return null;
  if (status === "working") return <Spinner size={size + 4} />;
  const c = statusColor(t, status);
  return <View style={status === "idle" ? { width: size, height: size, borderRadius: size / 2, borderWidth: 1.5, borderColor: c } : { width: size, height: size, borderRadius: size / 2, backgroundColor: c }} />;
}

/** A program's icon from the Herdr app's icons; one-color ones take the text color. */
export function ProgramIcon({ program, size = 18, color }: { program?: Program; size?: number; color?: string }) {
  const t = useTheme();
  const raw = program?.icon ? PROGRAM_ICONS[program.icon] : undefined;
  let xml = raw ?? PROGRAM_ICONS["program.svg"];
  if (!xml) return <View style={{ width: size, height: size }} />;
  // one-color icons (no color of their own) are drawn in the text color, whatever the program says
  const tint = !raw || program?.tint || !/#[0-9a-f]{3,8}|rgb\(|url\(/i.test(xml);
  if (tint && !xml.includes("currentColor")) xml = xml.replace("<svg ", '<svg fill="currentColor" ');
  return <SvgXml xml={xml} width={size} height={size} color={tint ? color ?? (program?.agent ? t.colors.foreground : t.colors.muted) : t.colors.foreground} />;
}

/** The program icon on a soft rounded tile (list rows, headers). */
export function ProgramTile({ program, size = 38, style }: { program?: Program; size?: number; style?: StyleProp<ViewStyle> }) {
  const t = useTheme();
  return (
    <View style={[{ width: size, height: size, borderRadius: size * 0.29, backgroundColor: t.colors.hover, borderWidth: StyleSheet.hairlineWidth, borderColor: t.colors.border, alignItems: "center", justifyContent: "center" }, style]}>
      <ProgramIcon program={program} size={Math.round(size * 0.53)} />
    </View>
  );
}

/** A space's colored square with its first letter, as in the Herdr app's sidebar. */
export function SpaceAvatar({ name, color, size = 28 }: { name: string; color: string; size?: number }) {
  return (
    <View style={{ width: size, height: size, borderRadius: size * 0.28, backgroundColor: spaceFill(color), alignItems: "center", justifyContent: "center" }}>
      <Text style={{ color: "#fff", fontFamily: font.bold, fontSize: size * 0.5, lineHeight: size * 0.62 }}>{(name[0] ?? "?").toUpperCase()}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  pill: { height: 22, paddingHorizontal: 8, borderRadius: 7, alignItems: "center", justifyContent: "center" },
  pillText: { fontFamily: font.semibold, fontSize: 11.5 },
});
