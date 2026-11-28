# CoraOS 运行时外部应用包目录 (`Apps/`)

本目录用于存放**运行时动态加载的外部应用包**（无需重新编译 `TVWebUI`，启动或点击「应用商店 → 刷新扫描」即可发现并挂载到桌面）：

- 未来从 **CoraOS 应用商店** 下载安装的应用包会落盘在此目录。
- 第三方开发者编写的免编译 Web TVOS 应用包可按以下目录结构放入：
  ```
  Apps/<app-id>/
  ├─ app.json       # id, name, description, tint, entry, icon, ai
  ├─ icon.svg       # 5:3 应用图标（800×480）
  └─ index.html     # 应用入口（自动注入 window.CoraApp SDK）
  ```
- Cora AI 通过 `create_tv_app` 现场生成的应用也会自动写入本目录。

> 开发阶段若需使用 React + `@cora/sdk` + Vite HMR 直接开发外部应用（如豆瓣电影、网页频道重绘等），请放入 `TVWebUI/src/external-apps/<app-id>/`。
> 系统内置核心应用（NAS 影院、游戏工坊、Cora 看板、应用商店、系统设置）位于 `TVWebUI/src/system-apps/`，不可卸载。
