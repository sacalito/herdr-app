#!/bin/sh
# Installs (or reinstalls) Sac Herd for Mac and connects it to your hub, the same hub the phone app uses.
#
#   sh sacherd-install.sh <user@hub-host> [container] [ssh key]
#
# <user@hub-host>  how ssh reaches the hub that runs herdr-core (the phone app's host), e.g. root@herdr.example.com
# [container]      the Docker container herdr-core runs in on the hub (herdr-web's: herdr-web); "-" = none
# [ssh key]        your own private key that the hub already accepts (e.g. ~/.ssh/id_ed25519); none = a new
#                  key ~/.ssh/sacherd_hub is made and printed for you to add on the hub
#
# What it does: downloads the newest release from the update feed into ~/Applications/Sac Herd.app (checks its
# sha256), installs the hub link `~/.local/bin/sacherd-hub-core`, uses your key or makes `~/.ssh/sacherd_hub`, writes `~/.config/sacherd/hub.env` and points the app's core at the hub. Then it prints the public key to
# put in the hub user's ~/.ssh/authorized_keys, and tests the link. Apple Silicon only. Safe to run again.
set -eu
hub=${1:?usage: sh sacherd-install.sh <user@hub-host> [container] [ssh key]}
container=${2:-herdr-web}
key=${3:-}
[ "$container" = "-" ] && container=
feed=${SACHERD_RELEASES_URL:-https://sacherd.sacal.dev/mac}
raw=${SACHERD_RAW_URL:-https://raw.githubusercontent.com/sacalito/herdr-app/main/mac/scripts}
say() { printf '%s\n' "$*"; }
[ "$(uname -s)" = Darwin ] && [ "$(uname -m)" = arm64 ] || { say "Sac Herd for Mac needs an Apple Silicon Mac."; exit 1; }

tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
say "== app"
curl -fsSL --max-time 30 "$feed/app/latest.json" -o "$tmp/latest.json"
flat=$(tr -d '\n ' < "$tmp/latest.json")
version=$(printf '%s' "$flat" | sed -n 's/^{"version":"\([^"]*\)".*/\1/p')
entry=$(printf '%s' "$flat" | sed -n 's/.*"macos-aarch64":{\([^}]*\)}.*/\1/p')
url=$(printf '%s' "$entry" | sed -n 's/.*"url":"\([^"]*\)".*/\1/p')
want=$(printf '%s' "$entry" | sed -n 's/.*"sha256":"\([^"]*\)".*/\1/p')
[ -n "$url" ] && [ -n "$want" ] || { say "no Mac release in $feed/app/latest.json"; exit 1; }
curl -fsSL --max-time 600 "$url" -o "$tmp/app.tar.gz"
[ "$(shasum -a 256 "$tmp/app.tar.gz" | cut -d' ' -f1)" = "$want" ] || { say "the download is damaged (sha256 mismatch)"; exit 1; }
tar -xzf "$tmp/app.tar.gz" -C "$tmp"
mkdir -p "$HOME/Applications"
pkill -x "Sac Herd" 2>/dev/null || true
rm -rf "$HOME/Applications/Sac Herd.app" "$HOME/Applications/Sac Herd.app.new" "$HOME/Applications/Sac Herd.app.new.json"
mv "$tmp/Sac Herd.app" "$HOME/Applications/Sac Herd.app"
say "Sac Herd $version in ~/Applications"

say "== hub link"
mkdir -p "$HOME/.local/bin" "$HOME/.config/sacherd" "$HOME/.ssh"
chmod 700 "$HOME/.ssh"
curl -fsSL --max-time 30 "$raw/sacherd-hub-core" -o "$HOME/.local/bin/sacherd-hub-core"
chmod 755 "$HOME/.local/bin/sacherd-hub-core"
if [ -n "$key" ]; then
  case "$key" in "~/"*) key="$HOME/${key#\~/}" ;; esac
  [ -f "$key" ] || { say "no key file $key"; exit 1; }
else
  key="$HOME/.ssh/sacherd_hub"
  [ -f "$key" ] || ssh-keygen -q -t ed25519 -a 100 -f "$key" -N '' -C "sacherd-mac@$(scutil --get LocalHostName 2>/dev/null || hostname -s)"
fi
{
  printf 'SACHERD_HUB=%s\n' "$hub"
  printf 'SACHERD_HUB_KEY=%s\n' "$key"
  [ -n "$container" ] && printf 'SACHERD_HUB_CONTAINER=%s\n' "$container"
  printf 'SACHERD_HUB_SSH_OPTS="-o StrictHostKeyChecking=accept-new"\n'
} > "$HOME/.config/sacherd/hub.env"
settings="$HOME/.config/sacherd/settings.json"
# JSON edit with macOS's own JavaScript (no python/jq on a stock Mac; plutil can't write a bare {}).
osascript -l JavaScript - "$settings" "$HOME/.local/bin/sacherd-hub-core" >/dev/null <<'JS'
ObjC.import("Foundation");
function run(argv) {
  const text = $.NSString.stringWithContentsOfFileEncodingError(argv[0], $.NSUTF8StringEncoding, null);
  let d = {};
  try { d = JSON.parse(ObjC.unwrap(text) || "{}"); } catch (e) { d = {}; }
  d.core = argv[1];
  $(JSON.stringify(d, null, 2) + "\n").writeToFileAtomicallyEncodingError(argv[0], true, $.NSUTF8StringEncoding, null);
}
JS

say "== key: $key"
if [ "$key" = "$HOME/.ssh/sacherd_hub" ]; then
  say "Put this line in ~/.ssh/authorized_keys of ${hub%%@*} on the hub (once):"
  say ""
  cat "$key.pub"
  say ""
fi
if "$HOME/.local/bin/sacherd-hub-core" --version >/dev/null 2>&1; then
  say "Hub link works: $("$HOME/.local/bin/sacherd-hub-core" --version). Open Sac Herd from ~/Applications."
else
  say "Hub link not working yet (key not on the hub?). Add the key, then: ~/.local/bin/sacherd-hub-core --version"
fi
