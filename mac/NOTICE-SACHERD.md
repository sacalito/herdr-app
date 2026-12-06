# Sac Herd for Mac: notice of modification

This folder is a modified version of the Herdr desktop app
(`herdrdev/herdr-app`, https://github.com/herdrdev/herdr-app), which is
licensed under the Apache License, Version 2.0. The upstream `LICENSE`,
`THIRD-PARTY-NOTICES`, `licenses/` and all upstream copyright lines are kept
unchanged. Sac Herd is not affiliated with or endorsed by the Herdr team.
"Herdr" and `herdr-core` are named here only to say where the code comes
from and which core the app talks to.

It still runs on the Herdr team's unmodified `herdr-core` (`hc`): that
binary, its name, its protocol and its own release server are not changed.

## What was changed

- **Name and bundle.** The app is "Sac Herd": bundle `Sac Herd.app`,
  executable `Contents/MacOS/Sac Herd`, bundle id `dev.sacal.sacherd.mac`,
  window titles, the macOS menu, setup screens, toasts, settings, welcome and
  command descriptions. The `herdr-app` CLI name, the `HERDR_*` environment
  variables and the `"herdr"` mod module name are kept: they are API.
- **App folder.** `~/.config/sacherd` (was `~/.config/herdr-app`), so settings,
  layouts, mods and the control socket are never shared with an installed
  Herdr.
- **Usage data, feedback and crash reports.** The usage telemetry and the
  feedback form are removed (below). Release builds send a crash report after
  a crash, at the next launch, to Sac Herd's own website (`src/crash.rs`).
- **Self-update.** The app does not update itself (no release feed of ours
  yet; see `TODO(sacherd)` in `src/update.rs`). `herdr-core` updates still come
  from the Herdr team's release server.
- **Icons and art.** The app icon (`assets/icons/SacHerd.icns`,
  `sacherd-icon.png`, `sacherd-icon.svg`), the in-app logo
  (`defaults/frame/welcome/herdr.png`, same file name, new image) and the DMG
  background are Sac Herd's. The upstream icon files are left in place, unused.
- **Packaging.** `scripts/package`, `scripts/install-macos`, `scripts/mac-dmg`,
  `scripts/mac-notary-test` build and install the renamed app.

## Removed from upstream

Sac Herd is a Mac app with one layout. After a `git subtree pull`, delete
these again (and what the pull adds beside them):

- Feedback form: `src/feedback.rs`, `defaults/frame/feedback/`, the
  `app.feedback` command, the `herdr-app feedback` verb, Help > Send
  Feedback, Settings > Send feedback, and the mod calls `feedbackPreview`,
  `feedbackPasteImage`, `feedbackPickImages`, `feedbackAttachImages`,
  `feedbackClearImages`, `sendFeedback` (also out of `defaults/herdr.d.ts`,
  `api/herdr.d.ts`, `api/released/herdr.d.ts` and the kitchen-sink fixture).
- Usage telemetry: `src/telemetry.rs`, every `crate::telemetry::` call,
  the `telemetry` setting, the mod call `telemetry()`, `mods::kinds`,
  `programs::agent_name`.
- Layouts, themes and their mods: `defaults/layouts/terminals.json`,
  `defaults/layouts/win98.json`, `defaults/layouts/win98.svg`,
  `defaults/themes/win98.json`, `defaults/mods/terminals-bar/`,
  `defaults/mods/terminals-pane/`, `defaults/mods/workspace-status/` (and
  their tests in `src/mods/render_tests.rs`, `src/settings.rs`,
  `src/window.rs`). `defaults/layouts/main.json` and its mods stay: tests
  use them. `defaults/mods/win98/` and `licenses/CC-BY-SA-3.0.txt` (its font
  license; entries cut from `licenses/inventory.json` + `THIRD-PARTY-NOTICES`).
- Upstream CI and release files: `.github/` (workflows, issue templates,
  dependabot), `scripts/ci-apt`, `scripts/ci-sources`, `scripts/test-base`,
  `scripts/gpui-base.Cargo.lock`, `scripts/test_distribution.py`.
- Windows and Linux installers: `distribution/install.sh`,
  `distribution/install.ps1`, `scripts/install-linux`,
  `scripts/install-windows.ps1`, `scripts/test-install-windows.ps1`, and
  the `[linux]` / `[windows]` recipes of the `justfile`.
- Benchmarks and Linux sandbox tests: `scripts/bench.py`,
  `scripts/bench_compare.py`, `scripts/test_bench.py`,
  `scripts/test-peek-paste`, `scripts/test-terminal-lifetime`.

Files changed from upstream are listed by `git log -- mac/` in this repository.
