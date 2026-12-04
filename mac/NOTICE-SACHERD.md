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
- **Usage data and feedback.** Off and sent nowhere: the endpoints are empty,
  and nothing is collected unless a run sets `HERDR_TELEMETRY_URL`.
- **Self-update.** The app does not update itself (no release feed of ours
  yet; see `TODO(sacherd)` in `src/update.rs`). `herdr-core` updates still come
  from the Herdr team's release server.
- **Icons and art.** The app icon (`assets/icons/SacHerd.icns`,
  `sacherd-icon.png`, `sacherd-icon.svg`), the in-app logo
  (`defaults/frame/welcome/herdr.png`, same file name, new image) and the DMG
  background are Sac Herd's. The upstream icon files are left in place, unused.
- **Packaging.** `scripts/package`, `scripts/install-macos`, `scripts/mac-dmg`,
  `scripts/mac-notary-test`, `scripts/install-linux` build and install the
  renamed app.

Files changed from upstream are listed by `git log -- mac/` in this repository.
