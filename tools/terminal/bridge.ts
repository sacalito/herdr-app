// The page inside the terminal WebView: xterm.js 6 + touch gestures + the bridge to React Native.
// Bundled by tools/terminal/build.ts into src/terminal/xterm-html.generated.ts. Protocol: src/terminal/protocol.ts.
// Set up like herdr-web's web/components/Terminal.tsx (font, weights, addons, history replay drawn hidden).
import { FitAddon } from "@xterm/addon-fit";
import { UnicodeGraphemesAddon } from "@xterm/addon-unicode-graphemes";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { Terminal, type ITheme } from "@xterm/xterm";
import {
  DEFAULT_TERM_THEME,
  FONT_SIZE_DEFAULT,
  FONT_SIZE_MAX,
  FONT_SIZE_MIN,
  HISTORY_STEPS,
  type FromPage,
  type KeyName,
  type TermTheme,
  type ToPage,
} from "../../src/terminal/protocol";

type Host = {
  ReactNativeWebView?: { postMessage(s: string): void };
  /** set by TerminalView before the page loads */
  __sacherdInit?: { fontSize?: number; theme?: TermTheme; scrollback?: number };
  /** a test harness (no React Native) listens here */
  __sacherdPost?: (m: FromPage) => void;
  __sacherd?: { recv(m: ToPage): void; term: Terminal };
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

function b64ToBytes(s: string): Uint8Array {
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
t.attachCustomKeyEventHandler((e) => {
  if (e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey && e.key === "Enter") {
    if (e.type === "keydown") sendKeys("\x1b\r");
    return false;
  }
  return true;
});
t.onBell(() => post({ t: "bell" }));

function namedKey(k: KeyName): string {
  // arrows follow the program's cursor mode, as a real keyboard's do
  const arrow = (c: string) => `\x1b${t.modes.applicationCursorKeysMode ? "O" : "["}${c}`;
  switch (k) {
    case "esc": return "\x1b";
    case "tab": return "\t";
    case "shift+tab": return "\x1b[Z";
    case "enter": return "\r";
    case "up": return arrow("A");
    case "down": return arrow("B");
    case "left": return arrow("D");
    case "right": return arrow("C");
  }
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
  if (keep === null) t.scrollToBottom();
  else t.scrollToLine(Math.max(0, t.buffer.active.length - keep));
  keep = null;
  wrap.classList.remove("loading");
  reportScroll();
  post({ t: "shown" });
}
function settle() {
  clearTimeout(quiet);
  quiet = setTimeout(show, 120);
}
function begin(keepPlace: boolean) {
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
}
function schedule() {
  if (scheduled) return;
  scheduled = true;
  requestAnimationFrame(flush);
  // a WebView that is not on screen gets no frames: write anyway
  setTimeout(flush, 50);
}

// ---------------------------------------------------------------------------------------------
// Size. The page only reports what fits; React Native decides when the shared terminal is resized.

let pinching = false;
let lastSize = "";
function refit(report = true) {
  if (!t.element || !el.clientWidth || !el.clientHeight) return;
  const atBottom = t.buffer.active.viewportY >= t.buffer.active.baseY;
  fit.fit();
  if (atBottom) t.scrollToBottom();
  const size = `${t.cols}x${t.rows}`;
  if (!report || pinching || size === lastSize) return;
  lastSize = size;
  post({ t: "resize", cols: t.cols, rows: t.rows });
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
      return begin(!!m.keep);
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
    case "paste":
      return t.paste(m.d);
    case "ctrl":
      return setCtrl(m.on, false);
    case "focus":
      return t.focus();
    case "blur":
      return t.blur();
    case "fit":
      return refit();
    case "font":
      return setFont(m.size);
    case "theme":
      theme = m.theme;
      document.documentElement.style.setProperty("--bg", theme.background);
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
host.__sacherd = { recv, term: t };

// ---------------------------------------------------------------------------------------------
// Start: measure with the real font, open once the page has a size, then say what fits.

let fontReady = false;
function start() {
  if (t.element || !fontReady || !el.clientWidth || !el.clientHeight) return;
  t.open(el);
  fit.fit();
  t.textarea?.addEventListener("focus", () => post({ t: "focus", on: true }));
  t.textarea?.addEventListener("blur", () => post({ t: "focus", on: false }));
  lastSize = `${t.cols}x${t.rows}`;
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
