#!/usr/bin/env bash
set -euo pipefail

# Guarantee a valid, writable XDG_RUNTIME_DIR for the current user (never /run/user/0)
MY_UID="$(id -u)"
if [[ -z "${XDG_RUNTIME_DIR:-}" || "${XDG_RUNTIME_DIR}" == "/run/user/0" || ! -d "${XDG_RUNTIME_DIR}" || ! -w "${XDG_RUNTIME_DIR}" ]]; then
  if [[ -d "/run/user/${MY_UID}" && -w "/run/user/${MY_UID}" ]]; then
    export XDG_RUNTIME_DIR="/run/user/${MY_UID}"
  else
    export XDG_RUNTIME_DIR="/tmp/coraos-runtime-${MY_UID}"
    mkdir -p "$XDG_RUNTIME_DIR"
    chmod 700 "$XDG_RUNTIME_DIR"
  fi
fi

# Ensure a live D-Bus user session for PipeWire, WirePlumber, gvfs & udiskie
if [[ -z "${DBUS_SESSION_BUS_ADDRESS:-}" ]]; then
  if [[ -S "/run/user/${MY_UID}/bus" ]]; then
    export DBUS_SESSION_BUS_ADDRESS="unix:path=/run/user/${MY_UID}/bus"
  elif command -v dbus-run-session >/dev/null 2>&1; then
    exec dbus-run-session -- "$0" "$@"
  fi
fi

ROOT_DIR="/opt/coraos"
if [[ ! -d "$ROOT_DIR/CrossHost" ]]; then
  ROOT_DIR="$(cd "$(dirname "$0")/../.." && pwd)"
fi

export CORA_ROOT="$ROOT_DIR"
export CORA_TVOS=1
export LANG="${LANG:-zh_CN.UTF-8}"
export XDG_SESSION_TYPE=wayland
export ELECTRON_OZONE_PLATFORM_HINT=wayland
export GST_VAAPI_ALL_DRIVERS="${GST_VAAPI_ALL_DRIVERS:-1}"
export CORA_UXPLAY_VS="${CORA_UXPLAY_VS:-waylandsink}"
export CORA_UXPLAY_AS="${CORA_UXPLAY_AS:-pulsesink}"

# TVOS kiosk: install a 1x1 fully transparent XCursor theme so composite USB keyboard/remote dongles
# never leave a white mouse pointer sitting in the center of the TV (override with CORA_SHOW_CURSOR=1)
if [[ "${CORA_SHOW_CURSOR:-0}" != "1" ]]; then
  BLANK_CURSOR_DIR="${XDG_RUNTIME_DIR}/coraos-icons/CoraBlank/cursors"
  mkdir -p "$BLANK_CURSOR_DIR"
  if [[ ! -s "${BLANK_CURSOR_DIR}/default" ]]; then
    printf '%s' 'WGN1chAAAAAAAAEAAQAAAAIA/f8YAAAAHAAAACQAAAACAP3/GAAAAAEAAAABAAAAAQAAAAAAAAAAAAAAMgAAAAAAAAA=' | base64 -d > "${BLANK_CURSOR_DIR}/default" 2>/dev/null || true
    for cname in left_ptr arrow top_left_arrow hand1 hand2 pointer pointing_hand xterm ibeam text watch wait progress left_ptr_watch crosshair fleur grab grabbing not-allowed circle; do
      ln -sf default "${BLANK_CURSOR_DIR}/${cname}" 2>/dev/null || true
    done
  fi
  export XCURSOR_PATH="${XDG_RUNTIME_DIR}/coraos-icons:${XCURSOR_PATH:-/usr/share/icons}"
  export XCURSOR_THEME="CoraBlank"
fi

# Unblock wireless & Bluetooth radios that some mini-PCs ship soft-blocked on first boot
if command -v rfkill >/dev/null 2>&1; then
  rfkill unblock wifi bluetooth 2>/dev/null || true
fi

