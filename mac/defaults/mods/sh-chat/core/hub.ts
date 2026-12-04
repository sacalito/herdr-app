// One AgentChat (src/core/chat.ts, unchanged) per agent, fed by the mod API: what
// src/core/session.ts does for the phone app, without the connection and the World.

import { AgentChat, Limiter, type ChatStore } from "../../../../../src/core/chat";
import type { HcClient } from "../../../../../src/core/hc";
import { programOf, statusOf, type HcTerminal } from "../../../../../src/core/world-builder";
import { ModHc, type HcRun } from "./adapter";

/**
 * A record of the mod API's `terminals()` as the terminal.list entry chat.ts reads: the app moved
 * the agent's report from `status` to `report` and made `status` a plain word.
 */
export function toHcTerminal(rec: Record<string, any>): HcTerminal {
  const report = rec.report !== undefined ? rec.report : rec.status;
  return { ...rec, status: report && typeof report === "object" ? report : null } as HcTerminal;
}

export type HubDeps = {
  /** the mod API's `hc` */
  hc: HcRun;
  /** the mod API's `terminals()` */
  terminals: () => Record<string, any>[];
  /** where chat copies are kept (none: every start reads the transcript again) */
  store?: ChatStore;
};

export class ChatHub {
  readonly client: ModHc;
  readonly limiter = new Limiter(3);
  private feeds = new Map<string, AgentChat>();
  private byAddress = new Map<string, HcTerminal>();
  private shown: { address: string; off: () => void; unwatch: () => void } | null = null;
  private closed = false;

  constructor(private deps: HubDeps) {
    this.client = new ModHc(deps.hc);
    this.sync();
  }

  terminal(address: string): HcTerminal | undefined {
    return this.byAddress.get(address);
  }

  /** "claude" | "codex" | another program's key; undefined when the terminal is not known */
  program(address: string): string | undefined {
    const t = this.byAddress.get(address);
    return t ? programOf(t)?.key : undefined;
  }

  status(address: string) {
    const t = this.byAddress.get(address);
    return t ? statusOf(t) : undefined;
  }

  /**
   * Takes the terminals as they are now: call it from `render` (the app runs it again whenever
   * they change). Feeds of terminals that are gone are closed; the others look at what changed.
   */
  sync(): void {
    if (this.closed) return;
    this.byAddress = new Map(this.deps.terminals().map((r) => [String(r.address), toHcTerminal(r)]));
    for (const [address, feed] of this.feeds) {
      if (this.byAddress.has(address)) feed.onWorld();
      else {
        if (this.shown?.address === address) this.show(null);
        feed.close();
        this.feeds.delete(address);
      }
    }
  }

  /** The agent's chat, made on first use and kept until its terminal goes; null for an unknown terminal. */
  feed(address: string): AgentChat | null {
    if (this.closed || !this.byAddress.has(address)) return null;
    let f = this.feeds.get(address);
    if (!f) {
      f = new AgentChat(address, {
        hc: () => this.client as unknown as HcClient,
        terminal: (a) => this.byAddress.get(a),
        limiter: this.limiter,
        store: this.deps.store,
      });
      this.feeds.set(address, f);
    }
    return f;
  }

  /**
   * The chat on screen now (null: none): it is read fast and `onChange` fires on every change of it.
   * The one shown before goes back to slow reads.
   */
  show(address: string | null, onChange?: () => void): AgentChat | null {
    if (this.shown && this.shown.address === address) return this.feeds.get(address) ?? null;
    this.shown?.off();
    this.shown?.unwatch();
    this.shown = null;
    const f = address ? this.feed(address) : null;
    if (f && address) this.shown = { address, off: f.subscribe(() => onChange?.()), unwatch: f.watch() };
    return f;
  }

  get showing(): string | null {
    return this.shown?.address ?? null;
  }

  close(): void {
    this.show(null);
    this.closed = true;
    for (const f of this.feeds.values()) f.close();
    this.feeds.clear();
    this.client.close();
  }
}
