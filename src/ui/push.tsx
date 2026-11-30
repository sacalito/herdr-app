// Push: "notify me when an agent needs me or is done", also while the app is closed.
//
// The phone asks the system for its own push token (APNs on iOS, FCM on Android; no Expo push service) and
// hands it to every connected host with session.registerPush(); the host's sender (herdr-web) pushes when an
// agent turns Needs you / Done. A push carries the agent's terminal address in its data:
//   tap            -> that agent's pane opens
//   Approve / Deny -> the prompt's option is picked (feed.choose)
//   Reply          -> the typed text is sent (as the prompt's "tell it what to do instead", else a message)
// The categories and action ids are the native side's (targets/notifications.ts). Everything here also works
// with a local notification: Settings > Notifications > "Send a test notification".
import * as Device from "expo-device";
import * as Notifications from "expo-notifications";
import { router } from "expo-router";
import { useEffect, useRef, useSyncExternalStore } from "react";
import { AppState, Platform } from "react-native";
import { ACTION, CATEGORY_DONE, CATEGORY_PROMPT, registerNotificationCategories } from "../../targets/notifications";
import type { ChatFeed, HerdrSession } from "../core/contract";
import { lookingAt } from "./looking";
import { useNav } from "./nav";
import { toast } from "./overlay";
import { setPrefs, usePrefs } from "./prefs";
import { DEMO_PROFILE } from "./profiles";
import { useHosts, type HostView } from "./session-context";

export const pushSupported = Platform.OS === "ios" || Platform.OS === "android";
const CHANNEL = "agents";
/** Notifications.AndroidImportance.HIGH (heads-up, with sound) */
const IMPORTANCE_HIGH = 6 as Notifications.AndroidImportance;
/** an Approve / Deny / Reply waits this long for the host to be connected and the prompt to be read */
const ACT_WAIT_MS = 20_000;
/** an answer older than this is dropped instead of sent late (the agent may be asking something else by then) */
const ACT_MAX_AGE_MS = 120_000;

// ---------------------------------------------------------------------------------------------
// What Settings shows.

export type PushStatus = {
  /** null = not asked yet */
  permission: "granted" | "denied" | null;
  token: string | null;
  /** why there is no token (no push entitlement in this build, no Google services...) */
  tokenError: string | null;
  /** per profile id: true = this phone is registered on that host; a string = why not */
  hosts: Record<string, true | string>;
};

let status: PushStatus = { permission: null, token: null, tokenError: null, hosts: {} };
const listeners = new Set<() => void>();
function set(patch: Partial<PushStatus>) {
  status = { ...status, ...patch };
  for (const fn of listeners) fn();
}
const subscribe = (fn: () => void) => (listeners.add(fn), () => void listeners.delete(fn));
export const usePushStatus = () => useSyncExternalStore(subscribe, () => status, () => status);

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

async function readPermission(ask: boolean): Promise<boolean> {
  if (!pushSupported) return false;
  try {
    let p = await Notifications.getPermissionsAsync();
    if (!p.granted && ask && p.canAskAgain !== false) p = await Notifications.requestPermissionsAsync({ ios: { allowAlert: true, allowBadge: true, allowSound: true } });
    set({ permission: p.granted ? "granted" : p.canAskAgain === false || ask ? "denied" : null });
    return p.granted;
  } catch {
    return false;
  }
}

async function readToken(): Promise<string | null> {
  try {
    const t = await Notifications.getDevicePushTokenAsync();
    const token = typeof t.data === "string" ? t.data : null;
    set({ token, tokenError: token ? null : "The system gave no push token." });
    return token;
  } catch (e) {
    set({ token: null, tokenError: message(e) });
    return null;
  }
}

/** which token each session got, so a host is told once per token (and again when the token changes) */
const told = new WeakMap<HerdrSession, string>();

async function register(host: HostView, token: string) {
  const { session, profile } = host;
  if (profile.id === DEMO_PROFILE.id || host.state.kind !== "connected" || told.get(session) === token) return;
  if (typeof (session as Partial<HerdrSession>).registerPush !== "function") return;
  told.set(session, token);
  try {
    await session.registerPush({ platform: Platform.OS === "ios" ? "ios" : "android", token, name: Device.deviceName ?? Device.modelName ?? "Phone" });
    set({ hosts: { ...status.hosts, [profile.id]: true } });
  } catch (e) {
    told.delete(session);
    set({ hosts: { ...status.hosts, [profile.id]: message(e) } });
  }
}

/** The switch in Settings. On: asks the permission, then every connected host gets this phone's token. */
export async function setPush(on: boolean): Promise<boolean> {
  if (!on) {
    setPrefs({ push: false });
    return true;
  }
  if (!pushSupported) {
    toast("Notifications need the phone app.", "info");
    return false;
  }
  if (!(await readPermission(true))) {
    toast("Notifications are turned off for Sac Herd in the phone's Settings.");
    return false;
  }
  setPrefs({ push: true });
  await readToken();
  return true;
}

