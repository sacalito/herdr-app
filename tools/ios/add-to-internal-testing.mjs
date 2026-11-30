// add-to-internal-testing.mjs — put an uploaded build in front of TestFlight INTERNAL testers.
// (The MB Smart iOS app's add-to-external-testing.sh does the external side; internal needs no Beta App Review.)
//
// Each step is skipped when already done, so re-running is safe:
//   1. Finds the internal beta groups (all of them, or GROUP_NAME). None -> warning, exit 0
//      (make one once in App Store Connect -> TestFlight -> Internal Testing, "automatic distribution" on).
//   2. Waits (up to WAIT_MINUTES) for the build's processing to finish: VALID.
//   3. Sets "What to Test" (WHATS_NEW, default "Bug fixes and improvements." when empty).
//   4. A group with automatic distribution (hasAccessToAllBuilds) gets every VALID build by itself;
//      any other internal group is linked to the build (POST /v1/betaGroups/{id}/relationships/builds).
// Export compliance is answered by ITSAppUsesNonExemptEncryption=false (app.json ios.infoPlist).
//
// USAGE: node tools/ios/add-to-internal-testing.mjs <version> <build>
// Env: ASC_* (see lib/asc.mjs), GROUP_NAME, WHATS_NEW, WAIT_MINUTES (default 30).
import { APP_ID, call, die, get, sleep } from "./lib/asc.mjs";

const [V, B] = process.argv.slice(2);
if (!V || !B) die("usage: add-to-internal-testing.mjs <version> <build>");
const GROUP_NAME = process.env.GROUP_NAME || "";
const WHATS_NEW = process.env.WHATS_NEW || "";
const WAIT = Number(process.env.WAIT_MINUTES || 30) * 60_000;

// --- 1. the internal groups ---
let groups = (await get(`/v1/apps/${APP_ID}/betaGroups?limit=200`)).data.filter((g) => g.attributes.isInternalGroup);
if (GROUP_NAME) groups = groups.filter((g) => g.attributes.name === GROUP_NAME);
if (!groups.length) {
  console.log(
    `::warning::no internal TestFlight group${GROUP_NAME ? ` named '${GROUP_NAME}'` : ""} — create one in App Store Connect (TestFlight -> Internal Testing, automatic distribution on)`,
  );
  process.exit(0);
}

// --- 2. the build, once processed ---
const deadline = Date.now() + WAIT;
let build;
for (;;) {
  const r = await get(`/v1/builds?filter[app]=${APP_ID}&filter[preReleaseVersion.version]=${V}&filter[version]=${B}`);
  build = r.data[0];
  const st = build?.attributes.processingState;
  if (st === "VALID") break;
  if (st === "FAILED" || st === "INVALID") die(`build ${V} (${B}) is ${st} — check the App Store Connect email`);
  if (Date.now() >= deadline) die(`build ${V} (${B}) not VALID after ${WAIT / 60_000} min — ${st ?? "not visible yet"}`);
  console.log(`   … ${st ? "processing" : "not visible yet"}, checking again in 60s`);
  await sleep(60_000);
}
const BID = build.id;
console.log(`▶ build: ${V} (${B})  state=VALID  (${BID})`);

// --- 3. "What to Test" ---
const locs = (await get(`/v1/builds/${BID}/betaBuildLocalizations`)).data;
const loc = locs.find((l) => l.attributes.locale === "en-US") ?? locs[0];
const current = loc?.attributes.whatsNew;
const text = WHATS_NEW || (current ? null : "Bug fixes and improvements.");
if (text && text !== current) {
  if (loc) {
    await call(`/v1/betaBuildLocalizations/${loc.id}`, "PATCH", {
      data: { type: "betaBuildLocalizations", id: loc.id, attributes: { whatsNew: text } },
    });
  } else {
    await call("/v1/betaBuildLocalizations", "POST", {
      data: {
        type: "betaBuildLocalizations",
        attributes: { locale: "en-US", whatsNew: text },
        relationships: { build: { data: { type: "builds", id: BID } } },
      },
    });
  }
  console.log(`▶ What to Test: ${JSON.stringify(text)}`);
} else {
  console.log(`▶ What to Test: ${JSON.stringify(current)} (unchanged)`);
}

// --- 4. the groups ---
for (const g of groups) {
  const name = g.attributes.name;
  if (g.attributes.hasAccessToAllBuilds) {
    console.log(`▶ group '${name}': automatic distribution — gets the build by itself`);
    continue;
  }
  await call(`/v1/betaGroups/${g.id}/relationships/builds`, "POST", { data: [{ type: "builds", id: BID }] }, [204]);
  console.log(`▶ group '${name}': linked`);
}

const state = (await get(`/v1/builds/${BID}/buildBetaDetail`)).data.attributes.internalBuildState;
console.log(`✅ ${V} (${B}) internal state: ${state}`);
