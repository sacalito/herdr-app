// submit-for-review.mjs — submit an uploaded build for APP STORE review (the public release).
// Port of the MB Smart iOS app's scripts/submit-for-review.sh. Not TestFlight.
//
// DRY RUN BY DEFAULT: without --submit it only reads App Store Connect and prints what it would do.
// With --submit (each step is skipped when already done, so re-running is safe):
//   1. Finds the build; must be VALID with export compliance answered.
//   2. Creates the App Store version (releaseType AFTER_APPROVAL = goes live once approved),
//      or reuses it while it's still editable.
//   3. Attaches the build to it.
//   4. Sets "What's New" on every localization to ONE line: "Bug fixes and improvements."
//   5. Creates a review submission and adds the version to it. Apple validates the version here —
//      missing metadata fails at this step, before anything is sent.
//   6. Submits it (PATCH /v1/reviewSubmissions/{id} submitted=true).
// Once submitted, Apple takes no more builds for this version: the next release-state says bump-version.
// Already WAITING_FOR_REVIEW / IN_REVIEW -> reports it and exits 0.
//
// USAGE: node tools/ios/submit-for-review.mjs [--submit] <version> <build>
// Env: ASC_* (see lib/asc.mjs).
import { APP_ID, EDITABLE, call, die, get, storeState } from "./lib/asc.mjs";

const args = process.argv.slice(2);
const SUBMIT = args[0] === "--submit";
if (SUBMIT) args.shift();
const [V, B] = args;
if (!V || !B) die("usage: submit-for-review.mjs [--submit] <version> <build>");
const WHATS_NEW = "Bug fixes and improvements."; // always this one line — by decision, not a default
const SUBMITTED = new Set(["WAITING_FOR_REVIEW", "IN_REVIEW"]);

const would = (msg) => console.log(`${SUBMIT ? "▶" : "·"} ${msg}${SUBMIT ? "" : "   (dry run)"}`);

// --- 1. the build ---
const builds = (await get(`/v1/builds?filter[app]=${APP_ID}&filter[preReleaseVersion.version]=${V}&filter[version]=${B}`)).data;
if (!builds.length) die(`build ${V} (${B}) not found in App Store Connect — upload it first`);
const build = builds[0];
const BID = build.id;
if (build.attributes.processingState !== "VALID") {
  die(`build ${V} (${B}) is ${build.attributes.processingState}, not VALID — wait for processing`);
}
if (build.attributes.usesNonExemptEncryption == null) {
  die(`build ${V} (${B}) has no export compliance answer (ITSAppUsesNonExemptEncryption missing from Info.plist?)`);
}
console.log(`▶ build: ${V} (${B})  state=VALID  (${BID})`);

// --- 2. the App Store version ---
const mine = (await get(`/v1/apps/${APP_ID}/appStoreVersions?filter[platform]=IOS&filter[versionString]=${V}`)).data;
let VID = null;
if (mine.length) {
  const st = storeState(mine[0]);
  VID = mine[0].id;
  if (SUBMITTED.has(st)) {
    console.log(`✅ ${V} is already ${st} — nothing to do`);
    process.exit(0);
  }
  if (!EDITABLE.has(st)) die(`App Store version ${V} is ${st} — it can't take a build any more; bump the version`);
  console.log(`▶ App Store version ${V}: ${st} (${VID})`);
} else {
  would(`create App Store version ${V} (AFTER_APPROVAL) with build ${B}`);
  if (SUBMIT) {
    const { body } = await call("/v1/appStoreVersions", "POST", {
      data: {
        type: "appStoreVersions",
        attributes: { platform: "IOS", versionString: V, releaseType: "AFTER_APPROVAL" },
        relationships: {
          app: { data: { type: "apps", id: APP_ID } },
          build: { data: { type: "builds", id: BID } },
        },
      },
    });
    VID = body.data.id;
  }
}

