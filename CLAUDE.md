# herdr-app = Sac Herd

Native iOS + Android app for herdr-core, named **Sac Herd** (store and home screen; `sacherd` in bundle ID,
scheme, file names). Never "Herdr" or its logo in the app name or icon: they belong to the Herdr team. What it is and how it works: `README.md`.

## Rules for this repo
- **Macs use the native app in `mac/`** (below). The phone app is not offered on Macs (App Store Connect "iPhone and
  iPad Apps on Apple Silicon Macs" unchecked, Mac code + `KeyCommands.swift` removed 2026-12-04, `184c63e`). Chats are
  preloaded on every platform (`syncFeeds`, `src/core/session.ts`); every pane reopens on Chat or Terminal as it was
  left (`paneViews`).
- 🚨 **Public repo: nothing private, ever.** No keys, tokens, `.env`, hostnames, IPs, emails, account IDs or
  personal notes. Host, SSH key and Cloudflare service token are entered in the app and kept on the phone only
  (Keychain / Keystore). Examples use `server-1`, `user@host`, `herdr.example.com`.
- No bloat. The app talks to herdr-core only (SSH -> `hc connect`); no server of its own. Only exceptions: it asks
  `sacherd.sacal.dev/updates` for JS updates, registers its push token there for "update ready" pushes, and sends
  crash reports to `sacherd.sacal.dev/crashes` (all below).
- Built to work with herdr-web (`~/github/sacalito/herdr-web`) on one hub: same core, same spaces/tabs, push sent by
  herdr-web (below). A change to either side of that = check the other repo.
- herdr-web has this app's chat mode (2026-12-12): `src/core` copied verbatim to herdr-web `web/core/`, `src/ui/chat` ported to
  `web/chat/` (same file names). A fix to the chat core or chat UI here = copy it to herdr-web too.
- Look = the Herdr app's, like herdr-web (`~/github/sacalito/herdr-web`): reuse its themes, icons and
  TypeScript (`server/hc/connection.ts`, `server/herdr.ts`, `server/layout.ts`) instead of rewriting them.

## mac/ = the native Mac app (Rust, in progress)
- `mac/` = the Herdr desktop app (`herdrdev/herdr-app`, Apache-2.0: Rust + GPUI + libghostty, JS mods for panels),
  imported 2026-12-04 with `git subtree --squash` (upstream `5878172`), to become Sac Herd for macOS. Goal: every
  feature and every edit of the Mac desktop layout above, natively. Ships as a signed DMG (Mac App Store tried too).
- Connection (2026-12-04, Sacal): DEFAULT = this Mac's own herdr-core ("This computer" = the Mac) + each machine
  added to it directly (`hc machine add user@host --name <name>`, the Mac's ssh keys). Spaces live on each machine's
  core, so the phone and herdr-web see the same ones. Installer: `mac/scripts/sacherd-install.sh name=user@host ...`.
  Alternative `--hub <user@hub> [container] [key]`: `"core"` in `~/.config/sacherd/settings.json` =
  `mac/scripts/sacherd-hub-core` (every herdr-core call on the hub like the phone, config `hub.env`; `put` copies the
  Mac file into the hub first); then "This computer" is the hub's own core, not the Mac, and `core_bin::hub()` blocks
  core updates / server commands. A local core with only the HUB added does not work (the hub's own core has no spaces).
  Host list (2026-12-04): in the default mode `hub.env` (`SACHERD_HUB=user@host`, key, container) may still name the
  HOST whose core keeps the list the phone and herdr-web use. Settings > Machines then shows "Host user@host" (its
  list, each machine's state there and on this Mac) and "This Mac"; every host machine is added to the Mac's own core
  directly, same target and name, at app start (`mac/src/hub_sync.rs`) and when that page opens (failures shown, one
  try, new host keys accepted with `accept-new`); nothing is removed from the Mac by itself. "Add a machine" asks
  where: on the host (then here too) or only on this Mac; the host's list is written only by those Add / Remove
  clicks, and by Rename (host machine: renamed on the host, then on this Mac). `SACHERD_HUB_NAME='Office hub'` in
  `hub.env` = the host's display name (Host group title; the shim ignores it). The shim ships in the app (`Contents/Resources/sacherd-hub-core`, `scripts/package`), `~/.local/bin` is
  the fallback. Details: `mac/defaults/AGENTS.md` -> "Settings > Machines with a host".
- The core doc stays `herdr-app` (same as herdr-web and the phone): that is how the three share spaces and tabs.
- 🚨 It never touches the iPhone / iPad / Android app: excluded from `tsc` and eslint; never edit root `package.json`,
  `app.json`, `.gitignore`, `plugins/`, `modules/` for it. After any change here, `node tools/ota/ota.mjs runtime ios`
  and `android` must print the same runtimes as before (no new native build, OTA keeps working).
- Upstream updates: `git remote add herdr-upstream https://github.com/herdrdev/herdr-app.git` (once), then
  `git subtree pull --prefix=mac herdr-upstream master --squash`. Keep our Rust diff small; our UI lives in mods.
- Releases = CI `.github/workflows/desktop-release.yml` on the Mac mini runners (2026-12-04): commit, then
  `git push origin main:desktop-release` = UPDATE. The version is AUTOMATIC (`mac/scripts/sacherd-version.py`: live + 1
  patch, "What's new" from the commit subjects under `mac/` since the last `mac/v*` tag, or a `## [Unreleased]` section
  you write on top of `mac/CHANGELOG.md` — after that release, rename it to the version in a `changelog: ...` commit,
  or the next release repeats it; stamped in CI, never committed; raise `mac/Cargo.toml` by hand only for a
  minor/major jump). UPDATE = (tests, package
  signed with Developer ID, publish to the feed, tag `mac/v<v>`; a few minutes). The notarized DMG only when Sacal
  asks: `gh workflow run desktop-release.yml --ref desktop-release -f dmg=true` (DMG of the live version, notarize + staple,
  `/mac/download` points at it). Cert: `secrets/herdr-app/mac-developer-id/` (owner's private repo), expires 2028-01-03.
- Updates: release builds (`mac/scripts/package`, `HERDR_APP_RELEASE=1`) check `sacherd.sacal.dev/mac/app/latest.json`
  right at launch (an update found then is installed and restarted into at once, since 1.0.9) and every 30 minutes (`EVERY`, `app_releases()` in `mac/src/update.rs`), download, check sha256, swap on restart. Publish:
  `OTA_ENV_FILE=<env with OTA_PUBLISH_TOKEN> mac/scripts/sacherd-publish.sh --dmg <Sac-Herd.dmg> dist/herdr-app-macos-aarch64.tar.gz`
  (`--dmg` = the disk image for first installs: uploaded next to the tarball, `"dmg"` in latest.json, served by
  `sacherd.sacal.dev/mac/download`, the website's "Download for Mac"; without it that link 404s, so pass it every release).
  Install on a Mac: `mac/scripts/sacherd-install.sh [name=user@host ...]` or `--hub ...` (see Connection).
  Version: automatic in CI (above); `mac/Cargo.toml` holds the floor (Sac Herd's own, 1.x); an upstream subtree pull
  that changes it keeps ours.
- Tests like CI: `T=$(mktemp -d); HERDR_APP_HOME=$T cargo test --locked --bin herdr-app`. Without it the tests read the
  real `~/.config/sacherd` (hub mode on the Mac mini) and 2 fail (`terminal_folders_retry_…`, `managed_cores_report_…`).
- Build: Rust 1.95.0, Zig 0.16.0, `just` (`mac/README.md` -> Build from source); `git submodule update --init --depth 1
  mac/vendor/ghostty` first. No "Herdr" name or logo in what ships; keep `mac/LICENSE` + `THIRD-PARTY-NOTICES`.
- **Linux = apt package `sacherd`** (2026-12-07): job `linux` in `desktop-release.yml`, after every Mac UPDATE, same version.
  Docker builder `mac/distribution/linux/Dockerfile` (Ubuntu 24.04, glibc 2.39: Ubuntu 24.04+ / Debian 13+; arm64
  cross-compiled) on runners labelled `sacherd-linux` (the two `mb-github-runner-sacherd*`, Docker only).
  `mac/scripts/sacherd-deb.sh <version> <arch>` packs it (`/usr/lib/sacherd/sacherd`, `/usr/bin/sacherd` sets
  `HERDR_APP_ID=sacherd` so it never groups with an installed Herdr; no `herdr-app.svg` beside it = self-updater off,
  apt updates it). `mac/scripts/sacherd-apt-publish.sh` signs (secret `APT_SIGNING_KEY`, ed25519 `2D815B59…9422B`,
  private key in sacalito `secrets/herdr-app/apt/`) and uploads to sacherd.sacal.dev/apt (Worker `workers/apt.ts`, R2
  `apt/`, InRelease last). Then a clean `apt-get install sacherd` in Docker checks it. Install lines: README; `sacal.dev/sacherd` (sacal.dev repo `public/sacherd`) does it all + herdr-core + `sacherd-update.timer` (hourly, only the sacherd repo + package).
  Hand build without packaging: Rust 1.95.0 + Zig 0.16.0 + the apt dev packages in the Dockerfile, then in `mac/`:
  `ZIG=<zig> HERDR_APP_RELEASE=1 cargo build --release --locked`.

## Releases (how a change reaches the phones)
- **JS-only change**: commit on `main`, then `tools/deploy.sh` (checks + bundle, publish the OTA from this checkout,
  then `git push`; since 2026-12-03, no runner) -> every installed build (TestFlight, APK, Play) gets it on its next
  launch, sees "Update ready · Restart" when it comes to the front (`src/ui/update-banner.tsx`), and gets a push.
  A plain push publishes nothing.
- **iOS native build**: `git push origin main:testflight` -> `testflight.yml` on the Mac mini runner: version =
  `app.json` `expo.version`, build number = App Store Connect's last + 1, upload, tag `testflight/<v>-<b>`, internal
  testers, then external group "Testers" + Beta App Review submission (`tools/ios/add-to-external-testing.mjs`, like MB). `git push origin testflight:release` -> `release.yml` submits the newest TestFlight build for App Review
  (only when the owner says so; the App Store version must equal the build's version; release stays manual).
- **Android native build**: bump `app.json` + `package.json` version, tag `v<version>` -> `android-release.yml`:
  signed APK on GitHub Releases + signed AAB released on Google Play internal testing (`tools/android/play-upload.mjs`).
  `versionCode` comes from the version (1.2.3 -> 1002003). A version bump does not change the OTA runtime.
  Runs on our own Linux runner (label `sacherd-android`, 32 cores, since 2026-12-01: ~10 min vs 35+ min hosted). It
  has no preinstalled tools like a hosted runner: every tool comes from a setup step BEFORE its first use (node too).
  Pushing `main` and the tag together races CI's Android build on the same box: the release can die with "Gradle
  build daemon has been stopped" (2026-12-17, v1.0.3). Fix: `gh run rerun <id> --failed` after CI ends.
- **Checks**: `ci.yml` on every push / PR: typecheck, lint, core tests; native Android build (`sacherd-android`
  runner on pushes, hosted on pull requests) and native iOS build (Mac mini runner, pushes only). Public repo: a
  self-hosted runner never takes a `pull_request` job. Two runners with that label on one box (2026-12-01): two jobs at once, a third waits.
- **Push notifications** are sent by herdr-web on the hub (APNs + FCM), not by this repo; the app only registers its
  device token in the hub's `sacherd-push` document. One exception: "Sac Herd update ready" (below, OTA updates).
- **Actions secrets** (values in the owner's private secrets repo): App Store Connect key/ids, Apple team id, Mac login
  password, Android keystore + password, `SACHERD_GOOGLE_SERVICES_JSON_B64`, `PLAY_SERVICE_ACCOUNT_JSON`,
  `OTA_PUBLISH_TOKEN`, `SACHERD_CRASH_TOKEN`, n8n Slack webhook.

## OTA updates (JS only, self-hosted, no EAS)
- `expo-updates` asks `https://sacherd.sacal.dev/updates/manifest` at every start (channel `main`) and uses a
  downloaded update at the next start; Settings > About > "Check for updates" does it now and shows what runs
  (`embedded` or `update <id>`). Server = the website Worker (`~/github/sacalito/sacherd.sacal.dev`, `workers/ota.ts`, R2).
- **Runtime version** = fingerprint (`runtimeVersion.policy`), per platform: `node tools/ota/ota.mjs runtime ios|android`.
  JS-only change = same runtime = OTA. A **native change needs a new TestFlight / APK build**: new or upgraded
  package with native code, Expo SDK, `app.json` (plugins, permissions, icons; not `version`), `plugins/`,
  `modules/`, `package.json` scripts, `.gitignore`. `targets/` (widget, share extension) is NOT in the fingerprint:
  an OTA does not reach the widget or the extension; ship those changes in a native build.
- **Publishing**: `tools/deploy.sh` from a checkout (env `OTA_PUBLISH_TOKEN` + `EXPO_PUBLIC_SACHERD_CRASH_TOKEN`, or
  `OTA_ENV_FILE`); `.github/workflows/ota.yml` (runner `sacherd-android`) only after each TestFlight / Android
  release and by hand. Both: typecheck, lint, tests and `expo export` side by side, then
  `tools/ota/ota.mjs publish --if-native-build --skip-unchanged --no-export` (`--runtime R` = to an older installed
  build, when the JS does not need the native change): only to runtimes that have a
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
- **"Update ready" pushes** (2026-12-03): while Settings > Notify me is on, `src/ui/update-push.ts` sends the push
  token + platform + runtime + channel to `sacherd.sacal.dev/updates/devices` (again on token / runtime change and
  weekly; `DELETE` when turned off; rules in `src/core/update-push.ts`). Same token as crash reports
  (`EXPO_PUBLIC_SACHERD_CRASH_TOKEN`): none = nothing sent. Every publish then pushes "Sac Herd update ready" (site
  `workers/push.ts`) with data `{kind: "ota", updateId}`: a tap only opens the app, never an agent alert
  (`readAnswer`, the clear task and the sweep ignore it). Android channel `updates` (made in `PushBridge`).

## Crash reports (since 2026-12-02)
- `src/ui/crash-log.ts` saves the last fatal JS error (and iOS native exception); at the next launch
  `src/ui/crash-report.ts` POSTs it once to `sacherd.sacal.dev/crashes` (site `workers/crashes.ts`: 256 KB cap,
  10/min per IP). Android native crashes are not caught yet.
- Token: Actions secret `SACHERD_CRASH_TOKEN` -> `EXPO_PUBLIC_SACHERD_CRASH_TOKEN` (job env of `ota.yml`,
  `testflight.yml`, `android-release.yml`), inlined in the bundle. Not in the fingerprint. Local / CI builds have
  none and send nothing.
- Mac app (2026-12-06): `mac/src/crash.rs` panic hook saves `last-crash.json` in the app home, the next launch POSTs it
  (same JSON, `platform: "macos"`); token `SACHERD_CRASH_TOKEN` inlined at build (`desktop-release.yml`), release builds only.
- Read them (env `OTA_PUBLISH_TOKEN`): `node tools/crash.mjs list [n]`, `node tools/crash.mjs show <id>`.
- Privacy: what a report holds is written in the site's `app/routes/privacy.tsx` and the App Store / Play forms
  (Crash Data, not linked, no tracking). Add a field = update those first.

## How the app keeps things (2026-12-01)
- **Keychain / Keystore = secrets only** (SSH key, Cloudflare token), in slots `sacherd.secrets.<id>[.<n>]` pointed to
  by `KeyMeta.slot`: a key replace writes the new slot, then the meta, then deletes the old one (`src/ui/profiles.ts`).
  Keys are read only with the app in front (`inFront`, storage.ts): a silent push can start the app in the
  background with the phone locked, where Keychain items read as missing. A failed read is "failed" (retry),
  never "gone" (2026-12-03: the phone said the key was gone; it was not).
- Everything else is files (`src/ui/state-files.ts`, `getJson`/`setJson` API): `Documents/state/` (prefs, host list,
  key meta, history, snippets, macros; moved out of the Keychain on first read), `Documents/chats/<profile>/`
  (conversation copies, `src/ui/chat-copies.ts`), `Documents/outbox/<profile>.json` (unsent messages),
  `cache/files/<profile>/` (downloads, written piece by piece). Deleting a host deletes all of its.
- Per-agent UI state is keyed `chatKey(profile, address)` (`src/ui/chat/key.ts`): two hosts can have the same `t4`.
- **Outbox** (`src/ui/chat/store.ts`, rules in `outbox-logic.ts`, 2026-12-22): one entry at a time per agent, in the
  order written. waiting (nothing typed: offline, or the agent's box is taken; goes by itself if < 10 min, older =
  "Send now"), unsure (killed / link lost mid-send), failed. There is no message id in `terminal.send`: the transcript
  and Claude Code's queue on screen are the only dedupe. Unsure settles by itself (`verdict`): in the transcript = done,
  queued on screen = queued, on neither 90 s after its link was gone (`RESEND_AFTER_MS`; hc types what it got up to
  ~63 s later) = sent again. The screen is looked at before the transcript (a queued message moves that way). Slash
  commands, > 10 min, another conversation or any unknown message since = "Send again" asks; such an entry holds
  nobody. Queued / sent ones that never show up (a `/clear` moved the agent to a new transcript) go after 1 h, or by hand with Delete (every state has it); a `/clear` in the
  transcript drops the delivered ones sent before it at once (2026-12-17).
- **Claude Code rewrites what it gets** (seen 2026-12-01), so matching reads past it: pastes are wrapped in
  `<pasted_content id="x">…</pasted_content id="x">` (stripped in `classifyUserText`, `src/core/transcript.ts`),
  images become `[Image #N]` before or after the words (ignored in `matches`, `outbox-logic.ts`; attachments with no
  words = `words: ""`, matched by a message that is only images). A new wrapper =
  bubbles stuck on Sent / Queued: look at the raw transcript line first.
- **The agent's box before a send (2026-12-18)**: Stop (Esc) puts the stopped message back into Claude Code's box,
  `[Image #N]` included, and input-sync mirrors drafts into it. `session.send` therefore takes its turn after pending
  `typeInto` writes (one queue per address), clears whatever the box shows (`inputBoxHeld`, images and folded pastes
  included) and waits until it reads empty; otherwise hc types after the leftover (seen: "hello/clear", doubled
  messages stuck on Queued). 2026-12-22: the box is always read on a fresh watch-only attach over the current link
  (`src/core/box.ts`), never from the chat's live screen (it lags: a draft was retyped over itself), after a ping when
  the link was quiet for 2 s. Not seen empty = nothing typed, the entry waits. Attachments: upload waits for the link;
  a failed chip blocks Send, a tap retries.
- **Input sync** (`src/ui/chat/input-sync.ts`, 2026-12-22): one write at a time, done only when the box shows it; the box
  replaces the draft only when it held all of that draft (`fromBox`). Nothing is mirrored while not connected or while
  an unsure message may still land. **Send now** = ctrl+enter (`session.sendQueued`; ctrl+b leaves it queued); it submits
  the box too, so the box is emptied first and the draft goes back after (`boxTaken`).
- **Pasting images (iOS, 2026-12-17)**: the "Paste" pill = Apple's `ClipboardPasteButton` (UIPasteControl: no "Allow
  Paste" question); the text box's long-press Paste with only an image on the clipboard = `modules/sacherd-paste`
  (hooks `canPerformAction`/`paste:` of `RCTUITextView`/`RCTUITextField`, event `onPasteImage`, the focused Composer
  takes it). `Clipboard.getImageAsync` (+ menu "Paste image") asks every time unless iOS Settings > Apps > Sac Herd >
  Paste from Other Apps = Allow.
- **No `Pressable` / `Tap` around a scroll view (iOS, 2026-12-22)**: while pressed it is the JS responder and React Native
  blocks every scroll view inside it.
- **Answers are selectable in place (2026-12-22)**: `Markdown selectable` draws `@bsky.app/react-native-uitextview` (native;
  React Native's own selectable Text only copies all of it). One selection = one paragraph or bullet. Message actions
  (copy all, share, quote) = the ⋯ under the answer; your own bubbles keep the long press.
- **Try a native change in the simulator before TestFlight** (2026-12-22, ~12 min): copy the tree without `mac/` to the Mac,
  then the `native-ios` steps of `ci.yml` with `-configuration Release` (JS inside, no Metro), `xcrun simctl boot | install |
  launch`, "Try the demo". Put test text in the final answer of `src/core/mock.ts` in the copy only. Xcode 27: the
  simulator window is `Xcode.app/Contents/Applications/DeviceHub.app` (no Simulator.app). Checks without looking:
  `simctl pbpaste` (what Copy took), `simctl spawn <id> launchctl list` (did a link open Safari).
- **Feeds read fast only while watched**: `ChatFeed.watch(on)` from a visible chat (`ChatView active`), not from a
  subscription. Live preview = `terminal.attach {observe: true}` (never types or resizes) into `@xterm/headless`
  (`src/core/screen.ts`); it needs `navigator.userAgent` lent during the lazy load under Hermes; fallback = 1 s
  `terminal.read`.
- **Terminal size follows the active viewer** (2026-12-06, same as herdr-web `server/terminal.ts`): hc gives a terminal
  the size of its last focused/typing viewer and tells only watch-only viewers. So every pane attaches twice: screen
  from `observe` + `resize_notifications` (RESIZE before the repaint), keys/resize/focus on a normal attach whose output
  is dropped. Phone: `attach` in `src/core/session.ts` -> `onSize` -> page `{t: "size"}` (xterm keeps hc's size,
  `tools/terminal/bridge.ts`). Mac: `Core::attach` in `mac/src/hc.rs` (`watch_of`, `Stream::Resize`), `Grid.fitted` vs
  `hc_size` in `mac/src/terminal.rs`. Without it, output drawn for another viewer's width garbles the screen.
- **Notification buttons** act only when the push's `hub` (core id), `turn` and `since` (sent by herdr-web
  `server/apns.ts`) still match, and Approve only picks a yes-like option (`src/core/push-answer.ts`). Pushes
  without them only open the agent.
- **Notifications go away when the agent is over** (2026-12-01, `src/core/push-clear.ts`, `src/ui/push-clear.ts`):
  herdr-web sends a silent push `{kind: "clear", address, hub}` (APNs background / FCM data-only, no title) when
  an alerted agent leaves Needs you / Done or a herdr-web tab opens it; background task `sacherd-push-clear`
  (defined in `index.ts`, the entry, before expo-router) dismisses that agent's notifications. iOS wakes the app
  for only a few per hour and never after a swipe-away, so while the app is open a sweep (`PushBridge`, at most
  1/s + on foreground) also dismisses any whose agent is gone, has another status or is the pane on screen.
- **Claude config folder per agent** (2026-12-02): transcripts, `/resume` list, search and slash commands look in
  the terminal's label `claude.config_dir`, else the process's `CLAUDE_CONFIG_DIR` (`/proc/<pid>/environ`, Mac
  `ps eww`), else `~/.claude` (`CLAUDE_CFG` in `src/core/chat.ts`).
- **Screens read for chat cards** (`src/core/prompt.ts`): numbered menus, menus without numbers (folder trust),
  the sign-in link + code (no transcript yet), "Press Enter to continue", and the mode line under the input box
  (the mode picker presses shift+tab until it shows the one picked). A new Claude Code screen = a card with only
  Cancel: add it there with a test. The phone terminal is narrow, so questions and option labels wrap: a row
  that was full (its next word would not fit) is joined with the row under it (`wrappedParagraph`, 2026-12-02).
  AskUserQuestion takes its question text and option descriptions from the transcript, matched to the screen.
- Lint: `npx expo lint src tools` (CI). Never change `package.json` `scripts` for it: scripts are in the OTA fingerprint.
