// Themes: the Herdr app's own, with exact colors, copied from herdr-web (web/themes.json; win98 left out).
// Token names are herdr-web's (--chrome, --canvas, --raised, ...), so a new theme only needs a themes.json entry.
// "system" follows the phone: graphite dark, paper light, like the Herdr app.
import { useMemo } from "react";
import { StyleSheet, useColorScheme, type ImageStyle, type TextStyle, type ViewStyle } from "react-native";
import all from "./themes.json";
import { isDesktop } from "./platform";
import { usePrefs } from "./prefs";

export type ThemeColors = {
  accent: string; accent_foreground: string;
  background: string; surface: string; canvas: string; chrome: string; raised: string; popover: string;
  hover: string; selected: string; selection: string; input: string; border: string; ring: string;
  foreground: string; muted: string; dim: string; solid: string; solid_foreground: string;
  working: string; blocked: string; done: string; idle: string; unknown: string;
  cursor: string; terminal_foreground: string;
  ansi0: string; ansi1: string; ansi2: string; ansi3: string; ansi4: string; ansi5: string; ansi6: string; ansi7: string;
  ansi8: string; ansi9: string; ansi10: string; ansi11: string; ansi12: string; ansi13: string; ansi14: string; ansi15: string;
};

export type Theme = { name: string; light: boolean; colors: ThemeColors };

/**
 * The theme a component draws with: the colors, plus the sizes of the desktop layout (Mac). There the text is
 * smaller and tighter than on a phone and follows one factor, Settings > Theme > Text size:
 * `t.d(16, 13.5)` = 16 on a phone, 13.5 x the factor on the desktop; `t.z(13)` = 13 x the factor, for what
 * only the desktop draws. Phones, tablets: `d` gives the phone size, the factor is always 1.
 */
export type AppTheme = Theme & { scale: number; d: (phone: number, desktop: number) => number; z: (size: number) => number };

/** The text sizes offered on the desktop layout. */
/** the desktop text size, typed in Settings as a percent (TEXT_SCALE_MIN..MAX) */
export const TEXT_SCALE_MIN = 0.5;
export const TEXT_SCALE_MAX = 2;

const scaled = new Map<string, AppTheme>();
function appTheme(theme: Theme, scale: number): AppTheme {
  const key = `${theme.name}\n${scale}`;
  let t = scaled.get(key);
  if (!t) {
    const z = (size: number) => Math.round(size * scale * 2) / 2;
    t = { ...theme, scale, z, d: isDesktop ? (_phone, desktop) => z(desktop) : (phone) => phone };
    scaled.set(key, t);
  }
  return t;
}

export const THEMES = all as Theme[];
export const DEFAULT_THEME = "atom-one-dark";
export const THEME_CHOICES = ["system", ...THEMES.map((t) => t.name)];

export const themeByName = (name: string) => THEMES.find((t) => t.name === name) ?? THEMES.find((t) => t.name === DEFAULT_THEME)!;

export function resolveTheme(choice: string, systemDark: boolean): Theme {
  return themeByName(choice === "system" ? (systemDark ? "graphite" : "paper") : choice);
}

export function useTheme(): AppTheme {
  const { theme, textScale } = usePrefs();
  const scheme = useColorScheme();
  // one object per theme and text size, so the styles made from it (themed) are made once
  return useMemo(() => appTheme(resolveTheme(theme, scheme !== "light"), isDesktop && textScale >= TEXT_SCALE_MIN && textScale <= TEXT_SCALE_MAX ? textScale : 1), [theme, scheme, textScale]);
}

/** Styles that follow the theme: `const useStyles = themed((t) => ({ ... }))`, then `const s = useStyles()`. */
type Styles = Record<string, ViewStyle | TextStyle | ImageStyle>;
export function themed<T extends Styles>(make: (t: AppTheme) => T): () => T {
  const cache = new WeakMap<AppTheme, T>();
  return () => {
    const t = useTheme();
    let s = cache.get(t);
    if (!s) {
      s = StyleSheet.create(make(t)) as T;
      cache.set(t, s);
    }
    return s;
  };
}

export const font = {
  regular: "Geist_400Regular",
  medium: "Geist_500Medium",
  semibold: "Geist_600SemiBold",
  bold: "Geist_700Bold",
  mono: "JetBrainsMono_400Regular",
  monoMedium: "JetBrainsMono_500Medium",
  monoBold: "JetBrainsMono_700Bold",
} as const;

/** #rrggbb (or #rrggbbaa) with a new alpha 0..1, like CSS color-mix(in srgb, c N%, transparent). */
export function alpha(color: string, a: number): string {
  const hex = color.replace("#", "");
  const rgb = hex.length === 3 ? hex.split("").map((c) => c + c).join("") : hex.slice(0, 6);
  const base = hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1;
  const v = Math.round(Math.max(0, Math.min(1, a * base)) * 255);
  return `#${rgb}${v.toString(16).padStart(2, "0")}`;
}

/** Space colors the Herdr app uses for its avatars (herdr-web bits.tsx MARK). */
const MARK: Record<string, string> = {
  ansi6: "#22a99a", ansi3: "#e3814f", ansi4: "#5b8def", ansi5: "#8b7cf6", ansi2: "#3fae6a", ansi1: "#d9649a",
};
export const spaceFill = (color: string) => (color.startsWith("#") ? color : MARK[color] ?? MARK.ansi6);

export const radius = { sm: 8, md: 12, lg: 16, xl: 22 } as const;
/** side gutter of every screen */
export const GUTTER = 16;
/** content never grows wider than this (iPad, landscape) */
export const MAX_WIDTH = 720;
