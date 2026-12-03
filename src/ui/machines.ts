// Machines as shown: "This computer" (or its label) first, then the remote ones in this phone's own order.
import type { Machine, World } from "../core/contract";
import { prefs, setPrefs } from "./prefs";

export const machineKey = (name: string | null) => name ?? "";
export const machineLabel = (m: Machine | { name: string | null; label?: string }) => m.name ?? m.label ?? "This computer";

export function orderedMachines(world: World, order: string[] | undefined): Machine[] {
  const rank = new Map((order ?? []).map((n, i) => [n, i]));
  const local = world.machines.filter((m) => m.name === null);
  const remote = world.machines
    .filter((m) => m.name !== null)
    .sort((a, b) => (rank.get(a.name!) ?? 1e6) - (rank.get(b.name!) ?? 1e6) || a.name!.localeCompare(b.name!));
  return [...local, ...remote];
}

const remoteNames = (world: World, profileId: string) => orderedMachines(world, prefs().machineOrder[profileId]).flatMap((m) => (m.name ? [m.name] : []));

/** Moves a remote machine one place up or down in this phone's order. */
export function moveMachine(profileId: string, world: World, name: string, by: -1 | 1) {
  placeMachine(profileId, world, name, remoteNames(world, profileId).indexOf(name) + by);
}

/** Puts a remote machine at place `to` among the remote ones in this phone's order (dragged on Home). */
export function placeMachine(profileId: string, world: World, name: string, to: number) {
  const all = prefs().machineOrder;
  const names = remoteNames(world, profileId);
  const at = names.indexOf(name);
  if (at < 0 || to < 0 || to >= names.length || to === at) return;
  names.splice(at, 1);
  names.splice(to, 0, name);
  setPrefs({ machineOrder: { ...all, [profileId]: names } });
}

/** A rename keeps the machine's place. */
export function renameInOrder(profileId: string, name: string, to: string) {
  const all = prefs().machineOrder;
  const names = all[profileId];
  if (names?.includes(name)) setPrefs({ machineOrder: { ...all, [profileId]: names.map((n) => (n === name ? to : n)) } });
}
