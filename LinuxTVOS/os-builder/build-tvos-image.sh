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

export PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:$PATH"

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
LINUX_TVOS_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
REPO_ROOT="$(cd "$LINUX_TVOS_DIR/.." && pwd)"

DEB_PATH=""
VERSION_TAG="v3.1.0"
DEBIAN_SUITE="${CORA_DEBIAN_SUITE:-trixie}"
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

sync_chroot_dns() {
  rm -f "$ROOTFS_DIR/etc/resolv.conf"
  if [[ -s /etc/resolv.conf ]] && ! grep -qE '^nameserver[[:space:]]+127\.0\.0\.53' /etc/resolv.conf 2>/dev/null; then
    cp -L /etc/resolv.conf "$ROOTFS_DIR/etc/resolv.conf"
  elif [[ -s /run/systemd/resolve/resolv.conf ]]; then
    cp -L /run/systemd/resolve/resolv.conf "$ROOTFS_DIR/etc/resolv.conf"
  else
    printf 'nameserver 8.8.8.8\nnameserver 1.1.1.1\n' > "$ROOTFS_DIR/etc/resolv.conf"
  fi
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

for cmd in mformat mmd mcopy mke2fs sfdisk xz uuidgen sha256sum grub-editenv; do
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

echo "==> [1/7] 引导构建 Debian (${DEBIAN_SUITE}, amd64) 精简底座..."
KEYRING_OPT=()
if [[ -f /usr/share/keyrings/debian-archive-keyring.gpg ]]; then
  KEYRING_OPT=(--keyring=/usr/share/keyrings/debian-archive-keyring.gpg)
fi

if command -v mmdebstrap >/dev/null 2>&1; then
  mmdebstrap \
    --arch=amd64 \
    --variant=minbase \
    --components="main,contrib,non-free,non-free-firmware" \
    --include="apt,ca-certificates,gnupg,systemd-sysv,dbus,udev,locales" \
    "${KEYRING_OPT[@]}" \
    "$DEBIAN_SUITE" \
    "$ROOTFS_DIR" \
    "$APT_MIRROR"
elif command -v debootstrap >/dev/null 2>&1; then
  debootstrap \
    --arch=amd64 \
    --variant=minbase \
    --components="main,contrib,non-free,non-free-firmware" \
    --include="apt,ca-certificates,gnupg,systemd-sysv,dbus,udev,locales" \
    "${KEYRING_OPT[@]}" \
    "$DEBIAN_SUITE" \
    "$ROOTFS_DIR" \
    "$APT_MIRROR"
else
  echo "缺少 mmdebstrap 或 debootstrap，请先安装。" >&2
  exit 1
fi

cat > "$ROOTFS_DIR/etc/apt/sources.list" <<EOF
deb ${APT_MIRROR} ${DEBIAN_SUITE} main contrib non-free non-free-firmware
deb ${SECURITY_MIRROR} ${DEBIAN_SUITE}-security main contrib non-free non-free-firmware
deb ${APT_MIRROR} ${DEBIAN_SUITE}-backports main contrib non-free non-free-firmware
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
sync_chroot_dns

cp "$DEB_PATH" "$ROOTFS_DIR/tmp/coraos.deb"

echo "==> [2/7] 安装 Linux 6.12 LTS 内核、全套小主机硬件固件与 TVOS 运行栈..."
chroot "$ROOTFS_DIR" /usr/bin/env DEBIAN_FRONTEND=noninteractive DEBIAN_SUITE="$DEBIAN_SUITE" bash -euo pipefail <<'CHROOT_EOF'
apt-get update

# 1. Linux 6.12 LTS kernel + latest mini-PC Wi-Fi/BT/GPU/SOF audio firmware
apt-get install -y --no-install-recommends \
  linux-image-amd64 \
  firmware-linux \
  firmware-linux-nonfree \
  firmware-misc-nonfree \
  firmware-intel-graphics \
  firmware-intel-misc \
  firmware-iwlwifi \
  firmware-realtek \
  firmware-atheros \
  firmware-amd-graphics \
  firmware-sof-signed \
  firmware-mediatek \
  intel-microcode \
  amd64-microcode

# 2. Mesa Vulkan/VA-API + Intel VA-API drivers for N100/N150 ANV & AMD RADV 780M/890M
apt-get install -y --no-install-recommends \
  mesa-vulkan-drivers \
  mesa-va-drivers \
  mesa-libgallium \
  libgl1-mesa-dri \
  libegl-mesa0 \
  libgles2 \
  libva-drm2 \
  libgbm1 libdrm2 libxkbcommon0 \
  intel-media-va-driver-non-free \
  i965-va-driver \
  vainfo vulkan-tools || \
apt-get install -y --no-install-recommends \
  mesa-vulkan-drivers \
  mesa-va-drivers \
  mesa-libgallium \
  libgl1-mesa-dri \
  libegl-mesa0 \
  libgles2 \
  libva-drm2 \
  libgbm1 libdrm2 libxkbcommon0 \
  intel-media-va-driver \
  vainfo vulkan-tools

# 3. UEFI Secure Boot, storage, firstboot growfs, Plymouth splash, TVOS media & connectivity
apt-get install -y --no-install-recommends \
  systemd-sysv systemd-timesyncd udev dbus dbus-user-session polkitd pkexec sudo \
  shim-signed grub-efi-amd64-signed grub-efi-amd64-bin grub-common efibootmgr \
  initramfs-tools cloud-guest-utils parted gdisk e2fsprogs dosfstools mtools \
  exfatprogs ntfs-3g cifs-utils udisks2 udiskie libglib2.0-bin gvfs gvfs-backends \
  plymouth plymouth-themes kbd locales tzdata ca-certificates curl jq whiptail rsync openssl uuid-runtime \
  labwc seatd libseat1 xwayland wlr-randr x11-xserver-utils \
  mpv ffmpeg fonts-noto-cjk fonts-noto-color-emoji \
  pipewire pipewire-audio wireplumber pipewire-pulse pipewire-alsa pulseaudio-utils libspa-0.2-bluetooth \
  alsa-utils alsa-ucm-conf \
  network-manager wpasupplicant dnsmasq-base iproute2 nftables iptables openssh-server iw rfkill bluez cec-utils avahi-daemon libnss-mdns \
  libavahi-compat-libdnssd1 gstreamer1.0-plugins-base gstreamer1.0-plugins-good gstreamer1.0-plugins-bad gstreamer1.0-libav gstreamer1.0-vaapi \
  systemd-zram-generator earlyoom

# AirPlay Receiver (UxPlay + PipeWire GStreamer sink)
apt-get install -y --no-install-recommends uxplay gstreamer1.0-pipewire || true

# Optional Web Terminal (ttyd) for browser-based remote debugging (http://coraos.local:7681)
apt-get install -y --no-install-recommends ttyd || true

# Optional gamescope HDR compositor (lives in trixie-backports/contrib; labwc is the default compositor)
apt-get install -y --no-install-recommends -t "${DEBIAN_SUITE}-backports" gamescope || \
  apt-get install -y --no-install-recommends gamescope || true

# 4. Install CoraOS .deb package and auto-resolve Electron runtime libraries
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
APP_DIR="/opt/CoraOS"
if [[ -x "/data/coraos-app/opt/CoraOS/coraos" ]]; then
  APP_DIR="/data/coraos-app/opt/CoraOS"
fi
ELECTRON_RUN_AS_NODE=1 exec "${APP_DIR}/coraos" "${APP_DIR}/resources/app.asar/dist/cli/cora.js" "$@"
EOF
chmod +x "$ROOTFS_DIR/usr/local/bin/cora"

# Install session launcher, A/B /data mount, boot-commit watchdog, firstboot & disk installer
mkdir -p "$ROOTFS_DIR/opt/coraos/LinuxTVOS/session" "$ROOTFS_DIR/usr/local/libexec" "$ROOTFS_DIR/data"
cp "$LINUX_TVOS_DIR/session/cora-session.sh" "$ROOTFS_DIR/opt/coraos/LinuxTVOS/session/cora-session.sh"
chmod +x "$ROOTFS_DIR/opt/coraos/LinuxTVOS/session/cora-session.sh"

cp "$SCRIPT_DIR/cora-data-mount.sh" "$ROOTFS_DIR/usr/local/libexec/cora-data-mount.sh"
chmod 755 "$ROOTFS_DIR/usr/local/libexec/cora-data-mount.sh"
cp "$SCRIPT_DIR/cora-data-mount.service" "$ROOTFS_DIR/etc/systemd/system/cora-data-mount.service"

cp "$SCRIPT_DIR/cora-boot-commit.sh" "$ROOTFS_DIR/usr/local/libexec/cora-boot-commit.sh"
chmod 755 "$ROOTFS_DIR/usr/local/libexec/cora-boot-commit.sh"
cp "$SCRIPT_DIR/cora-boot-commit.service" "$ROOTFS_DIR/etc/systemd/system/cora-boot-commit.service"

cp "$SCRIPT_DIR/cora-firstboot.sh" "$ROOTFS_DIR/usr/local/libexec/cora-firstboot.sh"
chmod +x "$ROOTFS_DIR/usr/local/libexec/cora-firstboot.sh"
cp "$SCRIPT_DIR/cora-firstboot.service" "$ROOTFS_DIR/etc/systemd/system/cora-firstboot.service"

cp "$SCRIPT_DIR/cora-ota-apply.sh" "$ROOTFS_DIR/usr/local/libexec/cora-ota-apply.sh"
chmod 755 "$ROOTFS_DIR/usr/local/libexec/cora-ota-apply.sh"
cp "$SCRIPT_DIR/cora-mount-smb.sh" "$ROOTFS_DIR/usr/local/libexec/cora-mount-smb.sh"
chmod 755 "$ROOTFS_DIR/usr/local/libexec/cora-mount-smb.sh"
cp "$SCRIPT_DIR/cora-net-onboarding.sh" "$ROOTFS_DIR/usr/local/libexec/cora-net-onboarding.sh"
chmod 755 "$ROOTFS_DIR/usr/local/libexec/cora-net-onboarding.sh"
cp "$SCRIPT_DIR/cora-net-onboarding.service" "$ROOTFS_DIR/etc/systemd/system/cora-net-onboarding.service"
cp "$SCRIPT_DIR/cora-sysadmin.sh" "$ROOTFS_DIR/usr/local/libexec/cora-sysadmin.sh"
chmod 755 "$ROOTFS_DIR/usr/local/libexec/cora-sysadmin.sh"

mkdir -p "$ROOTFS_DIR/etc/sudoers.d"
cat > "$ROOTFS_DIR/etc/sudoers.d/coraos-ota" <<'EOF'
tvos ALL=(root) NOPASSWD: /usr/local/libexec/cora-ota-apply.sh, /usr/local/libexec/cora-mount-smb.sh, /usr/local/libexec/cora-net-onboarding.sh, /usr/local/libexec/cora-sysadmin.sh
EOF
chmod 440 "$ROOTFS_DIR/etc/sudoers.d/coraos-ota"

# Pre-load standard Linux kernel TUN module for third-party mesh/VPN apps & set default Asia/Shanghai timezone
mkdir -p "$ROOTFS_DIR/etc/modules-load.d"
printf 'tun\n' > "$ROOTFS_DIR/etc/modules-load.d/coraos-net.conf"
ln -sf /usr/share/zoneinfo/Asia/Shanghai "$ROOTFS_DIR/etc/localtime"
printf 'Asia/Shanghai\n' > "$ROOTFS_DIR/etc/timezone"

# WirePlumber 1-second ALSA idle suspend so mpv exclusive HDMI passthrough never hits EBUSY
mkdir -p "$ROOTFS_DIR/etc/wireplumber/main.lua.d" "$ROOTFS_DIR/etc/wireplumber/wireplumber.conf.d"
cat > "$ROOTFS_DIR/etc/wireplumber/main.lua.d/51-coraos-alsa-suspend.lua" <<'EOF'
table.insert(alsa_monitor.rules, {
  matches = { { { "node.name", "matches", "alsa_output.*" } } },
  apply_properties = { ["session.suspend-timeout-seconds"] = 1 }
})
EOF
cat > "$ROOTFS_DIR/etc/wireplumber/wireplumber.conf.d/51-coraos-alsa-suspend.conf" <<'EOF'
monitor.alsa.rules = [
  {
    matches = [ { node.name = "~alsa_output.*" } ]
    actions = { update-props = { session.suspend-timeout-seconds = 1 } }
  }
]
EOF

# Enable password-based SSH + root login by default for easy LAN debugging (ssh root@coraos.local / tvos@coraos.local, pass: 123456)
mkdir -p "$ROOTFS_DIR/etc/ssh/sshd_config.d"
cat > "$ROOTFS_DIR/etc/ssh/sshd_config.d/99-coraos.conf" <<'EOF'
PasswordAuthentication yes
PermitRootLogin yes
EOF

# Built-in Web Terminal service (ttyd on port 7681, http://coraos.local:7681, auth: tvos / 123456)
cat > "$ROOTFS_DIR/etc/systemd/system/cora-webterm.service" <<'EOF'
[Unit]
Description=CoraOS Built-in Web Debug Terminal (ttyd)
After=network-online.target NetworkManager.service
Wants=network-online.target
ConditionFileIsExecutable=/usr/bin/ttyd

[Service]
Type=simple
ExecStart=/usr/bin/ttyd -W -p 7681 -c tvos:123456 /bin/bash -l
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
EOF

# Appliance resilience: cap journald disk wear, enable domestic+global NTP sync, short power-key suspends cleanly
mkdir -p "$ROOTFS_DIR/etc/systemd/journald.conf.d" "$ROOTFS_DIR/etc/systemd/timesyncd.conf.d" "$ROOTFS_DIR/etc/systemd/logind.conf.d"
cat > "$ROOTFS_DIR/etc/systemd/journald.conf.d/coraos.conf" <<'EOF'
[Journal]
SystemMaxUse=64M
RuntimeMaxUse=32M
MaxRetentionSec=7day
EOF
cat > "$ROOTFS_DIR/etc/systemd/timesyncd.conf.d/coraos.conf" <<'EOF'
[Time]
NTP=ntp.aliyun.com time.cloudflare.com pool.ntp.org
FallbackNTP=0.debian.pool.ntp.org 1.debian.pool.ntp.org
EOF
cat > "$ROOTFS_DIR/etc/systemd/logind.conf.d/coraos.conf" <<'EOF'
[Login]
HandlePowerKey=suspend
HandleSuspendKey=suspend
EOF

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

# Simple default recovery credentials for local TTY2 debugging (tvos/123456, root/123456)
echo "tvos:123456" | chpasswd
echo "root:123456" | chpasswd
passwd -u tvos >/dev/null 2>&1 || true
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
systemctl enable ssh.service || true
systemctl enable cora-webterm.service || true
systemctl enable cora-data-mount.service
systemctl enable cora-firstboot.service
systemctl enable cora-net-onboarding.service
systemctl enable cora-os.service
systemctl enable cora-boot-commit.service
systemctl enable systemd-timesyncd.service || true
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

# Ensure stable top-level /vmlinuz & /initrd.img symlinks so ESP GRUB boots any upgraded A/B kernel version automatically
ln -sf "boot/vmlinuz-${KVER}" "$ROOTFS_DIR/vmlinuz"
ln -sf "boot/initrd.img-${KVER}" "$ROOTFS_DIR/initrd.img"

echo "==> [4/7] 生成 A/B 双槽位 fstab 与自动回滚 GRUB 配置..."
ESP_SERIAL="$(openssl rand -hex 4 | tr '[:lower:]' '[:upper:]')"

# Label-based fstab works identically across SYSTEM_A and SYSTEM_B (nofail)
cat > "$ROOTFS_DIR/etc/fstab" <<'EOF'
LABEL=CORAOS_DATA  /data      ext4  defaults,noatime,nofail,x-systemd.device-timeout=10s  0 2
LABEL=CORAOS_EFI   /boot/efi  vfat  umask=0077,shortname=winnt,nofail,x-systemd.device-timeout=10s  0 2
EOF

mkdir -p "$ROOTFS_DIR/boot/grub" "$ROOTFS_DIR/boot/efi" "$ROOTFS_DIR/data"

AB_GRUB_CFG="$WORK_DIR/ab-grub.cfg"
cat > "$AB_GRUB_CFG" <<'EOF'
set default="0"
set timeout=0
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
  # One-shot trial boot: clear try_slot immediately before loading the kernel.
  # If the new slot fails to boot or panics, next reboot automatically boots active_slot!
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
cp "$AB_GRUB_CFG" "$ROOTFS_DIR/boot/grub/grub.cfg"

echo "==> [5/7] 组装 UEFI Secure Boot ESP、4GiB SYSTEM_A 槽位镜像与独立 /data 分区..."
ESP_IMG="$WORK_DIR/esp.img"
ESP_MB=256
truncate -s "${ESP_MB}M" "$ESP_IMG"
mkfs.vfat -F 32 -i "$ESP_SERIAL" -n CORAOS_EFI "$ESP_IMG" >/dev/null

mmd -i "$ESP_IMG" ::/EFI ::/EFI/BOOT ::/EFI/debian ::/EFI/coraos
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

GRUBENV_FILE="$WORK_DIR/grubenv"
grub-editenv "$GRUBENV_FILE" create
grub-editenv "$GRUBENV_FILE" set active_slot=a
mcopy -i "$ESP_IMG" "$GRUBENV_FILE" ::/EFI/coraos/grubenv
mcopy -i "$ESP_IMG" "$AB_GRUB_CFG" ::/EFI/BOOT/grub.cfg
mcopy -i "$ESP_IMG" "$AB_GRUB_CFG" ::/EFI/debian/grub.cfg

ROOT_USED_MB="$(du -sm "$ROOTFS_DIR" | awk '{print $1}')"
SLOT_MB=4096
if [[ "$ROOT_USED_MB" -ge 3400 ]]; then
  SLOT_MB="$(( ROOT_USED_MB + 768 ))"
fi
ROOT_IMG="$WORK_DIR/root.img"
echo "    RootFS 占用 ${ROOT_USED_MB} MiB -> 分配 A/B 系统槽位 ${SLOT_MB} MiB (x2)"
mke2fs -q -t ext4 -F -L CORAOS_SYS_A -d "$ROOTFS_DIR" "$ROOT_IMG" "${SLOT_MB}M"

# Produce standalone Track-2 Major OS A/B Slot OTA payload (.img.xz) directly from root.img
OUT_SLOT_XZ="$OUT_DIR/CoraOS-${VERSION_TAG}-tvos-slot-x86_64.img.xz"
echo "    生成 A/B 底层大版本 OTA 槽位包: $(basename "$OUT_SLOT_XZ")..."
xz -T0 -6 -c "$ROOT_IMG" > "$OUT_SLOT_XZ"
(cd "$OUT_DIR" && sha256sum "$(basename "$OUT_SLOT_XZ")" > "$(basename "$OUT_SLOT_XZ").sha256")
ls -lh "$OUT_SLOT_XZ"

DATA_MB=256
DATA_IMG="$WORK_DIR/data.img"
mke2fs -q -t ext4 -F -L CORAOS_DATA "$DATA_IMG" "${DATA_MB}M"

echo "==> [6/7] 拼装 4 分区 A/B + /data GPT 整盘镜像（槽位 B 稀疏零填充，<1MB 压缩开销）..."
RAW_IMG="$WORK_DIR/CoraOS-${VERSION_TAG}-tvos-x86_64.img"
P1_START=2048
P1_SIZE="$((ESP_MB * 2048))"
P2_START="$((P1_START + P1_SIZE))"
P2_SIZE="$((SLOT_MB * 2048))"
P3_START="$((P2_START + P2_SIZE))"
P3_SIZE="$((SLOT_MB * 2048))"
P4_START="$((P3_START + P3_SIZE))"
P4_SIZE="$((DATA_MB * 2048))"
TOTAL_MB="$(( 1 + ESP_MB + SLOT_MB + SLOT_MB + DATA_MB + 2 ))"
truncate -s "${TOTAL_MB}M" "$RAW_IMG"

sfdisk --quiet "$RAW_IMG" <<EOF
label: gpt
unit: sectors
first-lba: 2048

1 : start=${P1_START}, size=${P1_SIZE}, type=C12A7328-F81F-11D2-BA4B-00A0C93EC93B, name="CORAOS_EFI"
2 : start=${P2_START}, size=${P2_SIZE}, type=0FC63DAF-8483-4772-8E79-3D69D8477DE4, name="CORAOS_SYS_A"
3 : start=${P3_START}, size=${P3_SIZE}, type=0FC63DAF-8483-4772-8E79-3D69D8477DE4, name="CORAOS_SYS_B"
4 : start=${P4_START}, size=${P4_SIZE}, type=0FC63DAF-8483-4772-8E79-3D69D8477DE4, name="CORAOS_DATA"
EOF

dd if="$ESP_IMG" of="$RAW_IMG" bs=1M seek=1 conv=notrunc status=none
dd if="$ROOT_IMG" of="$RAW_IMG" bs=1M seek="$((1 + ESP_MB))" conv=notrunc status=none
# Partition 3 (CORAOS_SYS_B) intentionally left sparse zeroed until first A/B OS OTA upgrade
dd if="$DATA_IMG" of="$RAW_IMG" bs=1M seek="$((1 + ESP_MB + SLOT_MB + SLOT_MB))" conv=notrunc status=none
rm -f "$ESP_IMG" "$ROOT_IMG" "$DATA_IMG"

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
  sync_chroot_dns

  chroot "$ROOTFS_DIR" /usr/bin/env DEBIAN_FRONTEND=noninteractive bash -euo pipefail <<'CHROOT_ISO_EOF'
apt-get update
apt-get install -y --no-install-recommends live-boot
update-initramfs -u -k all
apt-get clean
rm -rf /var/lib/apt/lists/*
CHROOT_ISO_EOF

  # Live ISO runs in RAM without pre-existing CORAOS_DATA / CORAOS_EFI partitions;
  # clear target fstab so systemd does not stall 90s waiting for non-existent disk labels.
  cat > "$ROOTFS_DIR/etc/fstab" <<'EOF'
# Live ISO ephemeral fstab (cora-install-to-disk writes the target fstab during installation)
EOF

  # Add installer systemd service triggered when kernel cmdline contains coraos.installer=1
  cat > "$ROOTFS_DIR/etc/systemd/system/cora-iso-installer.service" <<'EOF'
[Unit]
Description=CoraOS TVOS Interactive Disk Installer
After=multi-user.target plymouth-quit-wait.service
Conflicts=cora-os.service getty@tty1.service
ConditionKernelCommandLine=coraos.installer=1

[Service]
Type=oneshot
TimeoutStartSec=0
Environment=LANG=C.UTF-8
StandardInput=tty-force
StandardOutput=tty
StandardError=tty
TTYPath=/dev/tty1
TTYReset=yes
TTYVHangup=yes
TTYVTDisallocate=yes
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
    -comp xz -b 1M -Xdict-size 100% -noappend

  cat > "$ISO_STAGE/boot/grub/grub.cfg" <<EOF
set default="0"
set timeout=-1

menuentry "1. Install CoraOS TVOS ${VERSION_TAG} to Internal Disk" {
  linux /live/vmlinuz boot=live components toram quiet loglevel=3 systemd.show_status=false rd.udev.log_level=3 coraos.installer=1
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

if [[ -n "${SUDO_UID:-}" && -n "${SUDO_GID:-}" ]]; then
  chown -R "${SUDO_UID}:${SUDO_GID}" "$OUT_DIR" || true
fi

echo "✅ CoraOS TVOS 独立系统镜像构建完成！产物位于：$OUT_DIR"