// --- 3. attach the build ---
if (VID) {
  const cur = (await get(`/v1/appStoreVersions/${VID}/build`)).data;
  if (cur?.id === BID) {
    console.log(`▶ build ${B} attached`);
  } else {
    would(`attach build ${B} (was ${cur ? cur.attributes.version : "none"})`);
    if (SUBMIT) {
      await call(`/v1/appStoreVersions/${VID}/relationships/build`, "PATCH", { data: { type: "builds", id: BID } }, [204]);
    }
  }
}

// --- 4. What's New --- (Apple refuses it on the app's first version: nothing released before)
const released = (await get(`/v1/apps/${APP_ID}/appStoreVersions?filter[platform]=IOS&filter[appStoreState]=READY_FOR_SALE,REPLACED_WITH_NEW_VERSION,REMOVED_FROM_SALE,DEVELOPER_REMOVED_FROM_SALE&limit=1`)).data;
const firstVersion = !released.length;
const locs = VID && !firstVersion ? (await get(`/v1/appStoreVersions/${VID}/appStoreVersionLocalizations`)).data : [];
if (firstVersion) console.log("▶ What's New: skipped (first version)");
else if (!VID) would(`set What's New = ${JSON.stringify(WHATS_NEW)} on every localization`);
for (const l of locs) {
  if (l.attributes.whatsNew === WHATS_NEW) {
    console.log(`▶ What's New [${l.attributes.locale}]: ${JSON.stringify(WHATS_NEW)}`);
    continue;
  }
  would(`What's New [${l.attributes.locale}]: ${JSON.stringify(WHATS_NEW)}`);
  if (SUBMIT) {
    await call(`/v1/appStoreVersionLocalizations/${l.id}`, "PATCH", {
      data: { type: "appStoreVersionLocalizations", id: l.id, attributes: { whatsNew: WHATS_NEW } },
    });
  }
}

// --- 5. review submission + item ---
const open = (
  await get(`/v1/reviewSubmissions?filter[app]=${APP_ID}&filter[platform]=IOS&filter[state]=READY_FOR_REVIEW&limit=5`)
).data;
let SID = null;
if (open.length) {
  SID = open[0].id;
  console.log(`▶ reusing open review submission ${SID}`);
} else {
  would("create a review submission");
  if (SUBMIT) {
    const { body } = await call("/v1/reviewSubmissions", "POST", {
      data: {
        type: "reviewSubmissions",
        attributes: { platform: "IOS" },
        relationships: { app: { data: { type: "apps", id: APP_ID } } },
      },
    });
    SID = body.data.id;
  }
}

const items = SID ? (await get(`/v1/reviewSubmissions/${SID}/items?include=appStoreVersion`)).data : [];
if (VID && items.some((i) => i.relationships?.appStoreVersion?.data?.id === VID)) {
  console.log(`▶ version ${V} is in the submission`);
} else {
  would(`add version ${V} to the submission (Apple validates the metadata here)`);
  if (SUBMIT) {
    await call("/v1/reviewSubmissionItems", "POST", {
      data: {
        type: "reviewSubmissionItems",
        relationships: {
          reviewSubmission: { data: { type: "reviewSubmissions", id: SID } },
          appStoreVersion: { data: { type: "appStoreVersions", id: VID } },
        },
      },
    });
  }
}

// --- 6. submit ---
if (!SUBMIT) {
  console.log(`· dry run done — re-run with --submit to send ${V} (${B}) to App Review`);
  process.exit(0);
}
const { body } = await call(`/v1/reviewSubmissions/${SID}`, "PATCH", {
  data: { type: "reviewSubmissions", id: SID, attributes: { submitted: true } },
});
console.log(`▶ submitted: ${body.data.attributes.state}`);
console.log(`✅ ${V} (${B}) App Store state: ${storeState((await get(`/v1/appStoreVersions/${VID}`)).data)}`);
console.log("   WAITING_FOR_REVIEW / IN_REVIEW -> Apple is reviewing (usually ~24h); goes live automatically when approved.");
