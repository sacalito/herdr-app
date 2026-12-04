// The ONE import of the terminal. Terminals live in a pool at the root (<TerminalPool />, src/terminal's
// TerminalPoolHost): the last 10 shown stay alive, so going back to one is instant. The pane screen draws
// <TerminalSlot />, an empty box that tells the pool "show this terminal over me"; the pool's
// <TerminalView> gets the app's theme, fonts, saved font size and the image paste here.
// (The web preview uses terminal-slot.web.tsx: a WebView does not exist there.)
import { router, useIsFocused, useNavigation } from "expo-router";
import { Copy, Eraser, Eye, EyeOff, Keyboard as KeyboardIcon, Search } from "lucide-react-native";
import { useCallback, useEffect, useRef, useState } from "react";
import { Dimensions, Keyboard, View, type HostInstance } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { HerdrSession } from "../core/contract";
import {
  POOL_SCROLLBACK,
  TerminalPoolHost,
  TerminalView,
  clearTerminals,
  getMacros,
  getViewOnly,
  hideTerminal,
  newSlot,
  pooledAddresses,
  pruneTerminals,
  setMacros,
  setViewOnly,
  setViewOnlyList,
  showTerminal,
  subscribeMacros,
  subscribeViewOnly,
  useViewOnly,
  type Macro,
  type PooledTerminal,
  type TermCommand,
  type TerminalHandle,
} from "../terminal";
import { clipboardImage } from "./chat/attach";
import { useChatKey } from "./chat/context";
import { takeTerminalInserts, useTerminalInserts } from "./drafts";
import { attempt, sheet, toast } from "./overlay";
import { nativeNewTab, newTab } from "./desktop/state";
import { isDesktop } from "./platform";
import { setPrefs, usePrefs } from "./prefs";
import { useSession, useSessionControl, useWorld } from "./session-context";
import { getJson, setJson } from "./storage";
import { MacroEditor, openMacroEditor } from "./terminal-slot-macros";
import { font, useTheme } from "./theme";

// For the rest of the app (Settings, the pane's "..." menu): the macro editor, the macro store, view only.
export { openMacroEditor } from "./terminal-slot-macros";
export { getMacros, setMacros, useMacros, type Macro } from "../terminal/macros";
export { getPoolMax, preloadTerminals, setPoolMax } from "../terminal/TerminalPool";
/** View only for one terminal: `const on = useTerminalViewOnly(address)`, `setTerminalViewOnly(address, !on)`. */
export { setViewOnly as setTerminalViewOnly, useViewOnly as useTerminalViewOnly } from "../terminal/view-only";

const MACROS_KEY = "sacherd.terminal.macros";
/** per host: t7 on one host is not t7 on another */
const viewOnlyKey = (profile: string) => `sacherd.terminal.viewonly.${profile}`;

// Desktop layout (Mac): there is no key bar (a Mac has its keys), so what its "more" key opened is opened
// from the pane's own menu instead.
const terminalMenus = new Map<string, () => void>();
export const openTerminalMenu = (address: string) => terminalMenus.get(address)?.();

/** A screen transition with no end event (no animation, an older navigator) counts as over after this.
 * Desktop (Mac): screens change with no animation, so at once. */
const SETTLE_MS = isDesktop ? 0 : 650;
type Transitions = { addListener(type: "transitionStart" | "transitionEnd", cb: (e: { data?: { closing?: boolean } }) => void): () => void };

/**
 * Where the terminal goes on a screen. Empty: the pool draws the terminal over it, while this screen is the
 * one in front, its transition is over and `active` (the Terminal tab is the one picked). During a push, a
 * pop or a swipe back the terminal is hidden, so it never floats over another screen.
 */
