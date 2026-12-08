#!/bin/bash
# A drag-to-Applications DMG of Sac Herd for Mac, with macOS's own hdiutil (no create-dmg, no Homebrew).
#
#   mac/scripts/sacherd-dmg.sh dist/herdr-app-macos-aarch64.tar.gz dist/SacHerd-<version>.dmg
#
# Input: the release tarball from `mac/scripts/package` (Sac Herd.app inside, signed as package signed it:
# Developer ID when APPLE_CERTIFICATE_P12 is set, otherwise ad hoc). The DMG holds the app and an
# Applications link. Not notarized: when the team has a Developer ID certificate, switch to `mac-dmg`
# (signed + notarized) in .github/workflows/desktop-release.yml.
set -euo pipefail
tarball=${1:?usage: sacherd-dmg.sh <herdr-app-macos-aarch64.tar.gz> <out.dmg>}
out=${2:?usage: sacherd-dmg.sh <herdr-app-macos-aarch64.tar.gz> <out.dmg>}
[[ $(uname -s) == Darwin ]] || { echo 'sacherd-dmg needs macOS (hdiutil)' >&2; exit 1; }
[[ $out == *.dmg ]] || { echo 'output must end in .dmg' >&2; exit 1; }
work=$(mktemp -d "${TMPDIR:-/tmp}/sacherd-dmg.XXXXXX")
trap 'rm -rf "$work"' EXIT
mkdir "$work/root"
tar -xzf "$tarball" -C "$work/root"
[[ -d "$work/root/Sac Herd.app" ]] || { echo "no Sac Herd.app in $tarball" >&2; exit 1; }
ln -s /Applications "$work/root/Applications"
rm -f "$out"
hdiutil create -quiet -volname "Sac Herd" -srcfolder "$work/root" -fs HFS+ -format UDZO -imagekey zlib-level=9 -ov "$out"
hdiutil verify -quiet "$out"
echo "dmg: $out ($(du -h "$out" | cut -f1))"
