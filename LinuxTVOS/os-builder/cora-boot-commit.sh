#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# CoraOS A/B Boot Health Commit Watchdog
# Waits for CoraOS HTTP control server (127.0.0.1:8765) to come up healthy,
# then commits active_slot=<booted_slot> in /boot/efi/EFI/coraos/grubenv and
# prunes any older /data/coraos-app hot-overlay superseded by the new OS slot.
# ==============================================================================

BOOT_SLOT=""
if grep -qoE 'coraos\.slot=[ab]' /proc/cmdline 2>/dev/null; then
  BOOT_SLOT="$(grep -oE 'coraos\.slot=[ab]' /proc/cmdline | head -n 1 | cut -d= -f2)"
else
  ROOT_DEV="$(findmnt -n -o SOURCE / 2>/dev/null || true)"
  ROOT_LBL="$(lsblk -no LABEL "$ROOT_DEV" 2>/dev/null | head -n 1 || true)"
  case "$ROOT_LBL" in
    CORAOS_SYS_A) BOOT_SLOT="a" ;;
    CORAOS_SYS_B) BOOT_SLOT="b" ;;
  esac
fi

if [[ -z "$BOOT_SLOT" ]]; then
  exit 0
fi

HEALTHY=0
for _ in $(seq 1 20); do
  if curl -fsS --max-time 2 http://127.0.0.1:8765/api/system/status >/dev/null 2>&1; then
    HEALTHY=1
    break
  fi
  sleep 2
done

if [[ "$HEALTHY" -ne 1 ]]; then
  echo "[CoraOS BootCommit] CoraOS 未在 40 秒内就绪，保持原 active_slot 不提交，以便下次自动回滚" >&2
  exit 1
fi

if ! mountpoint -q /boot/efi 2>/dev/null; then
  mount /boot/efi 2>/dev/null || true
fi

GRUBENV="/boot/efi/EFI/coraos/grubenv"
if [[ -f "$GRUBENV" ]] && command -v grub-editenv >/dev/null 2>&1; then
  grub-editenv "$GRUBENV" set "active_slot=${BOOT_SLOT}"
  grub-editenv "$GRUBENV" unset try_slot >/dev/null 2>&1 || true
  sync
fi

BASE_VER=""
if [[ -f /etc/coraos-release ]]; then
  BASE_VER="$(awk -F= '/^CORAOS_VERSION=/{gsub(/"/,"",$2); print $2}' /etc/coraos-release 2>/dev/null || true)"
fi

# Prune obsolete /data/coraos-app hot-overlay if the newly booted OS slot is already newer
OVERLAY_VER_FILE="/data/coraos-app/.coraos-overlay-version"
if [[ -n "$BASE_VER" && -f "$OVERLAY_VER_FILE" ]]; then
  OVERLAY_VER="$(cat "$OVERLAY_VER_FILE" 2>/dev/null | tr -d '[:space:]')"
  if [[ -n "$OVERLAY_VER" ]] && dpkg --compare-versions "$OVERLAY_VER" lt "$BASE_VER" 2>/dev/null; then
    rm -rf /data/coraos-app /data/coraos-app.prev || true
  fi
fi

mkdir -p /run/coraos
cat > /run/coraos/boot-slot.json <<EOF
{"slot":"${BOOT_SLOT}","committed":true,"baseVersion":"${BASE_VER:-3.0.0}"}
EOF
chmod 644 /run/coraos/boot-slot.json || true
echo "[CoraOS BootCommit] 已确认槽位 Slot ${BOOT_SLOT^^} (v${BASE_VER:-unknown}) 健康运行并提交为默认启动槽位"
