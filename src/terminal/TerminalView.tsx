// One live terminal: xterm.js in a WebView (xterm-html.generated.ts) <-> HerdrSession.attach, with the key bar
// on top of the phone keyboard. The phone version of herdr-web's web/components/Terminal.tsx.
import * as Clipboard from "expo-clipboard";
import * as Haptics from "expo-haptics";
import { ArrowDown, ChevronDown, ChevronUp, History, X } from "lucide-react-native";
import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type Ref, type RefObject } from "react";
import { ActivityIndicator, AppState, Keyboard, Linking, Platform, Pressable, StyleSheet, Text, TextInput, View, type HostInstance, type KeyboardEvent, type StyleProp, type ViewStyle } from "react-native";
import { WebView, type WebViewMessageEvent } from "react-native-webview";
import { base64Decode, concat } from "../core/bytes";
import type { HerdrSession, SessionState, TermStream } from "../core/contract";
import { encodeBase64 } from "./base64";
import { KeyBar, tick } from "./KeyBar";
import { macroSteps, useMacros, type Macro } from "./macros";
import { ATOM_ONE_DARK, DEFAULT_TERM_THEME, FONT_SIZE_DEFAULT, HISTORY_STEPS, type FromPage, type KeyName, type PageInit, type TermCommand, type TermTheme, type ToPage } from "./protocol";
import { XTERM_HTML } from "./xterm-html.generated";

/** The app theme's colors (src/ui/theme.ts ThemeColors fits): terminal palette + the chrome around it. */
export type TerminalColors = {
  background: string;
  terminal_foreground: string;
  cursor: string;
  selection: string;
  border: string;
  chrome: string;
  raised: string;
  popover: string;
  foreground: string;
  muted: string;
  accent: string;
  accent_foreground: string;
} & Record<`ansi${0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11 | 12 | 13 | 14 | 15}`, string>;

export type TerminalHandle = {
  /** Types text into the terminal as a paste (bracketed when the program asked for it), no Enter. */
  insertText(text: string): void;
  /** Types a path, quoted as a shell reads it, plus a space: what a dropped file does in herdr-web. */
  insertPath(path: string): void;
  /** Attaches again with the next step of history (500 -> 2000 -> 5000 -> 10000); returns what to tell the user. */
  loadMoreHistory(): string;
  /** focus = show the keyboard */
  focus(): void;
  blur(): void;
  scrollToBottom(): void;
  /** Opens the search field over the terminal (scrollback search: next / previous, matches highlighted). */
  openSearch(): void;
  /** Copies the last command's output (between the last two prompts; the screen when no prompt is found). */
  copyLastOutput(): void;
  /** Forgets the scrollback on this phone (Cmd+K). */
  clear(): void;
};

/** Where each terminal's last screen is kept (HTML from the page): shown at once on open, until the replay is in. */
export type TermCopies = {
  load(address: string): string | null;
  save(address: string, html: string): void;
};

export type TerminalViewProps = {
  session: HerdrSession;
  /** the screens' copies on the phone (none: a terminal opens empty until its history is replayed) */
  copies?: TermCopies;
  /** terminal address: t7, server-1/t7 */
  address: string;
  /** the terminal is on screen: it takes touches and keys, and may size the shared terminal */
  active: boolean;
  /**
   * Keep the stream open while not active: a pooled, hidden terminal whose screen stays current (TerminalPool).
   * Hidden, it never resizes or focuses the shared terminal. Default = active (not shown = detached).
   */
  attached?: boolean;
  /**
   * View only: this phone never sizes or focuses the shared terminal (the desktop keeps its columns); typing
   * still works. The screen is drawn at this phone's width, so a wider program's lines may wrap oddly.
   */
  viewOnly?: boolean;
  /** "webgl" (default: GPU drawing, back to "dom" by itself when it cannot) or "dom" */
  renderer?: PageInit["renderer"];
  /** a hardware keyboard's Cmd+T / Cmd+1..9 (Cmd+C, V, K, F and +/- are handled here) */
  onCommand?: (command: TermCommand) => void;
  /** shows the key bar's "more" key: the app opens its menu (search, copy last output, macros, view only) */
  onMore?: () => void;
  /** xterm's scrollback in lines, also the most "Load more history" loads. Default 10000 */
  scrollback?: number;
  /** a hidden attached terminal attaches again this many ms after the app is back in the foreground. Default 0 */
  resumeDelay?: number;
  /** 7-24, default 12 */
  fontSize?: number;
  /** pinch changed the size. final = the fingers lifted: save it then */
  onFontSizeChange?: (size: number, final: boolean) => void;
  /** default atom-one-dark */
  colors?: TerminalColors;
  /**
   * The clipboard holds an image and Paste was pressed: upload it (session.put) and resolve the path it
   * landed at, or null for nothing. The path is typed quoted, no Enter.
   */
  onPasteImage?: () => Promise<string | null>;
  /** space to leave under the key bar while the keyboard is down (the home indicator) */
  bottomInset?: number;
  /** key bar label font, once the app has loaded one */
  keyFont?: string;
  /** default true */
  haptics?: boolean;
  style?: StyleProp<ViewStyle>;
  ref?: Ref<TerminalHandle>;
};

