#!/bin/bash
# Publish a Mac release to the Sac Herd update feed (sacherd.sacal.dev/mac, Worker workers/mac.ts, R2).
#
#   sacherd-publish.sh [--dmg <file.dmg>] dist/herdr-app-macos-aarch64.tar.gz [changelog.md]   an update
#   sacherd-publish.sh --dmg-only <file.dmg>                                                    a DMG for the live version
#   Env: OTA_PUBLISH_TOKEN, or OTA_ENV_FILE=<file with OTA_PUBLISH_TOKEN=...>.
#
# An update: uploads the tarball (and the optional changelog) under /mac/app/<version>/, then latest.json: installed
# apps see it within the hour (Settings > Updates checks now) and swap on restart. Without --dmg the live
# latest.json's "dmg" is kept, so https://sacherd.sacal.dev/mac/download keeps serving the last notarized DMG.
# --dmg <file.dmg>: the same release as a disk image too (uploaded next to the tarball, named in latest.json).
# --dmg-only <file.dmg>: no new version; the DMG is uploaded under the LIVE version and latest.json's "dmg" points at
# it (everything else in latest.json unchanged). Used by desktop-release.yml when a notarized DMG is asked for.
#
# The tarball comes from `mac/scripts/package` on a Mac (Sac Herd.app inside). Its version is read from the app
# itself (`Contents/MacOS/Sac Herd --version` needs macOS), so pass SACHERD_VERSION when publishing from Linux.
# Needs python3 (JSON).
set -euo pipefail
usage='usage: sacherd-publish.sh [--dmg <file.dmg>] <herdr-app-macos-<arch>.tar.gz> [changelog.md] | --dmg-only <file.dmg>'
feed=${SACHERD_RELEASES_URL:-https://sacherd.sacal.dev/mac}
[ -n "${OTA_ENV_FILE:-}" ] && . "$OTA_ENV_FILE"
: "${OTA_PUBLISH_TOKEN:?set OTA_PUBLISH_TOKEN (or OTA_ENV_FILE)}"
put() { curl -fsS --max-time 600 -X PUT -H "Authorization: Bearer $OTA_PUBLISH_TOKEN" "$@"; echo; }
sha_of() { local s; s=$(shasum -a 256 "$1" 2>/dev/null || sha256sum "$1"); printf '%s' "${s%% *}"; }
dmg_name_ok() { [[ $1 =~ ^[A-Za-z0-9._-]+\.dmg$ ]] || { echo "dmg name must be letters, digits, . _ - and end in .dmg: $1" >&2; exit 1; }; }
live=$(curl -fsS --max-time 30 "$feed/app/latest.json" 2>/dev/null || true)

if [ "${1:-}" = --dmg-only ]; then
  dmg=${2:?$usage}
  [ -f "$dmg" ] || { echo "no such file: $dmg" >&2; exit 1; }
  [ -n "$live" ] || { echo "nothing live at $feed/app/latest.json: publish an update first" >&2; exit 1; }
  version=$(printf '%s' "$live" | python3 -c 'import json,sys; print(json.load(sys.stdin)["version"])')
  [ -z "${SACHERD_VERSION:-}" ] || [ "$SACHERD_VERSION" = "$version" ] || { echo "the feed has $version, not $SACHERD_VERSION" >&2; exit 1; }
  dmg_name=$(basename "$dmg"); dmg_name_ok "$dmg_name"
  dmg_url="$feed/app/$version/$dmg_name"
  echo "publish: DMG for Sac Herd $version"
  put --data-binary @"$dmg" -H "content-type: application/x-apple-diskimage" "$dmg_url?sha256=$(sha_of "$dmg")"
  printf '%s' "$live" | python3 -c 'import json,sys; d=json.load(sys.stdin); d["dmg"]=sys.argv[1]; print(json.dumps(d, separators=(",",":")))' "$dmg_url" \
    | put --data-binary @- -H "content-type: application/json" "$feed/app/latest.json"
  curl -fsS --max-time 30 "$feed/app/latest.json"; echo
  exit 0
fi

dmg=
if [ "${1:-}" = --dmg ]; then dmg=${2:?$usage}; shift 2; fi
tarball=${1:?$usage}
changelog=${2:-}
name=$(basename "$tarball")
case "$name" in herdr-app-macos-*.tar.gz) target=${name#herdr-app-}; target=${target%.tar.gz} ;; *) echo "not a mac release tarball: $name" >&2; exit 1 ;; esac
version=${SACHERD_VERSION:-}
if [ -z "$version" ]; then
  work=$(mktemp -d); trap 'rm -rf "$work"' EXIT
  tar -xzf "$tarball" -C "$work" "Sac Herd.app/Contents/MacOS/Sac Herd"
  version=$("$work/Sac Herd.app/Contents/MacOS/Sac Herd" --version | sed -n 's/^herdr-app //p')
fi
[[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+ ]] || { echo "no version (got '$version')" >&2; exit 1; }
dmg_url=
if [ -n "$dmg" ]; then
  [ -f "$dmg" ] || { echo "no such file: $dmg" >&2; exit 1; }
  dmg_name=$(basename "$dmg"); dmg_name_ok "$dmg_name"
  dmg_url="$feed/app/$version/$dmg_name"
elif [ -n "$live" ]; then
  # keep the last DMG: /mac/download stays the last notarized one until a new DMG is published
  dmg_url=$(printf '%s' "$live" | python3 -c 'import json,sys; print(json.load(sys.stdin).get("dmg",""))')
fi
sha=$(sha_of "$tarball")
url="$feed/app/$version/$name"

echo "publish: Sac Herd $version ($target, sha256 $sha)"
put --data-binary @"$tarball" -H "content-type: application/gzip" "$url?sha256=$sha"
[ -n "$dmg" ] && put --data-binary @"$dmg" -H "content-type: application/x-apple-diskimage" "$dmg_url?sha256=$(sha_of "$dmg")"
[ -n "$changelog" ] && put --data-binary @"$changelog" -H "content-type: text/markdown" "$feed/app/$version/changelog.md"
python3 -c 'import json,sys; d={"version":sys.argv[1],"targets":{sys.argv[2]:{"url":sys.argv[3],"sha256":sys.argv[4]}}}
if sys.argv[5]: d["dmg"]=sys.argv[5]
print(json.dumps(d, separators=(",",":")))' "$version" "$target" "$url" "$sha" "$dmg_url" \
  | put --data-binary @- -H "content-type: application/json" "$feed/app/latest.json"
curl -fsS --max-time 30 "$feed/app/latest.json"; echo
