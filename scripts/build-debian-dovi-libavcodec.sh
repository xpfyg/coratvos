#!/usr/bin/env bash
set -euo pipefail

# Build ABI-compatible Debian 13 (trixie) libavcodec.so.61 with CoraOS Dolby Vision
# RPU seek-resilience patches inside a debian:trixie container (amd64 or arm64).
#
# Usage (inside debian:trixie container):
#   bash /work/scripts/build-debian-dovi-libavcodec.sh /work/CrossHost/resources/mpv-lib/linux-x64

OUT_DIR="${1:?Usage: build-debian-dovi-libavcodec.sh <output-dir>}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PATCH_SCRIPT="${SCRIPT_DIR}/patch-ffmpeg-dovi.py"

if [[ ! -f "$PATCH_SCRIPT" ]]; then
  echo "Missing patch script: $PATCH_SCRIPT" >&2
  exit 1
fi

export DEBIAN_FRONTEND=noninteractive

# Enable deb-src entries in Debian 13 (trixie) deb822 sources
if [[ -f /etc/apt/sources.list.d/debian.sources ]]; then
  sed -i 's/^Types: deb$/Types: deb deb-src/' /etc/apt/sources.list.d/debian.sources
elif [[ -f /etc/apt/sources.list ]]; then
  sed -i 's/^# *deb-src/deb-src/' /etc/apt/sources.list
fi

apt-get update
apt-get install -y --no-install-recommends \
  dpkg-dev \
  build-essential \
  python3 \
  ca-certificates \
  ffmpeg \
  mpv
apt-get build-dep -y ffmpeg

BUILD_ROOT="/tmp/cora-ffmpeg-build"
rm -rf "$BUILD_ROOT"
mkdir -p "$BUILD_ROOT" "$OUT_DIR"
cd "$BUILD_ROOT"

apt-get source ffmpeg
SRC_DIR="$(find "$BUILD_ROOT" -maxdepth 1 -mindepth 1 -type d -name 'ffmpeg-7*' | head -n 1)"
if [[ -z "$SRC_DIR" || ! -d "$SRC_DIR" ]]; then
  echo "Failed to locate extracted ffmpeg 7.x source directory in $BUILD_ROOT" >&2
  exit 1
fi

echo "[cora-dovi-build] Source dir: $SRC_DIR"
python3 "$PATCH_SCRIPT" "$SRC_DIR"

cd "$SRC_DIR"
mapfile -t CONF_FLAGS < <(ffmpeg -hide_banner -buildconf | awk '/^    --/{print $1}')
if [[ "${#CONF_FLAGS[@]}" -eq 0 ]]; then
  echo "Failed to extract configure flags from installed Debian ffmpeg -buildconf" >&2
  exit 1
fi

echo "[cora-dovi-build] Configuring libavcodec with ${#CONF_FLAGS[@]} Debian flags..."
./configure "${CONF_FLAGS[@]}" \
  --disable-doc \
  --disable-programs \
  --disable-avdevice \
  --disable-avfilter \
  --disable-avformat \
  --disable-swscale \
  --disable-postproc

echo "[cora-dovi-build] Building libavcodec/libavcodec.so.61 with $(nproc) jobs..."
make -j"$(nproc)" libavcodec/libavcodec.so.61
strip --strip-unneeded libavcodec/libavcodec.so.61

install -m 0644 libavcodec/libavcodec.so.61 "${OUT_DIR}/libavcodec.so.61"
ls -lh "${OUT_DIR}/libavcodec.so.61"

echo "[cora-dovi-build] Verifying ABI & dynamic symbol resolution against Debian 13 mpv..."
LDD_OUT="$(LD_LIBRARY_PATH="$OUT_DIR" ldd -r /usr/bin/mpv 2>&1)"
echo "$LDD_OUT" | grep "libavcodec.so.61"
if ! echo "$LDD_OUT" | grep -q "${OUT_DIR}/libavcodec.so.61"; then
  echo "ERROR: mpv did not resolve ${OUT_DIR}/libavcodec.so.61 under LD_LIBRARY_PATH" >&2
  exit 1
fi
if echo "$LDD_OUT" | grep -q "undefined symbol"; then
  echo "ERROR: undefined symbol detected when linking mpv against patched libavcodec.so.61:" >&2
  echo "$LDD_OUT" | grep "undefined symbol" >&2
  exit 1
fi

LD_LIBRARY_PATH="$OUT_DIR" mpv --version | head -n 5
LD_LIBRARY_PATH="$OUT_DIR" ffprobe -version | head -n 3
echo "[cora-dovi-build] SUCCESS: ${OUT_DIR}/libavcodec.so.61 verified cleanly."