/** A path as a shell reads it: bare when safe, else in single quotes (herdr-web web/upload.ts). */
export function quotePath(p: string): string {
  return /^[\w@%+=:,./-]+$/.test(p) ? p : `'${p.replace(/'/g, `'\\''`)}'`;
}

function termTheme(c: TerminalColors): TermTheme {
  return {
    background: c.background,
    foreground: c.terminal_foreground,
    cursor: c.cursor,
    cursorAccent: c.background,
    selectionBackground: c.selection,
    border: c.border,
    ansi: [c.ansi0, c.ansi1, c.ansi2, c.ansi3, c.ansi4, c.ansi5, c.ansi6, c.ansi7, c.ansi8, c.ansi9, c.ansi10, c.ansi11, c.ansi12, c.ansi13, c.ansi14, c.ansi15],
  };
}

type Status =
  | { kind: "live" }
  /** spinner + text: attaching, loading the history, reconnecting */
  | { kind: "busy"; text: string }
  /** text only: nothing more will happen by itself */
  | { kind: "stopped"; text: string };

function sessionStatus(s: SessionState): Status {
  switch (s.kind) {
    case "connecting": return { kind: "busy", text: "Connecting" };
    case "reconnecting": return { kind: "busy", text: "Reconnecting" };
    case "failed": return { kind: "stopped", text: s.reason };
    case "closed": return { kind: "stopped", text: "Disconnected" };
    case "connected": return { kind: "busy", text: "Attaching" };
  }
}

/** One injectJavaScript call carries at most this many bytes of output. */
const OUT_PIECE = 192 * 1024;
const RETRY_MS = 1500;
/** a page that does not answer a ping this fast after the app is back is loaded again */
const PING_MS = 2500;
/** A hidden terminal may stream this much per minute; more = detached until it is shown (the history is replayed then). */
const HIDDEN_BUDGET = 1024 * 1024;
const BUDGET_WINDOW_MS = 60_000;
/** The replay right after an attach is not counted against the budget. */
const BUDGET_GRACE_MS = 3000;

/**
 * How much of `view` the keyboard covers, in px. Measured, not assumed: it is right whether the view reaches
 * the bottom of the screen or sits above a tab bar, and whether Android resized the window itself or not.
 */
function useKeyboardOverlap(view: RefObject<HostInstance | null>, enabled: boolean): number {
  const [overlap, setOverlap] = useState(0);
  // a hidden (pooled) terminal does not follow the keyboard: ten WebViews must not re-fit on every key press
  const [was, setWas] = useState(enabled);
  if (was !== enabled) {
    setWas(enabled);
    if (!enabled) setOverlap(0);
  }
  useEffect(() => {
    if (!enabled) return;
    const measureTop = (top: number) =>
      view.current?.measureInWindow((_x: number, y: number, _w: number, h: number) => setOverlap(Math.max(0, Math.round(y + h - top))));
    const measure = (e: KeyboardEvent) => {
      if (Platform.OS === "ios") Keyboard.scheduleLayoutAnimation(e);
      measureTop(e.endCoordinates.screenY);
    };
    const hide = (e: KeyboardEvent) => {
      if (Platform.OS === "ios" && e) Keyboard.scheduleLayoutAnimation(e);
      setOverlap(0);
    };
    const subs =
      Platform.OS === "ios"
        ? [Keyboard.addListener("keyboardWillChangeFrame", measure), Keyboard.addListener("keyboardWillHide", hide)]
        : [Keyboard.addListener("keyboardDidShow", measure), Keyboard.addListener("keyboardDidHide", hide)];
    // shown while a keyboard is already up (it came with another screen's input)
    const now = Keyboard.metrics();
    if (Keyboard.isVisible() && now) measureTop(now.screenY);
    return () => subs.forEach((s) => s.remove());
  }, [view, enabled]);
  return enabled ? overlap : 0;
}

export function TerminalView({
  session,
  copies,
  address,
  active,
  attached = active,
  scrollback = HISTORY_STEPS[HISTORY_STEPS.length - 1],
  resumeDelay = 0,
  viewOnly = false,
  renderer,
  onCommand,
  onMore,
  fontSize = FONT_SIZE_DEFAULT,
  onFontSizeChange,
  colors,
  onPasteImage,
  bottomInset = 0,
  keyFont,
  haptics = true,
  style,
  ref,
}: TerminalViewProps) {
  const c = colors ?? (ATOM_ONE_DARK as unknown as TerminalColors);
  const theme = useMemo(() => (colors ? termTheme(colors) : DEFAULT_TERM_THEME), [colors]);

  const box = useRef<HostInstance>(null);
  // WebView<P = undefined> types its props as never without an argument
  const web = useRef<WebView<object>>(null);
  const stream = useRef<TermStream | null>(null);
  /** what fits in the WebView now */
  const size = useRef<{ cols: number; rows: number } | null>(null);
  /** the size the shared terminal was last given by this phone */
  const sentSize = useRef("");
  const step = useRef(0);
  const keepPlace = useRef(false);
  /** the terminal whose copy the page shows or holds (its screen, until a replay of another one) */
  const copyFor = useRef(address);
  /** the terminal this view last attached to: a re-attach of it keeps its screen up until the replay is in */
  const attachedTo = useRef<string | null>(null);
  const copiesRef = useRef(copies);
  const focusedRef = useRef(false);
  const activeRef = useRef(active);
  const fontRef = useRef(fontSize);
  const fontCb = useRef(onFontSizeChange);
  // kept current for the callbacks below (set after render, before any other effect here runs)
  const viewOnlyRef = useRef(viewOnly);
  const commandCb = useRef(onCommand);
  useLayoutEffect(() => {
    activeRef.current = active;
    fontCb.current = onFontSizeChange;
    viewOnlyRef.current = viewOnly;
    commandCb.current = onCommand;
    copiesRef.current = copies;
  });
  /** the terminal whose history is loaded to the last step: no "Load more history" for it */
  const [maxed, setMaxed] = useState<{ session: HerdrSession; address: string } | null>(null);

  /** bumped to load a fresh WebView after its process died */
  const [page, setPage] = useState(0);
  const [ready, setReady] = useState(false);
  /** focus() came before the page was ready */
  const focusWanted = useRef(false);
  const focusTimers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const [status, setStatus] = useState<Status>({ kind: "busy", text: "Starting" });
  const [focused, setFocused] = useState(false);
  const [ctrl, setCtrl] = useState(false);
  const [scroll, setScroll] = useState({ top: false, bottom: true });
  const [toast, setToast] = useState<string | null>(null);
  /** search in the scrollback: the field over the terminal */
  const [searching, setSearching] = useState(false);
  const [query, setQuery] = useState("");
  const [found, setFound] = useState({ index: 0, count: 0 });
  // a hidden terminal has no search field (its highlights go in the effect that blurs it)
  if (!active && searching) setSearching(false);
  /** bumped by "Load more history": attach again */
  const [again, setAgain] = useState(0);

  /** the app is not in the background */
  const [foreground, setForeground] = useState(AppState.currentState !== "background");
  /**
   * Why a hidden terminal has no stream: the app went to the background, or it streamed more than its budget.
   * Being shown clears it.
   */
  const [paused, setPaused] = useState<null | "background" | "busy">(null);
  if (active && paused) setPaused(null);
  /** the most history this view loads: the last step that fits its scrollback */
  const lastStep = Math.max(0, HISTORY_STEPS.findLastIndex((n) => n <= scrollback));

  const overlap = useKeyboardOverlap(box, active);

  const send = useCallback((m: ToPage) => {
    web.current?.injectJavaScript(`window.__sacherd&&window.__sacherd.recv(${JSON.stringify(m)});true;`);
  }, []);

  /**
   * The WebView takes the keys (becomes first responder) and its terminal the focus, now and a few more times over
   * 1.5 s while it stays shown: a WebView just put on screen (a terminal opened for the first time) is not in
   * its window yet and refuses the first try, and the page then has the focus while the keys go elsewhere.
   */
  const pushFocus = useCallback(() => {
    focusTimers.current.forEach(clearTimeout);
    const go = () => {
      if (!activeRef.current) return;
      // Android: the WebView itself must hold the focus before its input can raise the keyboard
      web.current?.requestFocus();
      send({ t: "focus" });
    };
    go();
    focusTimers.current = [150, 400, 800, 1500].map((ms) => setTimeout(go, ms));
  }, [send]);
  useEffect(() => () => focusTimers.current.forEach(clearTimeout), []);

  const toastTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const say = useCallback((text: string) => {
    setToast(text);
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 1400);
  }, []);
  useEffect(() => () => clearTimeout(toastTimer.current), []);

  // A terminal is shared by every viewer (herdr-web, the Herdr app, other phones): whoever resizes it last sets
  // its size for all of them. So this phone only resizes while its user is really here: this view active, the
  // app in the foreground. A terminal left open in a background app must not shrink the one on the desktop.
  const applySize = useCallback(() => {
    const s = stream.current;
    const z = size.current;
    // view only: never, whatever happens
    if (!s || !z || !activeRef.current || viewOnlyRef.current || AppState.currentState !== "active") return;
    const key = `${z.cols}x${z.rows}`;
    if (key === sentSize.current) return;
    sentSize.current = key;
    s.resize(z.cols, z.rows);
  }, []);

  // ---- output: chunks are joined and cross to the WebView once per frame
  const chunks = useRef<Uint8Array[]>([]);
  const frame = useRef(0);
  const flush = useCallback(() => {
    frame.current = 0;
    if (!chunks.current.length) return;
    const all = chunks.current.length === 1 ? chunks.current[0]! : concat(chunks.current);
    chunks.current = [];
    // straight to the page's output door: base64 needs no escaping, so nothing is JSON-encoded or parsed.
    // (webview.postMessage is no faster path: natively it is this same injectJavaScript, plus a JSON encode.)
    for (let at = 0; at < all.length; at += OUT_PIECE) {
      web.current?.injectJavaScript(`window.__sacherd&&window.__sacherd.o("${encodeBase64(all.subarray(at, at + OUT_PIECE))}");true;`);
    }
  }, []);
  const budget = useRef({ from: 0, bytes: 0 });
  const push = useCallback(
    (bytes: Uint8Array) => {
      if (!activeRef.current) {
        // nobody is looking: a very busy terminal is cut off until it is shown again
        const b = budget.current;
        const now = Date.now();
        if (now - b.from > BUDGET_WINDOW_MS) budget.current = { from: now, bytes: bytes.length };
        else if (now >= b.from && (b.bytes += bytes.length) > HIDDEN_BUDGET) return setPaused("busy");
      }
      chunks.current.push(bytes);
      if (!frame.current) frame.current = requestAnimationFrame(flush);
    },
    [flush],
  );

  // ---- attach, and attach again after a drop
  useEffect(() => {
    step.current = 0;
  }, [session, address]);
  // another terminal in this view: the page shows its copy (or nothing) until its replay is in
  useEffect(() => {
    if (!ready || copyFor.current === address) return;
    copyFor.current = address;
    attachedTo.current = null;
    send({ t: "copy", html: copiesRef.current?.load(address) ?? "" });
  }, [address, ready, send]);

  const wanted = ready && foreground && (active || (attached && !paused));
  useEffect(() => {
    if (!wanted) return;
    let gone = false;
    let mine: TermStream | null = null;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let unsub: (() => void) | undefined;
    let failures = 0;

    const connect = () => {
      if (gone) return;
      unsub?.();
      unsub = undefined;
      const state = session.state;
      if (state.kind !== "connected") {
        // the session reconnects by itself: attach when it is back
        setStatus(sessionStatus(state));
        unsub = session.subscribe(() => {
          if (session.state.kind === "connected") connect();
          else setStatus(sessionStatus(session.state));
        });
        return;
      }
      const z = size.current;
      if (!z) return;
      const keep = keepPlace.current;
      keepPlace.current = false;
      setStatus({ kind: "busy", text: keep ? "Loading history" : "Attaching" });
      session.attach(address, { cols: z.cols, rows: z.rows, history: HISTORY_STEPS[Math.min(step.current, lastStep)] }).then(
        (s) => {
          if (gone) return s.close();
          mine = stream.current = s;
          failures = 0;
          budget.current = { from: Date.now() + BUDGET_GRACE_MS, bytes: 0 };
          sentSize.current = `${z.cols}x${z.rows}`;
          // wipe the old screen; the replay is drawn hidden and shown once it is all there ("shown"). The same
          // terminal again (a reconnect, back from the background): its screen stays up meanwhile
          send({ t: "begin", keep, hold: attachedTo.current === address });
          attachedTo.current = address;
          setStatus({ kind: "busy", text: "Loading history" });
          // another viewer's size (herdr-web, the Mac app): the output queued so far goes first, it was drawn
          // at the old size. Registered before onData, which hands on what came during the attach.
          s.onSize?.((cols, rows) => {
            flush();
            send({ t: "size", cols, rows });
          });
          s.onData(push);
          s.onClose((reason) => {
            if (gone || mine !== s) return;
            mine = stream.current = null;
            if (reason.startsWith("exit")) {
              // the program ended: nothing to attach to
              flush();
              send({ t: "note", text: reason });
              setStatus({ kind: "live" });
              return;
            }
            // a dropped line or a restarted server: attach again (herdr-core replays the history)
            setStatus({ kind: "busy", text: "Reconnecting" });
            retry = setTimeout(connect, RETRY_MS);
          });
          // the keyboard may have moved while the attach was on its way
          applySize();
          if (focusedRef.current && activeRef.current && !viewOnlyRef.current) s.focus(true);
        },
        (e: unknown) => {
          if (gone) return;
          failures++;
          const text = e instanceof Error ? e.message : String(e);
          setStatus({ kind: "busy", text: text.slice(0, 120) || "Reconnecting" });
          retry = setTimeout(connect, Math.min(8000, RETRY_MS * failures));
        },
      );
    };
    connect();

    return () => {
      gone = true;
      clearTimeout(retry);
      unsub?.();
      cancelAnimationFrame(frame.current);
      frame.current = 0;
      chunks.current = [];
      if (stream.current === mine) stream.current = null;
      mine?.close();
    };
  }, [session, address, wanted, again, lastStep, send, push, flush, applySize]);

  // view only turned off: this phone's size counts again
  useEffect(() => {
    if (!viewOnly) applySize();
  }, [viewOnly, applySize]);

  // leaving the screen: the keyboard goes too
  useEffect(() => {
    if (!ready) return;
    if (active) {
      send({ t: "fit" });
      // attached while hidden, perhaps at another size: now this view's size counts
      applySize();
      // asked to focus before the page was ready (a terminal just opened)
      if (focusWanted.current) {
        focusWanted.current = false;
        pushFocus();
      }
    } else {
      focusWanted.current = false;
      send({ t: "blur" });
      send({ t: "searchEnd" });
    }
  }, [active, ready, send, applySize, pushFocus]);

  // In the background every stream is closed (no bytes for a screen nobody sees). Back in the foreground the
  // shown terminal attaches at once (this viewer is here again, its size counts again); hidden ones follow
  // after resumeDelay, or when they are shown.
  /** a new page (its process died, or it does not answer): the terminal attaches again once it is ready */
  const reload = useCallback(() => {
    setReady(false);
    size.current = null;
    setPage((n) => n + 1);
  }, []);
  const resume = useRef<ReturnType<typeof setTimeout>>(undefined);
  // Back in the foreground the page is asked whether it is still there: iOS may have killed the WebView's
  // process while the app was away (a link opened the browser, which took the memory) without telling, which
  // leaves a blank terminal. No answer = the page is loaded again (and attaches again).
  const ping = useRef<{ n: number; timer?: ReturnType<typeof setTimeout> }>({ n: 0 });
  const readyRef = useRef(false);
  useEffect(() => {
    readyRef.current = ready;
  }, [ready]);
  useEffect(() => {
    const pinging = ping.current;
    const sub = AppState.addEventListener("change", (state) => {
      clearTimeout(resume.current);
      if (state === "active" && readyRef.current) {
        clearTimeout(pinging.timer);
        pinging.n++;
        send({ t: "ping", n: pinging.n });
        pinging.timer = setTimeout(reload, PING_MS);
      }
      if (state === "background") {
        // a ping not answered before the app left is no sign of a dead page
        clearTimeout(pinging.timer);
        // the screen as it is now, kept on the phone for the next start
        if (readyRef.current) send({ t: "snapshot" });
        setForeground(false);
        setPaused((p) => p ?? "background");
        return;
      }
      if (state !== "active") {
        if (activeRef.current) stream.current?.focus(false);
        return;
      }
      setForeground(true);
      if (activeRef.current) {
        send({ t: "fit" });
        applySize();
        if (focusedRef.current && !viewOnlyRef.current) stream.current?.focus(true);
      } else resume.current = setTimeout(() => setPaused((p) => (p === "background" ? null : p)), resumeDelay);
    });
    return () => {
      sub.remove();
      clearTimeout(resume.current);
      clearTimeout(pinging.timer);
    };
  }, [send, applySize, resumeDelay, reload]);

  useEffect(() => {
    if (!ready || fontRef.current === fontSize) return;
    fontRef.current = fontSize;
    send({ t: "font", size: fontSize });
  }, [fontSize, ready, send]);

  useEffect(() => {
    if (ready) send({ t: "theme", theme });
  }, [theme, ready, send]);

  // ---- typing text in, pasting
  const insertText = useCallback((text: string) => text && send({ t: "paste", d: text }), [send]);
  const insertPath = useCallback((path: string) => insertText(`${quotePath(path)} `), [insertText]);

  const pasting = useRef(false);
  const onPaste = useCallback(async () => {
    if (pasting.current) return;
    pasting.current = true;
    try {
      // an image (a screenshot, a photo): the app uploads it next to the terminal and its path is typed
      if (onPasteImage && (await Clipboard.hasImageAsync())) {
        say("Uploading image");
        const path = await onPasteImage();
        if (path) return insertPath(path);
      }
      const text = await Clipboard.getStringAsync();
      if (text) insertText(text);
    } catch (e) {
      say(e instanceof Error ? e.message.slice(0, 60) : "Paste failed");
    } finally {
      pasting.current = false;
    }
  }, [onPasteImage, insertPath, insertText, say]);

  // ---- messages from the page
  const onMessage = useCallback(
    (e: WebViewMessageEvent) => {
      let m: FromPage;
      try {
        m = JSON.parse(e.nativeEvent.data);
      } catch {
        return;
      }
      switch (m.t) {
        case "ready":
          size.current = { cols: m.cols, rows: m.rows };
          setReady(true);
          return;
        case "resize":
          size.current = { cols: m.cols, rows: m.rows };
          return applySize();
        case "keys": {
          const s = stream.current;
          if (!s || !activeRef.current) return;
          const bytes = base64Decode(m.d);
          // typing makes this phone the active viewer: make sure the terminal has its size
          applySize();
          return s.write(bytes);
        }
        case "focus":
          focusedRef.current = m.on;
          setFocused(m.on);
          // a hidden terminal never takes the shared terminal's focus
          if (!activeRef.current || viewOnlyRef.current) return;
          if (m.on) applySize();
          return stream.current?.focus(m.on);
        case "shown":
          return setStatus((st) => (st.kind === "busy" && st.text === "Loading history" ? { kind: "live" } : st));
        case "scroll":
          return setScroll((p) => (p.top === m.top && p.bottom === m.bottom ? p : { top: m.top, bottom: m.bottom }));
        case "select":
          if (m.phase === "start") {
            if (haptics && Platform.OS !== "web") Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
          } else if (m.text) {
            // copy on select, as herdr-web and the Herdr app do
            Clipboard.setStringAsync(m.text).then(() => say("Copied"), () => {});
          }
          return;
        case "fontSize":
          fontRef.current = m.size;
          return fontCb.current?.(m.size, m.final);
        case "ctrl":
          return setCtrl(m.on);
        case "link":
          if (/^https?:\/\//i.test(m.url)) Linking.openURL(m.url).catch(() => {});
          return;
        case "error":
          if (__DEV__) console.warn("terminal page:", m.message);
          return;
        case "pong":
          if (m.n === ping.current.n) clearTimeout(ping.current.timer);
          return;
        case "copy":
          // only a screen of the terminal this view is attached to
          if (attachedTo.current && attachedTo.current === copyFor.current) copiesRef.current?.save(attachedTo.current, m.html);
          return;
        case "searchResult":
          return setFound({ index: m.index, count: m.count });
        case "lastOutput":
          if (!m.text) return say("Nothing to copy");
          Clipboard.setStringAsync(m.text).then(() => say(m.what === "command" ? "Copied the last output" : "Copied the screen"), () => {});
          return;
        case "cmd":
          if (m.k === "paste") return void onPaste();
          if (m.k === "search") return setSearching(true);
          return commandCb.current?.(m);
        case "renderer":
          if (__DEV__) console.log("terminal renderer:", m.kind);
          return;
        case "modes":
        case "bell":
          return;
      }
    },
    [applySize, haptics, say, onPaste],
  );

  // ---- key bar
  const onKey = useCallback((k: KeyName) => send({ t: "key", k }), [send]);
  const onType = useCallback((d: string) => send({ t: "input", d }), [send]);
  const onRaw = useCallback((d: string) => send({ t: "raw", d }), [send]);
  const macros = useMacros();
  const onMacro = useCallback(
    (m: Macro) => {
      for (const step of macroSteps(m)) send("key" in step ? { t: "key", k: step.key } : { t: "raw", d: step.raw });
    },
    [send],
  );

  const find = useCallback((q: string, dir: "next" | "prev") => send({ t: "search", q, dir }), [send]);
  const closeSearch = useCallback(() => {
    setSearching(false);
    setFound({ index: 0, count: 0 });
    send({ t: "searchEnd" });
  }, [send]);
  const onCtrl = useCallback(
    (on: boolean) => {
      setCtrl(on);
      send({ t: "ctrl", on });
    },
    [send],
  );
  const focus = useCallback(() => {
    // a page still loading (a tab opened for the first time) would drop it: it is sent once the page is ready
    if (!readyRef.current) {
      focusWanted.current = true;
      return;
    }
    pushFocus();
  }, [pushFocus]);
  const blur = useCallback(() => {
    focusTimers.current.forEach(clearTimeout);
    send({ t: "blur" });
    Keyboard.dismiss();
  }, [send]);
  const loadMoreHistory = useCallback((): string => {
    if (!stream.current) return "Terminal not attached yet";
    const last = lastStep;
    if (step.current >= last) return `All ${HISTORY_STEPS[last].toLocaleString()} lines already loaded`;
    step.current++;
    if (step.current >= last) setMaxed({ session, address });
    keepPlace.current = true;
    setAgain((n) => n + 1);
    return `Loading ${HISTORY_STEPS[step.current]!.toLocaleString()} lines of history`;
  }, [session, address, lastStep]);

  useImperativeHandle(ref, () => ({ insertText: (t) => void insertText(t), insertPath, loadMoreHistory, focus, blur, scrollToBottom: () => send({ t: "bottom" }), openSearch: () => setSearching(true), copyLastOutput: () => send({ t: "lastOutput" }), clear: () => send({ t: "clear" }) }), [insertText, insertPath, loadMoreHistory, focus, blur, send]);

  // the page starts with the font size and theme it is first given; later changes go through the bridge
  // (and the screen's copy kept on the phone: on screen at once, until the replay is in)
  const [initScript] = useState(() => `window.__sacherdInit=${JSON.stringify({ fontSize, theme, scrollback, renderer, copy: copies?.load(address) ?? undefined } satisfies PageInit)};true;`);

  const moreLeft = !(maxed && maxed.session === session && maxed.address === address);
  return (
    <View ref={box} style={[styles.box, { backgroundColor: c.background, paddingBottom: overlap || bottomInset }, style]}>
      <View style={styles.term}>
        <WebView<object>
          key={page}
          ref={web}
          source={{ html: XTERM_HTML, baseUrl: "about:blank" }}
          originWhitelist={["*"]}
          injectedJavaScriptBeforeContentLoaded={initScript}
          onMessage={onMessage}
          // the page never navigates: links are opened by the phone
          onShouldStartLoadWithRequest={(r) => r.url.startsWith("about:") || r.url.startsWith("data:")}
          onContentProcessDidTerminate={reload}
          onRenderProcessGone={reload}
          style={[styles.web, { backgroundColor: c.background }]}
          containerStyle={{ backgroundColor: c.background }}
          javaScriptEnabled
          scrollEnabled={false}
          bounces={false}
          overScrollMode="never"
          nestedScrollEnabled={false}
          showsVerticalScrollIndicator={false}
          showsHorizontalScrollIndicator={false}
          automaticallyAdjustContentInsets={false}
          contentInsetAdjustmentBehavior="never"
          // the key bar replaces iOS's own bar above the keyboard
          hideKeyboardAccessoryView
          keyboardDisplayRequiresUserAction={false}
          allowsLinkPreview={false}
          dataDetectorTypes="none"
          // Android: the system font scale must not change the cell size
          textZoom={100}
          setBuiltInZoomControls={false}
          setSupportMultipleWindows={false}
          webviewDebuggingEnabled={__DEV__}
        />

        {searching ? (
          <View style={[styles.search, { backgroundColor: c.popover, borderColor: c.border }]}>
            <TextInput
              autoFocus
              value={query}
              onChangeText={(q) => {
                setQuery(q);
                find(q, "next");
              }}
              onSubmitEditing={() => find(query, "next")}
              submitBehavior="submit"
              returnKeyType="search"
              placeholder="Search the scrollback"
              placeholderTextColor={c.muted}
              selectionColor={c.accent}
              autoCapitalize="none"
              autoCorrect={false}
              style={[styles.searchInput, { color: c.foreground }]}
            />
            <Text style={[styles.searchCount, { color: c.muted }]}>{query ? `${found.index}/${found.count}` : ""}</Text>
            <Pressable accessibilityLabel="Previous match" hitSlop={6} style={styles.searchKey} onPress={() => find(query, "prev")}>
              <ChevronUp size={19} color={c.foreground} />
            </Pressable>
            <Pressable accessibilityLabel="Next match" hitSlop={6} style={styles.searchKey} onPress={() => find(query, "next")}>
              <ChevronDown size={19} color={c.foreground} />
            </Pressable>
            <Pressable accessibilityLabel="Close search" hitSlop={6} style={styles.searchKey} onPress={closeSearch}>
              <X size={18} color={c.muted} />
            </Pressable>
          </View>
        ) : null}

        {viewOnly && !searching ? (
          <View pointerEvents="none" style={[styles.badge, { backgroundColor: c.popover, borderColor: c.border }]}>
            <Text style={[styles.badgeText, { color: c.muted }]}>View only</Text>
          </View>
        ) : null}

        {scroll.top && moreLeft && status.kind === "live" && !searching ? (
          <Pressable
            style={[styles.pill, styles.top, { backgroundColor: c.popover, borderColor: c.border }]}
            onPress={() => {
              if (haptics) tick();
              say(loadMoreHistory());
            }}
          >
            <History size={14} color={c.muted} />
            <Text style={[styles.pillText, { color: c.foreground }]}>Load more history</Text>
          </Pressable>
        ) : null}

        {status.kind !== "live" ? (
          <View pointerEvents="none" style={[styles.pill, styles.top, { backgroundColor: c.popover, borderColor: c.border }]}>
            {status.kind === "busy" ? <ActivityIndicator size="small" color={c.muted} /> : null}
            <Text style={[styles.pillText, { color: status.kind === "busy" ? c.muted : c.foreground }]} numberOfLines={2}>
              {status.text}
            </Text>
          </View>
        ) : null}

        {toast ? (
          <View pointerEvents="none" style={[styles.pill, styles.bottom, { backgroundColor: c.popover, borderColor: c.border }]}>
            <Text style={[styles.pillText, { color: c.foreground }]} numberOfLines={1}>
              {toast}
            </Text>
          </View>
        ) : null}

        {!scroll.bottom ? (
          <Pressable
            accessibilityLabel="Scroll to bottom"
            style={[styles.jump, { backgroundColor: c.popover, borderColor: c.border }]}
            onPress={() => {
              if (haptics) tick();
              send({ t: "bottom" });
            }}
          >
            <ArrowDown size={18} color={c.foreground} />
          </Pressable>
        ) : null}
      </View>

      <KeyBar
        onKey={onKey}
        onType={onType}
        onRaw={onRaw}
        macros={macros}
        onMacro={onMacro}
        onMore={onMore}
        ctrl={ctrl}
        onCtrl={onCtrl}
        onPaste={onPaste}
        keyboardShown={focused}
        onToggleKeyboard={focused ? blur : focus}
        colors={c}
        fontFamily={keyFont}
        haptics={haptics}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  box: { flex: 1 },
  term: { flex: 1, overflow: "hidden" },
  web: { flex: 1 },
  pill: {
    position: "absolute",
    alignSelf: "center",
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
    maxWidth: "86%",
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
  },
  top: { top: 10 },
  search: { position: "absolute", top: 8, left: 8, right: 8, height: 42, flexDirection: "row", alignItems: "center", gap: 2, paddingLeft: 12, paddingRight: 4, borderRadius: 12, borderWidth: StyleSheet.hairlineWidth },
  searchInput: { flex: 1, fontSize: 15, paddingVertical: 0, height: 40 },
  searchCount: { fontSize: 12.5, fontVariant: ["tabular-nums"], marginHorizontal: 6 },
  searchKey: { width: 34, height: 34, alignItems: "center", justifyContent: "center" },
  badge: { position: "absolute", top: 8, right: 10, paddingHorizontal: 8, paddingVertical: 3, borderRadius: 9, borderWidth: StyleSheet.hairlineWidth },
  badgeText: { fontSize: 11, fontWeight: "500" },
  bottom: { bottom: 12 },
  pillText: { fontSize: 12.5, fontWeight: "500" },
  jump: {
    position: "absolute",
    right: 12,
    bottom: 12,
    width: 38,
    height: 38,
    borderRadius: 19,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: "center",
    justifyContent: "center",
  },
});
