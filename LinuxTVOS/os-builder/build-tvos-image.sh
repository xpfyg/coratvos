#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# CoraOS Standalone Linux TVOS OS Image Builder (x86_64 UEFI / Secure Boot)
#
# Base: Debian 12 Bookworm + bookworm-backports (Linux 6.12 LTS + non-free-firmware)
# Outputs:
#   1. CoraOS-<tag>-tvos-x86_64.img.xz          (Direct-flash GPT UEFI disk image)
#   2. CoraOS-<tag>-tvos-installer-x86_64.iso   (Optional hybrid UEFI/BIOS Live & Installer ISO)
# ==============================================================================

if [[ "${EUID:-$(id -u)}" -ne 0 ]]; then
  echo "请使用 root 权限运行本脚本：sudo bash LinuxTVOS/os-builder/build-tvos-image.sh ..." >&2
  exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
LINUX_TVOS_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
REPO_ROOT="$(cd "$LINUX_TVOS_DIR/.." && pwd)"

DEB_PATH=""
VERSION_TAG="v3.0.0"
OUT_DIR="$REPO_ROOT/dist-os"
APT_MIRROR="${CORA_APT_MIRROR:-http://deb.debian.org/debian}"
SECURITY_MIRROR="${CORA_SECURITY_MIRROR:-http://security.debian.org/debian-security}"
WITH_ISO=0
WORK_DIR=""

usage() {
  cat <<EOF
用法: sudo bash $0 --deb <CoraOS-linux-amd64.deb> [选项]

选项:
  --deb <path>          已打包的 CoraOS Linux amd64 .deb 安装包路径（必填）
  --version <tag>       发行版本标签（默认: v3.0.0）
  --out-dir <dir>       输出目录（默认: ./dist-os）
  --apt-mirror <url>    Debian APT 镜像源（默认: http://deb.debian.org/debian）
  --with-iso            额外构建 U 盘引导与硬盘安装器镜像 (.iso)
  --work-dir <dir>      自定义临时工作目录
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --deb)
      DEB_PATH="${2:-}"
      shift 2
      ;;
    --version)
      VERSION_TAG="${2:-v3.0.0}"
      shift 2
      ;;
    --out-dir)
      OUT_DIR="${2:-}"
      shift 2
      ;;
    --apt-mirror)
      APT_MIRROR="${2:-}"
      shift 2
      ;;
    --with-iso)
      WITH_ISO=1
      shift
      ;;
    --work-dir)
      WORK_DIR="${2:-}"
      shift 2
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "未知参数: $1" >&2
      usage
      exit 1
      ;;
  esac
done

if [[ -z "$DEB_PATH" || ! -f "$DEB_PATH" ]]; then
  echo "错误：请通过 --deb 指定有效的 CoraOS-linux-amd64.deb 文件路径。" >&2
  exit 1
fi

DEB_PATH="$(readlink -f "$DEB_PATH")"
mkdir -p "$OUT_DIR"
OUT_DIR="$(readlink -f "$OUT_DIR")"

if [[ -z "$WORK_DIR" ]]; then
  WORK_DIR="$(mktemp -d /tmp/coraos-os-build.XXXXXX)"
else
  mkdir -p "$WORK_DIR"
fi

ROOTFS_DIR="$WORK_DIR/rootfs"
mkdir -p "$ROOTFS_DIR"

unmount_chroot() {
  for mp in dev/pts dev proc sys run; do
    if mountpoint -q "$ROOTFS_DIR/$mp" 2>/dev/null; then
      umount -lf "$ROOTFS_DIR/$mp" 2>/dev/null || true
    fi
  done
}

cleanup() {
  unmount_chroot
  if [[ -n "${WORK_DIR:-}" && "$WORK_DIR" == /tmp/coraos-os-build.* ]]; then
    rm -rf "$WORK_DIR" || true
  fi
}
trap cleanup EXIT

require_cmd() {
  if ! command -v "$1" >/dev/null 2>&1; then
    echo "缺少宿主机依赖命令：$1" >&2
    exit 1
  fi
}

