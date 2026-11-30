// release-state.mjs — decide the version + build of the next TestFlight upload by asking App Store Connect.
// Port of the MB Smart iOS app's scripts/release-state.sh. Nothing is committed: the numbers live in the
// runner only (the version comes from app.json, the build from App Store Connect).
//
// THE RULE:
//   - app.json's expo.version is live on the App Store, in review, waiting for review (any App Store version
//     state except the editable ones), or a higher version is -> BUMP THE VERSION to the next patch, build 1
//     (or the next unused build of that version). Apple closes a version's train once it's submitted.
//   - Otherwise (no App Store version yet, or still being prepared / rejected) -> keep the version,
//     build = highest build already uploaded for it + 1 (1 if none).
//
// USAGE:
//   node tools/ios/release-state.mjs                 # report + decision
//   node tools/ios/release-state.mjs --github-env    # also appends VERSION= / BUILD= to $GITHUB_ENV
// Env: ASC_KEY_ID, ASC_ISSUER_ID, ASC_KEY_PATH, ASC_APP_ID (see lib/asc.mjs).
// Last line of output (machine-readable): DECISION=<next-build|bump-version> NEXT=<version> <build>
import { appendFileSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { APP_ID, EDITABLE, cmpVersion, die, get, getAll, storeState } from "./lib/asc.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
const cur = JSON.parse(readFileSync(join(root, "app.json"), "utf8")).expo.version;
if (!/^\d+(\.\d+){1,2}$/.test(cur)) die(`app.json expo.version must look like 1.2 or 1.2.3 (got '${cur}')`);

const store = (await get(`/v1/apps/${APP_ID}/appStoreVersions?filter[platform]=IOS&limit=200`)).data;
const closed = store.filter((v) => !EDITABLE.has(storeState(v)));
const highestClosed = closed.sort((a, b) => cmpVersion(b.attributes.versionString, a.attributes.versionString))[0];

async function uploadedBuilds(version) {
  const data = await getAll(
    `/v1/builds?filter[app]=${APP_ID}&filter[preReleaseVersion.version]=${version}&limit=200&fields[builds]=version`,
  );
  return data
    .map((b) => b.attributes.version)
    .filter((v) => /^\d+$/.test(v))
    .map(Number)
    .sort((a, b) => a - b);
}

function nextPatch(v) {
  const p = v.split(".");
  return p.length === 2 ? `${v}.1` : [...p.slice(0, -1), String(Number(p.at(-1)) + 1)].join(".");
}

console.log(`app.json version: ${cur}`);
const mine = store.find((v) => cmpVersion(v.attributes.versionString, cur) === 0);
console.log(`App Store ${cur}: ${mine ? storeState(mine) : "no App Store version (not submitted)"}`);
if (highestClosed) {
  console.log(`highest submitted/live: ${highestClosed.attributes.versionString} (${storeState(highestClosed)})`);
}

let version, decision;
if (highestClosed && cmpVersion(cur, highestClosed.attributes.versionString) <= 0) {
  const hv = highestClosed.attributes.versionString;
  version = nextPatch(hv);
  decision = "bump-version";
  console.log(`→ ${cur} is closed on the App Store (≤ ${hv}): upload as ${version}`);
  console.log(`::warning::app.json says ${cur} but the App Store has closed it; this upload is ${version}. Bump expo.version in app.json.`);
} else {
  version = cur;
  decision = "next-build";
}
const used = await uploadedBuilds(version);
const build = used.length ? used.at(-1) + 1 : 1;
console.log(`uploaded builds for ${version}: ${used.join(", ") || "none"} → next build ${build}`);
console.log(`DECISION=${decision} NEXT=${version} ${build}`);

if (process.argv.includes("--github-env")) {
  if (!process.env.GITHUB_ENV) die("--github-env needs GITHUB_ENV");
  appendFileSync(process.env.GITHUB_ENV, `VERSION=${version}\nBUILD=${build}\n`);
}
