// Keeps the home-screen widget / Live Activity (targets/widgets) in step with the agents of every open host.
import { useEffect } from "react";
import { Platform } from "react-native";
import { updateAgentSummary } from "../../targets/widgets";
import { isMac } from "./platform";
import { useHosts } from "./session-context";

export function WidgetSync() {
  const hosts = useHosts();
  useEffect(() => {
    if (Platform.OS !== "ios") return;
    let needs = 0;
    let working = 0;
    let done = 0;
    for (const h of hosts) {
      for (const a of h.world.agents) {
        if (a.status === "blocked") needs++;
        else if (a.status === "working") working++;
        else if (a.status === "done") done++;
      }
    }
    // no Live Activity on a Mac
    updateAgentSummary({ needs, working, done }, { liveActivity: !isMac }).catch(() => {});
  }, [hosts]);
  return null;
}