for cmd in mformat mmd mcopy mke2fs sfdisk xz uuidgen sha256sum; do
  require_cmd "$cmd"
done

echo "============================================================"
echo "  CoraOS Standalone TVOS OS Builder"
echo "  Version   : $VERSION_TAG"
echo "  DEB Input : $DEB_PATH"
echo "  APT Mirror: $APT_MIRROR"
echo "  Build ISO : $WITH_ISO"
echo "  Output Dir: $OUT_DIR"
echo "============================================================"

echo "==> [1/7] 引导构建 Debian 12 Bookworm (amd64) 精简底座..."
if command -v mmdebstrap >/dev/null 2>&1; then
  mmdebstrap \
    --arch=amd64 \
    --variant=minbase \
    --components="main,contrib,non-free,non-free-firmware" \
    --include="apt,ca-certificates,gnupg,systemd-sysv,dbus,udev,locales" \
    bookworm \
    "$ROOTFS_DIR" \
    "$APT_MIRROR"
elif command -v debootstrap >/dev/null 2>&1; then
  debootstrap \
    --arch=amd64 \
    --variant=minbase \
    --components="main,contrib,non-free,non-free-firmware" \
    --include="apt,ca-certificates,gnupg,systemd-sysv,dbus,udev,locales" \
    bookworm \
    "$ROOTFS_DIR" \
    "$APT_MIRROR"
else
  echo "缺少 mmdebstrap 或 debootstrap，请先安装。" >&2
  exit 1
fi

cat > "$ROOTFS_DIR/etc/apt/sources.list" <<EOF
deb ${APT_MIRROR} bookworm main contrib non-free non-free-firmware
deb ${SECURITY_MIRROR} bookworm-security main contrib non-free non-free-firmware
deb ${APT_MIRROR} bookworm-backports main contrib non-free non-free-firmware
EOF

# Prevent daemons from starting inside chroot during package installation
cat > "$ROOTFS_DIR/usr/sbin/policy-rc.d" <<'EOF'
#!/bin/sh
exit 101
EOF
chmod +x "$ROOTFS_DIR/usr/sbin/policy-rc.d"

# Mount virtual filesystems for chroot package configuration
mount --bind /dev "$ROOTFS_DIR/dev"
mount --bind /dev/pts "$ROOTFS_DIR/dev/pts"
mount -t proc proc "$ROOTFS_DIR/proc"
mount -t sysfs sysfs "$ROOTFS_DIR/sys"
mount -t tmpfs tmpfs "$ROOTFS_DIR/run"

cp "$DEB_PATH" "$ROOTFS_DIR/tmp/coraos.deb"

echo "==> [2/7] 安装 Linux 6.12 LTS (Backports) 内核、全套小主机硬件固件与 TVOS 运行栈..."
chroot "$ROOTFS_DIR" /usr/bin/env DEBIAN_FRONTEND=noninteractive bash -euo pipefail <<'CHROOT_EOF'
apt-get update

# 1. Backports Linux 6.12 LTS kernel + latest mini-PC Wi-Fi/BT/GPU/SOF audio firmware
apt-get install -y --no-install-recommends -t bookworm-backports \
  linux-image-amd64 \
  firmware-linux \
  firmware-linux-nonfree \
  firmware-misc-nonfree \
  firmware-iwlwifi \
  firmware-realtek \
  firmware-atheros \
  firmware-amd-graphics \
  firmware-sof-signed \
  intel-microcode \
  amd64-microcode

# Newer Debian releases split MediaTek firmware; install best-effort alongside firmware-misc-nonfree
apt-get install -y --no-install-recommends -t bookworm-backports firmware-mediatek || true

# Newer Mesa Vulkan/VA-API from backports for Intel N100/N150 ANV & AMD RADV 780M/890M
apt-get install -y --no-install-recommends -t bookworm-backports \
  mesa-vulkan-drivers \
  mesa-va-drivers \
  libva-drm2 || \
apt-get install -y --no-install-recommends \
  mesa-vulkan-drivers \
  mesa-va-drivers \
  libva-drm2

