# CoraOS AI-First TVOS 应用开发规范

> 面向在 CoraOS 桌面上开发 TVOS 应用的开发者与 AI 智能体。
> 核心理念：**AI 是一等公民，Web 是承载核心，所有 App 的规范为 AI 服务。**
> 设计参考：[设计语言](./DESIGN_LANGUAGE.md) · [动效规范](./MOTION.md)

## 1. 架构概览

```
CrossHost 跨平台原生底座（Electron / mpv 硬解 / 遥控服务器 / CoraAgentRuntime / cora CLI）
  └─ TVWebUI（CoraOS 大屏桌面核心）
       ├─ system/   桌面系统层：Semantic FocusEngine · InputRouter · AppManager · CoraAgentHUD
       ├─ sdk/      @cora/sdk —— 应用唯一可用的系统 API
       ├─ apps/*    内置 React 应用 & Web 频道应用（Adapters/ 注入 CoraCore）
       └─ Apps/*    动态可安装 Web TVOS 应用包（无需编译，放入即上桌面）
```

在 CoraOS 上运行的 TVOS App 有三种形态，**全部必须向系统 Cora AI 暴露语义状态与可调用工具**：
1. **内置 React TV 应用**（`TVWebUI/src/apps/<id>/` + `@cora/sdk`）
2. **Web 频道重绘应用**（`Adapters/<id>/` + `CoraCore.registerAIHandler`）
3. **动态可安装 Web TV 应用**（`Apps/<id>/` + `app.json` + `window.CoraApp`）

---

## 2. 内置应用规范（`@cora/sdk`）

- 一个应用 = `src/apps/<app-id>/manifest.ts` + `App.tsx`，并在 [`apps/registry.ts`](../TVWebUI/src/apps/registry.ts) 注册。
- 应用**只能**从 `@cora/sdk` 导入系统能力，禁止 import `src/system/*`。
- **AI 能力契约（必需）**：在 `manifest.ts` 中通过 `ai` 字段声明 `summary`、`getState()` 与 `tools`；在组件内通过 `useAIContext()` 实时同步当前画面上下文，通过 `useAIAction()` 注册界面交互动作。

```ts
import type { ReactAppManifest } from "@cora/sdk";

export const manifest: ReactAppManifest = {
  id: "my-app",
  kind: "react",
  name: "我的应用",
  description: "一句话介绍。",
  tint: "#0A84FF",
  icon: { layers: [{ src: bg, depth: 0 }, { src: front, depth: 1 }] },
  entry: () => import("./App"),
  ai: {
    summary: "向 Cora AI 说明该应用能做什么。",
    tools: [
      {
        name: "do_something",
        description: "供 Cora AI 调用的技能",
        parameters: {
          query: { type: "string", description: "参数说明", required: true }
        },
        handler(args, ctx) {
          ctx.launch({ route: "detail", params: args });
          return { ok: true };
        }
      }
    ]
  }
};
```

在 React 组件中接入实时语义状态与动作：

```tsx
import { useAIContext, useAIAction, Focusable, TVButton } from "@cora/sdk";

useAIContext({ screen: "home", itemCount: items.length });
useAIAction("filter_items", (args) => {
  setKeyword(String(args.query || ""));
  return { ok: true };
});
```

---

## 3. 第三方可安装 Web TVOS 应用规范（`Apps/<app-id>/`）

任何标准 Web 应用只需一个文件夹放入仓库根目录 `Apps/<app-id>/`（或由 Cora AI 现场生成），重启或刷新桌面即可安装到 CoraOS 首页：

```
Apps/my-tv-app/
├─ app.json       # 应用清单：id, name, description, tint, entry, icon
├─ icon.svg       # 5:3 图标（800×480）
└─ index.html     # 应用入口，自动注入 window.CoraApp SDK
```

在应用 JS 中接入 `window.CoraApp`：

```js
function initCora() {
  window.CoraApp?.setContext({ page: "dashboard", items: 3 });
  window.CoraApp?.registerTool(
    "add_item",
    "向应用添加一条新记录",
    (args) => {
      addItem(args.title);
      return { ok: true };
    },
    { title: { type: "string", description: "标题", required: true } }
  );
}
window.addEventListener("cora:ready", initCora);
if (window.CoraApp) initCora();
```

系统还会自动扫描页面上的 `[data-cora-focusable]`、`button`、`a[href]` 提供遥控器方向键导航，并自动暴露 `get_page_state` 与 `click_element` 兜底 AI 工具。

---

## 4. Web 频道适配器规范（`Adapters/`）

频道脚本（如 `Adapters/bilibili/adapter.js`）运行在 `CoraCore` / `CoraAdapterKit` 之上，通过 `Core.registerAIHandler(async (tool, args) => ...)` 暴露频道级动作（如 `get_feed`、`search_videos`、`open_video`、`player_control`）。

---

## 5. 语义空间焦点树

- 所有可交互元素使用 `@cora/sdk` 的 `<Focusable>` / `<TVButton>` / `<Poster>`。
- 为图标或纯图形按钮传入 `aiLabel="清晰动作名称"`，让 `FocusEngine.getSemanticSnapshot()` 与 `cora focus` CLI 都能精准识别并直达操作。

## 6. 开发与调试

```bash
./start.sh --dev            # 原生宿主 + Vite HMR
cd TVWebUI && npm run dev   # 只调 UI
npm test                    # 焦点空间导航 & AI 注册表单测
npm run build               # tsc 严格模式 + 构建
./cora status               # 通过原生 CLI 检查运行状态
```
