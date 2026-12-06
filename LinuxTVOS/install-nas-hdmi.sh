#!/usr/bin/env bash
set -euo pipefail

if [[ "${EUID:-$(id -u)}" -ne 0 ]]; then
  echo "请使用 sudo 运行此脚本：sudo bash LinuxTVOS/install-nas-hdmi.sh" >&2
  exit 1
fi

SRC_DIR="$(cd "$(dirname "$0")/.." && pwd)"
TARGET_DIR="/opt/coraos"

echo "============================================================"
echo "  CoraOS NAS 大屏前端安装程序 (适用于 CasaOS / 飞牛 fnOS / OMV)"
echo "  仅启用闲置 HDMI 电视输出，不改动现有网络、存储池、Docker 与内核配置"
echo "============================================================"

if command -v apt-get >/dev/null 2>&1; then
  export DEBIAN_FRONTEND=noninteractive
  apt-get update
  apt-get install -y \
    gamescope labwc mpv ffmpeg \
    pipewire pipewire-audio wireplumber pipewire-pulse \
    bluez cec-utils avahi-daemon libavahi-compat-libdnssd1 \
    gstreamer1.0-plugins-base gstreamer1.0-plugins-good gstreamer1.0-plugins-bad gstreamer1.0-libav gstreamer1.0-vaapi \
    nodejs npm mesa-vulkan-drivers libva-drm2 vainfo curl
  apt-get install -y uxplay gstreamer1.0-pipewire || true
elif command -v pacman >/dev/null 2>&1; then
  pacman -Sy --noconfirm \
    gamescope labwc mpv ffmpeg \
    pipewire wireplumber pipewire-pulse \
    bluez bluez-utils libcec avahi \
    gst-plugins-base gst-plugins-good gst-plugins-bad gst-libav gstreamer-vaapi \
    nodejs npm mesa vulkan-icd-loader libva-mesa-driver
  pacman -Sy --noconfirm uxplay || true
else
  echo "暂仅自动适配 Debian/Ubuntu (apt) 与 Arch Linux (pacman)。" >&2
  exit 1
fi

echo "→ 保留宿主机现有网络与存储服务，仅确保蓝牙与 mDNS 可用..."
systemctl enable --now bluetooth avahi-daemon || true

if ! id -u tvos >/dev/null 2>&1; then
  useradd -m -s /bin/bash -G video,render,audio,input,plugdev tvos
else
  usermod -aG video,render,audio,input,plugdev tvos
fi

echo "→ 部署 CoraOS 至 $TARGET_DIR ..."
mkdir -p "$TARGET_DIR"
rsync -a --delete --exclude '.git' "$SRC_DIR/" "$TARGET_DIR/"
chown -R tvos:tvos "$TARGET_DIR"

echo "→ 配置 mpv 影院与内存档位缓存..."
mkdir -p /home/tvos/.config/mpv
cp "$TARGET_DIR/LinuxTVOS/config/mpv.conf" /home/tvos/.config/mpv/mpv.conf
MEM_TOTAL_KB="$(awk '/^MemTotal:/ {print $2}' /proc/meminfo 2>/dev/null || echo 0)"
MEM_TOTAL_MB="$((MEM_TOTAL_KB / 1024))"
if [[ "$MEM_TOTAL_MB" -gt 0 && "$MEM_TOTAL_MB" -le 4608 ]]; then
  sed -i 's/^demuxer-max-bytes=.*/demuxer-max-bytes=48MiB/' /home/tvos/.config/mpv/mpv.conf
  sed -i 's/^demuxer-max-back-bytes=.*/demuxer-max-back-bytes=16MiB/' /home/tvos/.config/mpv/mpv.conf
elif [[ "$MEM_TOTAL_MB" -gt 0 && "$MEM_TOTAL_MB" -le 8704 ]]; then
  sed -i 's/^demuxer-max-bytes=.*/demuxer-max-bytes=96MiB/' /home/tvos/.config/mpv/mpv.conf
  sed -i 's/^demuxer-max-back-bytes=.*/demuxer-max-back-bytes=24MiB/' /home/tvos/.config/mpv/mpv.conf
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

echo "→ 写入 NAS 大屏叠加角色标记 (/etc/coraos-nas-host)..."
cat > /etc/coraos-nas-host <<'EOF'
CORAOS_HOST_ROLE="nas-overlay"
EOF
chmod 644 /etc/coraos-nas-host

echo "→ 注册 HDMI 大屏前台服务 (cora-os.service)..."
cp "$TARGET_DIR/LinuxTVOS/systemd/cora-os.service" /etc/systemd/system/cora-os.service
chmod +x "$TARGET_DIR/LinuxTVOS/session/cora-session.sh"
systemctl daemon-reload
systemctl disable getty@tty1.service || true
systemctl enable cora-os.service

echo "✅ CoraOS NAS 大屏前端安装完成！"
echo "   - 执行 sudo systemctl start cora-os.service 立即点亮 HDMI 电视画面（或 sudo reboot）"
echo "   - 如需临时停用大屏恢复原状：sudo systemctl disable --now cora-os.service && sudo systemctl enable --now getty@tty1.service"
