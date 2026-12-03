// Esc closes the pop-up on top (Mac). An iPad app gets no Esc in JS: a native key command (modules/sacherd-ssh
// KeyCommands.swift) is armed while at least one pop-up is open and sends onEscape; otherwise Esc goes to the
// terminal as always. Builds without it (before 2026-12-03) and other platforms: nothing happens.
import { useEffect } from "react";
import Native from "../../modules/sacherd-ssh/src/SacherdSshModule";

const open: (() => void)[] = [];
const arm = () => {
  if (typeof Native?.setEscapeArmed === "function") Native.setEscapeArmed(open.length > 0);
};
Native?.addListener?.("onEscape", () => open[open.length - 1]?.());

/** While `active`, Esc runs `close` (the newest pop-up wins). */
export function useEscape(active: boolean, close: () => void) {
  useEffect(() => {
    if (!active) return;
    const fn = () => close();
    open.push(fn);
    arm();
    return () => {
      const i = open.lastIndexOf(fn);
      if (i >= 0) open.splice(i, 1);
      arm();
    };
  }, [active, close]);
}