# 2. UEFI Secure Boot, storage, firstboot growfs, Plymouth splash, TVOS media & connectivity
apt-get install -y --no-install-recommends \
  systemd-sysv udev dbus polkitd pkexec sudo \
  shim-signed grub-efi-amd64-signed grub-efi-amd64-bin efibootmgr \
  initramfs-tools cloud-guest-utils parted gdisk e2fsprogs dosfstools mtools \
  exfatprogs ntfs-3g cifs-utils udisks2 \
  plymouth plymouth-themes kbd locales tzdata ca-certificates curl jq whiptail rsync openssl uuid-runtime \
  gamescope labwc seatd libseat1 xwayland \
  intel-media-driver-non-free i965-va-driver vainfo vulkan-tools \
  mpv ffmpeg fonts-noto-cjk fonts-noto-color-emoji \
  pipewire pipewire-audio wireplumber pipewire-pulse pipewire-alsa libspa-0.2-bluetooth \
  alsa-utils alsa-ucm-conf \
  network-manager wpasupplicant iw rfkill bluez cec-utils avahi-daemon libnss-mdns \
  systemd-zram-generator earlyoom

# 3. Install closed-source CoraOS .deb package and auto-resolve Electron runtime libraries
apt-get install -y /tmp/coraos.deb
rm -f /tmp/coraos.deb
if [[ -f /opt/CoraOS/chrome-sandbox ]]; then
  chmod 4755 /opt/CoraOS/chrome-sandbox
fi
CHROOT_EOF

echo "==> [3/7] 注入 CoraOS 家电化系统配置（用户、声画、权限、zram、Plymouth、首次扩容）..."

# Hostname & hosts
echo "coraos" > "$ROOTFS_DIR/etc/hostname"
cat > "$ROOTFS_DIR/etc/hosts" <<'EOF'
127.0.0.1   localhost
127.0.1.1   coraos
::1         localhost ip6-localhost ip6-loopback
EOF

# OS release branding
cat > "$ROOTFS_DIR/etc/coraos-release" <<EOF
CORAOS_VERSION="${VERSION_TAG#v}"
CORAOS_TAG="${VERSION_TAG}"
CORAOS_EDITION="TVOS-Standalone"
CORAOS_ARCH="x86_64"
EOF

# Global cora CLI wrapper powered by Electron's embedded Node runtime (zero external nodejs needed)
cat > "$ROOTFS_DIR/usr/local/bin/cora" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
ELECTRON_RUN_AS_NODE=1 exec /opt/CoraOS/coraos /opt/CoraOS/resources/app.asar/dist/cli/cora.js "$@"
EOF
chmod +x "$ROOTFS_DIR/usr/local/bin/cora"

# Install session launcher, firstboot & disk installer
mkdir -p "$ROOTFS_DIR/opt/coraos/LinuxTVOS/session" "$ROOTFS_DIR/usr/local/libexec"
cp "$LINUX_TVOS_DIR/session/cora-session.sh" "$ROOTFS_DIR/opt/coraos/LinuxTVOS/session/cora-session.sh"
chmod +x "$ROOTFS_DIR/opt/coraos/LinuxTVOS/session/cora-session.sh"

cp "$SCRIPT_DIR/cora-firstboot.sh" "$ROOTFS_DIR/usr/local/libexec/cora-firstboot.sh"
chmod +x "$ROOTFS_DIR/usr/local/libexec/cora-firstboot.sh"
cp "$SCRIPT_DIR/cora-firstboot.service" "$ROOTFS_DIR/etc/systemd/system/cora-firstboot.service"

cp "$SCRIPT_DIR/cora-disk-installer.sh" "$ROOTFS_DIR/usr/local/bin/cora-install-to-disk"
chmod +x "$ROOTFS_DIR/usr/local/bin/cora-install-to-disk"

cp "$LINUX_TVOS_DIR/systemd/cora-os.service" "$ROOTFS_DIR/etc/systemd/system/cora-os.service"

