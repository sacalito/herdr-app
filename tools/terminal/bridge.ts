// The page inside the terminal WebView: xterm.js 6 + touch gestures + the bridge to React Native.
// Bundled by tools/terminal/build.ts into src/terminal/xterm-html.generated.ts. Protocol: src/terminal/protocol.ts.
// Set up like herdr-web's web/components/Terminal.tsx (font, weights, addons, history replay drawn hidden).
import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon } from "@xterm/addon-search";
import { UnicodeGraphemesAddon } from "@xterm/addon-unicode-graphemes";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { WebglAddon } from "@xterm/addon-webgl";
import { Terminal, type IMarker, type ITheme } from "@xterm/xterm";
import {
  DEFAULT_TERM_THEME,
  FONT_SIZE_DEFAULT,
  FONT_SIZE_MAX,
  FONT_SIZE_MIN,
  HISTORY_STEPS,
  type FromPage,
  type KeyName,
  type PageInit,
  type TermTheme,
  type ToPage,
} from "../../src/terminal/protocol";

type Host = {
  ReactNativeWebView?: { postMessage(s: string): void };
  /** set by TerminalView before the page loads */
  __sacherdInit?: PageInit;
  /** a test harness (no React Native) listens here */
  __sacherdPost?: (m: FromPage) => void;
  __sacherd?: { recv(m: ToPage): void; o(d: string): void; term: Terminal };
};
const host = window as unknown as Host;

