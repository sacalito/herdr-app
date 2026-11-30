// One live terminal: xterm.js in a WebView (xterm-html.generated.ts) <-> HerdrSession.attach, with the key bar
// on top of the phone keyboard. The phone version of herdr-web's web/components/Terminal.tsx.
import * as Clipboard from "expo-clipboard";
import * as Haptics from "expo-haptics";
import { ArrowDown, History } from "lucide-react-native";
import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type Ref, type RefObject } from "react";
import { ActivityIndicator, AppState, Keyboard, Linking, Platform, Pressable, StyleSheet, Text, View, type HostInstance, type KeyboardEvent, type StyleProp, type ViewStyle } from "react-native";
import { WebView, type WebViewMessageEvent } from "react-native-webview";
import { base64Decode, base64Encode, concat } from "../core/bytes";
import type { HerdrSession, SessionState, TermStream } from "../core/contract";
import { KeyBar, tick } from "./KeyBar";
import { ATOM_ONE_DARK, DEFAULT_TERM_THEME, FONT_SIZE_DEFAULT, HISTORY_STEPS, type FromPage, type KeyName, type TermTheme, type ToPage } from "./protocol";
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
};

export type TerminalViewProps = {
  session: HerdrSession;
  /** terminal address: t7, server-1/t7 */
  address: string;
  /** the terminal is on screen: it takes touches and keys, and may size the shared terminal */
  active: boolean;
  /**
   * Keep the stream open while not active: a pooled, hidden terminal whose screen stays current (TerminalPool).
   * Hidden, it never resizes or focuses the shared terminal. Default = active (not shown = detached).
   */
  attached?: boolean;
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
  /** default true */
  keyBar?: boolean;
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
  address,
  active,
  attached = active,
  scrollback = HISTORY_STEPS[HISTORY_STEPS.length - 1],
  resumeDelay = 0,
  fontSize = FONT_SIZE_DEFAULT,
  onFontSizeChange,
  colors,
  onPasteImage,
  bottomInset = 0,
  keyBar = true,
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
  const focusedRef = useRef(false);
  const activeRef = useRef(active);
  const fontRef = useRef(fontSize);
  const fontCb = useRef(onFontSizeChange);
  // kept current for the callbacks below (set after render, before any other effect here runs)
  useLayoutEffect(() => {
    activeRef.current = active;
    fontCb.current = onFontSizeChange;
  });
  /** the terminal whose history is loaded to the last step: no "Load more history" for it */
  const [maxed, setMaxed] = useState<{ session: HerdrSession; address: string } | null>(null);

  /** bumped to load a fresh WebView after its process died */
  const [page, setPage] = useState(0);
  const [ready, setReady] = useState(false);
  const [status, setStatus] = useState<Status>({ kind: "busy", text: "Starting" });
  const [focused, setFocused] = useState(false);
  const [ctrl, setCtrl] = useState(false);
  const [scroll, setScroll] = useState({ top: false, bottom: true });
  const [toast, setToast] = useState<string | null>(null);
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
    if (!s || !z || !activeRef.current || AppState.currentState !== "active") return;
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
    for (let at = 0; at < all.length; at += OUT_PIECE) send({ t: "out", d: base64Encode(all.subarray(at, at + OUT_PIECE)) });
  }, [send]);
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
          // wipe the old screen; the replay is drawn hidden and shown once it is all there ("shown")
          send({ t: "begin", keep });
          setStatus({ kind: "busy", text: "Loading history" });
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
          if (focusedRef.current && activeRef.current) s.focus(true);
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

  // leaving the screen: the keyboard goes too
  useEffect(() => {
    if (!ready) return;
    if (active) {
      send({ t: "fit" });
      // attached while hidden, perhaps at another size: now this view's size counts
      applySize();
    } else send({ t: "blur" });
  }, [active, ready, send, applySize]);

  // In the background every stream is closed (no bytes for a screen nobody sees). Back in the foreground the
  // shown terminal attaches at once (this viewer is here again, its size counts again); hidden ones follow
  // after resumeDelay, or when they are shown.
  const resume = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => {
    const sub = AppState.addEventListener("change", (state) => {
      clearTimeout(resume.current);
      if (state === "background") {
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
        if (focusedRef.current) stream.current?.focus(true);
      } else resume.current = setTimeout(() => setPaused((p) => (p === "background" ? null : p)), resumeDelay);
    });
    return () => {
      sub.remove();
      clearTimeout(resume.current);
    };
  }, [send, applySize, resumeDelay]);

  useEffect(() => {
    if (!ready || fontRef.current === fontSize) return;
    fontRef.current = fontSize;
    send({ t: "font", size: fontSize });
  }, [fontSize, ready, send]);

  useEffect(() => {
    if (ready) send({ t: "theme", theme });
  }, [theme, ready, send]);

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
          if (!activeRef.current) return;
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
        case "modes":
        case "bell":
          return;
      }
    },
    [applySize, haptics, say],
  );

  // ---- key bar
  const onKey = useCallback((k: KeyName) => send({ t: "key", k }), [send]);
  const onCtrl = useCallback(
    (on: boolean) => {
      setCtrl(on);
      send({ t: "ctrl", on });
    },
    [send],
  );
  const focus = useCallback(() => {
    // Android: the WebView itself must hold the focus before its input can raise the keyboard
    web.current?.requestFocus();
    send({ t: "focus" });
  }, [send]);
  const blur = useCallback(() => {
    send({ t: "blur" });
    Keyboard.dismiss();
  }, [send]);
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

  useImperativeHandle(ref, () => ({ insertText: (t) => void insertText(t), insertPath, loadMoreHistory, focus, blur, scrollToBottom: () => send({ t: "bottom" }) }), [insertText, insertPath, loadMoreHistory, focus, blur, send]);

  // the page starts with the font size and theme it is first given; later changes go through the bridge
  const [initScript] = useState(() => `window.__sacherdInit=${JSON.stringify({ fontSize, theme, scrollback })};true;`);
  const reload = useCallback(() => {
    setReady(false);
    size.current = null;
    setPage((n) => n + 1);
  }, []);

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

        {scroll.top && moreLeft && status.kind === "live" ? (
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

      {keyBar ? (
        <KeyBar
          onKey={onKey}
          ctrl={ctrl}
          onCtrl={onCtrl}
          onPaste={onPaste}
          keyboardShown={focused}
          onToggleKeyboard={focused ? blur : focus}
          colors={c}
          fontFamily={keyFont}
          haptics={haptics}
        />
      ) : null}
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