export function TerminalSlot({ address, active }: { address: string; session: HerdrSession; active: boolean }) {
  const t = useTheme();
  const focused = useIsFocused();
  const navigation = useNavigation() as unknown as Transitions;
  const [slot] = useState(newSlot);
  const box = useRef<HostInstance>(null);

  const [settled, setSettled] = useState(false);
  if (!focused && settled) setSettled(false);
  useEffect(() => {
    if (!focused) return;
    const timer = setTimeout(() => setSettled(true), SETTLE_MS);
    const subs = [
      navigation.addListener("transitionEnd", (e) => !e.data?.closing && setSettled(true)),
      navigation.addListener("transitionStart", (e) => e.data?.closing && setSettled(false)),
    ];
    return () => {
      clearTimeout(timer);
      subs.forEach((off) => off());
    };
  }, [focused, navigation]);

  const visible = active && focused && settled;
  /** false once hidden: a measure still on its way must not show the terminal again */
  const live = useRef(false);
  const measure = useCallback(() => {
    box.current?.measureInWindow((x: number, y: number, width: number, height: number) => {
      if (live.current && width > 0 && height > 0) showTerminal(slot, address, { x, y, width, height });
    });
  }, [slot, address]);

  useEffect(() => {
    if (!visible) return;
    live.current = true;
    measure();
    // once more when everything has come to rest (a transition's last frames, a late layout)
    const again = setTimeout(measure, 300);
    const later = () => setTimeout(measure, 60);
    const subs = [Keyboard.addListener("keyboardDidShow", measure), Keyboard.addListener("keyboardDidHide", measure), Dimensions.addEventListener("change", later)];
    return () => {
      live.current = false;
      clearTimeout(again);
      subs.forEach((s) => s.remove());
      hideTerminal(slot);
    };
  }, [visible, measure, slot]);

  // collapsable={false}: Android must keep this view, or there is nothing to measure
  return <View ref={box} collapsable={false} onLayout={visible ? measure : undefined} style={{ flex: 1, backgroundColor: t.colors.background }} />;
}

/** The pool itself: once at the root, after the navigator. Emptied when the session changes or closes. */
export function TerminalPool() {
  const session = useSession();
  const world = useWorld();
  const profile = useSessionControl().profile?.id;

  // the key bar's macros: read once, written back on every change
  useEffect(() => {
    let loaded = false;
    getJson<Macro[]>(MACROS_KEY, []).then(
      (list) => {
        loaded = true;
        if (Array.isArray(list) && list.length) setMacros(list);
      },
      () => (loaded = true),
    );
    return subscribeMacros(() => loaded && setJson(MACROS_KEY, getMacros()).catch(() => {}));
  }, []);
  // which terminals are "view only", per host
  useEffect(() => {
    if (!profile) return;
    let loaded = false;
    setViewOnlyList([]);
    getJson<string[]>(viewOnlyKey(profile), []).then(
      (list) => {
        loaded = true;
        if (Array.isArray(list)) setViewOnlyList(list);
      },
      () => (loaded = true),
    );
    return subscribeViewOnly(() => loaded && setJson(viewOnlyKey(profile), getViewOnly()).catch(() => {}));
  }, [profile]);

  useEffect(() => clearTerminals, [session]);
  // a pooled terminal whose pane is gone (tab closed, machine removed) is dropped
  useEffect(() => {
    if (!world.connected) return;
    const there = new Set([...world.panes.map((p) => p.id), ...world.agents.map((a) => a.address)]);
    pruneTerminals((address) => there.has(address));
  }, [world]);

  const render = useCallback((p: PooledTerminal) => (session ? <Pooled session={session} {...p} /> : null), [session]);
  return (
    <>
      {session ? <TerminalPoolHost render={render} /> : null}
      <MacroEditor />
    </>
  );
}