const FONT = "'JetBrains Mono', ui-monospace, Menlo, monospace";
/** Wipes the old screen and scrollback before a replay, so a re-attach shows it once (herdr-web server/terminal.ts). */
const CLEAR_HISTORY = "\x1b[?1049l\x1b[3J\x1b[H\x1b[2J";
/** Focus in/out reports from xterm.js: they travel as focus messages, never as program input. */
const FOCUS_REPORT = /\x1b\[[IO]/g;
const SCROLLBAR = 4;

function post(m: FromPage) {
  if (host.ReactNativeWebView) host.ReactNativeWebView.postMessage(JSON.stringify(m));
  else host.__sacherdPost?.(m);
}
window.addEventListener("error", (e) => post({ t: "error", message: String(e.message) }));

function xtermTheme(th: TermTheme): ITheme {
  const a = th.ansi;
  return {
    background: th.background,
    foreground: th.foreground,
    cursor: th.cursor,
    cursorAccent: th.cursorAccent,
    selectionBackground: th.selectionBackground,
    selectionInactiveBackground: th.selectionBackground,
    scrollbarSliderBackground: th.border,
    scrollbarSliderHoverBackground: th.border,
    scrollbarSliderActiveBackground: th.border,
    overviewRulerBorder: "transparent",
    black: a[0], red: a[1], green: a[2], yellow: a[3], blue: a[4], magenta: a[5], cyan: a[6], white: a[7],
    brightBlack: a[8], brightRed: a[9], brightGreen: a[10], brightYellow: a[11],
    brightBlue: a[12], brightMagenta: a[13], brightCyan: a[14], brightWhite: a[15],
  };
}

const clampFont = (n: number) => Math.min(FONT_SIZE_MAX, Math.max(FONT_SIZE_MIN, Math.round(n)));

const fromBase64 = (Uint8Array as unknown as { fromBase64?: (s: string) => Uint8Array }).fromBase64;
function b64ToBytes(s: string): Uint8Array {
  // native where the engine has it (Safari 18.2, Chrome 140): about 10x the loop below
  if (fromBase64) return fromBase64(s);
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
/** A string of chars 0-255 (xterm onBinary) or text (UTF-8 encoded first) to base64. */
function toB64(s: string, binary: boolean): string {
  if (binary) return btoa(s);
  const b = new TextEncoder().encode(s);
  let bin = "";
  for (let i = 0; i < b.length; i += 0x2000) bin += String.fromCharCode.apply(null, b.subarray(i, i + 0x2000) as unknown as number[]);
  return btoa(bin);
}

const wrap = document.getElementById("wrap")!;
const el = document.getElementById("term")!;
const init = host.__sacherdInit ?? {};
let theme = init.theme ?? DEFAULT_TERM_THEME;
document.documentElement.style.setProperty("--bg", theme.background);
document.documentElement.style.setProperty("--fg", theme.foreground);

const t = new Terminal({
  fontFamily: FONT,
  fontSize: clampFont(init.fontSize ?? FONT_SIZE_DEFAULT),
  fontWeight: 500,
  fontWeightBold: 700,
  lineHeight: 1,
  // what one WebView may hold: a pooled terminal gets less (TerminalPool)
  scrollback: init.scrollback ?? HISTORY_STEPS[HISTORY_STEPS.length - 1],
  theme: xtermTheme(theme),
  allowProposedApi: true,
  macOptionIsMeta: false,
  // xterm 6 draws its own scrollbar, as wide as the overview ruler: a thin one on a phone
  overviewRuler: { width: SCROLLBAR },
});
const fit = new FitAddon();
t.loadAddon(fit);
t.loadAddon(new WebLinksAddon((_e, url) => post({ t: "link", url })));
t.loadAddon(new UnicodeGraphemesAddon());
t.unicode.activeVersion = "15-graphemes";

// ---------------------------------------------------------------------------------------------
// Keys out

/** Ctrl armed by the key bar: the next typed character becomes its control code. */
let ctrl = false;
function setCtrl(on: boolean, tell: boolean) {
  if (ctrl === on) return;
  ctrl = on;
  if (tell) post({ t: "ctrl", on });
}
function applyCtrl(data: string): string {
  if (!ctrl || data.length !== 1) return data;
  setCtrl(false, true);
  const c = data.toUpperCase().charCodeAt(0);
  // Ctrl+@..Ctrl+_ (letters included), Ctrl+Space = NUL, Ctrl+? = DEL
  if (c >= 64 && c <= 95) return String.fromCharCode(c - 64);
  if (data === " ") return "\x00";
  if (data === "?") return "\x7f";
  return data;
}
function sendKeys(data: string, binary = false) {
  if (data) post({ t: "keys", d: toB64(data, binary) });
}
t.onData((d) => {
  const rest = d.replace(FOCUS_REPORT, "");
  if (rest) sendKeys(applyCtrl(rest));
});
t.onBinary((d) => sendKeys(d, true));
// Shift+Enter (a hardware keyboard): a new line, not Enter. ESC CR, which Claude Code and Codex read as one.
// Cmd shortcuts (iPad with a keyboard): handled here or handed to the app, never sent to the program.
// Esc, Ctrl+letter, arrows and the rest of a hardware keyboard are xterm's own business.
t.attachCustomKeyEventHandler((e) => {
  if (e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey && e.key === "Enter") {
    if (e.type === "keydown") sendKeys("\x1b\r");
    return false;
  }
  // Ctrl+letter (and Ctrl+@ [ \ ] ^ _ Space) from a hardware keyboard: its control code, worked out here from
  // e.key. xterm uses e.keyCode for it, which WebKit on an iPad / a Mac ("Designed for iPad") can leave at 0:
  // Ctrl+C did nothing there (2026-12-03).
  if (e.ctrlKey && !e.metaKey && !e.altKey && e.key.length === 1) {
    const c = e.key === " " ? 64 : e.key.toUpperCase().charCodeAt(0);
    if (c >= 64 && c <= 95) {
      if (e.type === "keydown") sendKeys(String.fromCharCode(c - 64));
      e.preventDefault();
      return false;
    }
  }
  if (e.metaKey && !e.ctrlKey && !e.altKey) {
    const k = e.key.toLowerCase();
    const down = e.type === "keydown";
    const font = k === "=" || k === "+" ? 1 : k === "-" ? -1 : 0;
    if (k === "c") {
      // copy = what a finished long-press does
      const text = t.getSelection();
      if (down && text) post({ t: "select", phase: "end", text });
    } else if (k === "v") down && post({ t: "cmd", k: "paste" });
    else if (k === "k") down && t.clear();
    else if (k === "f") down && post({ t: "cmd", k: "search" });
    else if (k === "t") down && post({ t: "cmd", k: "new-tab" });
    else if (/^[1-9]$/.test(k)) down && post({ t: "cmd", k: "switch", n: Number(k) });
    else if (font) {
      if (down) {
        setFont((t.options.fontSize ?? FONT_SIZE_DEFAULT) + font);
        post({ t: "fontSize", size: t.options.fontSize ?? FONT_SIZE_DEFAULT, final: true });
      }
    } else return true;
    // ours: the browser must not also paste, find or zoom
    e.preventDefault();
    return false;
  }
  return true;
});
t.onBell(() => post({ t: "bell" }));

function namedKey(k: KeyName): string {
  // arrows, Home and End follow the program's cursor mode, as a real keyboard's do
  const cursor = (c: string) => `\x1b${t.modes.applicationCursorKeysMode ? "O" : "["}${c}`;
  switch (k) {
    case "esc": return "\x1b";
    case "tab": return "\t";
    case "shift+tab": return "\x1b[Z";
    case "enter": return "\r";
    case "up": return cursor("A");
    case "down": return cursor("B");
    case "left": return cursor("D");
    case "right": return cursor("C");
    case "home": return cursor("H");
    case "end": return cursor("F");
    case "pgup": return "\x1b[5~";
    case "pgdn": return "\x1b[6~";
  }
}

// ---------------------------------------------------------------------------------------------
// Renderer: WebGL (one canvas, a glyph atlas: several times the DOM renderer on a busy screen), and the DOM
// renderer whenever WebGL is refused or its context is lost (a WebView in the background loses it).

let gl: WebglAddon | null = null;
/** the canvas the addon draws on (its context is asked whether it was lost) */
let glCanvas: HTMLCanvasElement | null = null;
let glTries = 0;
function enableWebgl() {
  if (gl || init.renderer === "dom" || glTries >= 3 || !t.element) return;
  glTries++;
  try {
    const addon = new WebglAddon();
    addon.onContextLoss(() => {
      // xterm goes back to the DOM renderer when the addon is disposed; "fit" (the view is shown) tries again
      addon.dispose();
      gl = null;
      glCanvas = null;
      post({ t: "renderer", kind: "dom" });
      // the DOM renderer starts empty: draw the screen on it
      t.refresh(0, t.rows - 1);
    });
    const before = new Set(t.element.querySelectorAll("canvas"));
    t.loadAddon(addon);
    gl = addon;
    glCanvas = [...t.element.querySelectorAll("canvas")].find((c) => !before.has(c)) ?? null;
    post({ t: "renderer", kind: "webgl" });
  } catch {
    gl = null;
    glTries = 3;
    post({ t: "renderer", kind: "dom" });
  }
}

/**
 * Back on screen: a WebGL context the system took while the app was away (iOS does this when another app, such
 * as the browser a link opened, needs the memory) is not always reported; its canvas just stays blank. Such an
 * addon is dropped for a new one, and the whole screen is drawn again either way.
 */
function repaint() {
  if (gl && glCanvas) {
    let lost = false;
    try {
      // the context it already has: getContext with its own kind hands that one back
      lost = !!(glCanvas.getContext("webgl2") as WebGL2RenderingContext | null)?.isContextLost();
    } catch {}
    if (lost) {
      gl.dispose();
      gl = null;
      glCanvas = null;
      glTries = 0;
      post({ t: "renderer", kind: "dom" });
    }
  }
  enableWebgl();
  t.refresh(0, t.rows - 1);
}

// ---------------------------------------------------------------------------------------------
// Search in the scrollback: every match highlighted, the current one stronger.

const search = new SearchAddon();
t.loadAddon(search);
search.onDidChangeResults((r) => post({ t: "searchResult", index: r.resultIndex + 1, count: r.resultCount }));
/** #rrggbb `a` over `b`, `k` of a */
function mix(a: string, b: string, k: number): string {
  const ch = (c: string, i: number) => parseInt(c.slice(1 + i * 2, 3 + i * 2), 16);
  return `#${[0, 1, 2].map((i) => Math.round(ch(a, i) * k + ch(b, i) * (1 - k)).toString(16).padStart(2, "0")).join("")}`;
}
function find(q: string, dir: "next" | "prev") {
  if (!q) {
    search.clearDecorations();
    return post({ t: "searchResult", index: 0, count: 0 });
  }
  const yellow = theme.ansi[3] ?? "#e5c07b";
  const opts = {
    decorations: {
      matchBackground: mix(yellow, theme.background, 0.4),
      activeMatchBackground: mix(yellow, theme.background, 0.85),
      matchOverviewRuler: yellow,
      activeMatchColorOverviewRuler: yellow,
    },
  };
  if (dir === "next") search.findNext(q, opts);
  else search.findPrevious(q, opts);
}

// ---------------------------------------------------------------------------------------------
// "Copy last command output", best effort. A shell with shell integration says where output starts and ends
// (OSC 133 C / D). Without it: the lines between the prompt the cursor is on and the prompt before it, a
// prompt being a line that starts like the current one (or holds its prompt sign). Nothing found: the screen.

let outFrom: IMarker | undefined; // OSC 133 C of the command that runs or ran last
let outTo: IMarker | undefined; // its OSC 133 D
t.parser.registerOscHandler(133, (data) => {
  if (data[0] === "C") {
    outFrom?.dispose();
    outTo?.dispose();
    outFrom = t.registerMarker(0);
    outTo = undefined;
  } else if (data[0] === "D" && outFrom && !outTo) outTo = t.registerMarker(0);
  return false;
});
/** Buffer lines [from, to) as text: wrapped rows joined, trailing blanks and blank edges dropped. */
function textOf(from: number, to: number): string {
  const b = t.buffer.active;
  const out: string[] = [];
  for (let i = Math.max(0, from); i < Math.min(to, b.length); i++) {
    const line = b.getLine(i);
    if (!line) continue;
    const wraps = b.getLine(i + 1)?.isWrapped && i + 1 < to;
    const text = line.translateToString(!wraps);
    if (line.isWrapped && out.length) out[out.length - 1] += text;
    else out.push(text);
  }
  while (out.length && !out[0]!.trim()) out.shift();
  while (out.length && !out[out.length - 1]!.trim()) out.pop();
  return out.join("\n").slice(-400_000);
}
function lastOutput(): { text: string; what: "command" | "screen" } {
  const b = t.buffer.active;
  const screen = () => ({ text: textOf(b.viewportY, b.viewportY + t.rows), what: "screen" as const });
  if (b.type === "alternate") return screen();
  const cursor = b.baseY + b.cursorY;
  if (outFrom && outFrom.line >= 0) {
    const to = outTo && outTo.line >= 0 ? outTo.line : cursor + 1;
    const text = textOf(outFrom.line, to);
    if (text) return { text, what: "command" };
  }
  // the first row of the (wrapped) line the cursor is on = the prompt now
  let now = cursor;
  while (now > 0 && b.getLine(now)?.isWrapped) now--;
  const typed = (b.getLine(now)?.translateToString(true) ?? "").slice(0, now === cursor ? b.cursorX : undefined).trimEnd();
  const sign = /[$#%❯➜»]$/.exec(typed)?.[0];
  const isPrompt = (line: string) => {
    if (typed.length >= 2 && line.startsWith(typed)) return true;
    const at = sign ? line.indexOf(`${sign} `) : -1;
    return at >= 0 && at < 120;
  };
  if (!typed) return screen();
  let end = now;
  for (let i = now - 1, seen = 0; i >= 0 && now - i < 20_000 && seen < 4; i--) {
    const line = b.getLine(i);
    if (!line || line.isWrapped || !isPrompt(line.translateToString(true))) continue;
    // the command's own line may wrap: its output starts after it
    let first = i + 1;
    while (first < end && b.getLine(first)?.isWrapped) first++;
    const text = textOf(first, end);
    if (text) return { text, what: "command" };
    // a command that printed nothing: the one before it
    end = i;
    seen++;
  }
  return screen();
}

// ---------------------------------------------------------------------------------------------
// State reports: modes and scroll position, sent only when they change

let lastModes = "";
function reportModes() {
  const m = { appCursor: t.modes.applicationCursorKeysMode, alt: t.buffer.active.type === "alternate", mouse: t.modes.mouseTrackingMode !== "none" };
  const key = `${m.appCursor}${m.alt}${m.mouse}`;
  if (key === lastModes) return;
  lastModes = key;
  post({ t: "modes", ...m });
}
let lastScroll = "";
function reportScroll() {
  const b = t.buffer.active;
  const s = { top: b.baseY > 0 && b.viewportY === 0, bottom: b.viewportY >= b.baseY, lines: b.length };
  // the line count only matters at the top ("Load more history")
  const key = `${s.top}${s.bottom}${s.top ? s.lines : ""}`;
  if (key === lastScroll) return;
  lastScroll = key;
  post({ t: "scroll", ...s });
}
t.onScroll(reportScroll);
t.onWriteParsed(() => {
  if (shortView && !loading) {
    t.scrollToBottom();
    contentInView();
  }
  reportModes();
  reportScroll();
});

// ---------------------------------------------------------------------------------------------
// Output in: chunks are collected and written once per frame. The history replay is drawn hidden and shown
// (at the bottom, or where the reader was) once the output pauses for 120 ms, at most 2 s after the attach.

let loading = false;
let keep: number | null = null; // after "Load more history": lines from the bottom to keep in view
let quiet: ReturnType<typeof setTimeout> | undefined;
let cap: ReturnType<typeof setTimeout> | undefined;
function show() {
  clearTimeout(quiet);
  clearTimeout(cap);
  if (!loading) return;
  loading = false;
  if (keep === null) {
    t.scrollToBottom();
    contentInView();
  } else t.scrollToLine(Math.max(0, t.buffer.active.length - keep));
  keep = null;
  wrap.classList.remove("loading");
  hideCopy();
  // drawn while hidden: some renderers skipped rows then (a blank view on iOS, seen 2026-12-02); all of it again
  t.refresh(0, t.rows - 1);
  reportScroll();
  post({ t: "shown" });
}
/**
 * The replay comes at the shared terminal's size, which another viewer may have set (a Mac, herdr-web): taller
 * than this view, a short screen (Claude Code's sign-in) ends up above the bottom rows shown, and the view looks
 * empty. When less than a third of the view has text, the last text line goes to the view's bottom.
 */
let shortView = false;
function contentInView() {
  shortView = false;
  const b = t.buffer.active;
  if (b.type === "alternate") return;
  let last = b.length - 1;
  while (last >= 0 && !b.getLine(last)?.translateToString(true).trim()) last--;
  // only when no text at all is in the view (it is all above it)
  if (last >= 0 && last < b.baseY) {
    t.scrollToLine(Math.max(0, last - t.rows + 1));
    // moved by the page, not the reader: new output brings the view back down (and here again if still short)
    shortView = true;
  }
}
function settle() {
  clearTimeout(quiet);
  quiet = setTimeout(show, 120);
}
function begin(keepPlace: boolean, hold: boolean) {
  // a re-attach of the same terminal (reconnect, back from the background): its screen stays up until the replay is in
  if (hold && !keepPlace && !copyOn) showCopy(screenHtml());
  const b = t.buffer.active;
  keep = keepPlace ? b.length - b.viewportY : null;
  loading = true;
  wrap.classList.add("loading");
  t.clearSelection();
  queue.push(new TextEncoder().encode(CLEAR_HISTORY));
  schedule();
  settle();
  clearTimeout(cap);
  cap = setTimeout(show, 2000);
}

const queue: Uint8Array[] = [];
let scheduled = false;
function flush() {
  if (!scheduled) return;
  scheduled = false;
  if (!queue.length) return;
  let n = 0;
  for (const c of queue) n += c.length;
  const all = new Uint8Array(n);
  let at = 0;
  for (const c of queue) {
    all.set(c, at);
    at += c.length;
  }
  queue.length = 0;
  t.write(all, loading ? settle : undefined);
  copySoon();
}
function schedule() {
  if (scheduled) return;
  scheduled = true;
  requestAnimationFrame(flush);
  // a WebView that is not on screen gets no frames: write anyway
  setTimeout(flush, 50);
}

// ---------------------------------------------------------------------------------------------
// The screen's copy, kept on the phone (src/ui/terminal-copies.ts): the bottom screen as HTML lines. Shown over
// the terminal while an attach replays the history (opening it after the app started, a reconnect), gone once the
// replay is shown. Posted ("copy") 3 s after output, and at once when React Native asks ("snapshot").

const copyEl = document.createElement("div");
copyEl.id = "copy";
wrap.appendChild(copyEl);
let copyOn = false;
let copyTimer: ReturnType<typeof setTimeout> | undefined;
let lastCopy = "";
const COPY_AFTER_MS = 3000;

/** xterm's cell height in px (its renderer knows it; not public API), else what the view holds per row */
function cellHeight(): number {
  const core = (t as unknown as { _core?: { _renderService?: { dimensions?: { css?: { cell?: { height?: number } } } } } })._core;
  const h = core?._renderService?.dimensions?.css?.cell?.height;
  if (h && h > 0) return h;
  if (t.element && el.clientHeight && t.rows) return el.clientHeight / t.rows;
  return Math.ceil((t.options.fontSize ?? FONT_SIZE_DEFAULT) * 1.2);
}
function copyMetrics() {
  copyEl.style.setProperty("--fs", `${t.options.fontSize}px`);
  copyEl.style.setProperty("--ch", `${cellHeight()}px`);
}
function showCopy(html: string) {
  copyEl.innerHTML = html;
  copyMetrics();
  copyOn = true;
  copyEl.classList.add("on");
}
function hideCopy() {
  if (!copyOn) return;
  copyOn = false;
  copyEl.classList.remove("on");
  copyEl.textContent = "";
}

const xterm256 = (n: number): string => {
  if (n < 16) return theme.ansi[n] ?? theme.foreground;
  if (n < 232) {
    const v = [0, 95, 135, 175, 215, 255];
    const i = n - 16;
    return `rgb(${v[Math.floor(i / 36)]},${v[Math.floor(i / 6) % 6]},${v[i % 6]})`;
  }
  const g = 8 + (n - 232) * 10;
  return `rgb(${g},${g},${g})`;
};
const hex = (n: number) => `#${n.toString(16).padStart(6, "0")}`;
const escHtml = (s: string) => s.replace(/[&<>]/g, (c) => (c === "&" ? "&amp;" : c === "<" ? "&lt;" : "&gt;"));

/** The screen at the bottom of the buffer (what a replay shows) as one <div> per row, styled runs as <span>s. */
function screenHtml(): string {
  const b = t.buffer.active;
  const cell = b.getNullCell();
  const rows: string[] = [];
  for (let y = b.baseY; y < b.baseY + t.rows; y++) {
    const line = b.getLine(y);
    if (!line) {
      rows.push("<div></div>");
      continue;
    }
    let html = "";
    let run = "";
    let style = "";
    let tailSpaces = 0;
    const end = () => {
      if (run) html += style ? `<span style="${style}">${escHtml(run)}</span>` : escHtml(run);
      run = "";
    };
    for (let x = 0; x < t.cols; x++) {
      line.getCell(x, cell);
      if (cell.getWidth() === 0) continue;
      const ch = cell.getChars() || " ";
      const bold = !!cell.isBold();
      let fg = cell.isFgDefault() ? "" : cell.isFgRGB() ? hex(cell.getFgColor()) : xterm256(bold && cell.getFgColor() < 8 ? cell.getFgColor() + 8 : cell.getFgColor());
      let bg = cell.isBgDefault() ? "" : cell.isBgRGB() ? hex(cell.getBgColor()) : xterm256(cell.getBgColor());
      if (cell.isInverse()) [fg, bg] = [bg || theme.background, fg || theme.foreground];
      if (cell.isInvisible()) fg = bg || theme.background;
      let st = "";
      if (fg) st += `color:${fg};`;
      if (bg) st += `background:${bg};`;
      if (bold) st += "font-weight:700;";
      if (cell.isDim()) st += "opacity:.6;";
      if (cell.isItalic()) st += "font-style:italic;";
      if (cell.isUnderline() || cell.isStrikethrough()) st += `text-decoration:${cell.isUnderline() ? "underline" : ""}${cell.isStrikethrough() ? " line-through" : ""};`;
      if (st !== style) {
        end();
        style = st;
      }
      run += ch;
      tailSpaces = !st && ch === " " ? tailSpaces + 1 : 0;
    }
    // trailing plain spaces are not kept
    if (tailSpaces && !style) run = run.slice(0, run.length - tailSpaces);
    end();
    rows.push(`<div>${html}</div>`);
  }
  return rows.join("");
}

function postCopy(now: boolean) {
  clearTimeout(copyTimer);
  copyTimer = undefined;
  // mid-replay the screen is half drawn: once it is shown
  if (loading || !t.element) {
    if (!now) copySoon();
    return;
  }
  const html = screenHtml();
  if (html === lastCopy) return;
  lastCopy = html;
  post({ t: "copy", html });
}
function copySoon() {
  if (copyTimer) return;
  copyTimer = setTimeout(() => postCopy(false), COPY_AFTER_MS);
}
if (init.copy) showCopy(init.copy);

// ---------------------------------------------------------------------------------------------
// Size. The page only reports what fits; React Native decides when the shared terminal is resized.

let pinching = false;
let lastSize = "";
/**
 * The shared terminal's real size, from hc (React Native's "size"): another viewer (herdr-web, the Mac app) may be
 * the active one, and the program then draws for its size. xterm is kept at that size, not at what fits, or the
 * program's output lands in the wrong columns. null = not told (an old core): what fits, as before.
 */
let hcSize: { cols: number; rows: number } | null = null;
function sizeTo(cols: number, rows: number) {
  if (cols === t.cols && rows === t.rows) return;
  const atBottom = t.buffer.active.viewportY >= t.buffer.active.baseY;
  t.resize(cols, rows);
  if (atBottom) t.scrollToBottom();
}
function refit(report = true) {
  if (!t.element || !el.clientWidth || !el.clientHeight) return;
  const fits = fit.proposeDimensions();
  if (!fits || !(fits.cols > 0) || !(fits.rows > 0)) return;
  // a pinch shows the new font at what fits; once it ends, React Native resizes and hc answers with the size
  const want = pinching ? fits : (hcSize ?? fits);
  sizeTo(want.cols, want.rows);
  const size = `${fits.cols}x${fits.rows}`;
  if (!report || pinching || size === lastSize) return;
  lastSize = size;
  post({ t: "resize", cols: fits.cols, rows: fits.rows });
}
/** hc says the terminal is this size now: applied after the output already queued (drawn at the old size). */
function hcResized(cols: number, rows: number) {
  scheduled = true;
  flush();
  t.write("", () => {
    hcSize = { cols, rows };
    sizeTo(cols, rows);
  });
}
function setFont(size: number) {
  size = clampFont(size);
  if (t.options.fontSize === size) return;
  t.options.fontSize = size;
  refit();
}

// ---------------------------------------------------------------------------------------------
// Touch: tap = focus (keyboard), drag = scroll with momentum, long-press = select (copied when the finger
// lifts), two fingers = pinch the font size. xterm sees no touch events; a tap still reaches it as a click
// (links, mouse reports).

function cellSize() {
  const r = (t.element!.querySelector(".xterm-screen") as HTMLElement).getBoundingClientRect();
  return { left: r.left, top: r.top, w: r.width / t.cols, h: r.height / t.rows };
}
/** One wheel notch for programs that take the scrolling themselves (mouse tracking, alternate screen). */
function wheel(lines: number, x: number, y: number) {
  const target = t.element!.querySelector(".xterm-screen")!;
  for (let i = 0; i < Math.abs(lines); i++) {
    target.dispatchEvent(new WheelEvent("wheel", { deltaY: Math.sign(lines), deltaMode: 1, clientX: x, clientY: y, bubbles: true, cancelable: true }));
  }
}
/** lines > 0 = towards newer output */
function scrollBy(lines: number, x: number, y: number) {
  if (!lines) return;
  if (t.modes.mouseTrackingMode !== "none" || t.buffer.active.type === "alternate") wheel(lines, x, y);
  else t.scrollLines(lines);
  reportScroll();
}

// A mouse wheel or a trackpad (an Android mouse; an iPhone / iPad WebView sends none): the same scrolling as a drag. Whole lines for the
// scrollback; a program in mouse mode or on the alternate screen gets wheel notches (scrollBy). Ours are sent to
// xterm as untrusted events: only the real ones are taken here, before xterm sees them.
let wheelAcc = 0;
document.getElementById("wrap")!.addEventListener(
  "wheel",
  (e) => {
    if (!e.isTrusted) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.ctrlKey || !e.deltaY) return; // a pinch on a trackpad
    stopFling();
    let lines: number;
    if (e.deltaMode === 1) lines = e.deltaY;
    else if (e.deltaMode === 2) lines = e.deltaY * t.rows;
    else {
      wheelAcc += e.deltaY;
      const h = cellSize().h || 17;
      lines = Math.trunc(wheelAcc / h);
      wheelAcc -= lines * h;
    }
    scrollBy(Math.trunc(lines), e.clientX, e.clientY);
  },
  { capture: true, passive: false },
);

type Mode = "none" | "tap" | "scroll" | "select" | "pinch";
let mode: Mode = "none";
let startX = 0;
let startY = 0;
let lastY = 0;
let acc = 0; // pixels scrolled that are not a whole line yet
let press: ReturnType<typeof setTimeout> | undefined;
let samples: { y: number; at: number }[] = [];
let fling = 0; // animation frame of a running momentum scroll
let anchor: [number, number] | null = null; // selection anchor: [first, last + 1] as cell indexes in the buffer
let pinchDist = 0;
let pinchFont = 0;

const stopFling = () => {
  cancelAnimationFrame(fling);
  fling = 0;
};

function cellAt(x: number, y: number): { col: number; row: number } {
  const c = cellSize();
  return {
    col: Math.min(t.cols - 1, Math.max(0, Math.floor((x - c.left) / c.w))),
    row: Math.min(t.rows - 1, Math.max(0, Math.floor((y - c.top) / c.h))) + t.buffer.active.viewportY,
  };
}
function selectRange(from: number, to: number) {
  t.select(from % t.cols, Math.floor(from / t.cols), Math.max(1, to - from));
}
function selectWordAt(x: number, y: number) {
  const { col, row } = cellAt(x, y);
  const line = t.buffer.active.getLine(row);
  const blank = (i: number) => {
    const ch = line?.getCell(i)?.getChars() ?? "";
    // a wide character's second cell is empty with width 0: part of the word
    return (ch === "" && line?.getCell(i)?.getWidth() !== 0) || /\s/.test(ch);
  };
  let a = col;
  let b = col + 1;
  if (!blank(col)) {
    while (a > 0 && !blank(a - 1)) a--;
    while (b < t.cols && !blank(b)) b++;
  }
  anchor = [row * t.cols + a, row * t.cols + b];
  selectRange(anchor[0], anchor[1]);
}

const dist = (e: TouchEvent) => Math.hypot(e.touches[0]!.clientX - e.touches[1]!.clientX, e.touches[0]!.clientY - e.touches[1]!.clientY);

function onStart(e: TouchEvent) {
  // the reader scrolls from here on
  shortView = false;
  e.stopPropagation();
  stopFling();
  clearTimeout(press);
  if (e.touches.length === 2) {
    mode = "pinch";
    pinching = true;
    pinchDist = dist(e);
    pinchFont = t.options.fontSize ?? FONT_SIZE_DEFAULT;
    return;
  }
  if (e.touches.length !== 1) return;
  const p = e.touches[0]!;
  mode = "tap";
  startX = p.clientX;
  startY = lastY = p.clientY;
  acc = 0;
  samples = [{ y: p.clientY, at: e.timeStamp }];
  press = setTimeout(() => {
    if (mode !== "tap") return;
    mode = "select";
    selectWordAt(startX, startY);
    post({ t: "select", phase: "start" });
  }, 450);
}

function onMove(e: TouchEvent) {
  e.stopPropagation();
  if (e.cancelable) e.preventDefault();
  if (mode === "pinch" && e.touches.length === 2) {
    const size = clampFont(pinchFont * (dist(e) / pinchDist));
    if (size !== t.options.fontSize) {
      setFont(size);
      post({ t: "fontSize", size, final: false });
    }
    return;
  }
  const p = e.touches[0];
  if (!p) return;
  if (mode === "tap" && Math.hypot(p.clientX - startX, p.clientY - startY) > 8) {
    clearTimeout(press);
    mode = "scroll";
    lastY = p.clientY;
  }
  if (mode === "scroll") {
    const c = cellSize();
    acc += p.clientY - lastY;
    lastY = p.clientY;
    const lines = Math.trunc(acc / c.h);
    if (lines) {
      acc -= lines * c.h;
      scrollBy(-lines, p.clientX, p.clientY);
    }
    samples.push({ y: p.clientY, at: e.timeStamp });
    if (samples.length > 6) samples.shift();
  } else if (mode === "select" && anchor) {
    // near the top or bottom edge: bring more lines in
    const r = wrap.getBoundingClientRect();
    if (p.clientY < r.top + 28) t.scrollLines(-1);
    else if (p.clientY > r.bottom - 28) t.scrollLines(1);
    const { col, row } = cellAt(p.clientX, p.clientY);
    const at = row * t.cols + col;
    selectRange(Math.min(anchor[0], at), Math.max(anchor[1], at + 1));
  }
}

function onEnd(e: TouchEvent) {
  e.stopPropagation();
  clearTimeout(press);
  const was = mode;
  if (was === "pinch") {
    if (e.touches.length >= 2) return;
    mode = "none"; // the finger still down does nothing more
    pinching = false;
    post({ t: "fontSize", size: t.options.fontSize ?? FONT_SIZE_DEFAULT, final: true });
    refit();
    return;
  }
  if (e.touches.length) return;
  mode = "none";
  if (was === "tap" && e.type === "touchend") {
    if (t.hasSelection()) t.clearSelection();
    t.focus();
  } else if (was === "select") {
    post({ t: "select", phase: "end", text: t.getSelection() });
  } else if (was === "scroll" && e.type === "touchend") {
    // momentum: the finger's speed over its last moves, slowed like a native scroll view
    const first = samples[0]!;
    const last = samples[samples.length - 1]!;
    const dt = last.at - first.at;
    if (dt <= 0 || e.timeStamp - last.at > 80) return;
    let v = (last.y - first.y) / dt; // px per ms
    if (Math.abs(v) < 0.25) return;
    const x = startX;
    const y = lastY;
    let then = performance.now();
    const step = (now: number) => {
      const ms = Math.min(48, now - then);
      then = now;
      acc += v * ms;
      v *= Math.pow(0.9965, ms);
      const h = cellSize().h;
      const lines = Math.trunc(acc / h);
      if (lines) {
        acc -= lines * h;
        const b = t.buffer.active;
        const before = b.viewportY;
        scrollBy(-lines, x, y);
        // hit the top or the bottom: stop
        if (b.type === "normal" && t.modes.mouseTrackingMode === "none" && b.viewportY === before) return stopFling();
      }
      fling = Math.abs(v) > 0.03 ? requestAnimationFrame(step) : 0;
    };
    fling = requestAnimationFrame(step);
  }
}

for (const type of ["touchstart", "touchmove", "touchend", "touchcancel"] as const) {
  wrap.addEventListener(type, type === "touchstart" ? onStart : type === "touchmove" ? onMove : onEnd, { capture: true, passive: false });
}
// no native long-press menu, no page zoom
document.addEventListener("contextmenu", (e) => e.preventDefault());
for (const type of ["gesturestart", "gesturechange", "gestureend"]) document.addEventListener(type, (e) => e.preventDefault());
// iOS scrolls the page to the focused input when the keyboard opens: the terminal resizes instead
window.addEventListener("scroll", () => window.scrollTo(0, 0));

// ---------------------------------------------------------------------------------------------
// Messages from React Native

function recv(m: ToPage) {
  switch (m.t) {
    case "out":
      queue.push(b64ToBytes(m.d));
      return schedule();
    case "begin":
      return begin(!!m.keep, !!m.hold);
    case "copy":
      // another terminal in this view: its copy (or none) until its replay is in
      clearTimeout(copyTimer);
      copyTimer = undefined;
      return m.html ? showCopy(m.html) : hideCopy();
    case "snapshot":
      return postCopy(true);
    case "note":
      queue.push(new TextEncoder().encode(`\r\n\x1b[0;2m[${m.text}]\x1b[0m\r\n`));
      return schedule();
    case "key":
      // straight out: an armed Ctrl waits for a character
      t.clearSelection();
      t.scrollToBottom();
      return sendKeys(namedKey(m.k));
    case "input":
      return t.input(m.d, true);
    case "raw":
      t.clearSelection();
      t.scrollToBottom();
      return sendKeys(m.d);
    case "search":
      return find(m.q, m.dir);
    case "searchEnd":
      search.clearDecorations();
      return t.clearSelection();
    case "lastOutput":
      return post({ t: "lastOutput", ...lastOutput() });
    case "clear":
      return t.clear();
    case "paste":
      return t.paste(m.d);
    case "ctrl":
      return setCtrl(m.on, false);
    case "focus":
      return t.focus();
    case "blur":
      return t.blur();
    case "size":
      return hcResized(m.cols, m.rows);
    case "fit":
      // sent when the view is shown: a lost WebGL context gets another try, the screen is drawn again
      repaint();
      return refit();
    case "ping":
      return post({ t: "pong", n: m.n });
    case "font":
      return setFont(m.size);
    case "theme":
      theme = m.theme;
      document.documentElement.style.setProperty("--bg", theme.background);
      document.documentElement.style.setProperty("--fg", theme.foreground);
      t.options.theme = xtermTheme(theme);
      return;
    case "bottom":
      stopFling();
      t.scrollToBottom();
      return reportScroll();
    case "clearSelection":
      return t.clearSelection();
  }
}
// output has its own door: no object to build and take apart for every frame of it
function out(d: string) {
  queue.push(b64ToBytes(d));
  schedule();
}
host.__sacherd = { recv, o: out, term: t };

// ---------------------------------------------------------------------------------------------
// Start: measure with the real font, open once the page has a size, then say what fits.

let fontReady = false;
function start() {
  if (t.element || !fontReady || !el.clientWidth || !el.clientHeight) return;
  t.open(el);
  enableWebgl();
  fit.fit();
  t.textarea?.addEventListener("focus", () => post({ t: "focus", on: true }));
  t.textarea?.addEventListener("blur", () => post({ t: "focus", on: false }));
  lastSize = `${t.cols}x${t.rows}`;
  if (copyOn) copyMetrics();
  post({ t: "ready", cols: t.cols, rows: t.rows });
  reportModes();
}
Promise.all([document.fonts.load(`500 ${t.options.fontSize}px ${FONT}`), document.fonts.load(`700 ${t.options.fontSize}px ${FONT}`)]).finally(() => {
  fontReady = true;
  start();
});
let fitTimer: ReturnType<typeof setTimeout> | undefined;
new ResizeObserver(() => {
  if (!t.element) return start();
  // the keyboard slides in over many frames: fit once it rests
  clearTimeout(fitTimer);
  fitTimer = setTimeout(refit, 60);
}).observe(el);
