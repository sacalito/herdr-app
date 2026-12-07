#!/bin/bash
# Publish Sac Herd .debs to the apt repository (sacherd.sacal.dev/apt, Worker workers/apt.ts, R2 apt/).
# Run from mac/ inside the builder image (distribution/linux/Dockerfile: apt-ftparchive, gpg).
#
#   scripts/sacherd-apt-publish.sh dist/sacherd_<version>_amd64.deb [dist/sacherd_<version>_arm64.deb]
#   Env: OTA_PUBLISH_TOKEN (Worker publish token), APT_SIGNING_KEY (armored private key, ed25519
#        2D815B59635D28F28E0500D5BDEEC6A80559422B; public key = distribution/linux/sacherd.gpg).
#
# One suite `stable`, component `main`, amd64 + arm64. Each arch's Packages lists only its newest .deb; an arch without a
# new .deb keeps its live Packages. Upload order keeps clients consistent: .debs, by-hash indexes (Acquire-By-Hash),
# plain indexes, Release + Release.gpg, then InRelease last (the switch).
set -euo pipefail
repo=${SACHERD_APT_URL:-https://sacherd.sacal.dev/apt}
: "${OTA_PUBLISH_TOKEN:?set OTA_PUBLISH_TOKEN}" "${APT_SIGNING_KEY:?set APT_SIGNING_KEY}"
[ $# -ge 1 ] || { echo "usage: sacherd-apt-publish.sh <deb>..." >&2; exit 1; }
arches="amd64 arm64"
here=$PWD
work=$(mktemp -d); trap 'rm -rf "$work"' EXIT
export GNUPGHOME=$work/gnupg; mkdir -m 700 "$GNUPGHOME"
printf '%s\n' "$APT_SIGNING_KEY" | gpg --batch --quiet --import

put() { # <file> <path under apt/>
  curl -fsS --max-time 600 -X PUT -H "Authorization: Bearer $OTA_PUBLISH_TOKEN" --data-binary @"$1" \
    "$repo/$2?sha256=$(sha256sum "$1" | cut -d' ' -f1)"; echo
}

cd "$work"; mkdir -p pool/main/s/sacherd
new=""
for deb in "$@"; do
  deb=$(cd "$here" && realpath "$deb")
  name=$(basename "$deb")
  [[ $name =~ ^sacherd_[0-9][0-9A-Za-z.+~-]*_(amd64|arm64)\.deb$ ]] || { echo "not a sacherd .deb: $name" >&2; exit 1; }
  cp "$deb" pool/main/s/sacherd/
  new="$new ${BASH_REMATCH[1]}"
done
for a in $arches; do
  d=dists/stable/main/binary-$a; mkdir -p "$d"
  if [[ " $new " == *" $a "* ]]; then
    apt-ftparchive --arch "$a" packages pool > "$d/Packages"
  else
    curl -fsS --max-time 60 "$repo/$d/Packages" > "$d/Packages" 2>/dev/null || : > "$d/Packages"
    echo "$a: no new .deb, keeping the live index ($(grep -c '^Package:' "$d/Packages" || true) entries)"
  fi
  gzip -9nk "$d/Packages"
done
apt-ftparchive \
  -o APT::FTPArchive::Release::Origin="Sac Herd" -o APT::FTPArchive::Release::Label="Sac Herd" \
  -o APT::FTPArchive::Release::Suite=stable -o APT::FTPArchive::Release::Codename=stable \
  -o APT::FTPArchive::Release::Architectures="$arches" -o APT::FTPArchive::Release::Components=main \
  -o APT::FTPArchive::Release::Description="Sac Herd for Linux" \
  release dists/stable > Release.tmp
sed '/^Date:/a Acquire-By-Hash: yes' Release.tmp > dists/stable/Release; rm Release.tmp
gpg --batch --yes --clearsign -o dists/stable/InRelease dists/stable/Release
gpg --batch --yes -abs -o dists/stable/Release.gpg dists/stable/Release
cat dists/stable/Release

for f in pool/main/s/sacherd/*.deb; do put "$f" "$f"; done
for a in $arches; do
  d=dists/stable/main/binary-$a
  for f in Packages Packages.gz; do put "$d/$f" "$d/by-hash/SHA256/$(sha256sum "$d/$f" | cut -d' ' -f1)"; done
done
for a in $arches; do d=dists/stable/main/binary-$a; put "$d/Packages" "$d/Packages"; put "$d/Packages.gz" "$d/Packages.gz"; done
put "$here/distribution/linux/sacherd.gpg" sacherd.gpg
put dists/stable/Release dists/stable/Release
put dists/stable/Release.gpg dists/stable/Release.gpg
put dists/stable/InRelease dists/stable/InRelease
echo "published:$new"
