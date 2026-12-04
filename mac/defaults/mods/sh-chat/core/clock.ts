// Timers for the mod runtime, which has no setTimeout: a plain queue that the mod's view pumps from
// its own `cx.timer.every`. The chat core (src/core/chat.ts) calls setTimeout / clearTimeout as
// globals; the bundle (mac/scripts/build-sh-chat.ts) puts module-scoped functions of those names in
// front of it that hand every call to the clock installed here.

export type TimerImpl = {
  setTimeout(fn: (...args: any[]) => void, ms?: number, ...args: any[]): unknown;
  clearTimeout(id: unknown): void;
};

type Entry = { id: number; at: number; fn: (...args: any[]) => void; args: any[] };

export class Clock implements TimerImpl {
  private nextId = 1;
  private entries = new Map<number, Entry>();
  constructor(private now: () => number = () => Date.now()) {}

  setTimeout = (fn: (...args: any[]) => void, ms = 0, ...args: any[]): number => {
    const id = this.nextId++;
    this.entries.set(id, { id, at: this.now() + Math.max(0, Number(ms) || 0), fn, args });
    return id;
  };

  clearTimeout = (id: unknown): void => {
    if (typeof id === "number") this.entries.delete(id);
  };

  /** timers waiting */
  get pending(): number {
    return this.entries.size;
  }

  /**
   * Fires what is due, oldest first (a timer set while running waits for the next run, so a
   * zero-delay loop cannot hold the pump). A callback that throws does not stop the others.
   * Returns how many fired.
   */
  run(): number {
    if (!this.entries.size) return 0;
    const now = this.now();
    const due = [...this.entries.values()].filter((e) => e.at <= now).sort((a, b) => a.at - b.at || a.id - b.id);
    let fired = 0;
    for (const e of due) {
      if (!this.entries.delete(e.id)) continue; // cleared by an earlier callback of this run
      fired++;
      try {
        e.fn(...e.args);
      } catch (err) {
        console.log(`sh-chat: a timer failed: ${String((err as any)?.message ?? err)}`);
      }
    }
    return fired;
  }
}

/** Written by the bundle's header; absent when these files are imported unbundled. */
declare const __shTimers: { impl: TimerImpl | null } | undefined;

/** The clock every copy of the mod shares (module code runs once per source version). */
export const clock = new Clock();

/** Sends the core's setTimeout / clearTimeout to `impl`; null = the runtime's own, when it has them. */
export function installTimers(impl: TimerImpl | null): void {
  if (typeof __shTimers === "undefined") throw new Error("sh-chat: timers can only be installed in the bundle");
  __shTimers.impl = impl;
}

if (typeof __shTimers !== "undefined") __shTimers.impl = clock;
