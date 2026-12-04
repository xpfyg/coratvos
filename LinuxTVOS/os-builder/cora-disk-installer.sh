#!/usr/bin/env bash
set -euo pipefail

if [[ "${EUID:-$(id -u)}" -ne 0 ]]; then
  echo "请使用 root 权限运行：sudo cora-install-to-disk" >&2
  exit 1
fi

TARGET_DISK=""
AUTO_YES=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --target)
      TARGET_DISK="${2:-}"
      shift 2
      ;;
    --yes|-y)
      AUTO_YES=1
      shift
      ;;
    *)
      echo "未知参数: $1" >&2
      echo "用法: cora-install-to-disk [--target /dev/nvme0n1] [--yes]" >&2
      exit 1
      ;;
  esac
done

# Identify source/boot disk to prevent accidental self-overwrite (also matches CORAOS_TVOS USB after toram unmount)
BOOT_DISKS=()
for mnt in / /run/live/medium /lib/live/mount/medium; do
  src="$(findmnt -n -o SOURCE "$mnt" 2>/dev/null || true)"
  if [[ -n "$src" && -b "$src" ]]; then
    pk="$(lsblk -no PKNAME "$src" 2>/dev/null | head -n 1 || true)"
    [[ -n "$pk" ]] && BOOT_DISKS+=("/dev/$pk")
  fi
done
while read -r dev label; do
  if [[ "$label" == "CORAOS_TVOS" && -b "$dev" ]]; then
    pk="$(lsblk -no PKNAME "$dev" 2>/dev/null | head -n 1 || true)"
    if [[ -n "$pk" ]]; then
      BOOT_DISKS+=("/dev/$pk")
    else
      BOOT_DISKS+=("$dev")
    fi
  fi
done < <(lsblk -p -n -o NAME,LABEL 2>/dev/null || true)

is_boot_disk() {
  local cand="$1"
  for b in "${BOOT_DISKS[@]:-}"; do
    [[ "$cand" == "$b" ]] && return 0
  done
  return 1
}

