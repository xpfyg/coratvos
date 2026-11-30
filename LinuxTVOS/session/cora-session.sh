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
  echo "[CoraOS] 检测到虚拟机环境：启用 1080p OpenGL 流畅模式（跳过 gamescope Vulkan HDR 嵌套）"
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

# Ensure PipeWire audio daemon is up for HDMI Atmos passthrough
if command -v pipewire >/dev/null 2>&1 && ! pgrep -x pipewire >/dev/null 2>&1; then
  pipewire &
  sleep 0.3
  command -v wireplumber >/dev/null 2>&1 && wireplumber &
  command -v pipewire-pulse >/dev/null 2>&1 && pipewire-pulse &
fi

# Detect preferred display resolution from DRM sysfs (VM / 4GB compact defaults to 1080p, 8GB+ bare-metal defaults to 4K)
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
        # In VM or 4GB compact mode cap auto-detected resolution to 1920x1080 to save GPU framebuffer RAM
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

HOST_CMD="cd $ROOT_DIR/CrossHost && ./node_modules/.bin/electron dist/main.js --tvos"

if [[ "$IS_VM" -eq 0 ]] && command -v gamescope >/dev/null 2>&1 && command -v labwc >/dev/null 2>&1; then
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
