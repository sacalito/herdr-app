// Push: "notify me when an agent needs me or is done", also while the app is closed.
//
// The phone asks the system for its own push token (APNs on iOS, FCM on Android; no Expo push service) and
// hands it to every connected host with session.registerPush(); the host's sender (herdr-web) pushes when an
// agent turns Needs you / Done. A push carries the agent's terminal address, its hub (core id), turn and status time:
//   tap            -> that agent's pane opens
//   Approve / Deny -> the prompt's option is picked (feed.choose), only on that hub and that same question
//   Reply          -> the typed text is sent (as the prompt's "tell it what to do instead", else a message)
// The rules for the buttons (src/core/push-answer.ts): no hub / turn, wrong hub, moved on = nothing is sent.
// The categories and action ids are the native side's (targets/notifications.ts). Everything here also works
// with a local notification: Settings > Notifications > "Send a test notification".
// The same token also goes to the update server (src/ui/update-push.ts) for "Sac Herd update ready" pushes
// (data {kind: "ota"}): a tap on one opens Settings at Check for updates (src/app/settings.tsx ?update=1).
import * as Device from "expo-device";
import * as Notifications from "expo-notifications";
import { router } from "expo-router";
import { useEffect, useRef, useSyncExternalStore } from "react";
import { AppState, Platform } from "react-native";
import { ACTION, CATEGORY_DONE, CATEGORY_PROMPT, registerNotificationCategories } from "../../targets/notifications";
import type { HerdrSession } from "../core/contract";
import { answer, canAct, findHub, hostToOpen, OpenInstead, readAnswer, type Answer } from "../core/push-answer";
import { lookingAt, useLooking } from "./looking";
import { sweep } from "./push-clear";
import { useNav } from "./nav";
import { toast } from "./overlay";
import { setPrefs, usePrefs } from "./prefs";
import { DEMO_PROFILE } from "./profiles";
import { useHosts, type HostView } from "./session-context";
import { syncUpdatePush } from "./update-push";

export const pushSupported = Platform.OS === "ios" || Platform.OS === "android";
const CHANNEL = "agents";
/** the Android channel of "Sac Herd update ready" (sent by the site repo's workers/push.ts) */
const UPDATES_CHANNEL = "updates";
/** Notifications.AndroidImportance.DEFAULT (sound, no heads-up) */
const IMPORTANCE_DEFAULT = 5 as Notifications.AndroidImportance;
/** Notifications.AndroidImportance.HIGH (heads-up, with sound) */
const IMPORTANCE_HIGH = 6 as Notifications.AndroidImportance;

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
    syncUpdatePush(false, null);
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