/** A local notification shaped like the real push, with its buttons, a few seconds from now. */
export async function sendTestNotification(hosts: HostView[]): Promise<void> {
  if (!pushSupported) return toast("Notifications need the phone app.", "info");
  if (!(await readPermission(true))) return toast("Notifications are turned off for Sac Herd in the phone's Settings.");
  const all = hosts.flatMap((host) => host.world.agents.map((agent) => ({ agent, host })));
  const pick = all.find((x) => x.agent.status === "blocked") ?? all[0];
  const blocked = !pick || pick.agent.status === "blocked";
  try {
    await Notifications.scheduleNotificationAsync({
      content: {
        title: pick ? `${pick.agent.spaceName} ${blocked ? "needs you" : "is done"}` : "An agent needs you",
        body: blocked ? "Test: it is asking before it runs a command." : "Test: it finished its turn.",
        data: pick ? { address: pick.agent.address, profile: pick.host.profile.id, test: true } : { test: true },
        categoryIdentifier: blocked ? CATEGORY_PROMPT : CATEGORY_DONE,
        sound: true,
      },
      trigger: { type: Notifications.SchedulableTriggerInputTypes.TIME_INTERVAL, seconds: 3, channelId: CHANNEL },
    });
    toast("Coming in 3 seconds. Leave the app to see it as it arrives when closed.", "info");
  } catch (e) {
    toast(`Test notification: ${message(e)}`);
  }
}

// ---------------------------------------------------------------------------------------------
// Answering from the notification.

type Answer = { action: "open" | "approve" | "deny" | "reply"; address: string; profile?: string; text?: string; at: number };

const YES = /^\W*(\d+[.)]\s*)?(yes|allow|approve|accept|proceed|continue|ok)\b/i;
const NO = /^\W*(\d+[.)]\s*)?(no|deny|reject|cancel|stop)\b/i;

function until(ok: () => boolean, sub: (fn: () => void) => () => void, ms: number): Promise<boolean> {
  if (ok()) return Promise.resolve(true);
  return new Promise((resolve) => {
    const done = (v: boolean) => {
      clearTimeout(timer);
      off();
      resolve(v);
    };
    const off = sub(() => ok() && done(true));
    const timer = setTimeout(() => done(ok()), ms);
  });
}

/** Does what the button said on that agent. Throws with a sentence for the user when it cannot. */
export async function answer(session: HerdrSession, a: Answer): Promise<void> {
  if (Date.now() - a.at > ACT_MAX_AGE_MS) throw new Error("That was too long ago. Open the agent to answer.");
  if (typeof (session as Partial<HerdrSession>).wake === "function") session.wake();
  if (!(await until(() => session.state.kind === "connected", (fn) => session.subscribe(fn), ACT_WAIT_MS))) throw new Error("Not connected to the host.");
  const feed: ChatFeed = session.chat(a.address);
  const sub = (fn: () => void) => feed.subscribe(fn);
  if (a.action === "reply") {
    const text = a.text?.trim();
    if (!text) return;
    // a prompt may still be open: then the text goes in as "no, do this instead"
    await until(() => !feed.loading, sub, 6_000);
    if (feed.prompt) await feed.choose(null, text);
    else await session.send(a.address, text);
    return;
  }
  if (!(await until(() => !!feed.prompt, sub, 10_000)) || !feed.prompt) throw new Error("It is not waiting for an answer any more.");
  const options = feed.prompt.options;
  const tell = feed.prompt.tellInsteadKeys?.join(" ");
  if (a.action === "approve") {
    const at = options.findIndex((o) => YES.test(o.label));
    await feed.choose(at < 0 ? 0 : at);
    return;
  }
  const at = options.findIndex((o) => NO.test(o.label) && o.keys.join(" ") !== tell);
  if (at >= 0) await feed.choose(at);
  else await session.keys(a.address, ["esc"]);
}

/** A failed answer has to be seen with the app closed too: it comes back as a notification. */
function report(what: string, e: unknown, address: string, profile?: string) {
  const text = `${what}: ${message(e)}`;
  if (AppState.currentState === "active") return toast(text);
  Notifications.scheduleNotificationAsync({ content: { title: "Sac Herd", body: text, data: { address, ...(profile ? { profile } : {}) } }, trigger: null }).catch(() => {});
}

/** The host a notification is about: the one it names, else the one that has this agent, else the active one. */
function hostFor(hosts: HostView[], a: Answer): HostView | undefined {
  return hosts.find((h) => h.profile.id === a.profile) ?? hosts.find((h) => h.world.agents.some((x) => x.address === a.address) || h.world.panes.some((p) => p.id === a.address)) ?? hosts.find((h) => h.active) ?? hosts[0];
}

