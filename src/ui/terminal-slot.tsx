// The ONE import of the terminal. Terminals live in a pool at the root (<TerminalPool />, src/terminal's
// TerminalPoolHost): the last 10 shown stay alive, so going back to one is instant. The pane screen draws
// <TerminalSlot />, an empty box that tells the pool "show this terminal over me"; the pool's
// <TerminalView> gets the app's theme, fonts, saved font size and the image paste here.
// (The web preview uses terminal-slot.web.tsx: a WebView does not exist there.)
import { useIsFocused, useNavigation } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { Dimensions, Keyboard, View, type HostInstance } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { HerdrSession } from "../core/contract";
import { POOL_SCROLLBACK, TerminalPoolHost, TerminalView, clearTerminals, hideTerminal, newSlot, pruneTerminals, showTerminal, type PooledTerminal, type TerminalHandle } from "../terminal";
import { clipboardImage } from "./chat/attach";
import { takeTerminalInserts, useTerminalInserts } from "./drafts";
import { toast } from "./overlay";
import { setPrefs, usePrefs } from "./prefs";
import { useSession, useWorld } from "./session-context";
import { font, useTheme } from "./theme";

/** A screen transition with no end event (no animation, an older navigator) counts as over after this. */
const SETTLE_MS = 650;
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

  useEffect(() => clearTerminals, [session]);
  // a pooled terminal whose pane is gone (tab closed, machine removed) is dropped
  useEffect(() => {
    if (!world.connected) return;
    const there = new Set([...world.panes.map((p) => p.id), ...world.agents.map((a) => a.address)]);
    pruneTerminals((address) => there.has(address));
  }, [world]);

  const render = useCallback((p: PooledTerminal) => (session ? <Pooled session={session} {...p} /> : null), [session]);
  if (!session) return null;
  return <TerminalPoolHost render={render} />;
}

function Pooled({ session, address, active, order }: PooledTerminal & { session: HerdrSession }) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const { termFontSize, haptics } = usePrefs();
  const term = useRef<TerminalHandle>(null);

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
  const queued = useTerminalInserts(address);
  useEffect(() => {
    if (!active || !queued) return;
    const id = setTimeout(() => {
      for (const path of takeTerminalInserts(address)) term.current?.insertPath(path);
    }, 400);
    return () => clearTimeout(id);
  }, [active, queued, address]);

  return (
    <TerminalView
      ref={term}
      session={session}
      address={address}
      active={active}
      // hidden in the pool: still attached, so its screen is current when it is shown again
      attached
      scrollback={POOL_SCROLLBACK}
      // after the app was in the background the hidden ones attach again one by one, most recent first
      resumeDelay={1500 + order * 800}
      colors={t.colors}
      fontSize={termFontSize}
      onFontSizeChange={(size, final) => final && setPrefs({ termFontSize: size })}
      onPasteImage={pasteImage}
      bottomInset={insets.bottom}
      keyFont={font.monoMedium}
      haptics={haptics}
      style={{ flex: 1 }}
    />
  );
}
