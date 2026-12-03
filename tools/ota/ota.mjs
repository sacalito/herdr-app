// ota.mjs — over-the-air JS updates of Sac Herd, served by the website Worker (sacherd.sacal.dev/updates,
// code in the sacherd.sacal.dev repo, workers/ota.ts). How it works: CLAUDE.md -> OTA updates.
//
// USAGE (from the repo root; Node 22+):
//   node tools/ota/ota.mjs runtime <ios|android>                      print the runtime version (fingerprint)
//   node tools/ota/ota.mjs register <ios|android> [--runtime R] [--version V] [--build B]
//                                                                      record "a native build with runtime R exists"
//   node tools/ota/ota.mjs publish [--platform ios|android|all] [--runtime R] [--if-native-build] [--skip-unchanged]
//                                  [--message M] [--channel C] [--dist DIR] [--no-export (use DIR as it is)]
//                                                                      expo export + upload; --if-native-build skips a
//                                                                      platform whose runtime has no native build yet
//   node tools/ota/ota.mjs history <ios|android> [--runtime R] [--channel C]
//   node tools/ota/ota.mjs rollback <ios|android> <embedded|update-id> [--runtime R] [--channel C]
//
// Env: OTA_PUBLISH_TOKEN (every command but `runtime`), OTA_URL (default https://sacherd.sacal.dev/updates),
// GITHUB_SHA (commit recorded with the update; default `git rev-parse HEAD`).
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, openAsBlob, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const BASE = (process.env.OTA_URL || "https://sacherd.sacal.dev/updates").replace(/\/+$/, "");
const PLATFORMS = ["ios", "android"];

const die = (msg) => {
  console.error(`ota: ${msg}`);
  process.exit(1);
};

function parseArgs(argv) {
  const pos = [];
  const opt = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) pos.push(a);
    else if (["--if-native-build", "--skip-unchanged", "--no-export"].includes(a)) opt[a.slice(2)] = true;
    else if (i + 1 < argv.length) opt[a.slice(2)] = argv[++i];
    else die(`${a} needs a value`);
  }
  return { pos, opt };
}

const platformArg = (p) => (PLATFORMS.includes(p) ? p : die(`platform must be ios or android (got '${p ?? ""}')`));

const npx = (args, env = process.env) => execFileSync("npx", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"], env, maxBuffer: 64 << 20 });

/**
 * The runtime version (fingerprint policy) of this checkout for one platform. Native builds get exactly this value
 * through EXPO_UPDATES_FINGERPRINT_OVERRIDE (testflight.yml, android-release.yml, tools/android/release.sh), so a
 * build and ota.yml always agree. Computed without SACHERD_GOOGLE_SERVICES_JSON: that file changes the app config,
 * not the JS, and CI never has it.
 */
function runtimeOf(platform) {
  const env = { ...process.env };
  delete env.SACHERD_GOOGLE_SERVICES_JSON;
  delete env.EXPO_UPDATES_FINGERPRINT_OVERRIDE;
  const out = npx(["expo-updates", "fingerprint:generate", "--platform", platform], env);
  const hash = JSON.parse(out).hash;
  if (!/^[0-9a-f]{40}$/.test(hash ?? "")) die(`unexpected fingerprint output for ${platform}`);
  return hash;
}

const commit = () => process.env.GITHUB_SHA || execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();

/** One API call; a body is JSON, or a Blob (sent as is). Network errors are retried (3 tries). */
async function api(method, path, body) {
  const token = process.env.OTA_PUBLISH_TOKEN || die("OTA_PUBLISH_TOKEN is not set");
  const headers = { authorization: `Bearer ${token}` };
  if (body !== undefined && !(body instanceof Blob)) headers["content-type"] = "application/json";
  let res;
  for (let attempt = 1; ; attempt++) {
    try {
      res = await fetch(`${BASE}${path}`, { method, headers, body: body instanceof Blob || body === undefined ? body : JSON.stringify(body), signal: AbortSignal.timeout(300_000) });
      break;
    } catch (e) {
      if (attempt >= 3) die(`${method} ${path}: ${e.cause?.message ?? e.message}`);
      await new Promise((r) => setTimeout(r, 2000 * attempt));
    }
  }
  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = { error: text.slice(0, 300) };
  }
  return { status: res.status, data };
}

async function must(method, path, body) {
  const r = await api(method, path, body);
  if (r.status >= 300) die(`${method} ${path}: ${r.status} ${r.data.error ?? ""}`);
  return r.data;
}

const q = (o) => new URLSearchParams(o).toString();