if [[ -z "$TARGET_DISK" ]]; then
  # Suppress kernel console noise and clear TTY before showing interactive TUI
  dmesg -n 1 2>/dev/null || true
  export LANG=C.UTF-8
  export LC_ALL=C.UTF-8
  clear 2>/dev/null || true

  MENU_ITEMS=()
  while read -r name size tran model; do
    # Exclude virtual/ram/optical/zram devices from installation targets
    if [[ "$name" =~ ^(zram|ram|loop|sr|fd|dm-) ]]; then
      continue
    fi
    dev="/dev/$name"
    if is_boot_disk "$dev"; then
      continue
    fi
    MENU_ITEMS+=("$dev" "${size}  [${tran:-disk}]  ${model:-Unknown}")
  done < <(lsblk -d -n -o NAME,SIZE,TRAN,MODEL -e 7,11 2>/dev/null | awk '$1 != ""')

  if [[ "${#MENU_ITEMS[@]}" -eq 0 ]]; then
    echo "No installable internal disk detected (boot USB and zram are excluded)." >&2
    exit 1
  fi

  if command -v whiptail >/dev/null 2>&1; then
    TARGET_DISK="$(whiptail --title "CoraOS TVOS Disk Installer" \
      --ok-button "Install" --cancel-button "Cancel" \
      --menu "Select the target disk to install CoraOS TVOS (ALL DATA ON TARGET DISK WILL BE ERASED):" \
      18 78 8 \
      "${MENU_ITEMS[@]}" \
      3>&1 1>&2 2>&3)" || exit 1
  else
    echo "Available target disks:"
    for ((i = 0; i < ${#MENU_ITEMS[@]}; i += 2)); do
      echo "  ${MENU_ITEMS[$i]}  --  ${MENU_ITEMS[$((i + 1))]}"
    done
    read -r -p "Enter target disk path (e.g. /dev/nvme0n1): " TARGET_DISK
  fi
fi

if [[ -z "$TARGET_DISK" || ! -b "$TARGET_DISK" ]]; then
  echo "Invalid target block device: $TARGET_DISK" >&2
  exit 1
fi

if is_boot_disk "$TARGET_DISK"; then
  echo "Safety abort: refusing to overwrite the running boot disk ($TARGET_DISK)." >&2
  exit 1
fi

if [[ "$AUTO_YES" -ne 1 ]]; then
  if command -v whiptail >/dev/null 2>&1; then
    whiptail --title "Confirm Disk Erase" \
      --yes-button "Erase & Install" --no-button "Cancel" \
      --yesno "All partitions and data on $TARGET_DISK will be permanently erased and replaced with CoraOS TVOS.\n\nProceed with installation?" \
      12 72 || exit 1
  else
    read -r -p "Erase $TARGET_DISK and install CoraOS TVOS? Type YES to continue: " ans
    [[ "$ans" == "YES" ]] || exit 1
  fi
fi

echo "==> [1/5] 正在分区并格式化 $TARGET_DISK (GPT 4分区: EFI + SYSTEM_A 4G + SYSTEM_B 4G + CORAOS_DATA)..."
umount "${TARGET_DISK}"* 2>/dev/null || true
wipefs -a "$TARGET_DISK"
parted -s "$TARGET_DISK" \
  mklabel gpt \
  mkpart CORAOS_EFI fat32 1MiB 257MiB \
  set 1 esp on \
  mkpart CORAOS_SYS_A ext4 257MiB 4353MiB \
  mkpart CORAOS_SYS_B ext4 4353MiB 8449MiB \
  mkpart CORAOS_DATA ext4 8449MiB 100%

partprobe "$TARGET_DISK" || true
sleep 1

if [[ "$TARGET_DISK" =~ (nvme|mmcblk|loop) ]]; then
  P1="${TARGET_DISK}p1"
  P2="${TARGET_DISK}p2"
  P3="${TARGET_DISK}p3"
  P4="${TARGET_DISK}p4"
else
  P1="${TARGET_DISK}1"
  P2="${TARGET_DISK}2"
  P3="${TARGET_DISK}3"
  P4="${TARGET_DISK}4"
fi

ESP_SERIAL="$(openssl rand -hex 4 2>/dev/null || printf '%08X' "$((RANDOM * 65536 + RANDOM))")"
ESP_SERIAL="${ESP_SERIAL^^}"

mkfs.vfat -F 32 -i "$ESP_SERIAL" -n CORAOS_EFI "$P1"
mkfs.ext4 -F -L CORAOS_SYS_A "$P2"
mkfs.ext4 -F -L CORAOS_SYS_B "$P3"
mkfs.ext4 -F -L CORAOS_DATA "$P4"

MNT_ROOT="/mnt/coraos-install-root"
mkdir -p "$MNT_ROOT"
mount "$P2" "$MNT_ROOT"
mkdir -p "$MNT_ROOT/boot/efi" "$MNT_ROOT/data"
mount "$P1" "$MNT_ROOT/boot/efi"

cleanup() {
  umount "$MNT_ROOT/boot/efi" 2>/dev/null || true
  umount "$MNT_ROOT" 2>/dev/null || true
}
trap cleanup EXIT

echo "==> [2/5] 正在复制 CoraOS TVOS 系统镜像至 SYSTEM_A ($P2) ..."
rsync -aAXx --info=progress2 \
  --exclude='/dev/*' \
  --exclude='/proc/*' \
  --exclude='/sys/*' \
  --exclude='/tmp/*' \
  --exclude='/run/*' \
  --exclude='/mnt/*' \
  --exclude='/media/*' \
  --exclude='/data/*' \
  --exclude='/lib/live/*' \
  --exclude='/lost+found' \
  --exclude='/var/lib/coraos/firstboot.done' \
  / "$MNT_ROOT/"

mkdir -p "$MNT_ROOT"/{dev,proc,sys,tmp,run,mnt,media,data}
: > "$MNT_ROOT/etc/machine-id"

echo "==> [3/5] 正在写入 A/B 双槽位 fstab 与 GRUB UEFI 引导配置..."
cat > "$MNT_ROOT/etc/fstab" <<'EOF'
LABEL=CORAOS_DATA  /data      ext4  defaults,noatime,nofail,x-systemd.device-timeout=10s  0 2
LABEL=CORAOS_EFI   /boot/efi  vfat  umask=0077,shortname=winnt,nofail,x-systemd.device-timeout=10s  0 2
EOF

# Remove Live ISO installer unit from the installed target system
rm -f "$MNT_ROOT/etc/systemd/system/cora-iso-installer.service" \
      "$MNT_ROOT/etc/systemd/system/graphical.target.wants/cora-iso-installer.service" \
      "$MNT_ROOT/etc/systemd/system/cora-os.service.d/no-installer.conf"

KVER="$(basename "$(ls "$MNT_ROOT"/boot/vmlinuz-* | sort -V | tail -n 1)" | sed 's/^vmlinuz-//')"
ln -sf "boot/vmlinuz-${KVER}" "$MNT_ROOT/vmlinuz"
ln -sf "boot/initrd.img-${KVER}" "$MNT_ROOT/initrd.img"

mkdir -p "$MNT_ROOT/boot/grub" "$MNT_ROOT/boot/efi/EFI/BOOT" "$MNT_ROOT/boot/efi/EFI/debian" "$MNT_ROOT/boot/efi/EFI/coraos"
cat > "$MNT_ROOT/boot/grub/grub.cfg" <<'EOF'
set default="0"
set timeout=2
set timeout_style=hidden

search --no-floppy --label --set=esp CORAOS_EFI
set envfile=($esp)/EFI/coraos/grubenv
if [ -s $envfile ]; then
  load_env -f $envfile active_slot try_slot
fi
if [ -z "$active_slot" ]; then
  set active_slot="a"
fi

set boot_slot="$active_slot"
if [ -n "$try_slot" ]; then
  set boot_slot="$try_slot"
  set try_slot=""
  save_env -f $envfile active_slot try_slot
fi

menuentry "CoraOS TVOS (Auto A/B Slot)" {
  if [ "$boot_slot" = "b" ]; then
    search --no-floppy --label --set=root CORAOS_SYS_B
    set root_label="CORAOS_SYS_B"
  else
    search --no-floppy --label --set=root CORAOS_SYS_A
    set root_label="CORAOS_SYS_A"
  fi
  linux ($root)/vmlinuz root=LABEL=$root_label coraos.slot=$boot_slot rw rootwait fsck.mode=auto fsck.repair=yes panic=10 quiet splash loglevel=3 systemd.show_status=false rd.udev.log_level=3 vt.global_cursor_default=0 plymouth.ignore-serial-consoles
  initrd ($root)/initrd.img
}

menuentry "CoraOS TVOS (Force Slot A)" {
  search --no-floppy --label --set=root CORAOS_SYS_A
  linux ($root)/vmlinuz root=LABEL=CORAOS_SYS_A coraos.slot=a rw rootwait fsck.mode=auto fsck.repair=yes panic=10 quiet splash loglevel=3
  initrd ($root)/initrd.img
}

menuentry "CoraOS TVOS (Force Slot B)" {
  search --no-floppy --label --set=root CORAOS_SYS_B
  linux ($root)/vmlinuz root=LABEL=CORAOS_SYS_B coraos.slot=b rw rootwait fsck.mode=auto fsck.repair=yes panic=10 quiet splash loglevel=3
  initrd ($root)/initrd.img
}

menuentry "CoraOS TVOS (Safe Mode / labwc)" {
  search --no-floppy --label --set=root CORAOS_SYS_A
  linux ($root)/vmlinuz root=LABEL=CORAOS_SYS_A coraos.slot=a rw rootwait fsck.mode=auto fsck.repair=yes panic=10 nomodeset loglevel=4 systemd.setenv=CORA_FORCE_LABWC=1
  initrd ($root)/initrd.img
}
EOF

echo "==> [4/5] 正在安装签名 UEFI Shim、GRUB 与 A/B grubenv..."
if [[ -f "$MNT_ROOT/usr/lib/shim/shimx64.efi.signed" ]]; then
  cp "$MNT_ROOT/usr/lib/shim/shimx64.efi.signed" "$MNT_ROOT/boot/efi/EFI/BOOT/BOOTX64.EFI"
  cp "$MNT_ROOT/usr/lib/shim/shimx64.efi.signed" "$MNT_ROOT/boot/efi/EFI/debian/shimx64.efi"
fi
if [[ -f "$MNT_ROOT/usr/lib/shim/mmx64.efi" ]]; then
  cp "$MNT_ROOT/usr/lib/shim/mmx64.efi" "$MNT_ROOT/boot/efi/EFI/BOOT/mmx64.efi"
  cp "$MNT_ROOT/usr/lib/shim/mmx64.efi" "$MNT_ROOT/boot/efi/EFI/debian/mmx64.efi"
fi
if [[ -f "$MNT_ROOT/usr/lib/grub/x86_64-efi-signed/grubx64.efi.signed" ]]; then
  cp "$MNT_ROOT/usr/lib/grub/x86_64-efi-signed/grubx64.efi.signed" "$MNT_ROOT/boot/efi/EFI/BOOT/grubx64.efi"
  cp "$MNT_ROOT/usr/lib/grub/x86_64-efi-signed/grubx64.efi.signed" "$MNT_ROOT/boot/efi/EFI/debian/grubx64.efi"
fi

grub-editenv "$MNT_ROOT/boot/efi/EFI/coraos/grubenv" create
grub-editenv "$MNT_ROOT/boot/efi/EFI/coraos/grubenv" set active_slot=a
cp "$MNT_ROOT/boot/grub/grub.cfg" "$MNT_ROOT/boot/efi/EFI/BOOT/grub.cfg"
cp "$MNT_ROOT/boot/grub/grub.cfg" "$MNT_ROOT/boot/efi/EFI/debian/grub.cfg"

if [[ -d /sys/firmware/efi/efivars ]] && command -v efibootmgr >/dev/null 2>&1; then
  efibootmgr --create --disk "$TARGET_DISK" --part 1 --label "CoraOS TVOS" --loader '\EFI\BOOT\BOOTX64.EFI' >/dev/null 2>&1 || true
fi

sync
echo "==> [5/5] CoraOS TVOS 已成功刷入 $TARGET_DISK！请拔掉安装 U 盘并重启主机。"
if [[ "$AUTO_YES" -ne 1 ]] && command -v whiptail >/dev/null 2>&1; then
  if whiptail --title "Installation Complete" --yes-button "Reboot Now" --no-button "Exit" \
    --yesno "CoraOS TVOS has been installed to $TARGET_DISK.\n\nPlease remove the USB drive and reboot into CoraOS." 11 68; then
    reboot
  fi
fi
