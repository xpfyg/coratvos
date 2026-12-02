# CoraOS

**AI 原生开源跨平台 Web TVOS 操作系统**

[![License: AGPL v3](https://img.shields.io/badge/License-AGPL_v3-blue.svg)](LICENSE)
[![Platform](https://img.shields.io/badge/Platform-Linux%20%7C%20macOS%20%7C%20Windows-222222.svg)](#快速开始)
[![Memory](https://img.shields.io/badge/RAM-4GB%20%E2%80%93%208GB%2B%20Auto--Tiered-0ea5e9.svg)](#硬件建议与内存分级)

> **AI 是一等公民 · Web 是核心承载 · 把任意 x86 迷你主机、旧 Mac 或 NAS 变成纯净的客厅大屏娱乐中心。**

CoraOS 是一套面向十尺客厅大屏（10-foot UI）设计的开源桌面与 Linux TVOS 系统。它采用 **「暗场玻璃」视觉语言 + 弹簧空间焦点引擎 + 原生 `mpv` 硬解/源码直通 + 全局 Cora AI 智能体 + 沙盒网页游戏工坊 + `coraos.app.v2` 插件生态**，在 **4GB ~ 8GB 内存的平价 Intel N100/N150 小主机** 上即可丝滑运行，彻底告别电视开机广告与封闭系统限制。

---

## 核心特性

- **Apple TV 级十尺大屏体验**：5:3 分层视差图标、Top Shelf 焦点联动、GPU 合成 FLIP 应用转场、内置动态壁纸与暗场玻璃设计语言。
- **满血 4K60 HDR 与无损音频源码直通**：底层通过 `mpv`（JSON-IPC）调用硬件解码与 `gamescope --hdr-enabled`；支持 **4K60 HDR10**、杜比视界（Profile 5/7/8）精准色调映射，以及 **Dolby TrueHD Atmos / EAC3 Atmos / DTS-HD MA / DTS:X** HDMI 源码直通。
- **全局 Cora AI 智能体 & 原生 `cora` CLI**：随时按 `Tab` / `⌘K` 唤出无遮挡 AI 浮层，支持 DeepSeek / 通义千问 / OpenAI 兼容 / Claude / Gemini / 本地 Ollama，通过自然语言或命令行直接操控系统、搜片、启动应用和调用插件工具。
- **4GB / 8GB / 16GB+ 三档自动内存治理**：开箱自动识别物理内存，动态收敛 Chromium GPU 显存、渲染进程数、后台视图回收、`mpv` 缓冲上限，并在 LinuxTVOS 中自动配置 `zram`（zstd）与 `earlyoom`，专为 N100/N150 等轻量硬件优化。
- **AI 网页游戏工坊（AI Arcade）**：内置沙盒 `iframe` 容器与虚拟 W3C `Gamepad` 映射，AI Vibe Coding 写出的 Canvas / WebGL / Three.js 网页小游戏放入 `Games/` 即扫即玩，手机扫码即可切横屏当游戏手柄。
- **开箱即用的开源 Web 遥控器（PWA）& HDMI-CEC**：内置 `RemoteWeb` 零安装网页遥控器（触控板视差、输入法同步、横屏手柄、✦ Cora 语音/指令），并支持 Linux `/dev/cec0` 与 `libcec` 实现电视开关机联动、遥控器导航和功放物理音量控制。
- **彻底解耦的插件架构（`coraos.app.v2`）**：核心系统与应用商店解耦，支持通过自定义/社区市场源（`coraos.market.v1`）按需安装 React 应用、网页频道与独立后端服务插件。

---

## 快速开始

### 1. 桌面端构建与运行（macOS / Linux / Windows）

前置依赖：`Node.js 20+`、`mpv`（推荐安装以启用原生硬解与直通播放器）。

```bash
# 克隆仓库
git clone https://github.com/xpfyg/coratvos.git
cd coratvos

# macOS / Linux：一键构建并启动
./start.sh              # 构建 TVWebUI + CrossHost 并启动 CoraOS
./start.sh --dev        # Vite HMR + Electron 开发模式
./start.sh --tvos       # 全屏独占客厅模式
./start.sh --build-only # 仅构建前后端与 cora CLI

# Windows PowerShell
.\start.ps1             # 一键构建并启动
.\start.ps1 -Tvos       # 全屏独占客厅模式
```

### 2. 刷成独立 Linux 原生 TVOS 主机（推荐 Debian 12/13 或 Ubuntu 24.04 Minimal）

将一台 x86 小主机变成开机直进大屏桌面的纯净电视系统（自动部署 `gamescope`、`labwc`、`mpv`、`PipeWire`、`BlueZ`、`libcec`、`zram` 与 `cora-os.service`）：

```bash
sudo bash LinuxTVOS/install-tvos.sh
sudo reboot
```

### 3. NAS + 客厅 HDMI 双模安装（与 CasaOS / 飞牛 / Docker 共存）

如果你已经有一台装了 Debian/Ubuntu + CasaOS/Docker 的 N100/N150 小主机，可以用无侵入的 HDMI 双模脚本直接点亮空闲的 HDMI 口作为客厅桌面，不影响后台 NAS 服务：

```bash
sudo bash LinuxTVOS/install-nas-hdmi.sh
```

> 更多部署细节与自定义 OS 镜像制作（`LinuxTVOS/os-builder/`）请参阅 [LinuxTVOS 部署指南](LinuxTVOS/README.md)。

---

## 原生 `cora` CLI 与 AI 控制

在电视 **「系统设置 → Cora 智能体」** 或手机遥控器 **「✦ Cora」** 页面配置任意 LLM API Key 后，即可语音/文字控屏，也可在终端通过 `cora` CLI 联动自动化脚本：

```bash
./cora status                               # 查看系统状态、当前应用与播放进度
./cora apps                                 # 列出全部系统与市场应用及声明的 AI 工具
./cora open nas-cinema                      # 打开指定应用（系统应用或已安装的市场应用）
./cora tool cora-board add_card '{"title":"今晚看阿凡达"}'
./cora ask "打开 NAS 影院查找最新片源"
```

---

## 硬件建议与内存分级

### 推荐硬件
- **高性价比主力（¥550 ~ ¥900）**：Intel **N100 / N150** 迷你主机，**8GB RAM** 起步（Intel 核显动态分配显存，支持 4K60 AV1/HEVC 硬解；优先选择带 **独立 DP 1.4 或全功能 Type-C** 的型号以支持 Linux `drm_dp_cec` 原生 CEC）。
- **进阶游戏 & 4K HDR**：AMD **Ryzen 6600H / 6800H / 7840HS**（RDNA2/3 核显，与 SteamOS 同源架构）+ 16GB RAM。
- **虚拟机测试**：自动检测 VMware / QEMU / KVM / VirtualBox / Parallels，自动切换至 1080p + OpenGL + 低毛玻璃流畅模式。

### 自动内存分级策略（`CrossHost/src/system/runtimeEnv.ts`）

| 档位（环境变量 `CORA_MEM_TIER`） | 物理内存 | 后台挂起视图 | V8 / GPU 显存预算 | `mpv` 缓冲上限 | 默认特效 & 分辨率 |
| :--- | :---: | :---: | :---: | :---: | :---: |
| `compact` | ≤ 4GB | `0`（切走即释放） | 384MB / 256MB | 48MiB / 16MiB | 自动低毛玻璃 · 1080p |
| `balanced` | ≤ 8GB | `1`（空闲 3 分钟回收） | 512MB / 512MB | 96MiB / 24MiB | 标准玻璃 · 4K |
| `full` | > 8GB | `3` | 1024MB / 1024MB | 128MiB / 32MiB | 完整玻璃 · 4K |

---

## 项目架构

| 模块 | 技术栈 | 目录 |
| :--- | :--- | :--- |
| **跨平台原生底座** | Electron + `mpv` (JSON-IPC) + Node WS/mDNS + `AppPluginHost` + `CoraAgentRuntime` + `CecBridge` | [`CrossHost/`](CrossHost/) |
| **Linux 原生 TVOS 套件** | `systemd` + `gamescope` + `labwc` + `PipeWire` + `BlueZ` + `HDMI-CEC` + `zram` + 镜像构建器 | [`LinuxTVOS/`](LinuxTVOS/) |
| **大屏桌面与 AI 内核** | React 18 + TypeScript + `motion` + 语义空间焦点树 + `@cora/sdk` + `<CoraAgentHUD />` | [`TVWebUI/src/system/`](TVWebUI/src/system/) |
| **系统内置核心应用** | NAS 影院、AI 游戏工坊、Cora 看板、应用商店、系统设置 | [`TVWebUI/src/system-apps/`](TVWebUI/src/system-apps/) |
| **开源 Web 遥控器 / 手柄** | 零安装 WebSocket PWA：触控板、视差联动、横屏虚拟手柄、输入法同步、✦ Cora | [`RemoteWeb/`](RemoteWeb/) |
| **通用网页频道内核** | `CoraCore` + `CoraAdapterKit` + 通用视频适配层 | [`Adapters/`](Adapters/) |
| **应用与游戏运行目录** | 通过市场安装的外部 `coraos.app.v2` 插件包与本地 `Games/` 网页游戏 | `Apps/`、`Games/` |

> **社区市场与插件生态**：官方社区市场源与独立开源应用维护于 [`xpfyg/coratvos-market`](https://github.com/xpfyg/coratvos-market)。  
> **配套原生 iOS 遥控器**：iOS 原生 SwiftUI 遥控器 App 作为独立闭源配套项目单独维护；本仓库内置的 [`RemoteWeb/`](RemoteWeb/) 网页遥控器完全开源且功能完备，手机浏览器扫码即可直接使用。

---

## 开发文档

- [应用开发规范 (`@cora/sdk` / `coraos.app.v2`)](docs/APP_DEVELOPMENT.md)
- [应用市场源协议 (`coraos.market.v1`)](docs/MARKETPLACE_PROTOCOL.md)
- [设计语言 ·「暗场玻璃」](docs/DESIGN_LANGUAGE.md)
- [动效规范 ·「有重量的弹簧」](docs/MOTION.md)
- [LinuxTVOS 部署指南](LinuxTVOS/README.md)

---

## 开源协议与商业授权

本项目采用 **GNU Affero General Public License v3.0（AGPL-3.0）** 与 **商业 OEM 双重许可**：

- **个人与社区使用（AGPL-3.0）**：完全免费。您可以自由使用、修改、分发和贡献代码；任何公开发布的衍生版本或基于网络服务的修改版本均须遵循 [AGPL-3.0](LICENSE) 保持开源。
- **硬件预装 / 商业 OEM 授权**：如果您是迷你主机厂商、智能硬件 OEM、酒店/商显集成商，希望在商业硬件上出厂预装 CoraOS、定制品牌启动画面或分发闭源衍生版本，请参阅 [COMMERCIAL_LICENSE.md](COMMERCIAL_LICENSE.md) 获取商业授权。