# Detect virtual machine environment (override with CORA_VM_MODE=1 or CORA_VM_MODE=0)
IS_VM=0
if [[ "${CORA_VM_MODE:-}" == "1" ]]; then
  IS_VM=1
elif [[ "${CORA_VM_MODE:-}" == "0" ]]; then
  IS_VM=0
elif command -v systemd-detect-virt >/dev/null 2>&1 && systemd-detect-virt --vm --quiet; then
  IS_VM=1
elif grep -qiE "vmware|virtualbox|qemu|kvm|hyper-v|parallels|utm|xen|virtio" /sys/class/dmi/id/product_name /sys/class/dmi/id/sys_vendor 2>/dev/null; then
  IS_VM=1
fi

if [[ "$IS_VM" -eq 1 ]]; then
  export CORA_VM_MODE=1
  export CORA_LOW_FX="${CORA_LOW_FX:-1}"
  echo "[CoraOS] 检测到虚拟机环境：启用 1080p OpenGL 流畅模式"
fi

# Detect physical RAM tier (compact <=4GB, balanced <=8GB, full >8GB)
MEM_TOTAL_KB="$(awk '/^MemTotal:/ {print $2}' /proc/meminfo 2>/dev/null || echo 0)"
MEM_TOTAL_MB="$((MEM_TOTAL_KB / 1024))"
if [[ -z "${CORA_MEM_TIER:-}" ]]; then
  if [[ "$MEM_TOTAL_MB" -gt 0 && "$MEM_TOTAL_MB" -le 4608 ]]; then
    export CORA_MEM_TIER="compact"
  elif [[ "$MEM_TOTAL_MB" -gt 0 && "$MEM_TOTAL_MB" -le 8704 ]]; then
    export CORA_MEM_TIER="balanced"
  else
    export CORA_MEM_TIER="full"
  fi
fi

if [[ "${CORA_MEM_TIER}" == "compact" ]]; then
  export CORA_LOW_FX="${CORA_LOW_FX:-1}"
  echo "[CoraOS] 检测到 4GB 紧凑内存档位 (${MEM_TOTAL_MB}MB)：启用低特效与单活渲染池优化"
elif [[ "${CORA_MEM_TIER}" == "balanced" ]]; then
  echo "[CoraOS] 检测到 8GB 均衡内存档位 (${MEM_TOTAL_MB}MB)：启用 1 后台挂起池与动态缓存收敛"
fi

# Start PipeWire audio stack cleanly (prefer user systemd when available; fallback to single-instance daemons)
if command -v systemctl >/dev/null 2>&1 && systemctl --user status >/dev/null 2>&1; then
  systemctl --user start pipewire pipewire-pulse wireplumber 2>/dev/null || true
elif command -v pipewire >/dev/null 2>&1 && ! pgrep -x pipewire >/dev/null 2>&1; then
  pipewire &
  sleep 0.3
  command -v wireplumber >/dev/null 2>&1 && wireplumber &
  command -v pipewire-pulse >/dev/null 2>&1 && pipewire-pulse &
fi

# Auto-mount hotplugged USB flash drives & external HDDs under /media/tvos or /run/media/tvos
if command -v udiskie >/dev/null 2>&1 && ! pgrep -x udiskie >/dev/null 2>&1; then
  udiskie --no-notify --no-tray --automount >/dev/null 2>&1 &
fi

# Detect preferred display resolution from DRM sysfs (for optional gamescope mode)
CAP_1080P=0
if [[ "$IS_VM" -eq 1 || "${CORA_MEM_TIER}" == "compact" ]]; then
  CAP_1080P=1
fi

if [[ "$CAP_1080P" -eq 1 ]]; then
  OUT_W="${CORA_OUT_W:-1920}"
  OUT_H="${CORA_OUT_H:-1080}"
else
  OUT_W="${CORA_OUT_W:-3840}"
  OUT_H="${CORA_OUT_H:-2160}"
fi

