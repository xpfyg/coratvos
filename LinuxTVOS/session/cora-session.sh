#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="/opt/coraos"
if [[ ! -d "$ROOT_DIR/CrossHost" ]]; then
  ROOT_DIR="$(cd "$(dirname "$0")/../.." && pwd)"
fi

export CORA_ROOT="$ROOT_DIR"
export CORA_TVOS=1
export XDG_SESSION_TYPE=wayland
export ELECTRON_OZONE_PLATFORM_HINT=wayland

# Ensure PipeWire audio daemon is up for HDMI Atmos passthrough
if command -v pipewire >/dev/null 2>&1 && ! pgrep -x pipewire >/dev/null 2>&1; then
  pipewire &
  sleep 0.3
  command -v wireplumber >/dev/null 2>&1 && wireplumber &
  command -v pipewire-pulse >/dev/null 2>&1 && pipewire-pulse &
fi

# Detect preferred display resolution from DRM sysfs (defaults to 4K 60Hz)
OUT_W=3840
OUT_H=2160
for mode_file in /sys/class/drm/card*-HDMI-*/modes /sys/class/drm/card*-DP-*/modes; do
  if [[ -f "$mode_file" ]]; then
    FIRST_MODE="$(head -n 1 "$mode_file" 2>/dev/null || true)"
    if [[ "$FIRST_MODE" =~ ^([0-9]+)x([0-9]+) ]]; then
      OUT_W="${BASH_REMATCH[1]}"
      OUT_H="${BASH_REMATCH[2]}"
      break
    fi
  fi
done

HOST_CMD="cd $ROOT_DIR/CrossHost && ./node_modules/.bin/electron dist/main.js --tvos"

if command -v gamescope >/dev/null 2>&1 && command -v labwc >/dev/null 2>&1; then
  exec gamescope -f -W "$OUT_W" -H "$OUT_H" -r 60 --hdr-enabled -- \
    labwc -s "$HOST_CMD"
elif command -v labwc >/dev/null 2>&1; then
  exec labwc -s "$HOST_CMD"
elif command -v cage >/dev/null 2>&1; then
  exec cage -d -- bash -c "$HOST_CMD"
else
  echo "[CoraOS] 未检测到 gamescope / labwc / cage，请先运行 install-tvos.sh" >&2
  exit 1
fi
