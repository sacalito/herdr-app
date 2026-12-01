// add-to-external-testing.mjs — put an uploaded build in front of TestFlight EXTERNAL testers.
// Port of the MB Smart iOS app's scripts/add-to-external-testing.sh. Run after add-to-internal-testing.mjs
// (that one waits for processing and sets "What to Test").
//
// Each step is skipped when already done, so re-running is safe:
//   1. Finds the external beta group (the first non-internal group, or GROUP_NAME). None -> warning, exit 0.
//   2. Finds the build (must be VALID; waits up to WAIT_MINUTES).
//   3. Links the build to the group (POST /v1/betaGroups/{id}/relationships/builds).
//   4. SUBMITS IT FOR BETA APP REVIEW (POST /v1/betaAppReviewSubmissions). Linking alone only makes it eligible:
//      without the submission the build sits at READY_FOR_BETA_SUBMISSION forever.
//      Apple allows one build per version in beta review at a time: then exit 3 (the workflow treats it as a warning).
// Beta App Review takes ~24-48 h for a new marketing version's first build; later builds of the same version are
// usually approved at once (but still have to be submitted).
//
// USAGE: node tools/ios/add-to-external-testing.mjs <version> <build>
// Env: ASC_* (see lib/asc.mjs), GROUP_NAME, WAIT_MINUTES (default 30).
import { APP_ID, call, die, get, sleep } from "./lib/asc.mjs";

const [V, B] = process.argv.slice(2);
if (!V || !B) die("usage: add-to-external-testing.mjs <version> <build>");
const GROUP_NAME = process.env.GROUP_NAME || "";
const WAIT = Number(process.env.WAIT_MINUTES || 30) * 60_000;

// --- 1. the external group ---
let groups = (await get(`/v1/apps/${APP_ID}/betaGroups?limit=200`)).data.filter((g) => !g.attributes.isInternalGroup);
if (GROUP_NAME) groups = groups.filter((g) => g.attributes.name === GROUP_NAME);
if (!groups.length) {
  console.log(`::warning::no external TestFlight group${GROUP_NAME ? ` named '${GROUP_NAME}'` : ""}: nothing to do`);
  process.exit(0);
}
const group = groups[0];
console.log(`▶ external group: '${group.attributes.name}' (${group.id})`);

// --- 2. the build ---
const deadline = Date.now() + WAIT;
let build;
for (;;) {
  const r = await get(`/v1/builds?filter[app]=${APP_ID}&filter[preReleaseVersion.version]=${V}&filter[version]=${B}`);
  build = r.data[0];
  const st = build?.attributes.processingState;
  if (st === "VALID") break;
  if (st === "FAILED" || st === "INVALID") die(`build ${V} (${B}) is ${st}`);
  if (Date.now() >= deadline) die(`build ${V} (${B}) not VALID after ${WAIT / 60_000} min: ${st ?? "not visible yet"}`);
  console.log(`   … ${st ? "processing" : "not visible yet"}, checking again in 60s`);
  await sleep(60_000);
}
const BID = build.id;

// --- 3. link to the group ---
await call(`/v1/betaGroups/${group.id}/relationships/builds`, "POST", { data: [{ type: "builds", id: BID }] }, [204]);
console.log("▶ linked to the group");

// --- 4. submit for Beta App Review ---
const existing = (await get(`/v1/builds/${BID}/betaAppReviewSubmission`)).data;
if (existing) {
  console.log(`▶ already submitted for review: ${existing.attributes.betaReviewState}`);
} else {
  const r = await call(
    "/v1/betaAppReviewSubmissions",
    "POST",
    { data: { type: "betaAppReviewSubmissions", relationships: { build: { data: { type: "builds", id: BID } } } } },
    [201, 422],
  );
  if (r.status === 422) {
    const msg = (r.body?.errors ?? []).map((e) => e.detail ?? "").join("; ");
    if (!msg.toLowerCase().includes("another build")) die(`POST /v1/betaAppReviewSubmissions -> HTTP 422: ${msg}`);
    console.log(`⏸ not submitted: ${msg}`);
    console.log("   The build is in the group. Re-run once that review finishes (later builds of the version are then usually approved at once).");
    process.exit(3);
  }
  console.log(`▶ submitted for Beta App Review: ${r.body?.data?.attributes?.betaReviewState}`);
}

const state = (await get(`/v1/builds/${BID}/buildBetaDetail`)).data.attributes.externalBuildState;
console.log(`✅ ${V} (${B}) external state: ${state}`);