if [[ -z "${CORA_OUT_W:-}" || -z "${CORA_OUT_H:-}" ]]; then
  for mode_file in /sys/class/drm/card*-HDMI-*/modes /sys/class/drm/card*-DP-*/modes /sys/class/drm/card*-Virtual-*/modes /sys/class/drm/card*-VGA-*/modes; do
    if [[ -f "$mode_file" ]]; then
      FIRST_MODE="$(head -n 1 "$mode_file" 2>/dev/null || true)"
      if [[ "$FIRST_MODE" =~ ^([0-9]+)x([0-9]+) ]]; then
        DET_W="${BASH_REMATCH[1]}"
        DET_H="${BASH_REMATCH[2]}"
        if [[ "$CAP_1080P" -eq 1 && "$DET_W" -gt 1920 ]]; then
          OUT_W=1920
          OUT_H=1080
        else
          OUT_W="$DET_W"
          OUT_H="$DET_H"
        fi
        break
      fi
    fi
  done
fi

# Prefer /data/coraos-app hot-overlay when its version >= booted OS slot version; otherwise use base /opt/CoraOS
APP_BIN_DIR="/opt/CoraOS"
if [[ -x "/data/coraos-app/opt/CoraOS/coraos" ]]; then
  BASE_VER=""
  OVERLAY_VER=""
  [[ -f /etc/coraos-release ]] && BASE_VER="$(awk -F= '/^CORAOS_VERSION=/{gsub(/"/,"",$2); print $2}' /etc/coraos-release 2>/dev/null || true)"
  [[ -f /data/coraos-app/.coraos-overlay-version ]] && OVERLAY_VER="$(tr -d '[:space:]' < /data/coraos-app/.coraos-overlay-version 2>/dev/null || true)"
  if [[ -z "$BASE_VER" || -z "$OVERLAY_VER" ]] || dpkg --compare-versions "$OVERLAY_VER" ge "$BASE_VER" 2>/dev/null; then
    APP_BIN_DIR="/data/coraos-app/opt/CoraOS"
  fi
fi

if [[ -x "${APP_BIN_DIR}/coraos" ]]; then
  SANDBOX_FLAG=""
  if [[ ! -u "${APP_BIN_DIR}/chrome-sandbox" ]]; then
    SANDBOX_FLAG="--no-sandbox"
  fi
  RAW_HOST_CMD="${APP_BIN_DIR}/coraos ${SANDBOX_FLAG} --tvos"
elif [[ -x "$ROOT_DIR/CrossHost/node_modules/.bin/electron" ]]; then
  RAW_HOST_CMD="cd $ROOT_DIR/CrossHost && ./node_modules/.bin/electron dist/main.js --tvos"
else
  echo "[CoraOS] 未找到 CoraOS 可执行程序 (${APP_BIN_DIR}/coraos 或 $ROOT_DIR/CrossHost)" >&2
  exit 1
fi

# Crash-loop guard: if a newly OTA-upgraded binary crashes 3 times in <8s, auto-rollback to previous version
HOST_WRAPPER="/tmp/cora-host-launch-$$.sh"
cat > "$HOST_WRAPPER" <<EOF
#!/usr/bin/env bash
set +e
STREAK_FILE="/tmp/cora-crash-streak"
START_TS="\$(date +%s)"
${RAW_HOST_CMD}
RC=\$?
ELAPSED="\$(( \$(date +%s) - START_TS ))"
if [[ "\$RC" -ne 0 && "\$ELAPSED" -lt 8 ]]; then
  COUNT="\$(cat "\$STREAK_FILE" 2>/dev/null || echo 0)"
  COUNT="\$(( COUNT + 1 ))"
  echo "\$COUNT" > "\$STREAK_FILE"
  if [[ "\$COUNT" -ge 3 && -x /usr/local/libexec/cora-ota-apply.sh && ( -d /data/coraos-app || -x /var/lib/coraos/opt-CoraOS.prev/coraos ) ]]; then
    echo "[CoraOS CrashGuard] 检测到连续 3 次快速闪退，正在自动回滚至上一稳定版本..." >&2
    rm -f "\$STREAK_FILE"
    sudo -n /usr/local/libexec/cora-ota-apply.sh --rollback || true
  fi
