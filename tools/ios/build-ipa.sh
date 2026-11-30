#!/bin/bash
#
# build-ipa.sh — archive the prebuilt ios/ project and export a signed App Store .ipa.
# Runs after `expo prebuild -p ios` + `pod install` (testflight.yml). Same split as the MB Smart iOS app:
#   - Archive + export are signed by the Xcode ACCOUNT signed in on the Mac (automatic signing,
#     -allowProvisioningUpdates creates the profiles). An App Manager API key can't cloud-sign the
#     export ("No signing certificate iOS Distribution found" / "Cloud signing permission error").
#     SIGN_WITH_API_KEY=true passes the API key to xcodebuild instead (needs an Admin key, or one with
#     "Access to Cloud Managed Distribution Certificate").
#   - The upload (altool) uses the API key.
# Writes IPA=<path> to $GITHUB_ENV when set. The xcodebuild log stays in a file (Actions logs of a public
# repo are public); on failure only its error lines and tail are printed.
#
# Env: VERSION, BUILD (from release-state.mjs), APPLE_TEAM_ID; with SIGN_WITH_API_KEY=true also
#      ASC_KEY_PATH, ASC_KEY_ID, ASC_ISSUER_ID. Optional OUT_DIR (default $RUNNER_TEMP or a temp dir).
# Works with macOS /bin/bash 3.2.
set -euo pipefail

: "${VERSION:?}" "${BUILD:?}" "${APPLE_TEAM_ID:?}"
export DEVELOPER_DIR="${DEVELOPER_DIR:-/Applications/Xcode.app/Contents/Developer}"
cd "$(dirname "$0")/../.."

WS=$(ls -d ios/*.xcworkspace 2>/dev/null | head -1)
[ -n "$WS" ] || { echo "❌ no ios/*.xcworkspace — run expo prebuild + pod install first"; exit 1; }
SCHEME=$(basename "$WS" .xcworkspace)
PLIST="ios/$SCHEME/Info.plist"
[ -f "$PLIST" ] || { echo "❌ $PLIST not found"; exit 1; }

OUT="${OUT_DIR:-${RUNNER_TEMP:-$(mktemp -d)}/ios-build}"
rm -rf "$OUT"; mkdir -p "$OUT"
ARCHIVE="$OUT/$SCHEME.xcarchive"
EXPORT_DIR="$OUT/export"
LOG="$OUT/xcodebuild.log"
OPTS="$OUT/ExportOptions.plist"

AUTH=()
if [ "${SIGN_WITH_API_KEY:-}" = true ]; then
    : "${ASC_KEY_PATH:?}" "${ASC_KEY_ID:?}" "${ASC_ISSUER_ID:?}"
    AUTH=(-authenticationKeyPath "$ASC_KEY_PATH" -authenticationKeyID "$ASC_KEY_ID" -authenticationKeyIssuerID "$ASC_ISSUER_ID")
fi

run_logged() {
    if ! "$@" >>"$LOG" 2>&1; then
        echo "❌ failed — error lines from the xcodebuild log:"
        grep -E 'error:|\*\* .* FAILED \*\*' "$LOG" | tail -20 || true
        echo "---"
        tail -30 "$LOG"
        exit 1
    fi
}

# The numbers come from App Store Connect, not app.json's buildNumber: set them in the generated plist
# (literal values) and as build settings (in case the plist uses $(MARKETING_VERSION) / $(CURRENT_PROJECT_VERSION)).
/usr/libexec/PlistBuddy -c "Set :CFBundleShortVersionString $VERSION" "$PLIST"
/usr/libexec/PlistBuddy -c "Set :CFBundleVersion $BUILD" "$PLIST"

echo "▶ $SCHEME $VERSION ($BUILD) with $(xcodebuild -version | head -1)"

echo "▶ [1/2] Archiving…"
run_logged xcodebuild archive \
    -workspace "$WS" -scheme "$SCHEME" -configuration Release \
    -destination 'generic/platform=iOS' \
    -archivePath "$ARCHIVE" \
    -allowProvisioningUpdates ${AUTH[@]+"${AUTH[@]}"} \
    DEVELOPMENT_TEAM="$APPLE_TEAM_ID" CODE_SIGN_STYLE=Automatic \
    MARKETING_VERSION="$VERSION" CURRENT_PROJECT_VERSION="$BUILD"

APP_PLIST=$(ls -d "$ARCHIVE"/Products/Applications/*.app | head -1)/Info.plist
GOT_V=$(/usr/libexec/PlistBuddy -c "Print :CFBundleShortVersionString" "$APP_PLIST")
GOT_B=$(/usr/libexec/PlistBuddy -c "Print :CFBundleVersion" "$APP_PLIST")
if [ "$GOT_V" != "$VERSION" ] || [ "$GOT_B" != "$BUILD" ]; then
    echo "❌ archive carries $GOT_V ($GOT_B), expected $VERSION ($BUILD)"; exit 1
fi
echo "   ✓ archived $GOT_V ($GOT_B)"

echo "▶ [2/2] Exporting the signed .ipa…"
# manageAppVersionAndBuildNumber=false: ship exactly the numbers decided above.
cat > "$OPTS" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>method</key><string>app-store-connect</string>
    <key>destination</key><string>export</string>
    <key>teamID</key><string>$APPLE_TEAM_ID</string>
    <key>signingStyle</key><string>automatic</string>
    <key>uploadSymbols</key><true/>
    <key>manageAppVersionAndBuildNumber</key><false/>
</dict>
</plist>
PLIST
run_logged xcodebuild -exportArchive \
    -archivePath "$ARCHIVE" -exportPath "$EXPORT_DIR" \
    -exportOptionsPlist "$OPTS" \
    -allowProvisioningUpdates ${AUTH[@]+"${AUTH[@]}"}

IPA=$(ls "$EXPORT_DIR"/*.ipa | head -1)
echo "   ✓ $(basename "$IPA") ($(du -h "$IPA" | cut -f1))"
if [ -n "${GITHUB_ENV:-}" ]; then echo "IPA=$IPA" >> "$GITHUB_ENV"; fi
