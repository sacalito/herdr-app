# herdr-app = Sac Herd

Native iOS + Android app for herdr-core, named **Sac Herd** (store and home screen; `sacherd` in bundle ID,
scheme, file names). Never "Herdr" or its logo in the app name or icon: they belong to the Herdr team. What it is and how it works: `README.md`.

## Rules for this repo
- 🚨 **Public repo: nothing private, ever.** No keys, tokens, `.env`, hostnames, IPs, emails, account IDs or
  personal notes. Host, SSH key and Cloudflare service token are entered in the app and kept on the phone only
  (Keychain / Keystore). Examples use `server-1`, `user@host`, `herdr.example.com`.
- No bloat. The app talks to herdr-core only (SSH -> `hc connect`); no server of its own. Only exception: it asks
  `sacherd.sacal.dev/updates` for JS updates (below).
- Look = the Herdr app's, like herdr-web (`~/github/sacalito/herdr-web`): reuse its themes, icons and
  TypeScript (`server/hc/connection.ts`, `server/herdr.ts`, `server/layout.ts`) instead of rewriting them.

## OTA updates (JS only, self-hosted, no EAS)
- `expo-updates` asks `https://sacherd.sacal.dev/updates/manifest` at every start (channel `main`) and uses a
  downloaded update at the next start; Settings > About > "Check for updates" does it now and shows what runs
  (`embedded` or `update <id>`). Server = the website Worker (`~/github/sacalito/sacherd.sacal.dev`, `workers/ota.ts`, R2).
- **Runtime version** = fingerprint (`runtimeVersion.policy`), per platform: `node tools/ota/ota.mjs runtime ios|android`.
  JS-only change = same runtime = OTA. A **native change needs a new TestFlight / APK build**: new or upgraded
  package with native code, Expo SDK, `app.json` (plugins, permissions, icons; not `version`), `plugins/`,
  `modules/`, `package.json` scripts, `.gitignore`. `targets/` (widget, share extension) is NOT in the fingerprint:
  an OTA does not reach the widget or the extension; ship those changes in a native build.
- **Publishing**: `.github/workflows/ota.yml` on every push to `main` (and after each TestFlight / Android release):
  checks, then `tools/ota/ota.mjs publish --if-native-build --skip-unchanged`: only to runtimes that have a
  registered native build. Otherwise it prints "native change: needs a TestFlight/APK build" and ships nothing.
  `testflight.yml` / `android-release.yml` pin the runtime into the binary (`EXPO_UPDATES_FINGERPRINT_OVERRIDE`,
  also `tools/android/release.sh`) and register it after the upload. Actions secret: `OTA_PUBLISH_TOKEN`.
  The runtime is always computed by `tools/ota/ota.mjs runtime` WITHOUT `SACHERD_GOOGLE_SERVICES_JSON` (Android
  push config: changes the raw fingerprint, never the JS), so an APK built with push and `ota.yml` (no secret) agree.
- **Code signing**: every manifest is signed (RSA-SHA256, keyid `main`); the app only runs updates that verify
  against `certs/certificate.pem` (public, valid to 2036-11-30). The private key is a Worker secret, never here.
  New cert = new runtime = native build.
- **Roll back** (env `OTA_PUBLISH_TOKEN`; per platform, current runtime of this checkout or `--runtime R`):
  ```bash
  node tools/ota/ota.mjs history ios                  # what is served + the last 50 updates
  node tools/ota/ota.mjs rollback ios embedded        # back to the JS inside the build
  node tools/ota/ota.mjs rollback ios <update-id>     # back to an older update (re-served as a new one)
  ```
  The next `ota.yml` run on `main` publishes again: roll back, then fix or revert on `main`.
