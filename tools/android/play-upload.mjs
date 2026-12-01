#!/usr/bin/env node
// Uploads a signed Android App Bundle to Google Play and releases it on a track (default: internal).
// Usage: node tools/android/play-upload.mjs <file.aab> <release name> [track]
// Env: PLAY_SERVICE_ACCOUNT_JSON = the service account key JSON (never in the repo: a CI secret).
// No dependencies: the OAuth token is a JWT signed with node:crypto.
import { createSign } from "node:crypto";
import { readFileSync } from "node:fs";

const PACKAGE = "dev.sacal.sacherd";
const [file, name, track = "internal"] = process.argv.slice(2);
if (!file || !name) {
  console.error("usage: play-upload.mjs <file.aab> <release name> [track]");
  process.exit(2);
}
const sa = JSON.parse(process.env.PLAY_SERVICE_ACCOUNT_JSON || "null");
if (!sa?.private_key) {
  console.error("PLAY_SERVICE_ACCOUNT_JSON is not set");
  process.exit(2);
}

const b64url = (b) => Buffer.from(b).toString("base64url");

async function token() {
  const now = Math.floor(Date.now() / 1000);
  const head = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = b64url(
    JSON.stringify({ iss: sa.client_email, scope: "https://www.googleapis.com/auth/androidpublisher", aud: sa.token_uri, iat: now, exp: now + 3600 }),
  );
  const sig = createSign("RSA-SHA256").update(`${head}.${claims}`).sign(sa.private_key);
  const r = await fetch(sa.token_uri, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: `${head}.${claims}.${b64url(sig)}` }),
  });
  if (!r.ok) throw new Error(`oauth ${r.status}: ${await r.text()}`);
  return (await r.json()).access_token;
}

const API = `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${PACKAGE}`;
const auth = { authorization: `Bearer ${await token()}` };

async function call(method, path, body) {
  const r = await fetch(API + path, {
    method,
    headers: { ...auth, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await r.text();
  if (!r.ok) throw new Error(`${method} ${path}: ${r.status} ${text.slice(0, 500)}`);
  return text ? JSON.parse(text) : {};
}

const edit = await call("POST", "/edits", {});
try {
  const up = await fetch(`https://androidpublisher.googleapis.com/upload/androidpublisher/v3/applications/${PACKAGE}/edits/${edit.id}/bundles?uploadType=media`, {
    method: "POST",
    headers: { ...auth, "content-type": "application/octet-stream" },
    body: readFileSync(file),
  });
  const upText = await up.text();
  if (!up.ok) throw new Error(`bundle upload: ${up.status} ${upText.slice(0, 500)}`);
  const { versionCode } = JSON.parse(upText);
  await call("PUT", `/edits/${edit.id}/tracks/${track}`, {
    track,
    releases: [{ name, versionCodes: [String(versionCode)], status: "completed" }],
  });
  await call("POST", `/edits/${edit.id}:commit`);
  console.log(`play: ${name} (version code ${versionCode}) released on ${track}`);
} catch (e) {
  await call("DELETE", `/edits/${edit.id}`).catch(() => {});
  console.error(String(e.message || e));
  process.exit(1);
}
