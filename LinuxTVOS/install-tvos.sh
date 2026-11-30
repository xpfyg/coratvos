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
  apt-get install -y systemd-zram-generator earlyoom || true
elif command -v pacman >/dev/null 2>&1; then
  pacman -Sy --noconfirm \
    gamescope labwc mpv ffmpeg \
    pipewire wireplumber pipewire-pulse \
    networkmanager bluez bluez-utils libcec avahi \
    nodejs npm mesa vulkan-icd-loader libva-mesa-driver
  pacman -Sy --noconfirm zram-generator earlyoom || true
else
  echo "暂仅自动适配 Debian/Ubuntu (apt) 与 Arch Linux (pacman)。" >&2
  exit 1
fi

echo "→ 配置 4GB~8GB 硬件内存优化（zram zstd 压缩交换 + sysctl + earlyoom）..."
cat > /etc/systemd/zram-generator.conf <<'EOF'
# CoraOS 4GB~8GB 内存压缩交换配置（zstd 高压缩比、零磁盘磨损）
[zram0]
zram-size = min(ram, 8192)
compression-algorithm = zstd
swap-priority = 100
EOF

cat > /etc/sysctl.d/99-coraos-memory.conf <<'EOF'
# CoraOS 低内存硬件 (4GB~8GB) 内核页缓存与 zram 调优
vm.swappiness = 100
vm.page-cluster = 0
vm.vfs_cache_pressure = 75
vm.watermark_boost_factor = 0
vm.watermark_scale_factor = 125
EOF
sysctl --system >/dev/null 2>&1 || true
systemctl daemon-reload
systemctl start systemd-zram-setup@zram0.service 2>/dev/null || true
if systemctl list-unit-files earlyoom.service >/dev/null 2>&1; then
  systemctl enable --now earlyoom.service || true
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
  MEM_TOTAL_KB="$(awk '/^MemTotal:/ {print $2}' /proc/meminfo 2>/dev/null || echo 0)"
  MEM_TOTAL_MB="$((MEM_TOTAL_KB / 1024))"
  if [[ "$MEM_TOTAL_MB" -gt 0 && "$MEM_TOTAL_MB" -le 4608 ]]; then
    echo "  检测到 4GB 级内存 (${MEM_TOTAL_MB}MB)，收敛 mpv 缓存上限至 48MiB..."
    sed -i 's/^demuxer-max-bytes=.*/demuxer-max-bytes=48MiB/' /home/tvos/.config/mpv/mpv.conf
    sed -i 's/^demuxer-max-back-bytes=.*/demuxer-max-back-bytes=16MiB/' /home/tvos/.config/mpv/mpv.conf
  elif [[ "$MEM_TOTAL_MB" -gt 0 && "$MEM_TOTAL_MB" -le 8704 ]]; then
    echo "  检测到 8GB 级内存 (${MEM_TOTAL_MB}MB)，收敛 mpv 缓存上限至 96MiB..."
    sed -i 's/^demuxer-max-bytes=.*/demuxer-max-bytes=96MiB/' /home/tvos/.config/mpv/mpv.conf
    sed -i 's/^demuxer-max-back-bytes=.*/demuxer-max-back-bytes=24MiB/' /home/tvos/.config/mpv/mpv.conf
  fi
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

echo "→ 注册 systemd 开机直启服务与后台 NAS/Docker 内存隔离切片..."
MEM_TOTAL_KB_SLICE="$(awk '/^MemTotal:/ {print $2}' /proc/meminfo 2>/dev/null || echo 0)"
MEM_TOTAL_MB_SLICE="$((MEM_TOTAL_KB_SLICE / 1024))"
if [[ "$MEM_TOTAL_MB_SLICE" -gt 0 && "$MEM_TOTAL_MB_SLICE" -le 4608 ]]; then
  SVC_SLICE_MAX="1536M"
elif [[ "$MEM_TOTAL_MB_SLICE" -gt 0 && "$MEM_TOTAL_MB_SLICE" -le 8704 ]]; then
  SVC_SLICE_MAX="3584M"
else
  SVC_SLICE_MAX="8192M"
fi

cat > /etc/systemd/system/coraos-services.slice <<EOF
[Unit]
Description=CoraOS Background NAS & Container Services Memory Cap Slice
Before=slices.target

[Slice]
MemoryAccounting=yes
MemoryMax=${SVC_SLICE_MAX}
EOF

if command -v docker >/dev/null 2>&1; then
  usermod -aG docker tvos 2>/dev/null || true
  if [[ ! -f /etc/docker/daemon.json ]]; then
    mkdir -p /etc/docker
    cat > /etc/docker/daemon.json <<'EOF'
{
  "log-driver": "json-file",
  "log-opts": {
    "max-size": "10m",
    "max-file": "3"
  }
}
EOF
  fi
fi

cp "$TARGET_DIR/LinuxTVOS/systemd/cora-os.service" /etc/systemd/system/cora-os.service
chmod +x "$TARGET_DIR/LinuxTVOS/session/cora-session.sh"
systemctl daemon-reload
systemctl set-default graphical.target
systemctl disable getty@tty1.service || true
systemctl enable cora-os.service

echo "✅ CoraOS Linux TVOS 安装完成！执行 sudo reboot 后主机将直接进入 AI 原生十尺大屏系统。"