function toAnswer(r: Notifications.NotificationResponse): Answer | null {
  const data = (r.notification.request.content.data ?? {}) as { address?: unknown; profile?: unknown };
  if (typeof data.address !== "string" || !data.address) return null;
  const id = r.actionIdentifier;
  const action = id === ACTION.approve ? "approve" : id === ACTION.deny ? "deny" : id === ACTION.reply ? "reply" : id === Notifications.DEFAULT_ACTION_IDENTIFIER ? "open" : null;
  if (!action) return null;
  return { action, address: data.address, profile: typeof data.profile === "string" ? data.profile : undefined, text: r.userText, at: Date.now() };
}

/** Once at the root, inside the session provider: listeners, token registration, answers. Draws nothing. */
export function PushBridge() {
  const hosts = useHosts();
  const { push } = usePrefs();
  const nav = useNav();
  const token = usePushStatus().token;
  // an answer that came before a session was open (the tap that started the app): done when one is
  const waiting = useRef<Answer | null>(null);
  const handled = useRef(new Set<string>());
  const latest = useRef({ hosts, nav });
  useEffect(() => {
    latest.current = { hosts, nav };
  }, [hosts, nav]);

  const run = (a: Answer) => {
    const host = hostFor(latest.current.hosts, a);
    if (!host) {
      waiting.current = a;
      return;
    }
    waiting.current = null;
    if (a.action === "open") {
      if (router.canDismiss()) router.dismissAll();
      setTimeout(() => latest.current.nav.pane(host.profile.id, a.address), 0);
      return;
    }
    answer(host.session, a).catch((e) => report(a.action === "approve" ? "Approve" : a.action === "deny" ? "Deny" : "Reply", e, a.address, host.profile.id));
  };
  const runRef = useRef(run);
  useEffect(() => {
    runRef.current = run;
  });

  useEffect(() => {
    if (!pushSupported) return;
    registerNotificationCategories().catch(() => {});
    if (Platform.OS === "android") Notifications.setNotificationChannelAsync(CHANNEL, { name: "Agents", description: "An agent needs you or is done", importance: IMPORTANCE_HIGH }).catch(() => {});
    // in the app: its own sounds already say it (alerts.ts), and the pane on screen needs no banner
    Notifications.setNotificationHandler({
      handleNotification: async (n) => {
        const data = (n.request.content.data ?? {}) as { address?: unknown; test?: unknown };
        const show = !data.address || data.address !== lookingAt();
        return { shouldShowBanner: show, shouldShowList: show, shouldPlaySound: !!data.test, shouldSetBadge: false };
      },
    });
    const take = (r: Notifications.NotificationResponse | null) => {
      if (!r) return;
      // identifier alone repeats on iOS (APNs collapse-id = the agent), so the delivery date makes each notification unique
      const key = `${r.notification.request.identifier}:${r.notification.date}:${r.actionIdentifier}`;
      if (handled.current.has(key)) return;
      handled.current.add(key);
      const a = toAnswer(r);
      if (a) runRef.current(a);
    };
    // the tap that started the app
    try {
      take(Notifications.getLastNotificationResponse());
      Notifications.clearLastNotificationResponse();
    } catch {}
    const subs = [Notifications.addNotificationResponseReceivedListener(take), Notifications.addPushTokenListener((t) => typeof t.data === "string" && set({ token: t.data, tokenError: null }))];
    return () => subs.forEach((s) => s.remove());
  }, []);

  // turned on: keep the permission state and the token current
  useEffect(() => {
    if (!pushSupported || !push) return;
    readPermission(false).then((ok) => {
      if (ok) void readToken();
    });
  }, [push]);

  // every connected host knows this phone's token (again after a reconnect: a new session)
  useEffect(() => {
    if (waiting.current && hosts.length) runRef.current(waiting.current);
    if (!push || !token) return;
    for (const h of hosts) void register(h, token);
  }, [hosts, push, token]);

  return null;
}

/** Settings: the line under the switch. */
export function pushSummary(s: PushStatus, hosts: HostView[], on: boolean): string {
  if (!pushSupported || !on) return "When an agent needs you or is done, also while Sac Herd is closed.";
  if (s.permission === "denied") return "Turned off for Sac Herd in the phone's Settings.";
  if (s.tokenError) return `No push token: ${s.tokenError}`;
  if (!s.token) return "Getting this phone's push token…";
  const real = hosts.filter((h) => h.profile.id !== DEMO_PROFILE.id);
  const ok = real.filter((h) => s.hosts[h.profile.id] === true);
  const failed = real.find((h) => typeof s.hosts[h.profile.id] === "string");
  if (failed) return `${failed.profile.name}: ${s.hosts[failed.profile.id]}`;
  if (!real.length) return "This phone registers when a host is connected.";
  if (ok.length < real.length) return "Registering this phone on the host…";
  return ok.length === 1 ? `This phone is registered on ${ok[0]!.profile.name}.` : `This phone is registered on ${ok.length} hosts.`;
}
