#!/usr/bin/env bash
# Builds a signed release APK of Sac Herd into dist/sacherd-<version>.apk; SACHERD_FORMAT=aab builds the Google Play
# bundle dist/sacherd-<version>.aab instead (all ABIs: Play splits them per phone).
# Env (never in the repo): SACHERD_KEYSTORE (path to the .jks), SACHERD_KEYSTORE_PASSWORD,
# SACHERD_KEY_ALIAS (default sacherd), SACHERD_ABIS (default arm64-v8a: every phone from the last ~8 years),
# SACHERD_GOOGLE_SERVICES_JSON (path to google-services.json, kept outside the repo: Android push; unset = no push).
# Needs ANDROID_HOME and a JDK 21 (JAVA_HOME).
set -euo pipefail
cd "$(dirname "$0")/../.."
: "${SACHERD_KEYSTORE:?path to the release keystore}" "${SACHERD_KEYSTORE_PASSWORD:?keystore password}"
ALIAS="${SACHERD_KEY_ALIAS:-sacherd}"
if [ -n "${SACHERD_GOOGLE_SERVICES_JSON:-}" ]; then
  [ -f "$SACHERD_GOOGLE_SERVICES_JSON" ] || { echo "SACHERD_GOOGLE_SERVICES_JSON=$SACHERD_GOOGLE_SERVICES_JSON: no such file" >&2; exit 1; }
  echo "Android push: on ($SACHERD_GOOGLE_SERVICES_JSON)" >&2
else
  echo "WARNING: SACHERD_GOOGLE_SERVICES_JSON is not set: this APK gets NO Android push notifications" >&2
fi
VERSION=$(node -p 'require("./app.json").expo.version')
# versionCode from the version (1.2.3 -> 1002003), so every release installs over the last one.
VERSION_CODE=$(node -p 'const [a,b,c]=require("./app.json").expo.version.split(".").map(Number); a*1000000+(b||0)*1000+(c||0)')

npm run build:terminal >/dev/null
# OTA runtime version, pinned so this APK and tools/ota (ota.yml) agree on it (CLAUDE.md -> OTA updates)
export EXPO_UPDATES_FINGERPRINT_OVERRIDE="${EXPO_UPDATES_FINGERPRINT_OVERRIDE:-$(node tools/ota/ota.mjs runtime android)}"
echo "OTA runtime version: $EXPO_UPDATES_FINGERPRINT_OVERRIDE" >&2
npx expo prebuild -p android --clean --no-install

# Release signing from the env, not the debug key Expo's template uses.
python3 - "$SACHERD_KEYSTORE" "$ALIAS" <<'PY'
import sys, re
store, alias = sys.argv[1], sys.argv[2]
p = "android/app/build.gradle"
s = open(p).read()
s = s.replace("    signingConfigs {\n", f"""    signingConfigs {{
        release {{
            storeFile file('{store}')
            storePassword System.getenv('SACHERD_KEYSTORE_PASSWORD')
            keyAlias '{alias}'
            keyPassword System.getenv('SACHERD_KEYSTORE_PASSWORD')
        }}
""", 1)
rel = s.index("release {", s.index("buildTypes"))
end = s.index("signingConfig signingConfigs.debug", rel)
s = s[:end] + "signingConfig signingConfigs.release" + s[end + len("signingConfig signingConfigs.debug"):]
open(p, "w").write(s)
PY
sed -i -E "s/versionCode [0-9]+/versionCode $VERSION_CODE/" android/app/build.gradle

if [ "${SACHERD_FORMAT:-apk}" = aab ]; then
  (cd android && ./gradlew --no-daemon -q bundleRelease)
  mkdir -p dist
  cp android/app/build/outputs/bundle/release/app-release.aab "dist/sacherd-$VERSION.aab"
  echo "dist/sacherd-$VERSION.aab"
  exit 0
fi
(cd android && ./gradlew --no-daemon -q assembleRelease -PreactNativeArchitectures="${SACHERD_ABIS:-arm64-v8a}")
mkdir -p dist
cp android/app/build/outputs/apk/release/app-release.apk "dist/sacherd-$VERSION.apk"
echo "dist/sacherd-$VERSION.apk"
