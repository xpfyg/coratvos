#!/usr/bin/env bash
set -euo pipefail

if [[ "${EUID:-$(id -u)}" -ne 0 ]]; then
  echo "请使用 sudo 运行此脚本：sudo bash LinuxTVOS/install-tvos.sh" >&2
  exit 1
fi

SRC_DIR="$(cd "$(dirname "$0")/.." && pwd)"
TARGET_DIR="/opt/coraos"

echo "============================================================"
echo "  CoraOS Linux 原生 TVOS 家电化系统安装程序 (Debian / Arch)"
echo "============================================================"

if command -v apt-get >/dev/null 2>&1; then
  export DEBIAN_FRONTEND=noninteractive
  apt-get update
  apt-get install -y \
    gamescope labwc mpv ffmpeg \
    pipewire pipewire-audio wireplumber pipewire-pulse \
    network-manager bluez cec-utils avahi-daemon \
    nodejs npm mesa-vulkan-drivers libva-drm2 vainfo curl
elif command -v pacman >/dev/null 2>&1; then
  pacman -Sy --noconfirm \
    gamescope labwc mpv ffmpeg \
    pipewire wireplumber pipewire-pulse \
    networkmanager bluez bluez-utils libcec avahi \
    nodejs npm mesa vulkan-icd-loader libva-mesa-driver
else
  echo "暂仅自动适配 Debian/Ubuntu (apt) 与 Arch Linux (pacman)。" >&2
  exit 1
fi

echo "→ 启用基础网络、蓝牙与 mDNS 发现服务..."
systemctl enable --now NetworkManager bluetooth avahi-daemon

if ! id -u tvos >/dev/null 2>&1; then
  useradd -m -s /bin/bash -G video,render,audio,input,plugdev,netdev tvos
else
  usermod -aG video,render,audio,input,plugdev,netdev tvos
fi

echo "→ 部署项目至 $TARGET_DIR ..."
mkdir -p "$TARGET_DIR"
rsync -a --delete --exclude '.git' "$SRC_DIR/" "$TARGET_DIR/"
chown -R tvos:tvos "$TARGET_DIR"

echo "→ 安装 mpv 客厅影院与权限规则..."
mkdir -p /home/tvos/.config/mpv
if command -v systemd-detect-virt >/dev/null 2>&1 && systemd-detect-virt --vm --quiet; then
  echo "  检测到虚拟机环境，生成 OpenGL 流畅版 mpv.conf（避免 Vulkan 软渲染卡顿）..."
  cat > /home/tvos/.config/mpv/mpv.conf <<'EOF'
# CoraOS LinuxTVOS 虚拟机兼容配置（OpenGL 流畅模式）
vo=gpu
gpu-api=opengl
hwdec=no
ao=pipewire,pulse,alsa
audio-exclusive=no
audio-channels=stereo
volume=100
sub-auto=fuzzy
sub-font-size=44
cache=yes
demuxer-max-bytes=64MiB
EOF
else
  cp "$TARGET_DIR/LinuxTVOS/config/mpv.conf" /home/tvos/.config/mpv/mpv.conf
fi
chown -R tvos:tvos /home/tvos/.config/mpv

cp "$TARGET_DIR/LinuxTVOS/config/50-cora-tvos.rules" /etc/polkit-1/rules.d/50-cora-tvos.rules || true
cp "$TARGET_DIR/LinuxTVOS/config/99-cora-input.rules" /etc/udev/rules.d/99-cora-input.rules
udevadm control --reload-rules || true

echo "→ 构建 TVWebUI 与 CrossHost..."
su - tvos -c "cd $TARGET_DIR/TVWebUI && npm ci && npm run build"
su - tvos -c "cd $TARGET_DIR/CrossHost && npm ci && npm run build"

echo "→ 安装 cora 原生 CLI 至 /usr/local/bin/cora ..."
chmod +x "$TARGET_DIR/cora"
ln -sf "$TARGET_DIR/cora" /usr/local/bin/cora

echo "→ 注册 systemd 开机直启服务..."
cp "$TARGET_DIR/LinuxTVOS/systemd/cora-os.service" /etc/systemd/system/cora-os.service
chmod +x "$TARGET_DIR/LinuxTVOS/session/cora-session.sh"
systemctl daemon-reload
systemctl set-default graphical.target
systemctl disable getty@tty1.service || true
systemctl enable cora-os.service

echo "✅ CoraOS Linux TVOS 安装完成！执行 sudo reboot 后主机将直接进入 AI 原生十尺大屏系统。"
