// The open HerdrSessions and the profiles they belong to. One is "active": the host the pushed screens
// (pane, space, files, settings) work on; screens read it with useSession(), its live world with useWorld(),
// its connection state with useSessionState(). Profiles marked "Keep connected" stay open next to it, and
// Home shows them all together (useHosts()).
//
// Also here, because it is per session: the instant start (a snapshot saved per profile and handed to the
// next session, snapshots.ts), wake() when the app comes back, and the host key saved on first connect.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { AppState } from "react-native";
import type { HerdrSession, Profile, SessionState, World } from "../core/contract";
import { prefs, setPrefs } from "./prefs";
import { resumeOutbox } from "./chat/store";
import { DEMO_PROFILE, loadSecrets, profileById, saveProfile } from "./profiles";
import { readSnapshot, writeSnapshot } from "./snapshots";
import { ProtectedReadError } from "./storage";
import { openSession, realSessionsWired } from "./wiring";

export type HostEntry = { profile: Profile; session: HerdrSession };
type Locked = { profile: Profile; kind: "cancelled" | "invalidated" | "failed"; message: string };

type Ctx = {
  /** the active session and its profile */
  session: HerdrSession | null;
  profile: Profile | null;
  /** every open session: the active one and the ones kept connected, in the order they were opened */
  entries: HostEntry[];
  /** true while the app is still opening the host used last (cold start) */
  booting: boolean;
  /** opens a session for this profile (or takes the one already open) and makes it the active one;
   *  the session that was active closes, unless its profile is kept connected */
  open(profile: Profile): Promise<void>;
  /** makes an open profile the active one; false when it is not open */
  focus(profileId: string): boolean;
  /** "Keep connected": on = connect it now and keep it next to the active one; off = close it unless it is active */
  setKeep(profileId: string, on: boolean): Promise<void>;
  /** closes and opens a profile again (Retry); the active one when no id is given */
  reconnect(profileId?: string): Promise<void>;
  /** closes one profile's session (the active one when no id is given); another open one becomes active */
  close(profileId?: string): void;
  /** the profile that could not be opened because its key stayed locked or is gone, and why */
  locked: Locked | null;
};

const SessionContext = createContext<Ctx | null>(null);

/** Save a snapshot this long after the last change. */
const SNAPSHOT_DEBOUNCE_MS = 5_000;
const dead = (s: HerdrSession) => s.state.kind === "failed" || s.state.kind === "closed";
const keeps = (id: string) => prefs().keepConnected.includes(id);
/** the profile a cold start opens: the one used last, else the first one kept connected */
function firstProfile(): Profile | undefined {
  const last = prefs().lastProfile;
  return (last ? profileById(last) : undefined) ?? prefs().keepConnected.map(profileById).find((p) => !!p);
}