# Polkit & udev rules
mkdir -p "$ROOTFS_DIR/etc/polkit-1/rules.d" "$ROOTFS_DIR/etc/udev/rules.d"
cp "$LINUX_TVOS_DIR/config/50-cora-tvos.rules" "$ROOTFS_DIR/etc/polkit-1/rules.d/50-cora-tvos.rules"
cp "$LINUX_TVOS_DIR/config/99-cora-input.rules" "$ROOTFS_DIR/etc/udev/rules.d/99-cora-input.rules"

# zram zstd swap + low-RAM sysctl tuning
mkdir -p "$ROOTFS_DIR/etc/systemd" "$ROOTFS_DIR/etc/sysctl.d"
cat > "$ROOTFS_DIR/etc/systemd/zram-generator.conf" <<'EOF'
[zram0]
zram-size = min(ram, 8192)
compression-algorithm = zstd
swap-priority = 100
EOF

cat > "$ROOTFS_DIR/etc/sysctl.d/99-coraos-memory.conf" <<'EOF'
vm.swappiness = 100
vm.page-cluster = 0
vm.vfs_cache_pressure = 75
vm.watermark_boost_factor = 0
vm.watermark_scale_factor = 125
EOF

# Plymouth silent OLED dark splash theme
mkdir -p "$ROOTFS_DIR/usr/share/plymouth/themes/coraos"
cp "$SCRIPT_DIR/plymouth/coraos.plymouth" "$ROOTFS_DIR/usr/share/plymouth/themes/coraos/coraos.plymouth"
cp "$SCRIPT_DIR/plymouth/coraos.script" "$ROOTFS_DIR/usr/share/plymouth/themes/coraos/coraos.script"
if [[ -f "$REPO_ROOT/CrossHost/resources/icon.png" ]]; then
  cp "$REPO_ROOT/CrossHost/resources/icon.png" "$ROOTFS_DIR/usr/share/plymouth/themes/coraos/logo.png"
fi

# Ensure initramfs includes NVMe / SATA / USB / eMMC / VM storage drivers
if [[ -f "$ROOTFS_DIR/etc/initramfs-tools/initramfs.conf" ]]; then
  sed -i 's/^MODULES=.*/MODULES=most/' "$ROOTFS_DIR/etc/initramfs-tools/initramfs.conf"
fi

# Configure locales, tvos user, mpv/labwc defaults, systemd units & regenerate initramfs
chroot "$ROOTFS_DIR" /usr/bin/env DEBIAN_FRONTEND=noninteractive bash -euo pipefail <<'CHROOT_CFG_EOF'
sed -i 's/^# *zh_CN.UTF-8 UTF-8/zh_CN.UTF-8 UTF-8/' /etc/locale.gen
sed -i 's/^# *en_US.UTF-8 UTF-8/en_US.UTF-8 UTF-8/' /etc/locale.gen
locale-gen
update-locale LANG=zh_CN.UTF-8

if ! id -u tvos >/dev/null 2>&1; then
  useradd -m -s /bin/bash -G video,render,audio,input,plugdev,netdev tvos
fi
if getent group seat >/dev/null 2>&1; then
  usermod -aG seat tvos
fi

# Lock root password by default for appliance security; tvos password set to coraos for local recovery TTY2
echo "tvos:coraos" | chpasswd
usermod -aG sudo tvos

mkdir -p /home/tvos/.config/mpv /home/tvos/.config/labwc
CHROOT_CFG_EOF

cp "$LINUX_TVOS_DIR/config/mpv.conf" "$ROOTFS_DIR/home/tvos/.config/mpv/mpv.conf"
cp "$LINUX_TVOS_DIR/config/labwc-rc.xml" "$ROOTFS_DIR/home/tvos/.config/labwc/rc.xml"

chroot "$ROOTFS_DIR" /usr/bin/env DEBIAN_FRONTEND=noninteractive bash -euo pipefail <<'CHROOT_SVC_EOF'
chown -R tvos:tvos /home/tvos/.config

plymouth-set-default-theme coraos || true
update-initramfs -u -k all

