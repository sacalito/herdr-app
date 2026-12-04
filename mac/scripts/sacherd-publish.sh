#!/bin/bash
# Publish a Mac release to the Sac Herd update feed (sacherd.sacal.dev/mac, Worker workers/mac.ts, R2).
#
#   OTA_PUBLISH_TOKEN=... mac/scripts/sacherd-publish.sh [--dmg <file.dmg>] dist/herdr-app-macos-aarch64.tar.gz [changelog.md]
#   (or OTA_ENV_FILE=<file with OTA_PUBLISH_TOKEN=...>)
#
# --dmg <file.dmg> (optional, before the tarball): the same release as a disk image, for first installs. It is
# uploaded next to the tarball under its own file name and named in latest.json as "dmg":
# https://sacherd.sacal.dev/mac/download then redirects to it. Without --dmg, latest.json has no "dmg" and that
# link answers 404 until a release carries one, so pass it on every release once the website offers the download.
#
# The tarball comes from `mac/scripts/package` on a Mac (Sac Herd.app inside). Its version is read from the app
# itself (`Contents/MacOS/Sac Herd --version` needs macOS), so pass SACHERD_VERSION when publishing from Linux.
# Uploads the tarball (and the optional changelog) under /mac/app/<version>/, then latest.json: installed apps
# see it within the hour (Settings > Updates checks now) and swap on restart.
set -euo pipefail
usage='usage: sacherd-publish.sh [--dmg <file.dmg>] <herdr-app-macos-<arch>.tar.gz> [changelog.md]'
dmg=
if [ "${1:-}" = --dmg ]; then dmg=${2:?$usage}; shift 2; fi
tarball=${1:?$usage}
changelog=${2:-}
feed=${SACHERD_RELEASES_URL:-https://sacherd.sacal.dev/mac}
[ -n "${OTA_ENV_FILE:-}" ] && . "$OTA_ENV_FILE"
: "${OTA_PUBLISH_TOKEN:?set OTA_PUBLISH_TOKEN (or OTA_ENV_FILE)}"

name=$(basename "$tarball")
case "$name" in herdr-app-macos-*.tar.gz) target=${name#herdr-app-}; target=${target%.tar.gz} ;; *) echo "not a mac release tarball: $name" >&2; exit 1 ;; esac
version=${SACHERD_VERSION:-}
if [ -z "$version" ]; then
  work=$(mktemp -d); trap 'rm -rf "$work"' EXIT
  tar -xzf "$tarball" -C "$work" "Sac Herd.app/Contents/MacOS/Sac Herd"
  version=$("$work/Sac Herd.app/Contents/MacOS/Sac Herd" --version | sed -n 's/^herdr-app //p')
fi
[[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+ ]] || { echo "no version (got '$version')" >&2; exit 1; }
dmg_json=
if [ -n "$dmg" ]; then
  [ -f "$dmg" ] || { echo "no such file: $dmg" >&2; exit 1; }
  dmg_name=$(basename "$dmg")
  [[ $dmg_name =~ ^[A-Za-z0-9._-]+\.dmg$ ]] || { echo "dmg name must be letters, digits, . _ - and end in .dmg: $dmg_name" >&2; exit 1; }
  dmg_sha=$(shasum -a 256 "$dmg" 2>/dev/null || sha256sum "$dmg"); dmg_sha=${dmg_sha%% *}
  dmg_url="$feed/app/$version/$dmg_name"
  dmg_json=$(printf ',"dmg":"%s"' "$dmg_url")
fi
sha=$(shasum -a 256 "$tarball" 2>/dev/null || sha256sum "$tarball"); sha=${sha%% *}
url="$feed/app/$version/$name"

put() { curl -fsS --max-time 600 -X PUT -H "Authorization: Bearer $OTA_PUBLISH_TOKEN" "$@"; echo; }
echo "publish: Sac Herd $version ($target, sha256 $sha)"
put --data-binary @"$tarball" -H "content-type: application/gzip" "$url?sha256=$sha"
[ -n "$dmg" ] && put --data-binary @"$dmg" -H "content-type: application/x-apple-diskimage" "$dmg_url?sha256=$dmg_sha"
[ -n "$changelog" ] && put --data-binary @"$changelog" -H "content-type: text/markdown" "$feed/app/$version/changelog.md"
printf '{"version":"%s","targets":{"%s":{"url":"%s","sha256":"%s"}}%s}' "$version" "$target" "$url" "$sha" "$dmg_json" \
  | put --data-binary @- -H "content-type: application/json" "$feed/app/latest.json"
curl -fsS --max-time 30 "$feed/app/latest.json"; echo
