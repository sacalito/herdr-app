#!/usr/bin/env node
// Reads the app's crash reports from sacherd.sacal.dev/crashes (CLAUDE.md -> Crash reports). Env OTA_PUBLISH_TOKEN.
//   node tools/crash.mjs list [n]     the newest n (default 20)
//   node tools/crash.mjs show <id>    one report in full
const BASE = process.env.SACHERD_URL || "https://sacherd.sacal.dev";
const token = process.env.OTA_PUBLISH_TOKEN || (console.error("set OTA_PUBLISH_TOKEN"), process.exit(2));
const [cmd, arg] = process.argv.slice(2);

async function get(path) {
  const res = await fetch(`${BASE}${path}`, { headers: { Authorization: `Bearer ${token}` } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${res.status} ${body.error ?? ""}`);
  return body;
}

try {
  if (cmd === "list") {
    const { crashes, more } = await get(`/crashes?limit=${Number(arg) || 20}`);
    for (const c of crashes) console.log(`${c.id}  ${c.receivedAt}  ${c.platform || "-"} ${c.appVersion || "-"} ${c.updateId || "-"}  ${c.first}`);
    if (!crashes.length) console.log("no crash reports");
    if (more) console.log("(more: raise n)");
  } else if (cmd === "show" && arg) {
    const c = await get(`/crashes/${encodeURIComponent(arg)}`);
    const { report, ...rest } = c;
    for (const [k, v] of Object.entries(rest)) console.log(`${k}: ${v}`);
    console.log(`\n${report}`);
  } else {
    console.error("usage: node tools/crash.mjs list [n] | show <id>");
    process.exit(2);
  }
} catch (e) {
  console.error(`crash: ${e.message}`);
  process.exit(1);
}