systemctl set-default graphical.target
systemctl disable getty@tty1.service || true
systemctl enable cora-firstboot.service
systemctl enable cora-os.service
systemctl enable NetworkManager.service
systemctl enable bluetooth.service
systemctl enable avahi-daemon.service
systemctl enable seatd.service || true
systemctl enable earlyoom.service || true

# Clean caches & temporary docs to keep compressed OS image well below 2 GiB
apt-get autoremove -y
apt-get clean
rm -rf /var/lib/apt/lists/* /var/cache/apt/archives/*.deb /usr/share/doc/* /usr/share/man/* /tmp/* /var/tmp/*
: > /etc/machine-id
rm -f /usr/sbin/policy-rc.d
CHROOT_SVC_EOF

unmount_chroot

KVER="$(basename "$(ls "$ROOTFS_DIR"/boot/vmlinuz-* | sort -V | tail -n 1)" | sed 's/^vmlinuz-//')"
if [[ -z "$KVER" ]]; then
  echo "错误：未在 rootfs/boot/ 中找到已安装的 Linux 内核。" >&2
  exit 1
fi
echo "==> 已安装内核版本：Linux ${KVER}"

echo "==> [4/7] 生成 UUID、fstab 与静默 GRUB 配置..."
ROOT_UUID="$(uuidgen)"
ESP_SERIAL="$(openssl rand -hex 4 | tr '[:lower:]' '[:upper:]')"
ESP_UUID="${ESP_SERIAL:0:4}-${ESP_SERIAL:4:4}"

cat > "$ROOTFS_DIR/etc/fstab" <<EOF
UUID=${ROOT_UUID}  /          ext4  defaults,noatime,errors=remount-ro  0 1
UUID=${ESP_UUID}   /boot/efi  vfat  umask=0077,shortname=winnt          0 2
EOF

mkdir -p "$ROOTFS_DIR/boot/grub" "$ROOTFS_DIR/boot/efi"
cat > "$ROOTFS_DIR/boot/grub/grub.cfg" <<EOF
set default="0"
set timeout=0
set timeout_style=hidden

menuentry "CoraOS TVOS ${VERSION_TAG}" {
  search --no-floppy --fs-uuid --set=root ${ROOT_UUID}
  linux /boot/vmlinuz-${KVER} root=UUID=${ROOT_UUID} rw rootwait quiet splash loglevel=3 systemd.show_status=false rd.udev.log_level=3 vt.global_cursor_default=0 plymouth.ignore-serial-consoles
  initrd /boot/initrd.img-${KVER}
}

menuentry "CoraOS TVOS (Safe Mode / labwc)" {
  search --no-floppy --fs-uuid --set=root ${ROOT_UUID}
  linux /boot/vmlinuz-${KVER} root=UUID=${ROOT_UUID} rw rootwait nomodeset loglevel=4 systemd.setenv=CORA_FORCE_LABWC=1
  initrd /boot/initrd.img-${KVER}
}
EOF

echo "==> [5/7] 组装 256 MiB UEFI Secure Boot ESP 分区与 ext4 根分区（免 losetup/mount）..."
ESP_IMG="$WORK_DIR/esp.img"
ESP_MB=256
truncate -s "${ESP_MB}M" "$ESP_IMG"
mkfs.vfat -F 32 -i "$ESP_SERIAL" -n CORAOS_EFI "$ESP_IMG" >/dev/null

mmd -i "$ESP_IMG" ::/EFI ::/EFI/BOOT ::/EFI/debian
if [[ -f "$ROOTFS_DIR/usr/lib/shim/shimx64.efi.signed" ]]; then
  mcopy -i "$ESP_IMG" "$ROOTFS_DIR/usr/lib/shim/shimx64.efi.signed" ::/EFI/BOOT/BOOTX64.EFI
  mcopy -i "$ESP_IMG" "$ROOTFS_DIR/usr/lib/shim/shimx64.efi.signed" ::/EFI/debian/shimx64.efi
fi
if [[ -f "$ROOTFS_DIR/usr/lib/shim/mmx64.efi" ]]; then
  mcopy -i "$ESP_IMG" "$ROOTFS_DIR/usr/lib/shim/mmx64.efi" ::/EFI/BOOT/mmx64.efi
  mcopy -i "$ESP_IMG" "$ROOTFS_DIR/usr/lib/shim/mmx64.efi" ::/EFI/debian/mmx64.efi
fi
if [[ -f "$ROOTFS_DIR/usr/lib/grub/x86_64-efi-signed/grubx64.efi.signed" ]]; then
  mcopy -i "$ESP_IMG" "$ROOTFS_DIR/usr/lib/grub/x86_64-efi-signed/grubx64.efi.signed" ::/EFI/BOOT/grubx64.efi
  mcopy -i "$ESP_IMG" "$ROOTFS_DIR/usr/lib/grub/x86_64-efi-signed/grubx64.efi.signed" ::/EFI/debian/grubx64.efi
fi

STUB_GRUB="$WORK_DIR/stub-grub.cfg"
cat > "$STUB_GRUB" <<EOF
search --no-floppy --fs-uuid --set=root ${ROOT_UUID}
set prefix=(\$root)/boot/grub
configfile \$prefix/grub.cfg
EOF
mcopy -i "$ESP_IMG" "$STUB_GRUB" ::/EFI/BOOT/grub.cfg
mcopy -i "$ESP_IMG" "$STUB_GRUB" ::/EFI/debian/grub.cfg

ROOT_USED_MB="$(du -sm "$ROOTFS_DIR" | awk '{print $1}')"
ROOT_MB="$(( ROOT_USED_MB + (ROOT_USED_MB / 4) + 384 ))"
ROOT_IMG="$WORK_DIR/root.img"
echo "    RootFS 占用 ${ROOT_USED_MB} MiB -> 分配 ext4 分区 ${ROOT_MB} MiB"
mke2fs -q -t ext4 -F -U "$ROOT_UUID" -L CORAOS_ROOT -d "$ROOTFS_DIR" "$ROOT_IMG" "${ROOT_MB}M"

echo "==> [6/7] 拼装 GPT 整盘镜像并执行 xz 多核高压缩..."
RAW_IMG="$WORK_DIR/CoraOS-${VERSION_TAG}-tvos-x86_64.img"
TOTAL_MB="$(( 1 + ESP_MB + ROOT_MB + 2 ))"
truncate -s "${TOTAL_MB}M" "$RAW_IMG"

sfdisk --quiet "$RAW_IMG" <<EOF
label: gpt
unit: sectors
first-lba: 2048

1 : start=2048, size=$((ESP_MB * 2048)), type=C12A7328-F81F-11D2-BA4B-00A0C93EC93B, name="CORAOS_EFI"
2 : start=$((2048 + ESP_MB * 2048)), size=$((ROOT_MB * 2048)), type=0FC63DAF-8483-4772-8E79-3D69D8477DE4, name="CORAOS_ROOT"
EOF

dd if="$ESP_IMG" of="$RAW_IMG" bs=1M seek=1 conv=notrunc status=none
dd if="$ROOT_IMG" of="$RAW_IMG" bs=1M seek="$((1 + ESP_MB))" conv=notrunc status=none
rm -f "$ESP_IMG" "$ROOT_IMG"

sfdisk -l "$RAW_IMG"

OUT_IMG_XZ="$OUT_DIR/CoraOS-${VERSION_TAG}-tvos-x86_64.img.xz"
xz -T0 -6 -c "$RAW_IMG" > "$OUT_IMG_XZ"
rm -f "$RAW_IMG"
(cd "$OUT_DIR" && sha256sum "$(basename "$OUT_IMG_XZ")" > "$(basename "$OUT_IMG_XZ").sha256")
ls -lh "$OUT_IMG_XZ"

if [[ "$WITH_ISO" -eq 1 ]]; then
  echo "==> [7/7] 构建混合 UEFI/BIOS U盘引导安装盘 (.iso)..."
  require_cmd mksquashfs
  require_cmd grub-mkrescue
  require_cmd xorriso

  # Install live-boot inside rootfs so the ISO can boot live into RAM & launch cora-install-to-disk
  mount --bind /dev "$ROOTFS_DIR/dev"
  mount --bind /dev/pts "$ROOTFS_DIR/dev/pts"
  mount -t proc proc "$ROOTFS_DIR/proc"
  mount -t sysfs sysfs "$ROOTFS_DIR/sys"
  mount -t tmpfs tmpfs "$ROOTFS_DIR/run"

  chroot "$ROOTFS_DIR" /usr/bin/env DEBIAN_FRONTEND=noninteractive bash -euo pipefail <<'CHROOT_ISO_EOF'
apt-get update
apt-get install -y --no-install-recommends live-boot
update-initramfs -u -k all
apt-get clean
rm -rf /var/lib/apt/lists/*
CHROOT_ISO_EOF

  # Add installer systemd service triggered when kernel cmdline contains coraos.installer=1
  cat > "$ROOTFS_DIR/etc/systemd/system/cora-iso-installer.service" <<'EOF'
[Unit]
Description=CoraOS TVOS Interactive Disk Installer
After=local-fs.target
Conflicts=cora-os.service getty@tty1.service
ConditionKernelCommandLine=coraos.installer=1

[Service]
Type=oneshot
StandardInput=tty
StandardOutput=tty
StandardError=tty
TTYPath=/dev/tty1
TTYReset=yes
TTYVHangup=yes
ExecStart=/usr/local/bin/cora-install-to-disk

[Install]
WantedBy=graphical.target
EOF

  mkdir -p "$ROOTFS_DIR/etc/systemd/system/cora-os.service.d"
  cat > "$ROOTFS_DIR/etc/systemd/system/cora-os.service.d/no-installer.conf" <<'EOF'
[Unit]
ConditionKernelCommandLine=!coraos.installer=1
EOF

  chroot "$ROOTFS_DIR" systemctl enable cora-iso-installer.service
  unmount_chroot

  ISO_STAGE="$WORK_DIR/iso-stage"
  mkdir -p "$ISO_STAGE/live" "$ISO_STAGE/boot/grub"
  cp "$ROOTFS_DIR/boot/vmlinuz-${KVER}" "$ISO_STAGE/live/vmlinuz"
  cp "$ROOTFS_DIR/boot/initrd.img-${KVER}" "$ISO_STAGE/live/initrd.img"

  mksquashfs "$ROOTFS_DIR" "$ISO_STAGE/live/filesystem.squashfs" \
    -comp xz -b 1M -Xdict-size 100% -noappend -e boot/vmlinuz-* boot/initrd.img-*

  cat > "$ISO_STAGE/boot/grub/grub.cfg" <<EOF
set default="0"
set timeout=8

menuentry "1. Install CoraOS TVOS ${VERSION_TAG} to Internal Disk (一键刷入内置硬盘)" {
  linux /live/vmlinuz boot=live components toram quiet coraos.installer=1
  initrd /live/initrd.img
}

menuentry "2. Try CoraOS TVOS ${VERSION_TAG} Live (免刷盘直接体验)" {
  linux /live/vmlinuz boot=live components quiet splash loglevel=3 vt.global_cursor_default=0
  initrd /live/initrd.img
}

menuentry "3. Try CoraOS TVOS Live (Safe Mode / labwc)" {
  linux /live/vmlinuz boot=live components nomodeset systemd.setenv=CORA_FORCE_LABWC=1
  initrd /live/initrd.img
}
EOF

  OUT_ISO="$OUT_DIR/CoraOS-${VERSION_TAG}-tvos-installer-x86_64.iso"
  grub-mkrescue -o "$OUT_ISO" "$ISO_STAGE" -- -volid "CORAOS_TVOS"
  (cd "$OUT_DIR" && sha256sum "$(basename "$OUT_ISO")" > "$(basename "$OUT_ISO").sha256")
  ls -lh "$OUT_ISO"
else
  echo "==> [7/7] 跳过 ISO 构建（如需同时生成安装引导盘请加 --with-iso）"
fi

echo "✅ CoraOS TVOS 独立系统镜像构建完成！产物位于：$OUT_DIR"
