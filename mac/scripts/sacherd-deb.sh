#!/bin/bash
# Build Sac Herd for Linux and pack it as a .deb: dist/sacherd_<version>_<arch>.deb. Run from mac/ inside the builder
# image (distribution/linux/Dockerfile). Used by .github/workflows/desktop-release.yml (job linux).
#
#   scripts/sacherd-deb.sh <version> <amd64|arm64>
#
# Layout: /usr/lib/sacherd/sacherd (the app), /usr/bin/sacherd (sets HERDR_APP_ID=sacherd), desktop entry + icon.
# No herdr-app.svg beside the binary, so the app's own updater stays off (src/update.rs): apt updates it.
# herdr-core is not in the package: the app finds it on the machine (src/core_bin.rs).
set -euo pipefail
version=${1:?usage: sacherd-deb.sh <version> <amd64|arm64>} arch=${2:?usage: sacherd-deb.sh <version> <amd64|arm64>}
case $arch in
  amd64) triple=x86_64-unknown-linux-gnu strip=strip ;;
  arm64) triple=aarch64-unknown-linux-gnu strip=aarch64-linux-gnu-strip ;;
  *) echo "unknown arch: $arch" >&2; exit 1 ;;
esac
[[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+ ]] || { echo "bad version: $version" >&2; exit 1; }

HERDR_APP_RELEASE=1 cargo build --release --locked --target "$triple"
bin=${CARGO_TARGET_DIR:-target}/$triple/release/herdr-app
file "$bin"
if [ "$arch" = amd64 ]; then
  got=$("$bin" --version)
  [ "$got" = "herdr-app $version" ] || { echo "binary says '$got', not $version" >&2; exit 1; }
fi

work=$(mktemp -d); trap 'rm -rf "$work"' EXIT
root=$work/sacherd
install -D -m755 "$bin" "$root/usr/lib/sacherd/sacherd"
$strip --strip-debug "$root/usr/lib/sacherd/sacherd"
install -D -m755 distribution/linux/sacherd "$root/usr/bin/sacherd"
install -D -m644 distribution/linux/sacherd.desktop "$root/usr/share/applications/sacherd.desktop"
install -D -m644 assets/icons/sacherd-icon.svg "$root/usr/share/icons/hicolor/scalable/apps/sacherd.svg"
install -D -m644 LICENSE "$root/usr/share/doc/sacherd/copyright"
install -D -m644 THIRD-PARTY-NOTICES "$root/usr/share/doc/sacherd/THIRD-PARTY-NOTICES"
mkdir -p "$root/DEBIAN"
cat > "$root/DEBIAN/control" <<CONTROL
Package: sacherd
Version: $version
Architecture: $arch
Maintainer: Sac Herd <noreply@sacherd.sacal.dev>
Installed-Size: $(du -sk --exclude=DEBIAN "$root" | cut -f1)
Depends: libc6 (>= 2.39), libgcc-s1, libxcb1, libxkbcommon0, libxkbcommon-x11-0, libwayland-client0, libvulkan1, libfontconfig1, libfreetype6
Recommends: mesa-vulkan-drivers
Section: devel
Priority: optional
Homepage: https://sacherd.sacal.dev
Description: Sac Herd: your machines, spaces and coding agents
 Desktop client for herdr-core: live terminals and chat views of your coding
 agents (Claude Code, Codex) across your machines. Needs herdr-core on this
 machine and a Vulkan driver.
CONTROL
mkdir -p dist
dpkg-deb --build --root-owner-group -Zxz "$root" "dist/sacherd_${version}_${arch}.deb"
dpkg-deb --info "dist/sacherd_${version}_${arch}.deb" | sed -n '/Package:/,/Description:/p'
