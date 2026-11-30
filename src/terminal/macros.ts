// Key bar macros: the user's own keys, a label and what it types. Kept in memory here; the app loads and
// saves them (src/ui/terminal-slot.tsx): `setMacros(list)` after reading its storage, `subscribeMacros` to
// write changes back. Settings can use the same four functions.
import { useSyncExternalStore } from "react";
import type { KeyName } from "./protocol";

export type Macro = {
  id: string;
  /** what the key says, a few characters */
  label: string;
  /**
   * What it types. Escapes: \n = Enter, \t = Tab, \e = Esc, ^C = Ctrl+C (^ and a letter), \\ and \^ = the
   * characters themselves. "git status\n" runs it; "git commit -m ''" only types it.
   */
  text?: string;
  /** or keys by name, in order: "ctrl+c", "esc", "enter", "tab", "up", "pgup", "home"...; anything else is typed as it is */
  keys?: string[];
};

/** One thing to send: a named key (the page knows its bytes for the cursor mode), or bytes as they are. */
export type MacroStep = { key: KeyName } | { raw: string };

const NAMED: readonly KeyName[] = ["esc", "tab", "shift+tab", "enter", "up", "down", "left", "right", "pgup", "pgdn", "home", "end"];

/** Ctrl + a character: Ctrl+@..Ctrl+_ (letters included), Ctrl+? = DEL, Ctrl+Space = NUL. null = no such code. */
export function ctrlCode(ch: string): string | null {
  const c = ch.toUpperCase().charCodeAt(0);
  if (c >= 64 && c <= 95) return String.fromCharCode(c - 64);
  if (ch === "?") return "\x7f";
  if (ch === " ") return "\x00";
  return null;
}

/** A macro's text with its escapes turned into the bytes to send. */
export function macroText(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    const next = text[i + 1];
    if (ch === "\\" && next !== undefined) {
      const known = ({ n: "\r", t: "\t", e: "\x1b", "\\": "\\", "^": "^" } as Record<string, string>)[next];
      if (known !== undefined) {
        out += known;
        i++;
        continue;
      }
    }
    if (ch === "^" && next !== undefined) {
      const code = ctrlCode(next);
      if (code !== null && next !== " ") {
        out += code;
        i++;
        continue;
      }
    }
    // a real line break in the text is Enter too
    out += ch === "\n" ? "\r" : ch;
  }
  return out;
}

export function macroSteps(m: Macro): MacroStep[] {
  const steps: MacroStep[] = [];
  if (m.text) steps.push({ raw: macroText(m.text) });
  for (const k of m.keys ?? []) {
    const name = k.toLowerCase();
    const ctrl = /^ctrl\+(.)$/.exec(name);
    const code = ctrl ? ctrlCode(ctrl[1]!) : null;
    if ((NAMED as readonly string[]).includes(name)) steps.push({ key: name as KeyName });
    else if (code !== null) steps.push({ raw: code });
    else if (name === "space") steps.push({ raw: " " });
    else if (name === "backspace") steps.push({ raw: "\x7f" });
    else steps.push({ raw: k });
  }
  return steps;
}

let macros: Macro[] = [];
const listeners = new Set<() => void>();

export const getMacros = () => macros;
/** Replaces the list (the editor's Save, or the app after loading what it stored). */
export function setMacros(list: Macro[]) {
  macros = list.filter((m) => m && typeof m.label === "string" && m.label.trim() && (m.text || m.keys?.length));
  for (const fn of listeners) fn();
}
export const subscribeMacros = (fn: () => void) => (listeners.add(fn), () => void listeners.delete(fn));
export const useMacros = () => useSyncExternalStore(subscribeMacros, getMacros, getMacros);
export const newMacroId = () => `m${Date.now().toString(36)}${Math.floor(Math.random() * 1e6).toString(36)}`;
