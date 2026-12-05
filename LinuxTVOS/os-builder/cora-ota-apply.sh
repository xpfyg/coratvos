#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# CoraOS Standalone Linux TVOS Dual-Track OTA Apply & Rollback Helper
#
# Modes:
#   1. Minor App Hot-Overlay (.deb):
#        cora-ota-apply.sh /home/tvos/.../CoraOS-vX.Y.Z-linux-amd64.deb
#        - On A/B (/data mounted): extracts atomically to /data/coraos-app
#        - On legacy single-root: installs via apt-get / dpkg with hardlink backup
#   2. Major Full-OS A/B Slot Upgrade (.img.xz):
#        cora-ota-apply.sh --slot-image /home/tvos/.../CoraOS-vX.Y.Z-tvos-slot-x86_64.img.xz [--version X.Y.Z]
#        - Streams into inactive SYSTEM_B / SYSTEM_A partition, sets unique UUID & slot LABEL,
#          writes one-shot try_slot=<b|a> to /boot/efi/EFI/coraos/grubenv, and reboots cleanly.
#   3. Rollback:
#        cora-ota-apply.sh --rollback
# ==============================================================================

BACKUP_DIR="/var/lib/coraos/opt-CoraOS.prev"
OVERLAY_DIR="/data/coraos-app"
OVERLAY_PREV="/data/coraos-app.prev"

restore_backup() {
  if [[ -x "${OVERLAY_PREV}/opt/CoraOS/coraos" ]]; then
    echo "[CoraOS OTA] 正在回滚 /data 应用热更新层至上一稳定版本..."
    rm -rf "${OVERLAY_DIR}.failed"
    [[ -d "$OVERLAY_DIR" ]] && mv "$OVERLAY_DIR" "${OVERLAY_DIR}.failed" || true
    mv "$OVERLAY_PREV" "$OVERLAY_DIR"
    rm -rf "${OVERLAY_DIR}.failed" || true
    [[ -f "${OVERLAY_DIR}/opt/CoraOS/chrome-sandbox" ]] && chmod 4755 "${OVERLAY_DIR}/opt/CoraOS/chrome-sandbox" || true
    sync
    echo "OK: rolled back ${OVERLAY_DIR}"
    return 0
  fi

  if [[ -d "$OVERLAY_DIR" && -x /opt/CoraOS/coraos ]]; then
    echo "[CoraOS OTA] 移除异常的 /data 应用热更新层，回退至系统槽位内置版本..."
    rm -rf "$OVERLAY_DIR"
    sync
    echo "OK: cleared crashing overlay, reverted to base /opt/CoraOS"
    return 0
  fi

  if [[ -x "$BACKUP_DIR/coraos" ]]; then
    echo "[CoraOS OTA] 正在回滚恢复至上一稳定版本 ($BACKUP_DIR)..."
    rm -rf /opt/CoraOS.failed
    [[ -d /opt/CoraOS ]] && mv /opt/CoraOS /opt/CoraOS.failed || true
    mv "$BACKUP_DIR" /opt/CoraOS
    rm -rf /opt/CoraOS.failed || true
    [[ -f /opt/CoraOS/chrome-sandbox ]] && chmod 4755 /opt/CoraOS/chrome-sandbox || true
    sync
    echo "OK: rolled back /opt/CoraOS"
    return 0
  fi
  echo "未找到可回滚的历史版本快照" >&2
  return 1
}

