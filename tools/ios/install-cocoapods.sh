#!/bin/bash
#
# install-cocoapods.sh — make `pod` available on the self-hosted Mac without sudo or a global install.
#   - `pod` already on PATH -> use it.
#   - else CocoaPods goes into a gem folder in the runner's work dir ($RUNNER_WORKSPACE/.cocoapods/…,
#     outside the checkout, so it survives between runs), installed with Homebrew's `ruby` formula if
#     present, otherwise the portable Ruby Homebrew ships for itself (macOS' system Ruby 2.6 is too old).
# Exports GEM_HOME / GEM_PATH (GITHUB_ENV) and the ruby + gem bin dirs (GITHUB_PATH) for later steps.
# Env: COCOAPODS_VERSION (default below). Works with macOS /bin/bash 3.2.
set -euo pipefail

COCOAPODS_VERSION="${COCOAPODS_VERSION:-1.17.0}"

if command -v pod >/dev/null 2>&1; then
    echo "▶ pod $(pod --version) already on PATH ($(command -v pod))"
    exit 0
fi

BREW=/opt/homebrew/bin/brew
[ -x "$BREW" ] || { echo "❌ Homebrew not found at $BREW"; exit 1; }
RUBY_BIN="$("$BREW" --prefix)/opt/ruby/bin"
if [ ! -x "$RUBY_BIN/ruby" ]; then
    RUBY_BIN="$("$BREW" --repository)/Library/Homebrew/vendor/portable-ruby/current/bin"
fi
[ -x "$RUBY_BIN/ruby" ] || { echo "❌ no Ruby 3+ found (brew install ruby, or let brew fetch its portable Ruby)"; exit 1; }
RUBY_V=$("$RUBY_BIN/ruby" -e 'print RUBY_VERSION')

GEMS="${RUNNER_WORKSPACE:-$HOME}/.cocoapods/ruby-$RUBY_V-cocoapods-$COCOAPODS_VERSION"
export GEM_HOME="$GEMS" GEM_PATH="$GEMS" PATH="$GEMS/bin:$RUBY_BIN:$PATH"
if [ ! -x "$GEMS/bin/pod" ]; then
    echo "▶ installing CocoaPods $COCOAPODS_VERSION with Ruby $RUBY_V into $GEMS"
    mkdir -p "$GEMS"
    gem install cocoapods -v "$COCOAPODS_VERSION" --no-document >"$GEMS.install.log" 2>&1 || {
        tail -30 "$GEMS.install.log"; exit 1; }
fi
echo "▶ pod $(pod --version) (Ruby $RUBY_V)"

if [ -n "${GITHUB_ENV:-}" ]; then
    printf 'GEM_HOME=%s\nGEM_PATH=%s\n' "$GEMS" "$GEMS" >> "$GITHUB_ENV"
    printf '%s\n%s\n' "$RUBY_BIN" "$GEMS/bin" >> "$GITHUB_PATH"
fi
