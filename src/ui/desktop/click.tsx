// A pressable for the desktop layout: no dip, no haptic; it lights up under the pointer instead.
// The hover comes from gesture-handler's Hover gesture (React Native's own Pressable has no hover on iOS).
import { type LucideIcon } from "lucide-react-native";
import { type ReactNode, useMemo, useState } from "react";
import { Pressable, type PressableProps, type StyleProp, type ViewStyle } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import { useTheme } from "../theme";

/** the hand cursor over what can be clicked (React Native's only iOS cursor; a Mac may or may not show it) */
const POINTER = { cursor: "pointer" } as const;

export function useHover() {
  const [hovered, setHovered] = useState(false);
  const gesture = useMemo(
    () =>
      Gesture.Hover()
        .runOnJS(true)
        .onBegin(() => setHovered(true))
        .onFinalize(() => setHovered(false)),
    [],
  );
  return [hovered, gesture] as const;
}

type ClickProps = Omit<PressableProps, "style" | "children"> & {
  style?: StyleProp<ViewStyle>;
  /** added while the pointer is over it (default: the theme's hover color; null = nothing) */
  hoverStyle?: StyleProp<ViewStyle>;
  children?: ReactNode | ((hovered: boolean) => ReactNode);
};

export function Click({ style, hoverStyle, children, disabled, ...rest }: ClickProps) {
  const t = useTheme();
  const [hovered, gesture] = useHover();
  return (
    <GestureDetector gesture={gesture}>
      <Pressable {...rest} disabled={disabled} style={({ pressed }) => [style, !disabled && POINTER, hovered && !disabled && (hoverStyle === undefined ? { backgroundColor: t.colors.hover } : hoverStyle), pressed && { opacity: 0.7 }, disabled && { opacity: 0.4 }]}>
        {typeof children === "function" ? children(hovered) : children}
      </Pressable>
    </GestureDetector>
  );
}

/** A small square icon button (26 px), as in the tab strip and the sidebar. */
export function IconClick({ icon: Icon, label, onPress, size = 15, box = 26, color, disabled }: { icon: LucideIcon; label: string; onPress?: () => void; size?: number; box?: number; color?: string; disabled?: boolean }) {
  const t = useTheme();
  return (
    <Click onPress={onPress} disabled={disabled} hitSlop={3} accessibilityRole="button" accessibilityLabel={label} style={{ width: box, height: box, borderRadius: 6, alignItems: "center", justifyContent: "center" }}>
      {(hovered) => <Icon size={size} color={color ?? (hovered ? t.colors.foreground : t.colors.muted)} strokeWidth={2} />}
    </Click>
  );
}
