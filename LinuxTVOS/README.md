# CoraOS Linux 原生 TVOS 系统与独立刷机镜像指南

将任意 `x86_64` 迷你主机（推荐 Intel N95/N100/N150/N305 或 AMD Ryzen 6600H/7840HS/8845HS 核显主机）直接刷成开机即用的纯净客厅电视操作系统：**Linux 6.12 LTS 内核 + 全套闭源网卡/蓝牙/SOF 声卡固件 + UEFI Secure Boot 免进 BIOS + 4K HDR (`gamescope`) / `labwc` 双层防黑屏自愈 + 杜比视界/全景声源码直通**。

---

## 形态一：独立 TVOS 操作系统镜像（推荐 · 空盘小主机一键刷机）

无需提前安装 Ubuntu 或 Debian，无需键鼠和命令行：

1. **直接写盘固件 (`CoraOS-tvos-x86_64.img.xz`)**：
   - 使用 **BalenaEtcher** 或 **Rufus** 直接写入小主机 SSD/NVMe，或写入高速 U 盘即插即用。
   - 首次开机由 `cora-firstboot.service` 自动在线扩容分区占满整块硬盘（`growpart + resize2fs`），并生成独立设备 `machine-id`。
   - 从 U 盘启动后，也可随时执行 `sudo cora-install-to-disk` 将系统克隆安装到机器内置 NVMe/SATA 硬盘。
2. **U 盘引导安装盘 (`CoraOS-tvos-installer-x86_64.iso`)**：
   - 兼容 **Ventoy / Rufus**，启动菜单提供「一键刷入内置硬盘」与「免刷盘 U 盘体验」两种模式。

### 如何构建独立系统镜像

- **方式 A（推荐 · 云端原生 x86_64 自动构建）**：在 GitHub Actions 运行 `.github/workflows/build-tvos-os.yml`（或推送 `v*` 标签），自动产出 `CoraOS-vX.Y.Z-tvos-x86_64.img.xz` 与 `.iso` 并发布至私有 Release，由 `coratvos-web` 官网代理分发。
- **方式 B（本地 Linux x86_64 主机直接构建）**：
  ```bash
  sudo bash LinuxTVOS/os-builder/build-tvos-image.sh \
    --deb ./CoraOS-linux-amd64.deb \
    --version v3.0.0 \
    --out-dir ./dist-os \
    --with-iso
  ```
- **方式 C（Docker 构建，支持国内镜像源加速）**：
  ```bash
  CORA_APT_MIRROR=https://mirrors.tuna.tsinghua.edu.cn/debian \
  bash LinuxTVOS/os-builder/build-in-docker.sh \
    --deb /workspace/CoraOS-linux-amd64.deb \
    --version v3.0.0 \
    --out-dir /workspace/dist-os \
    --with-iso
  ```

---

## 形态二：在已有 Debian / Ubuntu / 飞牛 fnOS / CasaOS 上叠加

- **独立空机脚本**：`sudo bash LinuxTVOS/install-tvos.sh && sudo reboot`
- **飞牛 fnOS / CasaOS 闲置 HDMI 点亮（不动原有数据/Docker）**：`sudo bash LinuxTVOS/install-nas-hdmi.sh`

## 音频源码直通（Dolby Atmos / DTS:X）

在系统内 **「系统设置 → 影音与杜比」** 确保 **HDMI 杜比全景声 / DTS 源码直通** 开启（配置参考 `LinuxTVOS/config/mpv.conf`）：
- 支持 AC3 / E-AC3 Atmos / TrueHD / DTS-HD 原始码流直出 eARC / 功放。
- 播放杜比视界 Profile 5/7/8 片源时，`mpv --vo=gpu-next` 自动执行 ICtCp / RPU 色调映射，零偏色输出 HDR10。