async function publish(opt) {
  const which = opt.platform && opt.platform !== "all" ? [platformArg(opt.platform)] : PLATFORMS;
  const channel = opt.channel || "main";
  const sha = commit();
  const runtimes = {};
  for (const p of which) {
    // --runtime: publish this JS to an installed build of an older runtime (only when the JS does not need the
    // native change; e.g. while the build with the new runtime is still on its way). One platform only.
    const runtimeVersion = opt.runtime || runtimeOf(p);
    const h = await must("GET", `/history?${q({ channel, platform: p, runtimeVersion })}`);
    if (opt["if-native-build"] && !h.nativeBuild) {
      console.log(`${p}: runtime ${runtimeVersion} has no native build: native change, needs a TestFlight/APK build. Skipped.`);
      continue;
    }
    if (opt["skip-unchanged"]) {
      const served = h.serving.kind === "update" ? h.serving.commit : h.nativeBuild?.commit;
      if (served === sha) {
        console.log(`${p}: ${sha.slice(0, 7)} is already what runtime ${runtimeVersion} runs (${h.serving.kind}). Skipped.`);
        continue;
      }
    }
    runtimes[p] = runtimeVersion;
  }
  const platforms = Object.keys(runtimes);
  if (platforms.length === 0) return console.log("nothing to publish");

  const dist = join(root, opt.dist || "dist");
  if (!opt["no-export"]) {
    rmSync(dist, { recursive: true, force: true });
    npx(["expo", "export", ...platforms.flatMap((p) => ["-p", p]), "--output-dir", dist], { ...process.env, CI: "1", EXPO_NO_TELEMETRY: "1" });
  }
  const metadata = JSON.parse(readFileSync(join(dist, "metadata.json"), "utf8"));
  const expoClient = JSON.parse(npx(["expo", "config", "--type", "public", "--json"]));

  // hash every file (sha256 = its R2 name; md5 = the asset key metro gave it), upload the missing ones, publish
  const files = new Map();
  const ref = (path, ext) => {
    if (!files.has(path)) {
      const full = join(dist, path);
      if (!existsSync(full)) die(`missing exported file ${path}`);
      const buf = readFileSync(full);
      const md5 = createHash("md5").update(buf).digest("hex");
      files.set(path, { full, size: buf.length, ext, sha256: createHash("sha256").update(buf).digest("hex"), key: md5 });
    }
    const f = files.get(path);
    return ext === null ? { sha256: f.sha256, key: f.key } : { sha256: f.sha256, key: f.key, ext };
  };
  const body = { channel, commit: sha, message: opt.message || gitSubject(), expoClient, platforms: {} };
  for (const p of platforms) {
    const fm = metadata.fileMetadata?.[p] ?? die(`expo export wrote no ${p} bundle`);
    body.platforms[p] = { runtimeVersion: runtimes[p], launchAsset: ref(fm.bundle, null), assets: fm.assets.map((a) => ref(a.path, a.ext)) };
  }
  let sent = 0;
  let bytes = 0;
  for (const f of files.values()) {
    const head = await fetch(`${BASE}/assets/${f.sha256}`, { method: "HEAD", signal: AbortSignal.timeout(30_000) }).catch(() => null);
    if (head?.status === 200) continue;
    await must("PUT", `/assets/${f.sha256}${f.ext === null ? "" : `?ext=${f.ext}`}`, await openAsBlob(f.full));
    sent++;
    bytes += f.size;
  }
  console.log(`${files.size} files, ${sent} uploaded (${(bytes / 1048576).toFixed(1)} MB), the rest already there`);
  const res = await must("POST", "/publish", body);
  for (const u of res.updates) console.log(`${u.platform}: update ${u.id} on runtime ${u.runtimeVersion} (${u.files} files, native build ${u.nativeBuild ? "yes" : "NOT registered"})`);
}

function gitSubject() {
  try {
    return execFileSync("git", ["log", "-1", "--format=%s"], { cwd: root, encoding: "utf8" }).trim();
  } catch {
    return "";
  }
}

const { pos, opt } = parseArgs(process.argv.slice(2));
const [cmd, a1, a2] = pos;
switch (cmd) {
  case "runtime":
    console.log(runtimeOf(platformArg(a1)));
    break;
  case "register": {
    const platform = platformArg(a1);
    const runtimeVersion = opt.runtime || runtimeOf(platform);
    const r = await must("POST", "/runtime", { platform, runtimeVersion, version: opt.version, build: opt.build, commit: commit() });
    console.log(`${platform}: runtime ${r.runtimeVersion} has a native build (${r.version || "?"} / ${r.build || "?"}, ${r.commit.slice(0, 7)})`);
    break;
  }
  case "publish":
    await publish(opt);
    break;
  case "history": {
    const platform = platformArg(a1);
    const runtimeVersion = opt.runtime || runtimeOf(platform);
    console.log(JSON.stringify(await must("GET", `/history?${q({ channel: opt.channel || "main", platform, runtimeVersion })}`), null, 2));
    break;
  }
  case "rollback": {
    const platform = platformArg(a1);
    if (!a2) die("rollback needs 'embedded' or an update id (see: history)");
    const runtimeVersion = opt.runtime || runtimeOf(platform);
    console.log(JSON.stringify(await must("POST", "/rollback", { channel: opt.channel || "main", platform, runtimeVersion, to: a2 }), null, 2));
    break;
  }
  default:
    die("usage: ota.mjs runtime|register|publish|history|rollback ... (see the top of tools/ota/ota.mjs)");
}