function saveSnapshot({ profile, session }: HostEntry) {
  if (profile.id === DEMO_PROFILE.id || !realSessionsWired()) return;
  // the chats' copies: whatever the link is doing
  try {
    session.flush?.();
  } catch {}
  // only what a live connection showed: a half-built or lost world must not replace a good one
  if (session.state.kind !== "connected" || !session.world.connected) return;
  if (typeof (session as Partial<HerdrSession>).snapshot !== "function") return;
  try {
    writeSnapshot(profile.id, session.snapshot());
  } catch {}
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const [entries, setEntries] = useState<HostEntry[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [locked, setLocked] = useState<Locked | null>(null);
  const [booting, setBooting] = useState(() => !!firstProfile());
  // the same, readable at once by the callbacks (a state update lands a render later)
  const live = useRef<{ entries: HostEntry[]; activeId: string | null; locked: Locked | null }>({ entries: [], activeId: null, locked: null });

  const commit = useCallback((next: { entries?: HostEntry[]; activeId?: string | null; locked?: Locked | null }) => {
    if (next.entries) setEntries((live.current.entries = next.entries));
    if (next.activeId !== undefined) setActiveId((live.current.activeId = next.activeId));
    if (next.locked !== undefined) setLocked((live.current.locked = next.locked));
  }, []);

  /** closes every session that is neither active nor kept connected */
  const prune = useCallback(() => {
    const { entries: all, activeId: active } = live.current;
    const stay = all.filter((e) => e.profile.id === active || keeps(e.profile.id));
    if (stay.length === all.length) return;
    for (const e of all) if (!stay.includes(e)) e.session.close();
    commit({ entries: stay });
  }, [commit]);

  /** A fresh session for this profile, in place of the one it had. Throws when its key cannot be read. */
  const connect = useCallback(
    async (profile: Profile): Promise<HostEntry> => {
      // asks Face ID / fingerprint: every connect does
      const secrets = await loadSecrets(profile.id);
      const entry: HostEntry = { profile, session: openSession(profile, secrets, profile.id === DEMO_PROFILE.id ? null : readSnapshot(profile.id)) };
      const before = live.current.entries;
      const old = before.find((e) => e.profile.id === profile.id);
      old?.session.close();
      commit({ entries: old ? before.map((e) => (e === old ? entry : e)) : [...before, entry] });
      // messages written while offline (saved on the phone) go out once this host is connected
      if (profile.id !== DEMO_PROFILE.id) resumeOutbox(profile.id, entry.session);
      return entry;
    },
    [commit],
  );

  /** `fresh`: a new session even when one is open (Retry) */
  const activate = useCallback(
    async (profile: Profile, fresh: boolean) => {
      setPrefs({ lastProfile: profile.id });
      const have = live.current.entries.find((e) => e.profile.id === profile.id);
      if (fresh || !have || dead(have.session)) {
        try {
          await connect(profile);
        } catch (e) {
          commit({ activeId: null, locked: { profile, kind: e instanceof ProtectedReadError ? e.kind : "failed", message: e instanceof Error ? e.message : String(e) } });
          prune();
          return;
        }
      }
      commit({ activeId: profile.id, locked: null });
      prune();
    },
    [connect, commit, prune],
  );
  const open = useCallback((profile: Profile) => activate(profile, false), [activate]);

  const focus = useCallback(
    (profileId: string) => {
      if (!live.current.entries.some((e) => e.profile.id === profileId)) return false;
      if (live.current.activeId !== profileId) {
        setPrefs({ lastProfile: profileId });
        commit({ activeId: profileId, locked: null });
        prune();
      }
      return true;
    },
    [commit, prune],
  );

  const close = useCallback(
    (profileId?: string) => {
      const { entries: all, activeId: active } = live.current;
      const id = profileId ?? active;
      const gone = all.find((e) => e.profile.id === id);
      gone?.session.close();
      const rest = all.filter((e) => e !== gone);
      if (id === active || !active) {
        const next = rest[0]?.profile.id ?? null;
        setPrefs({ lastProfile: next });
        commit({ entries: rest, activeId: next, locked: null });
      } else commit({ entries: rest });
    },
    [commit],
  );

  const reconnect = useCallback(
    async (profileId?: string) => {
      const { entries: all, activeId: active, locked: stuck } = live.current;
      const id = profileId ?? active ?? stuck?.profile.id;
      const profile = all.find((e) => e.profile.id === id)?.profile ?? (stuck?.profile.id === id ? stuck?.profile : undefined);
      if (!profile) return;
      if (id === active || stuck?.profile.id === id) await activate(profile, true);
      else await connect(profile).catch(() => {});
    },
    [activate, connect],
  );

  const setKeep = useCallback(
    async (profileId: string, on: boolean) => {
      const list = prefs().keepConnected.filter((x) => x !== profileId);
      setPrefs({ keepConnected: on ? [...list, profileId] : list });
      if (!on) return prune();
      const profile = profileById(profileId);
      if (profile && !live.current.entries.some((e) => e.profile.id === profileId)) await connect(profile);
    },
    [connect, prune],
  );

  // cold start: the host used last, then the others kept connected, one key prompt after the other
  useEffect(() => {
    let stop = false;
    (async () => {
      const first = firstProfile();
      if (first) await open(first);
      setBooting(false);
      for (const id of prefs().keepConnected) {
        const p = profileById(id);
        if (stop || !p || p.id === first?.id) continue;
        await connect(p).catch(() => {});
      }
    })();
    const opened = live.current;
    return () => {
      stop = true;
      // the root is going away: whatever is open by then closes
      for (const e of opened.entries) e.session.close();
    };
    // once: open / connect never change
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // first connect: remember the host key each host showed, so a later change is caught
  useEffect(() => {
    const offs = entries.map(({ session, profile }) => {
      const save = () => {
        const saved = profileById(profile.id);
        if (session.hostKey && saved && saved.id !== DEMO_PROFILE.id && !saved.hostKey) saveProfile({ ...saved, hostKey: session.hostKey }).catch(() => {});
      };
      save();
      return session.subscribe(save);
    });
    return () => offs.forEach((off) => off());
  }, [entries]);

  // instant start: save what each session shows a few seconds after it changed, and when the app is left
  useEffect(() => {
    const timers = new Map<HostEntry, ReturnType<typeof setTimeout>>();
    const offs = entries.map((entry) =>
      entry.session.subscribe(() => {
        if (timers.has(entry)) return;
        timers.set(
          entry,
          setTimeout(() => {
            timers.delete(entry);
            saveSnapshot(entry);
          }, SNAPSHOT_DEBOUNCE_MS),
        );
      }),
    );
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active") {
        // back in front: check every link now, redial at once if it died while the phone slept
        for (const e of entries) {
          if (typeof (e.session as Partial<HerdrSession>).wake === "function") e.session.wake();
          // what may have arrived before the phone slept is looked for now
          if (e.profile.id !== DEMO_PROFILE.id) resumeOutbox(e.profile.id, e.session);
        }
        return;
      }
      for (const [entry, timer] of timers) {
        clearTimeout(timer);
        timers.delete(entry);
        saveSnapshot(entry);
      }
      if (state === "background") entries.forEach(saveSnapshot);
    });
    return () => {
      offs.forEach((off) => off());
      sub.remove();
      for (const timer of timers.values()) clearTimeout(timer);
    };
  }, [entries]);

  const current = entries.find((e) => e.profile.id === activeId) ?? null;
  // development only: reach the session from the debugger (the preview screenshots use it)
  useEffect(() => {
    if (__DEV__) (globalThis as { __sacherdSession?: HerdrSession | null }).__sacherdSession = current?.session ?? null;
  }, [current]);

  const value = useMemo<Ctx>(
    () => ({ session: current?.session ?? null, profile: current?.profile ?? null, entries, booting, open, focus, setKeep, reconnect, close, locked }),
    [current, entries, booting, open, focus, setKeep, reconnect, close, locked],
  );
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSessionControl(): Ctx {
  const ctx = useContext(SessionContext);
  if (!ctx) throw new Error("SessionProvider is missing");
  return ctx;
}

/** The active session, or null on the screens shown before one is open. */
export const useSession = () => useSessionControl().session;

const EMPTY_WORLD: World = { machines: [], spaces: [], agents: [], panes: [], connected: false };
const CLOSED: SessionState = { kind: "closed" };
const noSub = () => () => {};

/** Re-renders on every change of the active session's world. */
export function useWorld(): World {
  const session = useSession();
  return useSyncExternalStore(
    session ? (fn) => session.subscribe(fn) : noSub,
    () => session?.world ?? EMPTY_WORLD,
    () => EMPTY_WORLD,
  );
}

export function useSessionState(): SessionState {
  const session = useSession();
  return useSyncExternalStore(
    session ? (fn) => session.subscribe(fn) : noSub,
    () => session?.state ?? CLOSED,
    () => CLOSED,
  );
}

/** One open host as Home draws it. */
export type HostView = HostEntry & { world: World; state: SessionState; active: boolean };

/** Every open host with its live world and state, the active one first. Re-renders when any of them changes. */
export function useHosts(): HostView[] {
  const { entries, profile } = useSessionControl();
  const activeId = profile?.id ?? null;
  const cache = useRef<HostView[]>([]);
  const subscribe = useCallback(
    (fn: () => void) => {
      const offs = entries.map((e) => e.session.subscribe(fn));
      return () => offs.forEach((off) => off());
    },
    [entries],
  );
  const get = useCallback(() => {
    const prev = cache.current;
    const ordered = [...entries].sort((a, b) => Number(b.profile.id === activeId) - Number(a.profile.id === activeId));
    let same = prev.length === ordered.length;
    const next = ordered.map((e, i) => {
      const was = prev[i];
      const active = e.profile.id === activeId;
      if (was && was.session === e.session && was.profile === e.profile && was.world === e.session.world && was.state === e.session.state && was.active === active) return was;
      same = false;
      return { ...e, world: e.session.world, state: e.session.state, active };
    });
    if (!same) cache.current = next;
    return cache.current;
  }, [entries, activeId]);
  return useSyncExternalStore(subscribe, get, get);
}
