#!/bin/bash
# Publish a Mac release to the Sac Herd update feed (sacherd.sacal.dev/mac, Worker workers/mac.ts, R2).
#
#   OTA_PUBLISH_TOKEN=... mac/scripts/sacherd-publish.sh dist/herdr-app-macos-aarch64.tar.gz [changelog.md]
#   (or OTA_ENV_FILE=<file with OTA_PUBLISH_TOKEN=...>)
#
# The tarball comes from `mac/scripts/package` on a Mac (Sac Herd.app inside). Its version is read from the app
# itself (`Contents/MacOS/Sac Herd --version` needs macOS), so pass SACHERD_VERSION when publishing from Linux.
# Uploads the tarball (and the optional changelog) under /mac/app/<version>/, then latest.json: installed apps
# see it within the hour (Settings > Updates checks now) and swap on restart.
set -euo pipefail
tarball=${1:?usage: sacherd-publish.sh <herdr-app-macos-<arch>.tar.gz> [changelog.md]}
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
sha=$(shasum -a 256 "$tarball" 2>/dev/null || sha256sum "$tarball"); sha=${sha%% *}
url="$feed/app/$version/$name"

put() { curl -fsS --max-time 600 -X PUT -H "Authorization: Bearer $OTA_PUBLISH_TOKEN" "$@"; echo; }
echo "publish: Sac Herd $version ($target, sha256 $sha)"
put --data-binary @"$tarball" -H "content-type: application/gzip" "$url?sha256=$sha"
[ -n "$changelog" ] && put --data-binary @"$changelog" -H "content-type: text/markdown" "$feed/app/$version/changelog.md"
printf '{"version":"%s","targets":{"%s":{"url":"%s","sha256":"%s"}}}' "$version" "$target" "$url" "$sha" \
  | put --data-binary @- -H "content-type: application/json" "$feed/app/latest.json"
curl -fsS --max-time 30 "$feed/app/latest.json"; echo