else
  rm -f "\$STREAK_FILE"
fi
# Ensure labwc exits cleanly when Electron exits so systemd restart never stalls on orphaned DRM master
labwc -e 2>/dev/null || pkill -u "\$(id -u)" -x labwc 2>/dev/null || true
exit "\$RC"
EOF
chmod +x "$HOST_WRAPPER"
trap 'rm -f "$HOST_WRAPPER"' EXIT

# Default compositor: direct DRM/KMS labwc (full multi-window transparent underlay + native wlr-randr 24p/60p/120p switching).
# Opt-in gamescope HDR session via CORA_COMPOSITOR=gamescope (with 8s crash auto-fallback to labwc).
USE_GAMESCOPE=0
if [[ "${CORA_COMPOSITOR:-labwc}" == "gamescope" && "$IS_VM" -eq 0 && "${CORA_FORCE_LABWC:-0}" != "1" ]]; then
  USE_GAMESCOPE=1
  if command -v vulkaninfo >/dev/null 2>&1; then
    VK_SUMMARY="$(vulkaninfo --summary 2>/dev/null || true)"
    if ! printf '%s\n' "$VK_SUMMARY" | grep -q 'GPU0'; then
      USE_GAMESCOPE=0
    elif printf '%s\n' "$VK_SUMMARY" | grep -qiE 'llvmpipe|lavapipe' && ! printf '%s\n' "$VK_SUMMARY" | grep -qiE 'Intel|AMD|RADV|ANV'; then
      USE_GAMESCOPE=0
    fi
  fi
fi

if [[ "$USE_GAMESCOPE" -eq 1 ]] && command -v gamescope >/dev/null 2>&1 && command -v labwc >/dev/null 2>&1; then
  START_TS="$(date +%s)"
  set +e
  gamescope -f -W "$OUT_W" -H "$OUT_H" -r 60 --hdr-enabled -- labwc -s "$HOST_WRAPPER"
  RC=$?
  set -e
  ELAPSED="$(( $(date +%s) - START_TS ))"
  if [[ "$RC" -ne 0 && "$ELAPSED" -lt 8 ]]; then
    echo "[CoraOS] gamescope 启动异常 (exit=$RC, ${ELAPSED}s)，自动降级切换至 labwc Wayland 合成器..." >&2
    exec labwc -s "$HOST_WRAPPER"
  fi
  exit "$RC"
elif command -v labwc >/dev/null 2>&1; then
  # Clear any orphaned labwc from an abandoned PAM session scope before claiming DRM master
  pkill -u "$MY_UID" -x labwc 2>/dev/null || true
  # Allow software rendering fallback when booted with nomodeset or on GPUs lacking hardware EGL
  if grep -qw "nomodeset" /proc/cmdline 2>/dev/null; then
    export WLR_RENDERER_ALLOW_SOFTWARE=1
    export WLR_NO_HARDWARE_CURSORS=1
  fi
  START_TS="$(date +%s)"
  set +e
  labwc -s "$HOST_WRAPPER"
  RC=$?
  set -e
  ELAPSED="$(( $(date +%s) - START_TS ))"
  if [[ "$RC" -ne 0 && "$ELAPSED" -lt 5 && "${WLR_RENDERER_ALLOW_SOFTWARE:-0}" != "1" ]]; then
    echo "[CoraOS] labwc 硬件渲染启动失败 (exit=$RC, ${ELAPSED}s)，自动回退至 Pixman 软件渲染模式..." >&2
    export WLR_RENDERER=pixman
    export WLR_RENDERER_ALLOW_SOFTWARE=1
    export WLR_NO_HARDWARE_CURSORS=1
    exec labwc -s "$HOST_WRAPPER"
  fi
  exit "$RC"
elif command -v cage >/dev/null 2>&1; then
  exec cage -d -- "$HOST_WRAPPER"
else
  echo "[CoraOS] 未检测到 labwc / gamescope / cage，请先安装图形合成器" >&2
  exit 1
fi
