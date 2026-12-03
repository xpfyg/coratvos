#!/usr/bin/env bash
set -euo pipefail

STAMP="/var/lib/coraos/firstboot.done"
mkdir -p /var/lib/coraos

# 1. Ensure each flashed device gets a unique /etc/machine-id (persisted on /data when A/B layout is active)
if [[ ! -s /etc/machine-id ]]; then
  systemd-machine-id-setup || true
fi
if mountpoint -q /data 2>/dev/null && [[ -s /etc/machine-id && ! -s /data/var/lib/coraos/machine-id ]]; then
  mkdir -p /data/var/lib/coraos
  cp /etc/machine-id /data/var/lib/coraos/machine-id || true
fi

# 2. Expand persistent /data partition (Partition 4 on A/B layout) or root partition (legacy) to fill the entire SSD
TARGET_MNT="/"
if mountpoint -q /data 2>/dev/null; then
  TARGET_MNT="/data"
fi
EXPAND_DEV="$(findmnt -n -o SOURCE "$TARGET_MNT" 2>/dev/null || true)"
if [[ -n "$EXPAND_DEV" && -b "$EXPAND_DEV" ]]; then
  PKNAME="$(lsblk -no PKNAME "$EXPAND_DEV" 2>/dev/null | head -n 1 || true)"
  PARTNUM="$(lsblk -no PARTN "$EXPAND_DEV" 2>/dev/null | head -n 1 || true)"
  if [[ -n "$PKNAME" && -n "$PARTNUM" && -b "/dev/$PKNAME" ]]; then
    echo "[CoraOS FirstBoot] Expanding ${TARGET_MNT} on /dev/${PKNAME} partition ${PARTNUM} (${EXPAND_DEV})..."
    if command -v growpart >/dev/null 2>&1; then
      growpart "/dev/$PKNAME" "$PARTNUM" || true
    fi
    if command -v resize2fs >/dev/null 2>&1; then
      resize2fs "$EXPAND_DEV" || true
    fi
  fi
fi

# 3. Tune mpv demuxer cache based on real physical RAM tier
MPV_CONF="/home/tvos/.config/mpv/mpv.conf"
if [[ -f "$MPV_CONF" ]]; then
  MEM_TOTAL_KB="$(awk '/^MemTotal:/ {print $2}' /proc/meminfo 2>/dev/null || echo 0)"
  MEM_TOTAL_MB="$((MEM_TOTAL_KB / 1024))"
  if command -v systemd-detect-virt >/dev/null 2>&1 && systemd-detect-virt --vm --quiet; then
    sed -i 's/^vo=.*/vo=gpu/' "$MPV_CONF" || true
    sed -i 's/^hwdec=.*/hwdec=no/' "$MPV_CONF" || true
    sed -i 's/^audio-exclusive=.*/audio-exclusive=no/' "$MPV_CONF" || true
    sed -i 's/^demuxer-max-bytes=.*/demuxer-max-bytes=64MiB/' "$MPV_CONF" || true
  elif [[ "$MEM_TOTAL_MB" -gt 0 && "$MEM_TOTAL_MB" -le 4608 ]]; then
    sed -i 's/^demuxer-max-bytes=.*/demuxer-max-bytes=48MiB/' "$MPV_CONF" || true
    sed -i 's/^demuxer-max-back-bytes=.*/demuxer-max-back-bytes=16MiB/' "$MPV_CONF" || true
  elif [[ "$MEM_TOTAL_MB" -gt 0 && "$MEM_TOTAL_MB" -le 8704 ]]; then
    sed -i 's/^demuxer-max-bytes=.*/demuxer-max-bytes=96MiB/' "$MPV_CONF" || true
    sed -i 's/^demuxer-max-back-bytes=.*/demuxer-max-back-bytes=24MiB/' "$MPV_CONF" || true
  fi
  chown -R tvos:tvos /home/tvos/.config || true
fi

# 4. Unblock Wi-Fi & Bluetooth radios
if command -v rfkill >/dev/null 2>&1; then
  rfkill unblock wifi bluetooth || true
fi

date -u +"%Y-%m-%dT%H:%M:%SZ" > "$STAMP"
echo "[CoraOS FirstBoot] Initial provisioning complete."
