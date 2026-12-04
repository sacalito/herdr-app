// The terminal pool: the last terminals shown (4 on a phone, 10 on a tablet) stay alive (WebView + xterm + stream), so going back to one
// is instant. Like herdr-web, which keeps its last 10 tabs mounted, hidden at full size (web/App.tsx).
//
// One layer over the whole app (<TerminalPoolHost />, at the root, after the navigator) holds every pooled
// terminal. A screen does not render a terminal: it draws an empty slot and says "show address X in this
// rectangle" (showTerminal); the host puts that terminal exactly over the slot. The others stay where they
// were last shown, invisible and untouchable.
import { useState, useSyncExternalStore, type ReactNode } from "react";
import { Dimensions, Platform, StyleSheet, View, type HostInstance } from "react-native";

/** How many terminals stay alive: 4 on a phone, 10 on a tablet. Each is a WebView: on iOS its own process,
 * roughly 40-60 MB with xterm loaded, plus its scrollback (about 1 KB a line at phone width: 5 MB for 5000 lines). */
export const POOL_MAX_PHONE = 4;
export const POOL_MAX_TABLET = 10;
function isTablet(): boolean {
  if (Platform.OS === "ios") return Platform.isPad;
  const { width, height } = Dimensions.get("window");
  return Math.min(width, height) >= 600;
}
let poolMax: number | null = null;
export const getPoolMax = () => poolMax ?? (isTablet() ? POOL_MAX_TABLET : POOL_MAX_PHONE);
/** A setting: how many terminals to keep (1-10); null = by device. Extra ones are dropped at once, oldest first. */
export function setPoolMax(n: number | null) {
  poolMax = n === null ? null : Math.min(POOL_MAX_TABLET, Math.max(1, Math.round(n)));
  const entries = trim(pool.entries, pool.shown?.address);
  if (entries.length !== pool.entries.length) set({ ...pool, entries });
}
/** Drops the least recently shown entries past the limit, never `keep`. */
function trim(entries: Entry[], keep: string | undefined): Entry[] {
  while (entries.length > getPoolMax()) {
    const oldest = entries.reduce((a, b) => (b.address !== keep && (a.address === keep || b.used < a.used) ? b : a));
    entries = entries.filter((e) => e !== oldest);
  }
  return entries;
}
/** The pooled terminals, most recently shown first (Cmd+1..9). */
export const pooledAddresses = () => [...pool.entries].sort((a, b) => b.used - a.used).map((e) => e.address);
/** xterm scrollback of a pooled terminal (a lone TerminalView keeps 10000). */
export const POOL_SCROLLBACK = 5000;

/** In window coordinates (measureInWindow). */
export type PoolRect = { x: number; y: number; width: number; height: number };
type Entry = { address: string; rect: PoolRect; used: number };
type Pool = { entries: Entry[]; shown: { slot: number; address: string } | null };

let pool: Pool = { entries: [], shown: null };
let clock = 0;
/** The rectangle the last shown terminal had: preloaded ones are made at it (a Mac's panes are all one size). */
let lastRect: PoolRect | null = null;
/** Terminals to open hidden before anyone asks for them (desktop: every tab of the space shown), first first. */
let wanted: string[] = [];
let preloadTimer: ReturnType<typeof setTimeout> | null = null;
/** one preloaded terminal at a time: each is a WebView + xterm + a stream to start */
const PRELOAD_GAP_MS = 400;
const listeners = new Set<() => void>();
function set(next: Pool) {
  pool = next;
  for (const fn of listeners) fn();
}
const subscribe = (fn: () => void) => (listeners.add(fn), () => void listeners.delete(fn));
const sameRect = (a: PoolRect, b: PoolRect) => a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;

/** A slot id for one placeholder on one screen. */
let slots = 0;
export const newSlot = () => ++slots;

/** Shows `address` over `rect`, for the slot that asks. The least recently shown terminal is dropped past the pool's size. */
export function showTerminal(slot: number, address: string, rect: PoolRect) {
  const old = pool.entries.find((e) => e.address === address);
  const same = pool.shown?.slot === slot && pool.shown.address === address;
  lastRect = rect;
  if (old && same && sameRect(old.rect, rect)) return;
  // entries keep their order (new ones at the end): the native views are never moved, only added and removed
  const entries = trim(old ? pool.entries.map((e) => (e === old ? { ...e, rect, used: same ? e.used : ++clock } : e)) : [...pool.entries, { address, rect, used: ++clock }], address);
  set({ entries, shown: { slot, address } });
  // a wanted one dropped to make room for this one comes back once there is room again
  preloadSoon(PRELOAD_GAP_MS);
}

