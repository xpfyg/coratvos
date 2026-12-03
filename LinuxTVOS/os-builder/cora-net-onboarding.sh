#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# CoraOS Standalone Linux TVOS Zero-Peripheral Network & Bluetooth Onboarding
# - Ensures Bluetooth controller is powered on for paired remotes.
# - If the device has no active LAN/Wi-Fi IPv4 after boot, launches a temporary
#   NetworkManager AP Hotspot (CoraOS-Setup-XXXX / coraos888 -> 10.42.0.1:8765)
#   so a phone can connect and drive CoraOS TV Settings with zero keyboard/mouse.
# ==============================================================================

STATE_DIR="/run/coraos"
STATE_FILE="${STATE_DIR}/ap-hotspot.json"
CON_NAME="CoraOS-Setup"

if [[ "${1:-}" == "--clear-hotspot" ]]; then
  rm -f "$STATE_FILE"
  if command -v nmcli >/dev/null 2>&1; then
    nmcli con down "$CON_NAME" >/dev/null 2>&1 || true
    nmcli con delete "$CON_NAME" >/dev/null 2>&1 || true
  fi
  exit 0
fi

mkdir -p "$STATE_DIR"

if command -v rfkill >/dev/null 2>&1; then
  rfkill unblock wifi bluetooth >/dev/null 2>&1 || true
fi

if command -v bluetoothctl >/dev/null 2>&1; then
  bluetoothctl power on >/dev/null 2>&1 || true
fi

has_lan_ipv4() {
  ip -4 -o addr show scope global 2>/dev/null | grep -vqE '10\.42\.0\.|169\.254\.'
}

# Wait up to 12 seconds for Ethernet DHCP or previously saved Wi-Fi to associate
for _ in 1 2 3 4 5 6; do
  if has_lan_ipv4; then
    rm -f "$STATE_FILE"
    exit 0
  fi
  sleep 2
done

if ! command -v nmcli >/dev/null 2>&1; then
  exit 0
fi

WIFI_DEV="$(nmcli -t -f DEVICE,TYPE dev 2>/dev/null | awk -F: '$2 == "wifi" {print $1; exit}')"
if [[ -z "$WIFI_DEV" ]]; then
  exit 0
fi

SUFFIX="TVOS"
if [[ -s /etc/machine-id ]]; then
  SUFFIX="$(tail -c 5 /etc/machine-id | tr -d '\n' | tr '[:lower:]' '[:upper:]')"
fi
SSID="CoraOS-Setup-${SUFFIX}"
PASS="coraos888"

nmcli con delete "$CON_NAME" >/dev/null 2>&1 || true
if nmcli dev wifi hotspot ifname "$WIFI_DEV" con-name "$CON_NAME" ssid "$SSID" band bg password "$PASS" >/dev/null 2>&1; then
  cat > "$STATE_FILE" <<EOF
{"active":true,"ssid":"${SSID}","password":"${PASS}","portalUrl":"http://10.42.0.1:8765"}
EOF
  chmod 644 "$STATE_FILE"
  echo "[CoraOS Onboarding] 未检测到家庭网络，已开启配网热点 ${SSID} (密码 ${PASS}, 控制台 http://10.42.0.1:8765)"
fi
