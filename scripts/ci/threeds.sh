#!/bin/bash
# The 3DS .3dsx and CIA (+ on a tag the CIA's QR code) into $1, in the devkitARM image (.gitlab-ci.yml's 3ds; was 3ds.yml).
set -euxo pipefail
out="$1"
apt-get update -qq && apt-get install -y -qq --no-install-recommends curl unzip qrencode ca-certificates >/dev/null

(cd 3ds/ctr && cmake -S . -B build -DCMAKE_BUILD_TYPE=Release \
    -DCMAKE_TOOLCHAIN_FILE="$PWD/../../third_party/mgba/src/platform/3ds/CMakeToolchain.txt" \
    && cmake --build build -j"$(nproc)")

tools="$(mktemp -d)"
curl -fsSL -o "$tools/makerom.zip" "$MAKEROM_URL"
curl -fsSL -o "$tools/bannertool.zip" "$BANNERTOOL_URL"
echo "$MAKEROM_SHA256  $tools/makerom.zip" | sha256sum -c -
echo "$BANNERTOOL_SHA256  $tools/bannertool.zip" | sha256sum -c -
unzip -q "$tools/makerom.zip" -d "$tools/makerom"
unzip -q "$tools/bannertool.zip" -d "$tools/bannertool"
install "$tools/makerom/makerom" "$tools/bannertool/linux-x86_64/bannertool" /usr/local/bin/

version=$(sed -n 's/.*versionName = "\([^"]*\)".*/\1/p' app/build.gradle.kts)
mkdir -p "$out"
3ds/tools/make_cia.sh 3ds/ctr/build/pokedaisy.elf "$out/pokedaisy.cia" "$version"
cp 3ds/ctr/build/pokedaisy.3dsx "$out/"
if [ -n "${CI_COMMIT_TAG:-}" ]; then
    # Plain http: the 3DS can't check Cloudflare's ECDSA certificate (docs/RELEASING.md).
    qrencode -s 8 -m 3 -o "$out/pokedaisy-cia-qr.png" "http://dl.pokedaisy.com/$CI_COMMIT_TAG/pokedaisy.cia"
fi
ls -l "$out"
