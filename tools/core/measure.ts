/// <reference types="node" />
// Live measurement, read-only: preload time of every agent's chat, time to first messages for a
// cached vs an uncached feed, and hc calls per minute while nothing is watched.
//   HERDR_TEST_SSH=... HERDR_TEST_CMD=... bun tools/core/measure.ts
import { createSession, HcClient, AgentChat } from "../../src/core";
import type { Profile } from "../../src/core/contract";
import { sshConnect } from "./ssh-connect";

const calls: Record<string, number> = {};
const orig = HcClient.prototype.call;
HcClient.prototype.call = function (this: HcClient, method: string, ...rest: any[]) {
  calls[method] = (calls[method] ?? 0) + 1;
  return (orig as any).call(this, method, ...rest);
} as typeof orig;
const total = () => Object.values(calls).reduce((a, b) => a + b, 0);
const snap = () => ({ ...calls });
const diff = (a: Record<string, number>, b: Record<string, number>) => Object.fromEntries(Object.keys(b).map((k) => [k, b[k]! - (a[k] ?? 0)]).filter(([, v]) => (v as number) > 0));
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(ok: () => boolean, ms = 60_000) {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error("timed out");
    await wait(20);
  }
}

const profile: Profile = { id: "t", name: "t", host: "", port: 22, user: "", command: "", transport: "ssh" };
const t0 = Date.now();
const s = createSession(profile, { privateKey: "" }, sshConnect);
await until(() => s.world.connected);
const tWorld = Date.now() - t0;
const feeds = () => [...((s as any).feeds as Map<string, AgentChat>).values()];
await until(() => feeds().length > 0 && feeds().every((f) => !f.loading), 120_000);
const tPre = Date.now() - t0;
console.log(`world in ${tWorld} ms; ${s.world.agents.length} agents; all ${feeds().length} feeds preloaded in ${tPre} ms with ${total()} hc calls ${JSON.stringify(calls)}`);
console.log(`  messages per feed: ${feeds().map((f) => f.messages.length).join(" ")} (available ${feeds().filter((f) => f.available).length})`);

// cached: open an agent's chat through the session
const agent = [...s.world.agents].sort((a, b) => b.since - a.since)[0]!;
let t1 = performance.now();
const view = s.chat(agent.address);
const off = view.subscribe(() => {});
const cachedMs = view.messages.length > 0 && !view.loading ? performance.now() - t1 : NaN;
console.log(`cached feed: ${view.messages.length} messages, first messages after ${cachedMs.toFixed(2)} ms`);
view.close();
off();

// uncached: a fresh feed of the same agent, watched
const hc = (s as any).hc as HcClient;
t1 = performance.now();
const fresh = new AgentChat(agent.address, { hc: () => hc, terminal: (a) => (s as any).builder.terminal(a) });
fresh.subscribe(() => {});
await until(() => !fresh.loading);
console.log(`uncached feed: ${fresh.messages.length} messages after ${(performance.now() - t1).toFixed(0)} ms`);
fresh.close();

// a watched feed for 30 s
const w = s.chat(agent.address);
const offW = w.subscribe(() => {});
let before = snap();
await wait(30_000);
console.log(`30 s with one watched feed (${agent.status}): ${JSON.stringify(diff(before, snap()))}`);
offW();

// nothing watched, 60 s
before = snap();
const lim0 = (s as any).limiter.started;
await wait(60_000);
const d = diff(before, snap());
console.log(`60 s, nothing watched, ${s.world.agents.length} agents (${JSON.stringify(s.world.agents.reduce((c: any, a) => ((c[a.status] = (c[a.status] ?? 0) + 1), c), {}))}): ${Object.values(d).reduce((a, b) => (a as number) + (b as number), 0)} hc calls ${JSON.stringify(d)}, of them by chat feeds ${(s as any).limiter.started - lim0}`);
s.close();
process.exit(0);
