// Takes an agent's notifications off the phone once it is over (what "over" means: src/core/push-clear.ts).
// The background task is defined in index.ts, before expo-router: a silent push may start the app with no UI.
import * as Notifications from "expo-notifications";
import * as TaskManager from "expo-task-manager";
import { Platform } from "react-native";
import { overNow, readClear, readData, sameAgent, type Shown } from "../core/push-clear";

export const CLEAR_TASK = "sacherd-push-clear";
const native = Platform.OS === "ios" || Platform.OS === "android";

async function shown(): Promise<Shown[]> {
  const list = await Notifications.getPresentedNotificationsAsync();
  return list.map((n) => ({ id: n.request.identifier, data: readData(n.request.content.data) }));
}

const dismiss = (ids: string[]) => Promise.all(ids.map((id) => Notifications.dismissNotificationAsync(id).catch(() => {})));

/** Every notification of that agent (on that hub) goes. */
export async function clearAgent(address: string, hub?: string): Promise<void> {
  await dismiss((await shown()).filter((n) => sameAgent(n.data, address, hub)).map((n) => n.id));
}

/** The sweep while the app is open: notifications whose agent is gone, moved on or on screen. */
export async function sweep(hosts: Parameters<typeof overNow>[1], looking: string | null): Promise<void> {
  if (!native) return;
  try {
    const list = await shown();
    if (list.length) await dismiss(overNow(list, hosts, looking));
  } catch {}
}

/** Module scope of index.ts: herdr-web's silent {kind: "clear"} push runs this, app open, in the background or
 *  started for it. Every other push also comes here on Android: only a clear does anything. */
export function defineClearTask() {
  if (!native || TaskManager.isTaskDefined(CLEAR_TASK)) return;
  TaskManager.defineTask<Notifications.NotificationTaskPayload>(CLEAR_TASK, async ({ data }) => {
    const c = "actionIdentifier" in (data ?? {}) ? null : readClear(data);
    if (c) await clearAgent(c.address, c.hub).catch(() => {});
    return Notifications.BackgroundNotificationTaskResult.NoData;
  });
  Notifications.registerTaskAsync(CLEAR_TASK).catch(() => {});
}
