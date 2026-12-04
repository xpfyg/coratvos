#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# CoraOS A/B Persistent /data Bind-Mount Service
# Keeps user home, Wi-Fi profiles, Bluetooth pairings, machine-id, and app state
# 100% preserved across SYSTEM_A <-> SYSTEM_B OS slot upgrades.
# ==============================================================================

if ! mountpoint -q /data 2>/dev/null; then
  if [[ -e /dev/disk/by-label/CORAOS_DATA ]]; then
    mkdir -p /data
    mount /data 2>/dev/null || mount -L CORAOS_DATA /data 2>/dev/null || true
  fi
fi

if ! mountpoint -q /data 2>/dev/null; then
  exit 0
fi

mkdir -p \
  /data/var/lib/coraos \
  /data/etc/NetworkManager/system-connections \
  /data/var/lib/bluetooth

chmod 700 /data/etc/NetworkManager/system-connections /data/var/lib/bluetooth || true

# Persist stable /etc/machine-id across A/B slots (preserves keystore, mDNS & Cora Cloud deviceId)
PERSIST_MID="/data/var/lib/coraos/machine-id"
if [[ -s "$PERSIST_MID" ]]; then
  cp "$PERSIST_MID" /etc/machine-id
elif [[ -s /etc/machine-id ]]; then
  cp /etc/machine-id "$PERSIST_MID"
else
  systemd-machine-id-setup >/dev/null 2>&1 || uuidgen | tr -d '-' > /etc/machine-id
  cp /etc/machine-id "$PERSIST_MID" || true
fi

# Seed /data/home/tvos on very first boot from built-in /home/tvos template
if [[ ! -d /data/home/tvos ]]; then
  mkdir -p /data/home/tvos
  if [[ -d /home/tvos ]]; then
    cp -a /home/tvos/. /data/home/tvos/ 2>/dev/null || true
  fi
  if id -u tvos >/dev/null 2>&1; then
    chown -R tvos:tvos /data/home/tvos || true
  fi
fi

bind_dir() {
  local src="$1"
  local dst="$2"
  mkdir -p "$src" "$dst"
  if ! mountpoint -q "$dst" 2>/dev/null; then
    mount --bind "$src" "$dst"
  fi
}

bind_dir /data/home/tvos /home/tvos
bind_dir /data/etc/NetworkManager/system-connections /etc/NetworkManager/system-connections
bind_dir /data/var/lib/bluetooth /var/lib/bluetooth
bind_dir /data/var/lib/coraos /var/lib/coraos