function Pooled({ session, address, active, order }: PooledTerminal & { session: HerdrSession }) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const { termFontSize, haptics } = usePrefs();
  const term = useRef<TerminalHandle>(null);
  const viewOnly = useViewOnly(address);

  // the key bar's "more" key
  const more = () =>
    sheet({
      title: "Terminal",
      actions: [
        { label: "Search the scrollback", icon: Search, onPress: () => term.current?.openSearch() },
        { label: "Copy the last output", icon: Copy, hint: "What the last command printed", onPress: () => term.current?.copyLastOutput() },
        {
          label: viewOnly ? "Stop view only" : "View only",
          icon: viewOnly ? EyeOff : Eye,
          hint: viewOnly ? "This phone sizes the terminal again" : "Never resize the terminal for the other viewers",
          onPress: () => setViewOnly(address, !viewOnly),
        },
        ...(isDesktop ? [] : [{ label: "Key bar macros", icon: KeyboardIcon, onPress: openMacroEditor }]),
        { label: "Clear the scrollback", icon: Eraser, onPress: () => term.current?.clear() },
      ],
    });

  const moreRef = useRef(more);
  useEffect(() => {
    moreRef.current = more;
  });
  useEffect(() => {
    if (!isDesktop || !active) return;
    terminalMenus.set(address, () => moreRef.current());
    // no key bar to raise the keyboard with: the terminal shown takes the keys right away
    const id = viewOnly ? undefined : setTimeout(() => term.current?.focus(), 350);
    return () => {
      clearTimeout(id);
      terminalMenus.delete(address);
    };
  }, [address, active, viewOnly]);

  // a hardware keyboard: Cmd+1..9 = the pooled terminals, most recent first; Cmd+T = a new tab in this space
  const command = (c: TermCommand) => {
    if (c.k === "switch") {
      const to = pooledAddresses()[c.n - 1];
      if (to && to !== address) router.setParams({ address: to, view: "terminal" });
    } else if (c.k === "new-tab" && isDesktop) {
      // the same as the tab strip's +: a new terminal tab, switched to (the native Cmd+T does it when the build has it)
      if (!nativeNewTab) newTab();
    } else if (c.k === "new-tab") {
      const w = session.world;
      const tab = w.agents.find((a) => a.address === address)?.tab ?? w.panes.find((p) => p.id === address)?.tab;
      const space = w.spaces.find((sp) => sp.tabs.some((tb) => tb.id === tab));
      if (space) void attempt("New tab", () => session.do({ command: "tab.new", args: { space: space.id } })).then(() => toast("New tab opened", "ok"));
    }
  };

  // Paste with an image on the clipboard: send it beside the terminal, type its path (no Enter)
  const pasteImage = useCallback(async () => {
    const img = await clipboardImage();
    if (!img) return null;
    try {
      return await session.put(address, img.name, img.bytes);
    } catch (e) {
      toast(`Paste: ${e instanceof Error ? e.message : String(e)}`);
      return null;
    }
  }, [session, address]);

  // paths queued by other screens (Files > "Insert path into the terminal")
  const insertKey = useChatKey(session, address);
  const queued = useTerminalInserts(insertKey);
  useEffect(() => {
    if (!active || !queued) return;
    const id = setTimeout(() => {
      for (const path of takeTerminalInserts(insertKey)) term.current?.insertPath(path);
    }, 400);
    return () => clearTimeout(id);
  }, [active, queued, insertKey]);

  return (
    <TerminalView
      ref={term}
      session={session}
      address={address}
      active={active}
      // hidden in the pool: still attached, so its screen is current when it is shown again
      attached
      viewOnly={viewOnly}
      onMore={more}
      onCommand={command}
      scrollback={POOL_SCROLLBACK}
      // after the app was in the background the hidden ones attach again one by one, most recent first
      resumeDelay={1500 + order * 800}
      colors={t.colors}
      fontSize={termFontSize}
      onFontSizeChange={(size, final) => final && setPrefs({ termFontSize: size })}
      onPasteImage={pasteImage}
      bottomInset={insets.bottom}
      keyBar={!isDesktop}
      wheel={isDesktop}
      keyFont={font.monoMedium}
      haptics={haptics}
      style={{ flex: 1 }}
    />
  );
}
