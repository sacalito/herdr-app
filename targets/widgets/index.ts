// The agents summary on the iOS home screen widget and the Live Activity / Dynamic Island.
// Call updateAgentSummary() whenever the counts change (cheap; same counts = no-op).
// Android: no widget yet, every call is a no-op. Push-driven updates (app closed) come with item 1.

import { Platform } from "react-native";

import type { AgentSummary } from "./AgentSummaryWidget";

export type { AgentSummary };

type Options = {
  /** keep a Live Activity on the Lock Screen / Dynamic Island while agents need you or work (default true) */
  liveActivity?: boolean;
};

let last = "";
/** one update at a time: two at once both saw no Live Activity and each started one (4 stacked, 2026-12-02) */
let queue: Promise<void> = Promise.resolve();

/** Updates the widget and the Live Activity. Starts the Live Activity when something needs you or works
 *  (iOS only lets the app start one while it is in the foreground), ends it when everything is done. */
export function updateAgentSummary(s: { needs: number; working: number; done: number }, opts: Options = {}): Promise<void> {
  if (Platform.OS !== "ios") return Promise.resolve();
  const props: AgentSummary = { needs: s.needs | 0, working: s.working | 0, done: s.done | 0 };
  const key = `${props.needs}/${props.working}/${props.done}/${opts.liveActivity !== false}`;
  if (key === last) return queue;
  last = key;
  queue = queue.then(() => apply(props, opts)).catch(() => {});
  return queue;
}

async function apply(props: AgentSummary, opts: Options): Promise<void> {
  try {
    const widget = (await import("./AgentSummaryWidget")).default;
    widget.updateSnapshot({ ...props, updatedAt: Date.now() });
  } catch {
    // widget extension not in this build (web, Expo Go): nothing to update
  }
  try {
    const activity = (await import("./AgentActivity")).default;
    const running = activity.getInstances();
    const active = props.needs + props.working > 0 && opts.liveActivity !== false;
    if (!active) {
      // gone from the Lock Screen at once: "default" left each ended one there for hours, stacked, at "0 working"
      await Promise.all(running.map((a) => a.end("immediate", props)));
    } else if (running.length > 0) {
      await running[0].update(props);
      await Promise.all(running.slice(1).map((a) => a.end("immediate")));
    } else {
      activity.start(props, "sacherd://");
    }
  } catch {
    // Live Activities off in Settings, or started from the background: the widget still updates
  }
}
