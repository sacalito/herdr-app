// Tiny App Store Connect REST client shared by the tools/ios scripts (no dependencies, Node 20+).
// Auth is an ES256 JWT signed with the App Store Connect API key (.p8), the same key altool uploads with.
// Config comes from the environment only (public repo: no IDs in the code):
//   ASC_KEY_ID, ASC_ISSUER_ID, ASC_KEY_PATH (path to the .p8), ASC_APP_ID (the app's Apple ID).
import { createPrivateKey, sign } from "node:crypto";
import { readFileSync } from "node:fs";

const BASE = "https://api.appstoreconnect.apple.com";

export function die(msg) {
  console.error(`❌ ${msg}`);
  process.exit(1);
}

function env(name) {
  const v = process.env[name];
  if (!v) die(`${name} is not set`);
  return v;
}

export const APP_ID = env("ASC_APP_ID");
const KEY_ID = env("ASC_KEY_ID");
const ISSUER = env("ASC_ISSUER_ID");
let key;
try {
  key = createPrivateKey(readFileSync(env("ASC_KEY_PATH")));
} catch (e) {
  die(`can't read the API key at ASC_KEY_PATH: ${e.message}`);
}

const b64 = (x) => Buffer.from(x).toString("base64url");

function token() {
  // Fresh per call; Apple caps a token's lifetime at 20 min, we use 10.
  const now = Math.floor(Date.now() / 1000);
  const input = `${b64(JSON.stringify({ alg: "ES256", kid: KEY_ID, typ: "JWT" }))}.${b64(
    JSON.stringify({ iss: ISSUER, iat: now, exp: now + 600, aud: "appstoreconnect-v1" }),
  )}`;
  // JWS wants raw r||s, not DER.
  return `${input}.${b64(sign("sha256", Buffer.from(input), { key, dsaEncoding: "ieee-p1363" }))}`;
}

// Returns { status, body }. Exits with Apple's error unless status is in `ok`.
export async function call(path, method = "GET", body, ok = [200, 201, 204]) {
  const headers = { Authorization: `Bearer ${token()}` };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  let res;
  try {
    res = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch (e) {
    die(`${method} ${path}: ${e.cause?.message ?? e.message}`);
  }
  const raw = await res.text();
  let parsed = null;
  try {
    parsed = raw ? JSON.parse(raw) : null;
  } catch {
    parsed = { raw: raw.slice(0, 500) };
  }
  if (!ok.includes(res.status)) {
    const detail = parsed?.errors?.length
      ? parsed.errors.map((e) => `${e.title}: ${e.detail}`).join("; ")
      : JSON.stringify(parsed);
    die(`${method} ${path} -> HTTP ${res.status}: ${detail}`);
  }
  return { status: res.status, body: parsed };
}

export const get = async (path) => (await call(path)).body;

// Every page of a list endpoint (follows links.next).
export async function getAll(path) {
  const out = [];
  let next = path;
  while (next) {
    const page = await get(next);
    out.push(...page.data);
    next = page.links?.next ? page.links.next.replace(BASE, "") : null;
  }
  return out;
}

// "1.9.1" -> [1, 9, 1]; missing parts count as 0, so 1.9 == 1.9.0.
export function versionKey(v) {
  const p = v.split(".").map(Number);
  while (p.length < 3) p.push(0);
  return p;
}

export function cmpVersion(a, b) {
  const x = versionKey(a);
  const y = versionKey(b);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
}

// App Store version states that still take builds (same version allowed).
export const EDITABLE = new Set([
  "PREPARE_FOR_SUBMISSION",
  "DEVELOPER_REJECTED",
  "REJECTED",
  "METADATA_REJECTED",
  "INVALID_BINARY",
]);

export const storeState = (v) => v.attributes.appVersionState || v.attributes.appStoreState || "UNKNOWN";

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