apply_slot_image() {
  local slot_img="$1"
  local target_ver="${2:-latest}"

  if [[ -z "$slot_img" || ! -f "$slot_img" ]]; then
    echo "无效的系统槽位镜像路径: $slot_img" >&2
    exit 1
  fi

  local real_img
  real_img="$(readlink -f "$slot_img")"
  case "$real_img" in
    /home/tvos/*.img.xz|/data/*.img.xz|/tmp/*.img.xz)
      ;;
    *)
      echo "拒绝刷写非受信任目录中的系统镜像: $real_img" >&2
      exit 1
      ;;
  esac

  local root_dev
  root_dev="$(findmnt -n -o SOURCE / 2>/dev/null || true)"
  if [[ -z "$root_dev" || ! -b "$root_dev" ]]; then
    echo "无法识别当前系统根分区设备" >&2
    exit 1
  fi

  local cur_slot=""
  if grep -qoE 'coraos\.slot=[ab]' /proc/cmdline 2>/dev/null; then
    cur_slot="$(grep -oE 'coraos\.slot=[ab]' /proc/cmdline | head -n 1 | cut -d= -f2)"
  else
    local cur_lbl
    cur_lbl="$(lsblk -no LABEL "$root_dev" 2>/dev/null | head -n 1 || true)"
    case "$cur_lbl" in
      CORAOS_SYS_A) cur_slot="a" ;;
      CORAOS_SYS_B) cur_slot="b" ;;
    esac
  fi

  if [[ "$cur_slot" != "a" && "$cur_slot" != "b" ]]; then
    echo "当前设备未启用 A/B 双系统槽位分区，无法执行整槽系统升级" >&2
    exit 1
  fi

  local target_slot target_label target_partnum
  if [[ "$cur_slot" == "a" ]]; then
    target_slot="b"
    target_label="CORAOS_SYS_B"
    target_partnum="3"
  else
    target_slot="a"
    target_label="CORAOS_SYS_A"
    target_partnum="2"
  fi

  local target_dev=""
  if [[ -e "/dev/disk/by-partlabel/${target_label}" ]]; then
    target_dev="$(readlink -f "/dev/disk/by-partlabel/${target_label}")"
  else
    local pkname
    pkname="$(lsblk -no PKNAME "$root_dev" 2>/dev/null | head -n 1 || true)"
    if [[ -n "$pkname" ]]; then
      if [[ "$pkname" =~ (nvme|mmcblk|loop) ]]; then
        target_dev="/dev/${pkname}p${target_partnum}"
      else
        target_dev="/dev/${pkname}${target_partnum}"
      fi
    fi
  fi

  if [[ -z "$target_dev" || ! -b "$target_dev" ]]; then
    echo "未找到目标备用系统分区 (${target_label})" >&2
    exit 1
  fi

  if [[ "$(readlink -f "$target_dev")" == "$(readlink -f "$root_dev")" ]]; then
    echo "安全拦截：目标分区与当前运行分区相同 ($target_dev)" >&2
    exit 1
  fi

  echo "[CoraOS A/B OTA] 当前槽位=${cur_slot^^} (${root_dev}) -> 正在将 v${target_ver} 写入备用槽位=${target_slot^^} (${target_dev})..."
  umount "$target_dev" 2>/dev/null || true

  # Stream decompressed ext4 rootfs image directly into inactive A/B partition
  xz -dc "$real_img" | dd of="$target_dev" bs=4M conv=fsync status=none

  # Ensure unique ext4 UUID & deterministic slot LABEL so Slot A and Slot B never collide
  e2fsck -f -p "$target_dev" >/dev/null 2>&1 || true
  tune2fs -U random "$target_dev" >/dev/null 2>&1 || true
  e2label "$target_dev" "$target_label"
  resize2fs "$target_dev" >/dev/null 2>&1 || true

  if ! mountpoint -q /boot/efi 2>/dev/null; then
    mount /boot/efi 2>/dev/null || true
  fi
  mkdir -p /boot/efi/EFI/coraos
  local grubenv="/boot/efi/EFI/coraos/grubenv"
  if [[ ! -f "$grubenv" ]]; then
    grub-editenv "$grubenv" create
  fi
  grub-editenv "$grubenv" set "active_slot=${cur_slot}"
  grub-editenv "$grubenv" set "try_slot=${target_slot}"
  sync

  nohup bash -c 'sleep 2.5 && systemctl reboot' >/dev/null 2>&1 &
  echo "OK: flashed slot ${target_slot^^} (${target_dev}) -> v${target_ver}, scheduled trial reboot"
}

if [[ "${1:-}" == "--rollback" ]]; then
  restore_backup
  exit $?
fi

if [[ "${1:-}" == "--slot-image" ]]; then
  SLOT_IMG_ARG="${2:-}"
  SLOT_VER_ARG="latest"
  if [[ "${3:-}" == "--version" && -n "${4:-}" ]]; then
    SLOT_VER_ARG="${4#v}"
  fi
  apply_slot_image "$SLOT_IMG_ARG" "$SLOT_VER_ARG"
  exit 0
fi

DEB_FILE="${1:-}"
if [[ -z "$DEB_FILE" || ! -f "$DEB_FILE" ]]; then
  echo "无效的更新包路径: $DEB_FILE" >&2
  exit 1
fi

REAL_DEB="$(readlink -f "$DEB_FILE")"
case "$REAL_DEB" in
  /home/tvos/*.deb|/data/*.deb|/tmp/*.deb)
    ;;
  *)
    echo "拒绝安装非受信任目录中的安装包: $REAL_DEB" >&2
    exit 1
    ;;
esac

PKG_NAME="$(dpkg-deb -f "$REAL_DEB" Package 2>/dev/null || true)"
PKG_VER="$(dpkg-deb -f "$REAL_DEB" Version 2>/dev/null || true)"
if [[ "$PKG_NAME" != coraos* ]]; then
  echo "安装包名称校验失败（预期 coraos*，实际: ${PKG_NAME:-unknown}）" >&2
  exit 1
fi

# Track 1 on A/B layout: atomic hot-overlay into /data/coraos-app (keeps SYSTEM_A/B clean!)
if mountpoint -q /data 2>/dev/null; then
  STAGING="${OVERLAY_DIR}.staging"
  rm -rf "$STAGING"
  mkdir -p "$STAGING"
  dpkg-deb -x "$REAL_DEB" "$STAGING"
  if [[ ! -x "${STAGING}/opt/CoraOS/coraos" ]]; then
    rm -rf "$STAGING"
    echo "更新包缺少可执行主程序 /opt/CoraOS/coraos" >&2
    exit 1
  fi
  if [[ -f "${STAGING}/opt/CoraOS/chrome-sandbox" ]]; then
    chmod 4755 "${STAGING}/opt/CoraOS/chrome-sandbox" || true
  fi
  printf '%s\n' "${PKG_VER#v}" > "${STAGING}/.coraos-overlay-version"

  rm -rf "$OVERLAY_PREV"
  if [[ -d "$OVERLAY_DIR" ]]; then
    mv "$OVERLAY_DIR" "$OVERLAY_PREV"
  fi
  mv "$STAGING" "$OVERLAY_DIR"
  sync

  if systemctl is-active --quiet cora-os.service 2>/dev/null || pgrep -x labwc >/dev/null 2>&1; then
    RESTART_CMD='sleep 1.2; systemctl stop cora-os.service 2>/dev/null || true; pkill -x coraos 2>/dev/null || true; pkill -x labwc 2>/dev/null || true; sleep 0.6; systemctl start cora-os.service'
    if command -v systemd-run >/dev/null 2>&1; then
      systemd-run --quiet --unit="cora-ota-restart-$(date +%s)" bash -c "$RESTART_CMD" >/dev/null 2>&1 || nohup bash -c "$RESTART_CMD" >/dev/null 2>&1 &
    else
      nohup bash -c "$RESTART_CMD" >/dev/null 2>&1 &
    fi
  fi
  echo "OK: hot-overlay upgraded ${PKG_NAME} -> ${PKG_VER:-latest} (/data/coraos-app)"
  exit 0
fi

# Legacy single-partition fallback: zero-space ext4 hardlink snapshot + dpkg/apt install
mkdir -p /var/lib/coraos
rm -rf "$BACKUP_DIR"
if [[ -d /opt/CoraOS ]]; then
  cp -al /opt/CoraOS "$BACKUP_DIR" || true
fi

if ! (DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends "$REAL_DEB" || dpkg -i "$REAL_DEB"); then
  echo "[CoraOS OTA] 更新包安装失败，触发自动回滚..." >&2
  restore_backup || true
  exit 1
fi

if [[ -f /opt/CoraOS/chrome-sandbox ]]; then
  chmod 4755 /opt/CoraOS/chrome-sandbox || true
fi

if [[ -f /etc/coraos-release && -n "$PKG_VER" ]]; then
  CLEAN_VER="${PKG_VER#v}"
  sed -i "s/^CORAOS_VERSION=.*/CORAOS_VERSION=\"${CLEAN_VER}\"/" /etc/coraos-release || true
  sed -i "s/^CORAOS_TAG=.*/CORAOS_TAG=\"v${CLEAN_VER}\"/" /etc/coraos-release || true
fi

sync

if systemctl is-active --quiet cora-os.service 2>/dev/null || pgrep -x labwc >/dev/null 2>&1; then
  RESTART_CMD='sleep 1.2; systemctl stop cora-os.service 2>/dev/null || true; pkill -x coraos 2>/dev/null || true; pkill -x labwc 2>/dev/null || true; sleep 0.6; systemctl start cora-os.service'
  if command -v systemd-run >/dev/null 2>&1; then
    systemd-run --quiet --unit="cora-ota-restart-$(date +%s)" bash -c "$RESTART_CMD" >/dev/null 2>&1 || nohup bash -c "$RESTART_CMD" >/dev/null 2>&1 &
  else
    nohup bash -c "$RESTART_CMD" >/dev/null 2>&1 &
  fi
fi

echo "OK: upgraded ${PKG_NAME} -> ${PKG_VER:-latest}"
