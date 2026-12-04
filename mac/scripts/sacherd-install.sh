#!/bin/sh
# Installs (or reinstalls) Sac Herd for Mac. Apple Silicon only. Safe to run again.
#
#   sh sacherd-install.sh [name=user@host ...]          this Mac's own herdr-core + your machines, direct (default)
#   sh sacherd-install.sh --hub <user@hub> [container] [ssh key]   no local core: everything through one hub
#
# Default: "This computer" is this Mac. Installs herdr-core here if there is none (the Herdr team's installer,
# ~/.local/bin), and adds each machine to it (`hc machine add user@host --name name`, plain ssh with your keys and
# ~/.ssh/config). Your spaces live on each machine's own core, so the phone app and herdr-web see the same ones.
# Machines already added stay; run `hc machine ls` / `hc machine rm <name>` to see or drop one.
#
# --hub: the app's core is a hub's (`sacherd-hub-core`, like the phone app: one ssh to the hub, herdr-core in
# [container], default herdr-web, "-" = none). "This computer" is then the hub's own core, not this Mac.
# [ssh key]: a key the hub already accepts; none = a new ~/.ssh/sacherd_hub, printed for you to add on the hub.
set -eu
feed=${SACHERD_RELEASES_URL:-https://sacherd.sacal.dev/mac}
raw=${SACHERD_RAW_URL:-https://raw.githubusercontent.com/sacalito/herdr-app/main/mac/scripts}
say() { printf '%s\n' "$*"; }
[ "$(uname -s)" = Darwin ] && [ "$(uname -m)" = arm64 ] || { say "Sac Herd for Mac needs an Apple Silicon Mac."; exit 1; }
export PATH="$HOME/.local/bin:$PATH"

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
mkdir -p "$HOME/Applications" "$HOME/.config/sacherd" "$HOME/.local/bin"
pkill -x "Sac Herd" 2>/dev/null || true
rm -rf "$HOME/Applications/Sac Herd.app" "$HOME/Applications/Sac Herd.app.new"* "$HOME/Applications/Sac Herd.app.old"*
mv "$tmp/Sac Herd.app" "$HOME/Applications/Sac Herd.app"
say "Sac Herd $version in ~/Applications"

# settings.json: set or drop "core" with macOS's own JavaScript (no python/jq on a stock Mac).
set_core() {
  osascript -l JavaScript - "$HOME/.config/sacherd/settings.json" "${1:-}" >/dev/null <<'JS'
ObjC.import("Foundation");
function run(argv) {
  const t = $.NSString.stringWithContentsOfFileEncodingError(argv[0], $.NSUTF8StringEncoding, null);
  let d = {};
  try { d = JSON.parse(ObjC.unwrap(t) || "{}"); } catch (e) { d = {}; }
  if (argv[1]) d.core = argv[1]; else delete d.core;
  $(JSON.stringify(d, null, 2) + "\n").writeToFileAtomicallyEncodingError(argv[0], true, $.NSUTF8StringEncoding, null);
}
JS
}

if [ "${1:-}" = --hub ]; then
  hub=${2:?usage: sh sacherd-install.sh --hub <user@hub-host> [container] [ssh key]}
  container=${3:-herdr-web}; [ "$container" = "-" ] && container=
  key=${4:-}
  say "== hub link"
  mkdir -p "$HOME/.ssh"; chmod 700 "$HOME/.ssh"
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
  set_core "$HOME/.local/bin/sacherd-hub-core"
  if [ "$key" = "$HOME/.ssh/sacherd_hub" ]; then
    say "Put this line in ~/.ssh/authorized_keys of ${hub%%@*} on the hub (once):"; say ""; cat "$key.pub"; say ""
  fi
  if "$HOME/.local/bin/sacherd-hub-core" --version >/dev/null 2>&1; then
    say "Hub link works: $("$HOME/.local/bin/sacherd-hub-core" --version). Open Sac Herd from ~/Applications."
  else
    say "Hub link not working yet (key not on the hub?). Add the key, then: ~/.local/bin/sacherd-hub-core --version"
  fi
  exit 0
fi

say "== herdr-core on this Mac"
if ! command -v herdr-core >/dev/null 2>&1; then
  curl -fsSL --max-time 60 https://releases.herdr.dev/core/install.sh -o "$tmp/core-install.sh"
  sh "$tmp/core-install.sh"
fi
herdr-core --version
set_core ""

if [ $# -gt 0 ]; then
  say "== machines"
  for m in "$@"; do
    name=${m%%=*}; target=${m#*=}
    [ "$name" != "$m" ] && [ -n "$name" ] && [ -n "$target" ] || { say "skip '$m': use name=user@host"; continue; }
    if herdr-core machine ls --json 2>/dev/null | grep -q "\"name\":\"$name\""; then
      say "$name: already added"
    elif herdr-core machine add "$target" --name "$name" --json < /dev/null >/dev/null 2>"$tmp/err"; then
      say "$name: added ($target)"
    else
      say "$name: NOT added ($target): $(tr '\n' ' ' < "$tmp/err")"
      say "  check: ssh $target true   (a new host asks to confirm its key once; your key must be on it)"
    fi
  done
fi
say ""
herdr-core machine ls --json 2>/dev/null | tr '{' '\n' | sed -n 's/.*"name":"\([^"]*\)".*"state":"\([^"]*\)".*/  \1: \2/p'
say "Open Sac Herd from ~/Applications."
