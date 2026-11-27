# CoraOS —— AI 原生跨平台 Web TVOS 操作系统

**AI 是一等公民 · Web 是核心承载 · 所有应用为 AI 服务。**

将任意 **Linux / Windows / macOS** 主机变成拥有 **全局 Cora 智能体 + 原生 `cora` CLI 直控 + Apple TV 式沙发盲操体验 + 满血杜比视界/全景声 NAS 影院 + AI 游戏工坊** 的客厅娱乐中心。

## 一键构建与启动

```bash
# macOS / Linux
./start.sh              # 构建 TVWebUI + CrossHost 并启动 CoraOS
./start.sh --dev        # Vite HMR + Electron 开发模式
./start.sh --tvos       # 全屏独占客厅模式
./start.sh --build-only # 仅构建前后端与 cora CLI

# Windows PowerShell
.\start.ps1             # 一键构建并启动
.\start.ps1 -Tvos       # 全屏独占客厅模式
```

## Cora AI 智能体与原生 `cora` CLI

1. **配置 API Key**：打开电视 **「系统设置 → Cora 智能体」**（支持 DeepSeek / 通义千问 / 硅基流动 / OpenAI 兼容 / Claude / Gemini / 本地 Ollama），也可直接用手机扫码打开遥控器的 **「✦ Cora」** 页粘贴 Key。
2. **随时唤出**：在桌面、影院、游戏或 B 站网页频道中按 `Tab` / `⌘K`（或点击右上角 `Cora AI`）即可无遮挡唤出 Cora 浮层。
3. **原生命令行 `cora`**：

```bash
./cora status                               # 查看系统状态与播放进度
./cora apps                                 # 列出全部 TVOS 应用与 AI 声明工具
./cora open bilibili                        # 打开哔哩哔哩 TV 频道
./cora tool cora-board add_card '{"title":"今晚看阿凡达"}'
./cora ask "打开 B 站搜一下科技视频并播放第一个"
```

## 核心架构

| 层 | 技术 | 位置 |
|---|---|---|
| 跨平台原生底座 | **Electron + mpv (JSON-IPC) + Node WS/mDNS + CoraAgentRuntime** | `CrossHost/` |
| Linux 原生 TVOS 套件 | `systemd` + `gamescope --hdr-enabled` + `labwc` + `PipeWire` + `BlueZ` + `HDMI-CEC` | `LinuxTVOS/` |
| 大屏桌面与 AI 内核 | React + TypeScript + 语义空间焦点树 + `@cora/sdk` + `<CoraAgentHUD />`（Siri 式边缘光唤起，无对话框） | `TVWebUI/src/` |
| 可安装 TVOS Web 应用 | 放入 `Apps/<id>/`（`app.json` + `index.html` + `window.CoraApp`）即装即用 | `Apps/` |
| AI 游戏工坊 & 作品库 | 沙盒 `iframe` + 虚拟 W3C `getGamepads()`；放入 `Games/` 即扫即玩 | `TVWebUI/src/apps/ai-arcade/`、`Games/` |
| 手机变色龙遥控/手柄/AI | WebSocket PWA：触控板、媒体播控、**✦ Cora 对话配 Key**、**P1–P4 无线手柄** | `RemoteWeb/` |
| 频道重绘插件 | 注入 B站 / YouTube TV / 爱奇艺 / 腾讯视频 / 豆瓣 的 `CoraCore` / `CoraAdapterKit` | `Adapters/` |

## 刷成独立 Linux 原生 TVOS 主机

```bash
sudo bash LinuxTVOS/install-tvos.sh
sudo reboot
```

详见 [LinuxTVOS 部署指南](LinuxTVOS/README.md) 与 [CoraOS 应用开发规范](docs/APP_DEVELOPMENT.md)。
