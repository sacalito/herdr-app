#!/bin/bash
# Deploy = publish the committed JS as an OTA update from this machine, then git push. Nothing publishes on push
# (ota.yml only runs after a TestFlight / Android release, and by hand). What phones get is always a commit that
# is on GitHub. Same idea as the website's scripts/deploy.sh (wrangler deploy, then push).
#   tools/deploy.sh                 checks + bundle side by side, publish to every runtime that has a native build
#   tools/deploy.sh --skip-checks   publish only (the checks just passed)
# Env: OTA_PUBLISH_TOKEN (required), EXPO_PUBLIC_SACHERD_CRASH_TOKEN (inlined in the bundle: crash reports and
# update push registration; without it the update sends none). Or OTA_ENV_FILE = a file that sets both.
# Not a package.json script on purpose: scripts are in the OTA fingerprint.
set -euo pipefail
cd "$(dirname "$0")/.."
if [ -n "${OTA_ENV_FILE:-}" ]; then set -a; . "$OTA_ENV_FILE"; set +a; fi
: "${OTA_PUBLISH_TOKEN:?set OTA_PUBLISH_TOKEN (or OTA_ENV_FILE)}"
[ -n "${EXPO_PUBLIC_SACHERD_CRASH_TOKEN:-}" ] || echo "warning: EXPO_PUBLIC_SACHERD_CRASH_TOKEN not set: this update sends no crash reports and registers no push" >&2
[ "$(git branch --show-current)" = main ] || { echo "Deploy from main only." >&2; exit 1; }
[ -z "$(git status --porcelain)" ] || { echo "Uncommitted changes: commit first, then deploy." >&2; exit 1; }
git fetch -q origin main
git merge-base --is-ancestor origin/main HEAD || { echo "origin/main has commits this checkout lacks: git pull first." >&2; exit 1; }
export CI=1 EXPO_NO_TELEMETRY=1 EXPO_NO_GIT_STATUS=1

npm run -s build:terminal
[ -z "$(git status --porcelain)" ] || { echo "The terminal page changed when rebuilt: commit src/terminal/xterm-html.generated.ts first." >&2; exit 1; }

L=$(mktemp -d)
rm -rf dist
if [ "${1:-}" = --skip-checks ]; then
  npx expo export -p ios -p android --output-dir dist > "$L/export.log" 2>&1 || { tail -n 40 "$L/export.log"; exit 1; }
else
  npx tsc --noEmit > "$L/tsc.log" 2>&1 & p1=$!
  npx expo lint src tools > "$L/lint.log" 2>&1 & p2=$!
  bun test tools/core > "$L/tests.log" 2>&1 & p3=$!
  npx expo export -p ios -p android --output-dir dist > "$L/export.log" 2>&1 & p4=$!
  fail=0
  for j in "tsc $p1" "lint $p2" "tests $p3" "export $p4"; do
    set -- $j
    if wait "$2"; then echo "== $1: ok"; else echo "== $1: FAILED"; tail -n 40 "$L/$1.log"; fail=1; fi
  done
  [ "$fail" = 0 ] || exit 1
fi

node tools/ota/ota.mjs publish --if-native-build --skip-unchanged --no-export --message "$(git log -1 --format='%h %s' | cut -c1-100)"
git push -q origin main
echo "pushed $(git log -1 --format='%h')"
