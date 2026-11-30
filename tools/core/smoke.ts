/// <reference types="node" />
// Live smoke run against a real hub, read-only. Prints counts, roles and tool names, never content.
//   HERDR_TEST_SSH="<ssh args> user@host" HERDR_TEST_CMD="hc connect" bun tools/core/smoke.ts [agent address]
import { createSession } from "../../src/core";
import type { ChatFeed, HerdrSession, Profile } from "../../src/core/contract";
import { sshConnect } from "./ssh-connect";

const profile: Profile = { id: "test", name: "test", host: "", port: 22, user: "", command: "", transport: "ssh" };
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function until(what: string, ok: () => boolean, ms = 30_000) {
  const end = Date.now() + ms;
  while (!ok()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await wait(100);
  }
}

function count<T>(xs: T[], key: (x: T) => string) {
  const c: Record<string, number> = {};
  for (const x of xs) c[key(x)] = (c[key(x)] ?? 0) + 1;
  return c;
}

async function chatSummary(s: HerdrSession, address: string, label: string) {
  const feed: ChatFeed = s.chat(address);
  const t0 = Date.now();
  await until(`${label} transcript`, () => feed.messages.length > 0, 40_000).catch((e) => console.log(`${label}: ${e.message} (available=${feed.available})`));
  const found = (feed as unknown as { found?: { path: string; size: number } }).found;
  console.log(`${label}: file ${found ? `${found.path.split("/").pop()!.slice(0, 28)}… ${found.size} bytes` : "none"}`);
  console.log(`${label}: available=${feed.available} messages=${feed.messages.length} in ${Date.now() - t0} ms, roles=${JSON.stringify(count(feed.messages, (m) => m.role))}`);
  const blocks = feed.messages.flatMap((m) => m.blocks);
  console.log(`  blocks=${JSON.stringify(count(blocks, (b) => b.kind))}`);
  const tools = blocks.filter((b) => b.kind === "tool");
  console.log(`  tools=${JSON.stringify(count(tools, (b) => (b.kind === "tool" ? b.name : "")))} withResult=${tools.filter((b) => b.kind === "tool" && b.result).length}/${tools.length} withSummary=${tools.filter((b) => b.kind === "tool" && b.summary).length}`);
  console.log("  last 5:");
  for (const m of feed.messages.slice(-5))
    console.log(`    ${m.role} ${new Date(m.time).toISOString()} [${m.blocks.map((b) => (b.kind === "tool" ? `tool:${b.name}${b.result ? (b.result.isError ? "(err)" : "(ok)") : "(pending)"}` : b.kind)).join(", ")}]`);
  const before = feed.messages.length;
  const more = await feed.loadEarlier();
  console.log(`  loadEarlier: ${before} -> ${feed.messages.length} messages, more=${more}`);
  console.log(`  prompt=${feed.prompt ? `${feed.prompt.options.length} options` : "none"}`);
  feed.close();
}

const s = createSession(profile, { privateKey: "" }, sshConnect);
s.subscribe(() => {});
await until("connected", () => s.state.kind === "connected" || s.state.kind === "failed");
console.log("state", JSON.stringify(s.state));
await until("world", () => s.world.connected, 30_000);
const w = s.world;
console.log(`world: machines=${w.machines.length} (local shown: ${w.machines.some((m) => m.name === null)}) connected=${w.machines.filter((m) => m.connected).length}`);
console.log(`  spaces=${w.spaces.length} tabs=${w.spaces.reduce((n, x) => n + x.tabs.length, 0)} panes=${w.panes.length} git=${w.spaces.filter((x) => x.git.repo).length}`);
console.log(`  agents=${w.agents.length} by program=${JSON.stringify(count(w.agents, (a) => a.program.key))} by status=${JSON.stringify(count(w.agents, (a) => a.status))}`);
console.log(`  colors=${JSON.stringify(count(w.spaces, (x) => x.color))}`);

for (const m of w.machines) {
  const l = await s.machineLoad(m.name).catch((e) => e.message);
  console.log(`  load ${m.name ? "machine" : "hub"}: ${typeof l === "string" ? l : `cpu ${l.cpu} mem ${l.mem} disk ${l.disk}`}`);
}
const key = await s.hubPublicKey().catch((e) => `error ${e.message}`);
console.log(`hub key: ${key.split(" ")[0]} (${key.length} chars)`);
const tmp = await s.ls(null, "/tmp").catch((e) => e.message);
console.log(`ls hub /tmp: ${Array.isArray(tmp) ? `${tmp.length} entries` : tmp}`);

const want = process.argv[2];
const claude = want ? w.agents.find((a) => a.address === want) : w.agents.find((a) => a.program.key === "claude" && a.status === "working") ?? w.agents.find((a) => a.program.key === "claude");
if (claude) await chatSummary(s, claude.address, `claude agent (${claude.status})`);
const codex = w.agents.find((a) => a.program.key === "codex");
if (codex) await chatSummary(s, codex.address, `codex agent (${codex.status})`);
s.close();
process.exit(0);
