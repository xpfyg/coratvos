#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# CoraOS Standalone Linux TVOS Privileged System Administration Helper
# Strictly validates arguments for hostname, timezone, SSH toggle, and factory reset.
# ==============================================================================

CMD="${1:-}"
ARG="${2:-}"

case "$CMD" in
  set-hostname)
    if [[ ! "$ARG" =~ ^[a-zA-Z0-9][a-zA-Z0-9-]{0,30}$ ]]; then
      echo "主机名仅支持字母、数字与短横线（1-31位）: $ARG" >&2
      exit 1
    fi
    if command -v hostnamectl >/dev/null 2>&1; then
      hostnamectl set-hostname "$ARG" || echo "$ARG" > /etc/hostname
    else
      echo "$ARG" > /etc/hostname
      hostname "$ARG" || true
    fi
    if [[ -f /etc/hosts ]]; then
      if grep -q '^127\.0\.1\.1' /etc/hosts; then
        sed -i "s/^127\.0\.1\.1.*/127.0.1.1   ${ARG}/" /etc/hosts
      else
        printf '127.0.1.1   %s\n' "$ARG" >> /etc/hosts
      fi
    fi
    if systemctl is-active --quiet avahi-daemon.service 2>/dev/null; then
      systemctl restart avahi-daemon.service || true
    fi
    echo "OK: hostname=${ARG}"
    ;;

  set-timezone)
    if [[ ! "$ARG" =~ ^[A-Za-z0-9_+/-]+$ || ! -f "/usr/share/zoneinfo/${ARG}" ]]; then
      echo "无效的时区标识: $ARG" >&2
      exit 1
    fi
    if command -v timedatectl >/dev/null 2>&1; then
      timedatectl set-timezone "$ARG" || ln -sf "/usr/share/zoneinfo/${ARG}" /etc/localtime
    else
      ln -sf "/usr/share/zoneinfo/${ARG}" /etc/localtime
    fi
    printf '%s\n' "$ARG" > /etc/timezone
    echo "OK: timezone=${ARG}"
    ;;

  set-ssh)
    SVC="ssh.service"
    if ! systemctl list-unit-files ssh.service >/dev/null 2>&1 && systemctl list-unit-files sshd.service >/dev/null 2>&1; then
      SVC="sshd.service"
    fi
    if [[ "$ARG" == "on" ]]; then
      systemctl enable --now "$SVC"
      systemctl enable --now cora-webterm.service 2>/dev/null || true
      echo "OK: ssh=on"
    elif [[ "$ARG" == "off" ]]; then
      systemctl disable --now "$SVC" || true
      systemctl disable --now cora-webterm.service 2>/dev/null || true
      echo "OK: ssh=off"
    else
      echo "参数必须为 on 或 off" >&2
      exit 1
    fi
    ;;

  factory-reset)
    if ! mountpoint -q /data 2>/dev/null; then
      echo "未检测到独立 /data 分区，已中止恢复出厂设置以保护宿主系统" >&2
      exit 1
    fi
    rm -rf \
      /data/home/tvos \
      /data/coraos-app \
      /data/coraos-app.prev \
      /data/coraos-app.staging \
      /data/etc/NetworkManager/system-connections/* \
      /data/var/lib/bluetooth/* \
      /data/var/lib/coraos/*
    sync
    nohup bash -c 'sleep 2 && systemctl reboot' >/dev/null 2>&1 &
    echo "OK: factory-reset scheduled reboot"
    ;;

  *)
    echo "不支持的管理动作: $CMD" >&2
    exit 1
    ;;
esac
