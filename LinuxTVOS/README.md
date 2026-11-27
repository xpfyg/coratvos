# Linux 原生 TVOS 底座部署指南

将任意 `x86_64` 迷你主机（推荐 Intel N100 / N305 或 AMD Ryzen 迷你主机）刷成开机即用、支持 **4K HDR + 杜比视界动态映射 + HDMI 杜比全景声源码透传 + AI 游戏主机** 的纯净客厅电视系统。

## 1. 推荐硬件与基础系统

- **硬件**：Intel N100 / N305 或 AMD 核显小主机，内存 ≥ 8GB，HDMI 2.0/2.1 直连电视或功放。
- **底座系统**：全新安装 **Debian 12/13 Minimal**（不勾选任何桌面环境）或 **Arch Linux**。

## 2. 一键变成 TVOS

将本仓库放到主机后执行：

```bash
sudo bash LinuxTVOS/install-tvos.sh
sudo reboot
```

安装脚本会自动完成：
1. 安装 `gamescope`（4K HDR 微合成器）、`labwc`、`mpv`、`ffmpeg`、`PipeWire`、`NetworkManager`、`BlueZ`、`libcec`。
2. 创建专用 `tvos` 系统账号，写入 `udev`（手柄与 `/dev/cec0` 权限）和 `polkit`（大屏内免密休眠/重启/切 Wi-Fi）。
3. 配置开机直起 `cora-os.service`，绕过桌面登录框，开机直接进入 `CoraOS`（`TVWebUI`）十尺大屏桌面，并自动安装全局 `cora` CLI。

## 3. 音频源码直通（Dolby Atmos / DTS:X）

在系统内的 **「系统设置 → 影音与杜比」** 中确保 **HDMI 杜比全景声 / DTS 源码直通** 处于开启状态（参考配置位于 `LinuxTVOS/config/mpv.conf`）：
- 接入支持 eARC / 杜比全景声的电视或回音壁时，`mpv` 会透传原始 AC3 / E-AC3 Atmos / TrueHD / DTS-HD 码流。
- 播放杜比视界 Profile 5/7/8 片源时，`--vo=gpu-next` 自动解析 `ICtCp` 与 RPU 元数据，零偏色输出 HDR10。
