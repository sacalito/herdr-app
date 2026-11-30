// Alerts, as the Herdr app does while it is open: an agent turning Needs you or Done plays the
// app's sound (assets/sounds, from herdr-web) with a haptic. Off in Settings > Alerts.
import { createAudioPlayer, type AudioPlayer } from "expo-audio";
import { useEffect, useRef } from "react";
import { Platform } from "react-native";
import type { Status, World } from "../core/contract";
import * as haptics from "./haptics";
import { prefs } from "./prefs";

const SOURCES = { done: require("../../assets/sounds/done.mp3"), blocked: require("../../assets/sounds/blocked.mp3") } as const;
const players: Partial<Record<keyof typeof SOURCES, AudioPlayer>> = {};

export function playSound(kind: "done" | "blocked") {
  try {
    const p = (players[kind] ??= createAudioPlayer(SOURCES[kind]));
    p.seekTo(0).catch(() => {});
    p.play();
  } catch {}
}

/** Watches the agents: a change to blocked / done alerts once. `looking` = the pane on screen (no alert for it). */
export function useAgentAlerts(world: World, looking: string | null) {
  const seen = useRef<Map<string, Status> | null>(null);
  useEffect(() => {
    const now = new Map(world.agents.map((a) => [a.address, a.status]));
    const before = seen.current;
    seen.current = now;
    if (!before || !world.connected) return;
    let kind: "blocked" | "done" | null = null;
    for (const [address, status] of now) {
      if (before.get(address) === status || address === looking) continue;
      if (!before.has(address)) continue;
      if (status === "blocked") kind = "blocked";
      else if (status === "done" && kind !== "blocked") kind = "done";
    }
    if (!kind) return;
    if (kind === "blocked") haptics.warn();
    else haptics.success();
    if (prefs().sound && Platform.OS !== "web") playSound(kind);
  }, [world, looking]);
}
