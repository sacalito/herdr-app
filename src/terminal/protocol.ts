// The bridge between React Native (TerminalView.tsx) and the xterm.js page in the WebView
// (tools/terminal/bridge.ts, bundled into xterm-html.generated.ts). JSON both ways:
//   RN -> page:  webview.injectJavaScript(`__sacherd.recv(<json>)`)
//   page -> RN:  window.ReactNativeWebView.postMessage(<json>)
// Bytes travel as base64.

export type TermTheme = {
  background: string;
  foreground: string;
  cursor: string;
  cursorAccent: string;
  selectionBackground: string;
  /** ANSI 0-15 */
  ansi: string[];
  /** scrollbar thumb */
  border: string;
};

/** atom-one-dark, exact colors from the Herdr app (herdr-web web/themes.json). */
export const ATOM_ONE_DARK = {
  accent: "#61afef",
  accent_foreground: "#21252b",
  background: "#21252b",
  border: "#ffffff18",
  canvas: "#1c1f24",
  chrome: "#16191d",
  cursor: "#abb2bf",
  dim: "#6f7175",
  foreground: "#eeeeef",
  muted: "#9c9ea1",
  popover: "#2e3238",
  raised: "#35393e",
  selection: "#323844",
  terminal_foreground: "#abb2bf",
  blocked: "#e06c75",
  ansi: [
    "#454c59", "#e06c75", "#98c379", "#e5c07b", "#61afef", "#c678dd", "#56b6c2", "#abb2bf",
    "#767676", "#e06c75", "#98c379", "#e5c07b", "#61afef", "#c678dd", "#56b6c2", "#abb2bf",
  ],
} as const;

export const DEFAULT_TERM_THEME: TermTheme = {
  background: ATOM_ONE_DARK.background,
  foreground: ATOM_ONE_DARK.terminal_foreground,
  cursor: ATOM_ONE_DARK.cursor,
  cursorAccent: ATOM_ONE_DARK.background,
  selectionBackground: ATOM_ONE_DARK.selection,
  ansi: [...ATOM_ONE_DARK.ansi],
  border: ATOM_ONE_DARK.border,
};

export const FONT_SIZE_DEFAULT = 12; // herdr-web's phone size
export const FONT_SIZE_MIN = 7;
export const FONT_SIZE_MAX = 24;

/** History lines replayed on attach; "Load more history" steps up one (the last = xterm's scrollback). */
export const HISTORY_STEPS = [500, 2000, 5000, 10000] as const;

/** Keys the key bar sends by name: the page turns them into bytes (arrows follow the cursor mode). */
export type KeyName = "esc" | "tab" | "shift+tab" | "enter" | "up" | "down" | "left" | "right" | "pgup" | "pgdn" | "home" | "end";

/** What the page is first given (window.__sacherdInit, set before it loads). */
export type PageInit = {
  fontSize?: number;
  theme?: TermTheme;
  /** xterm scrollback in lines */
  scrollback?: number;
  /** "webgl" (default) draws on the GPU and falls back to "dom" by itself when it cannot */
  renderer?: "webgl" | "dom";
  /** the screen's copy saved on the phone (HTML, page "copy"): shown until the first replay is in */
  copy?: string;
};

/** A hardware keyboard's Cmd shortcut the page hands to the app. */
export type TermCommand =
  /** Cmd+V */
  | { k: "paste" }
  /** Cmd+T */
  | { k: "new-tab" }
  /** Cmd+F */
  | { k: "search" }
  /** Cmd+1..9: the n-th pooled terminal */
  | { k: "switch"; n: number };

/** React Native -> page */
export type ToPage =
  /** program output */
  | { t: "out"; d: string }
  /** a (re)attach starts: wipe the screen, draw the replay hidden. keep = hold the reader's place ("Load more history"),
   * hold = the same terminal again: its screen stays up (as a copy) until the replay is in */
  | { t: "begin"; keep?: boolean; hold?: boolean }
  /** another terminal in this view: show its copy ("" = none) until its replay is in */
  | { t: "copy"; html: string }
  /** post the screen's copy now (the app is leaving) */
  | { t: "snapshot" }
  /** a dim note at the end of the output, e.g. "[exit 0]" */
  | { t: "note"; text: string }
  | { t: "key"; k: KeyName }
  /** typed as is (through xterm, so an armed Ctrl applies) */
  | { t: "input"; d: string }
  /** sent to the program as is: control codes, a macro (nothing is applied to it) */
  | { t: "raw"; d: string }
  /** find in the scrollback: highlights every match, moves to the next / previous one. "" = nothing */
  | { t: "search"; q: string; dir: "next" | "prev" }
  /** search is over: highlights off */
  | { t: "searchEnd" }
  /** asks for the last command's output; answered with "lastOutput" */
  | { t: "lastOutput" }
  /** forget the scrollback (Cmd+K) */
  | { t: "clear" }
  /** pasted (bracketed when the program asked for it) */
  | { t: "paste"; d: string }
  | { t: "ctrl"; on: boolean }
  | { t: "focus" }
  | { t: "blur" }
  | { t: "fit" }
  /** the shared terminal's size now (hc's RESIZE): xterm keeps that size, so output from another viewer's size fits */
  | { t: "size"; cols: number; rows: number }
  | { t: "font"; size: number }
  | { t: "theme"; theme: TermTheme }
  | { t: "bottom" }
  | { t: "clearSelection" }
  /** "are you alive?": the page answers pong with the same n (a WebView killed in the background does not) */
  | { t: "ping"; n: number };

/** page -> React Native */
export type FromPage =
  /** font loaded, xterm open and fitted: attach with this size */
  | { t: "ready"; cols: number; rows: number }
  | { t: "resize"; cols: number; rows: number }
  /** keys typed, base64 */
  | { t: "keys"; d: string }
  | { t: "focus"; on: boolean }
  /** the history replay is on screen */
  | { t: "shown" }
  /** terminal modes the key bar cares about */
  | { t: "modes"; appCursor: boolean; alt: boolean; mouse: boolean }
  /** where the reader is: top = first line of the scrollback in view, bottom = following the output */
  | { t: "scroll"; top: boolean; bottom: boolean; lines: number }
  /** long-press selection: start (haptic), then the text when the finger lifts */
  | { t: "select"; phase: "start" }
  | { t: "select"; phase: "end"; text: string }
  /** pinch: live sizes, final = fingers lifted */
  | { t: "fontSize"; size: number; final: boolean }
  /** the armed Ctrl was used */
  | { t: "ctrl"; on: boolean }
  | { t: "link"; url: string }
  /** which renderer draws now ("dom" after WebGL was refused or its context was lost) */
  | { t: "renderer"; kind: "webgl" | "dom" }
  /** search: the match shown (1-based, 0 = none) of how many */
  | { t: "searchResult"; index: number; count: number }
  /** what = "command": between the last two prompts; "screen": no prompt found, the screen as it is */
  | { t: "lastOutput"; text: string; what: "command" | "screen" }
  | ({ t: "cmd" } & TermCommand)
  | { t: "bell" }
  | { t: "error"; message: string }
  | { t: "pong"; n: number }
  /** the bottom screen as HTML, to keep on the phone (3 s after output, or asked by "snapshot") */
  | { t: "copy"; html: string };
