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

/** Moves a remote machine one place up or down in this phone's order. */
export function moveMachine(profileId: string, world: World, name: string, by: -1 | 1) {
  const all = prefs().machineOrder;
  const names = orderedMachines(world, all[profileId]).flatMap((m) => (m.name ? [m.name] : []));
  const at = names.indexOf(name);
  const to = at + by;
  if (at < 0 || to < 0 || to >= names.length) return;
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
