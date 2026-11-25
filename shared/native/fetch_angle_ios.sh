#!/bin/sh
# Fetches and verifies the pinned Metal-backed ANGLE iOS xcframeworks (libEGL + libGLESv2)
# and EGL/GLES3 headers from kivy/angle-builder into <out> (default: shared/build/pkcore/angle).
# Re-runs are a fast no-op once the pinned version is present.
# Set POKEDAISY_ANGLE_ARCHIVE=/path/to/angle-iphoneall-universal.tar.gz to use a local mirror.
set -eu

here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../.." && pwd)
out=${1:-"$root/shared/build/pkcore/angle"}

ANGLE_VERSION="chromium-7151_rev1"
ANGLE_URL="https://github.com/kivy/angle-builder/releases/download/${ANGLE_VERSION}/angle-iphoneall-universal.tar.gz"
ANGLE_SHA256="ac2b6bff844ce3463fc8386f28d05081ab529a297d7edfe2163a0aefb858a8e2"

is_ready() {
    [ -f "$out/.version" ] \
        && [ "$(cat "$out/.version")" = "$ANGLE_VERSION" ] \
        && [ -d "$out/libEGL.xcframework" ] \
        && [ -d "$out/libGLESv2.xcframework" ] \
        && [ -f "$out/include/EGL/eglext_angle.h" ]
}

if is_ready; then
    exit 0
fi

parent=$(dirname "$out")
mkdir -p "$parent"
lockdir="${out}.lock"
stage=""
tmp_dir=""

cleanup() {
    [ -n "$stage" ] && rm -rf "$stage"
    [ -n "$tmp_dir" ] && rm -rf "$tmp_dir"
    rmdir "$lockdir" 2>/dev/null || true
}
trap cleanup EXIT

# Serialize concurrent fetches targeting the same output directory.
waited=0
while ! mkdir "$lockdir" 2>/dev/null; do
    if is_ready; then
        trap - EXIT
        exit 0
    fi
    sleep 0.2
    waited=$((waited + 1))
    if [ "$waited" -ge 300 ]; then
        echo "Timed out waiting for lock $lockdir" >&2
        trap - EXIT
        exit 1
    fi
done

# Recheck cache after acquiring lock.
if is_ready; then
    exit 0
fi

tmp_dir=$(mktemp -d "${TMPDIR:-/tmp}/pokedaisy-angle.XXXXXX")
archive="$tmp_dir/angle-iphoneall-universal.tar.gz"
if [ -n "${POKEDAISY_ANGLE_ARCHIVE:-}" ] && [ -f "$POKEDAISY_ANGLE_ARCHIVE" ]; then
    cp "$POKEDAISY_ANGLE_ARCHIVE" "$archive"
else
    echo "Fetching ANGLE (${ANGLE_VERSION}) for iOS..."
    curl --fail --silent --show-error --location --retry 3 "$ANGLE_URL" -o "$archive"
fi

actual_sha256=$(shasum -a 256 "$archive" | awk '{print $1}')
if [ "$actual_sha256" != "$ANGLE_SHA256" ]; then
    echo "ANGLE archive SHA-256 mismatch!" >&2
    echo "  expected: $ANGLE_SHA256" >&2
    echo "  actual:   $actual_sha256" >&2
    exit 1
fi

# Stage beside destination for same-filesystem atomic rename.
stage="${out}.stage.$$"
rm -rf "$stage"
mkdir -p "$stage"
tar -xzf "$archive" -C "$stage"
printf '%s\n' "$ANGLE_VERSION" > "$stage/.version"

rm -rf "$out"
mv "$stage" "$out"
stage=""
echo "ANGLE (${ANGLE_VERSION}) ready at $out"