/**
 * Keeps these terminals open, hidden, before they are shown (desktop: every tab of the space shown), so the
 * first click on one shows it at once. Added one by one, after a terminal was shown once (their size), up to
 * the pool's size; to make room only a terminal that is neither shown nor wanted is dropped. [] = none.
 */
export function preloadTerminals(addresses: string[]) {
  wanted = addresses;
  preloadSoon(0);
}

function preloadSoon(ms: number) {
  if (preloadTimer || !wanted.length) return;
  preloadTimer = setTimeout(() => {
    preloadTimer = null;
    preloadOne();
  }, ms);
}

function preloadOne() {
  const rect = lastRect;
  const missing = wanted.find((a) => !pool.entries.some((e) => e.address === a));
  if (!rect || !missing) return;
  let entries = pool.entries;
  if (entries.length >= getPoolMax()) {
    const spare = entries.filter((e) => e.address !== pool.shown?.address && !wanted.includes(e.address)).sort((a, b) => a.used - b.used)[0];
    if (!spare) return;
    entries = entries.filter((e) => e !== spare);
  }
  // used 0: never shown, so first to go and last for Cmd+1..9
  set({ ...pool, entries: [...entries, { address: missing, rect, used: 0 }] });
  preloadSoon(PRELOAD_GAP_MS);
}

/** The slot went away (other tab, other screen, a transition started). Only the slot that is shown can hide. */
export function hideTerminal(slot: number) {
  if (pool.shown?.slot === slot) set({ ...pool, shown: null });
}

/** Drops the pooled terminals that `keep` refuses (their pane is gone). The shown one stays: its screen says so itself. */
export function pruneTerminals(keep: (address: string) => boolean) {
  const entries = pool.entries.filter((e) => e.address === pool.shown?.address || keep(e.address));
  if (entries.length !== pool.entries.length) set({ ...pool, entries });
}

/** Drops them all (another session, disconnect). */
export function clearTerminals() {
  if (pool.entries.length || pool.shown) set({ entries: [], shown: null });
  preloadSoon(PRELOAD_GAP_MS);
}

export type PooledTerminal = {
  address: string;
  /** on screen now: interactive, and the only one that may size or focus the shared terminal */
  active: boolean;
  /** 0 = most recently shown; hidden ones attach again in this order after the app was in the background */
  order: number;
};

/**
 * The layer the pooled terminals live in. Render it once at the root, after the navigator (so it draws over
 * the screens) and under anything that must cover it (lock screen, modals).
 * `render` returns the TerminalView for one pooled terminal: give it `attached`, and `active` from the argument.
 */
export function TerminalPoolHost({ render }: { render: (terminal: PooledTerminal) => ReactNode }) {
  const { entries, shown } = useSyncExternalStore(subscribe, () => pool, () => pool);
  // slots are measured in window coordinates; this layer may not start at the window's corner
  const [layer, setLayer] = useState<HostInstance | null>(null);
  const [origin, setOrigin] = useState({ x: 0, y: 0 });
  const byUse = [...entries].sort((a, b) => b.used - a.used);

  return (
    <View
      ref={setLayer}
      pointerEvents="box-none"
      style={StyleSheet.absoluteFill}
      onLayout={() => layer?.measureInWindow((x: number, y: number) => setOrigin((o) => (o.x === x && o.y === y ? o : { x, y })))}
    >
      {entries.map((e) => {
        const on = shown?.address === e.address;
        return (
          <View
            key={e.address}
            // hidden = kept at its last size (xterm keeps its columns), invisible, out of reach of touches and VoiceOver
            pointerEvents={on ? "auto" : "none"}
            accessibilityElementsHidden={!on}
            importantForAccessibility={on ? "auto" : "no-hide-descendants"}
            style={{ position: "absolute", left: e.rect.x - origin.x, top: e.rect.y - origin.y, width: e.rect.width, height: e.rect.height, opacity: on ? 1 : 0 }}
          >
            {render({ address: e.address, active: on, order: byUse.indexOf(e) })}
          </View>
        );
      })}
    </View>
  );
}
