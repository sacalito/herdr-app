// The current HerdrSession and the profile it belongs to. Screens read the session with useSession(),
// its live world with useWorld(), its connection state with useSessionState().
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import type { HerdrSession, Profile, SessionState, World } from "../core/contract";
import { setPrefs } from "./prefs";
import { loadSecrets, profileById, saveProfile } from "./profiles";
import { ProtectedReadError } from "./storage";
import { openSession } from "./wiring";

type Ctx = {
  session: HerdrSession | null;
  profile: Profile | null;
  /** opens a session for this profile (closing the one open) */
  open(profile: Profile): Promise<void>;
  /** closes and opens the same profile again (pull to refresh, Retry) */
  reconnect(): Promise<void>;
  close(): void;
  /** the profile that could not be opened because its key stayed locked or is gone, and why */
  locked: { profile: Profile; kind: "cancelled" | "invalidated" | "failed"; message: string } | null;
};

const SessionContext = createContext<Ctx | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const [current, setCurrent] = useState<{ session: HerdrSession; profile: Profile } | null>(null);
  const [locked, setLocked] = useState<Ctx["locked"]>(null);
  const ref = useRef(current);
  const lockedRef = useRef(locked);
  useEffect(() => {
    ref.current = current;
    lockedRef.current = locked;
  }, [current, locked]);

  const open = useCallback(async (profile: Profile) => {
    ref.current?.session.close();
    setPrefs({ lastProfile: profile.id });
    let secrets;
    try {
      // asks Face ID / fingerprint: every connect does
      secrets = await loadSecrets(profile.id);
    } catch (e) {
      setCurrent(null);
      setLocked({ profile, kind: e instanceof ProtectedReadError ? e.kind : "failed", message: e instanceof Error ? e.message : String(e) });
      return;
    }
    setLocked(null);
    const session = openSession(profile, secrets);
    // development only: reach the session from the debugger (the preview screenshots use it)
    if (__DEV__) (globalThis as { __sacherdSession?: HerdrSession }).__sacherdSession = session;
    setCurrent({ session, profile });
  }, []);

  const close = useCallback(() => {
    ref.current?.session.close();
    setCurrent(null);
    setLocked(null);
    setPrefs({ lastProfile: null });
  }, []);

  const reconnect = useCallback(async () => {
    const profile = ref.current?.profile ?? lockedRef.current?.profile;
    if (profile) await open(profile);
  }, [open]);

  useEffect(() => () => ref.current?.session.close(), []);

  // first connect: remember the host key this host showed, so a later change is caught
  useEffect(() => {
    if (!current) return;
    const { session, profile } = current;
    const save = () => {
      const saved = profileById(profile.id);
      if (session.hostKey && saved && saved.id !== "demo" && !saved.hostKey) saveProfile({ ...saved, hostKey: session.hostKey }).catch(() => {});
    };
    save();
    return session.subscribe(save);
  }, [current]);

  const value = useMemo<Ctx>(
    () => ({ session: current?.session ?? null, profile: current?.profile ?? null, open, reconnect, close, locked }),
    [current, open, reconnect, close, locked],
  );
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSessionControl(): Ctx {
  const ctx = useContext(SessionContext);
  if (!ctx) throw new Error("SessionProvider is missing");
  return ctx;
}

/** The open session, or null on the screens shown before one is open. */
export const useSession = () => useSessionControl().session;

const EMPTY_WORLD: World = { machines: [], spaces: [], agents: [], panes: [], connected: false };
const CLOSED: SessionState = { kind: "closed" };
const noSub = () => () => {};

/** Re-renders on every change of the session's world. */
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