/** The test's data: like herdr-web's push (hub, turn, since), so its buttons answer for real. */
function testData(host: HostView, agent: HostView["world"]["agents"][number], blocked: boolean): Record<string, unknown> {
  const hub = host.session.coreId;
  const turn = host.session.turnOf?.(agent.address);
  return {
    address: agent.address,
    profile: host.profile.id,
    test: true,
    kind: blocked ? "blocked" : "done",
    ...(hub ? { hub } : {}),
    ...(typeof turn === "number" ? { turn, since: agent.since } : {}),
  };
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
        data: pick ? testData(pick.host, pick.agent, blocked) : { test: true },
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
// Answering from the notification: what a button may do is src/core/push-answer.ts.

/** A failed answer has to be seen with the app closed too: it comes back as a notification. */
function report(what: string, e: unknown, address: string, profile?: string, hub?: string) {
  const text = `${what}: ${message(e)}`;
  if (AppState.currentState === "active") return toast(text);
  // no category: a tap only opens the agent
  Notifications.scheduleNotificationAsync({ content: { title: "Sac Herd", body: text, data: { address, ...(profile ? { profile } : {}), ...(hub ? { hub } : {}) } }, trigger: null }).catch(() => {});
}

function toAnswer(r: Notifications.NotificationResponse): Answer | null {
  const id = r.actionIdentifier;
  const action = id === ACTION.approve ? "approve" : id === ACTION.deny ? "deny" : id === ACTION.reply ? "reply" : id === Notifications.DEFAULT_ACTION_IDENTIFIER ? "open" : null;
  // `at` = when it was delivered: an old notification is seen as old
  return readAnswer(r.notification.request.content.data, action, r.userText, r.notification.date);
}

const VERB = { open: "Open", approve: "Approve", deny: "Deny", reply: "Reply" } as const;

/** Once at the root, inside the session provider: listeners, token registration, answers. Draws nothing. */
export function PushBridge() {
  const hosts = useHosts();
  const { push } = usePrefs();
  const nav = useNav();
  const token = usePushStatus().token;
  const looking = useLooking();
  // an answer that came before a session was open (the tap that started the app): done when one is
  const waiting = useRef<Answer | null>(null);
  const handled = useRef(new Set<string>());
  const latest = useRef({ hosts, nav });
  useEffect(() => {
    latest.current = { hosts, nav };
  }, [hosts, nav]);

  const open = (host: HostView, address: string) => {
    if (router.canDismiss()) router.dismissAll();
    setTimeout(() => latest.current.nav.pane(host.profile.id, address), 0);
  };
  const run = (a: Answer) => {
    // a plain tap, or a push not tied to a hub and turn (older herdr-web): only opens the agent
    if (a.action === "open" || !canAct(a)) {
      const host = hostToOpen(latest.current.hosts, a);
      if (!host) {
        waiting.current = a;
        return;
      }
      waiting.current = null;
      open(host, a.address);
      if (a.action !== "open") toast("This notification cannot answer. Answer it here.", "info");
      return;
    }
    waiting.current = null;
    // a button acts only on the host the push came from: its core id is the push's hub
    void findHub(() => latest.current.hosts, a.hub!).then((host) => {
      if (!host) {
        if (router.canDismiss()) router.dismissAll();
        report(VERB[a.action], new Error("It came from a host that is not open in Sac Herd."), a.address);
        return;
      }
      answer(host.session, a).catch((e) => {
        if (e instanceof OpenInstead) open(host, a.address);
        report(VERB[a.action], e, a.address, host.profile.id, a.hub);
      });
    });
  };
  const runRef = useRef(run);
  useEffect(() => {
    runRef.current = run;
  });

  useEffect(() => {
    if (!pushSupported) return;
    registerNotificationCategories().catch(() => {});
    if (Platform.OS === "android") {
      Notifications.setNotificationChannelAsync(CHANNEL, { name: "Agents", description: "An agent needs you or is done", importance: IMPORTANCE_HIGH }).catch(() => {});
      Notifications.setNotificationChannelAsync(UPDATES_CHANNEL, { name: "App updates", description: "A new version of Sac Herd is ready", importance: IMPORTANCE_DEFAULT }).catch(() => {});
    }
    // in the app: its own sounds already say it (alerts.ts), and the pane on screen needs no banner
    Notifications.setNotificationHandler({
      handleNotification: async (n) => {
        const data = (n.request.content.data ?? {}) as { address?: unknown; test?: unknown; kind?: unknown };
        // herdr-web's silent clear (an Android one comes here while the app is open): the task does the work
        const show = data.kind !== "clear" && (!data.address || data.address !== lookingAt());
        return { shouldShowBanner: show, shouldShowList: show, shouldPlaySound: !!data.test, shouldSetBadge: false };
      },
    });
    const take = (r: Notifications.NotificationResponse | null) => {
      if (!r) return;
      // identifier alone repeats on iOS (APNs collapse-id = the agent), so the delivery date makes each notification unique
      const key = `${r.notification.request.identifier}:${r.notification.date}:${r.actionIdentifier}`;
      if (handled.current.has(key)) return;
      handled.current.add(key);
      if ((r.notification.request.content.data as { kind?: unknown } | null)?.kind === "ota") {
        // after the first frame: the tap that started the app comes before the router is ready
        setTimeout(() => {
          if (router.canDismiss()) router.dismissAll();
          router.push({ pathname: "/settings", params: { update: "1" } });
        }, 300);
        return;
      }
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

  // notifications whose agent is gone, moved on (answered elsewhere, /clear) or on screen go away; the world
  // changes often, so at most one sweep a second
  const sweepAt = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sweepArgs = useRef({ hosts, looking });
  useEffect(() => {
    sweepArgs.current = { hosts, looking };
    if (!pushSupported || sweepAt.current) return;
    sweepAt.current = setTimeout(() => {
      sweepAt.current = null;
      void sweep(sweepArgs.current.hosts, sweepArgs.current.looking);
    }, 1000);
  }, [hosts, looking]);
  useEffect(() => () => void (sweepAt.current && clearTimeout(sweepAt.current)), []);
  useEffect(() => {
    if (!pushSupported) return;
    const sub = AppState.addEventListener("change", (s) => s === "active" && void sweep(sweepArgs.current.hosts, sweepArgs.current.looking));
    return () => sub.remove();
  }, []);

  // turned on: keep the permission state and the token current
  useEffect(() => {
    if (!pushSupported || !push) return;
    readPermission(false).then((ok) => {
      if (ok) void readToken();
    });
  }, [push]);

  // the update server knows this phone's token while push is on (and forgets it when off); checked again on foreground
  useEffect(() => {
    if (!pushSupported) return;
    syncUpdatePush(push, token);
    const sub = AppState.addEventListener("change", (s) => s === "active" && syncUpdatePush(push, token));
    return () => sub.remove();
  }, [push, token]);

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
