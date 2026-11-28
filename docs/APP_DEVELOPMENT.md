# CoraOS AI-First TVOS 应用开发规范（`@cora/sdk` v2.3）

> 面向在 CoraOS 桌面上开发 TVOS 应用的开发者与 AI 智能体。
> 核心理念：**AI 是一等公民，Web 是承载核心，所有应用严禁自行造轮子绕过焦点、滚动与后台音频引擎。**
> 设计参考：[设计语言](./DESIGN_LANGUAGE.md) · [动效规范](./MOTION.md)

---

## 1. 架构概览：系统应用 vs 外部应用双层解耦

```
CrossHost 跨平台原生底座（Electron / mpv 硬解 / DRM 第一方内核画布 / 遥控服务器 / /api/app-store / /api/qishui / CoraAgentRuntime / cora CLI）
  └─ TVWebUI（CoraOS 大屏桌面核心）
       ├─ system/         桌面系统内核：FocusEngine · AudioSession · ControlCenter · InputRouter · AppManager · AppHost · CoraAgentHUD
       ├─ sdk/            @cora/sdk v2.3 —— 应用唯一可用的系统 API
       ├─ system-apps/    系统核心应用（随系统发布，不可卸载，固定驻留首页 Dock）
       │    ├─ nas-cinema/    NAS 影院
       │    ├─ ai-arcade/     游戏工坊
       │    ├─ cora-board/    Cora 看板
       │    ├─ app-store/     应用商店（预留分发管理入口）
       │    └─ tv-settings/   系统设置
       └─ external-apps/  外部应用源码开发目录（逻辑归属外部应用，开发期直连 Vite HMR）
            ├─ bilibili/      哔哩哔哩 Web 频道
            ├─ douban/        豆瓣电影 React 扩展应用
            ├─ qishui-music/  汽水音乐（Apple Music 风格 + 后台连播）
            ├─ youtube-tv/    YouTube TV Web 频道
            ├─ iqiyi/         爱奇艺 Web 频道
            └─ qqvideo/       腾讯视频（极光视界原生 UI + 第一方 DRM 底层解码画布）
Apps/                     运行时外部应用包目录（商店下载落盘 / 免编译 HTML5 包）
Adapters/                 外部流媒体网页频道注入适配器（与 external-apps 中的 Web 频道配套）
```

在 CoraOS 上运行的应用划分为两层（`tier: "system" | "external"`），**全部必须向系统 Cora AI 暴露语义状态与可调用工具**：
1. **系统内置应用**（`TVWebUI/src/system-apps/<id>/` + `tier: "system"`）：随 OS 固件发布、不可卸载。
2. **开发期外部应用**（`TVWebUI/src/external-apps/<id>/` + `tier: "external"`）：React `@cora/sdk` 应用或 Web 频道重绘应用（配套 `Adapters/<id>/`），开发阶段享 Vite 热更新与 TS 严格检查，未来通过应用商店分发。
3. **运行时外部应用包**（`Apps/<id>/` + `app.json` + `window.CoraApp` v2）：免编译第三方独立 HTML5/JS 应用包。

---

## 2. React 应用硬性规范（`@cora/sdk` v2.0）

### 2.1 导入边界与样式红线
- **唯一入口**：应用**只能**从 `@cora/sdk` 导入组件、Hook 与类型；禁止直接 `import ... from ".../system/*"`（测试文件 `*.test.ts` 除外）。
- **设计单位**：所有布局、字体、间距、边框、阴影半径必须基于 1920×1080 基准的 `calc(N * var(--u))` 或 [tokens.css](../TVWebUI/src/styles/tokens.css) 变量，**禁止出现任何硬编码 `px`**。
- **图标与可访问性**：统一使用 `lucide-react` 图标（尺寸用 `"1em"` / CSS `calc(N * var(--u))`，禁止 emoji）；所有交互控件必须提供语义化 `aiLabel`。

### 2.2 视口自动滚动规则（`scroll?: TVScrollMode`）
`@cora/sdk` v2.0 由焦点引擎内置双向视口滚动管理（默认开启），**禁止手写或透传旧版 `scrollIntoView` 参数**：
- 可聚焦原语（`useFocusable` / `<Focusable>` / `<TVButton>` / `<TVCard>` / `<TVTextField>` / `<TVListRow>` 等）默认配置 `scroll = "auto"`：
  - `"auto"`：垂直/水平方向平滑滚动使元素居中，回到列表顶部区间自动吸顶露出页面头图与标题；
  - `"center"` / `"nearest"` / `"top"` / `"none"`：按需覆写；若容器不可滚动（如全屏首页、固定工具栏），为父容器标注 `data-tv-scroll="none"`。
- 滚动容器必须使用 `<TVScrollView direction="vertical" | "horizontal" maskTop?>`，确保真实 `overflow: auto` 节点能被滚动引擎识别，同时避免把焦点误滚动进 `overflow: hidden` 裁剪祖先。

### 2.3 页面栈、后台保活与 AI 状态隔离
- **多页面导航必须使用 `<TVNavigationStack>` + `useNavigationStack`**，严禁使用 `if (detail) return <Detail />` 条件卸载返回：
  - 下层页面退栈保活时保留 DOM、滚动位置与焦点历史，返回上层秒级复原；
  - 视频播放器等需要底层透视的场景，`<TVNavigationStack>` 自动保持透明层叠而无需不透明遮罩。
- **后台挂起保活**：`useAIContext`、`useAIAction`、`useRemoteProfile`、`useBack` 等 Hook 在应用退居后台（`AppActiveCtx === false`）时自动暂停生效，回到前台自动恢复，无需应用层手动判断。

### 2.4 状态存储（`createAppStore` / `useAppStore`）与错误沙箱
应用持久化数据**禁止裸写零散 `localStorage` 键名**，统一使用：

```ts
import { createAppStore, useAppStore } from "@cora/sdk";

export const myStore = createAppStore("my-app-id", {
  favorites: [] as string[],
  history: [] as string[],
  sortOrder: "hot"
});

// 推荐：传入 selector 做切片订阅（shallowEqual），避免无关字段更新触发父树重渲染；setter 引用恒定
const [favorites, setStore] = useAppStore(myStore, (s) => s.favorites);
```

> 所有 React 与免编译 Web 应用均被宿主 `AppHost` 的 `AppErrorBoundary` 隔离包覆；单应用运行期抛错不会卸载系统桌面，而是展示独立恢复页并支持一键重载或退回桌面。

### 2.5 系统级后台音频会话（`AudioSession` / `useAudioSession` / `useAudioTime`）
所有音乐、电台、播客与有声读物应用**禁止自行裸持孤立 `<audio>`**，必须接入系统 `AudioSession` 托管生命周期，从而自动获得：
1. **真后台连续播放与 LRU 保活豁免**：退回桌面、进入屏保或切换至其他应用时不断流；`lifecycle.ts` 自动对当前发声的应用豁免 LRU 淘汰，用户切回 `now-playing` 路由秒级恢复。
2. **Apple tvOS 控制中心 & 屏保全局播控**：桌面右上角胶囊、`ControlCenter` 顶部正在播放卡片（支持上下首、播放/暂停、循环模式及点击直达 `{ route: "now-playing" }`）、极光屏保左下角曲目牌、`F8` / 硬件媒体键及 Cora AI `control_music` 自动接管当前音频会话。
3. **系统级 Audio Focus 仲裁**：
   - Cora TTS 语音伴侣说话时，`AudioSession` 自动平滑压低背景音乐音量（Ducking）并在结束后恢复；
   - `NativeBridge.player.open` 或页面 `<video>` 开始播片时，`AudioSession` 自动暂停后台音乐避免混音打架。

标准接入示例：

```ts
import { AudioSession, useAudioSession, useAudioTime } from "@cora/sdk";

// 1. 模块加载时向系统注册音频解析适配器（后台自动切下一首、补充推荐队列与解析时间轴歌词）
AudioSession.registerProvider("my-music-app", {
  appName: "我的音乐",
  resolveStream: async (track) => ({ url: await fetchStreamUrl(track.id) }),
  resolveLyrics: async (track) => await fetchParsedLyrics(track.id),
  onQueueNearEnd: async () => await fetchNextRadioTracks()
});

// 2. 启动播放队列并接入全屏正在播放舞台
await AudioSession.playQueue({ appId: "my-music-app", tracks, startIndex: 0 });
const audio = useAudioSession(); // 读取 currentTrack / isPlaying / lyrics / repeatMode
const liveTime = useAudioTime();  // 80ms 高精度实时进度（仅播控/歌词组件按需订阅）
```

### 2.6 标准视频播放与进度持久化（`<TVVideoPlayer>` / `usePlaybackProgress`）
所有直链影视、预告片与分集播放应用**禁止各处重复裸写 `<video>`、遥控器快进拦截、OSD 计时器及进度回写 `useEffect`**，统一复用对标 Apple tvOS `AVPlayerViewController` 的 `<TVVideoPlayer>` 原语（或在自定义底层引擎中使用 `usePlaybackProgress`）：

```tsx
import { TVVideoPlayer } from "@cora/sdk";

<TVVideoPlayer
  scopeId="my-player"
  src={streamUrl}
  mediaKey={episode.vid}
  title={episode.title}
  initialTimeSec={savedSec}
  onSaveProgress={(posSec, durSec) => saveHistory(episode.vid, posSec, durSec)}
  onExit={() => nav.pop()}
/>
```

- **自动音频互斥**：挂载时自动暂停系统 `AudioSession` 后台音乐，退出后释放；
- **防死循环进度节流**：内部使用 `usePlaybackProgress`（Ref 隔离 `onSave` 回调，每 5 秒/切集/退出时按至少 2 秒位移阈值回写一次）；
- **标准遥控交互**：内置左右 `±seekStepSec`、播放/暂停、倍速、清晰度循环、OSD 自动隐退及 `useRemoteProfile("nas.play")` 同步，同时支持传入 `gateOverlay` 与 `extraControls`（如选集抽屉）。

### 2.7 版权流媒体与 DRM 原生解码画布规范（`drmRequest` / `useDrmAuth` / `DrmProviderSpec`）

CoraOS 对视频播放实施严格的三层解码路由，开发者**严禁将存在商业 DRM 加密、私有 `cKey` 签名或 VIP 会员鉴权的版权视频应用跳转至第三方完整网页**（如 `v.qq.com` / `iqiyi.com` / `youku.com` 全站 DOM）：

| 场景类别 | 选型方案 | 典型代表 |
| :--- | :--- | :--- |
| 无加密直链 / 预告片 / 公开流 | `<TVVideoPlayer src={url} />` | 豆瓣电影预告片 |
| 本地 / NAS 高码率原盘 · 杜比视界 · 源码直通 | `NativeBridge.player`（`mpv` 硬解管线） | NAS 影院 |
| **商业版权 / VIP / EME DRM 流媒体（强制规范）** | **`<TVVideoPlayer drmRequest={...} />` + `useDrmAuth(provider)` + `DrmProviderSpec`** | **腾讯视频（后续爱奇艺、优酷、芒果 TV 等同类应用同此规范）** |

#### 强制架构红线
1. **原生 UI 与网页解耦**：片库浏览、搜索、详情页、选集抽屉、观看历史、追剧片单与播控 OSD 必须 100% 由 `@cora/sdk` 原生组件承担；**禁止**在原生应用中再跳进平台完整网页或维护整页 `Adapters/*-vip/` 遮罩脚本。
2. **第一方纯黑同源解码画布（`CrossHost` 宿主侧 `DrmProviderSpec`）**：
   - 在 [drmProviders.ts](../CrossHost/src/player/drmProviders.ts) 注册 `DrmProviderSpec`，由 `DrmKernelEngine` 通过 Chromium CDP 在 `https://<provider-origin>/__cora_drm_kernel__` 注入仅含 `#000000` `<div id="player">` 与平台官方播放器 SDK 的无界面壳页面。
   - 保留第一方 Origin、本地 `session.defaultSession` VIP Cookie、WASM 防盗链签名与 EME CDM 解密链路，并垫在透明主窗口之下渲染；`<TVVideoPlayer>` 通过引用计数 `acquireUnderlaySurface()` 自动穿透显示底层高清画面。
3. **纯粹官方扫码授权浮层（`useDrmAuth(provider)`）**：
   - 仅加载登录脚本渲染扫码授权弹窗（`/__cora_drm_auth__`），禁止渲染网页推荐流与导航栏；
   - 登录完成刷盘 Cookie 后自动关闭浮层，若当前正在试看正片则原地携带续播进度热重载解封完整 VIP 剧集。

标准接入示例（以新接入爱奇艺 / 优酷等版权平台为例）：

```tsx
import { isNativeHost, TVButton, TVVideoPlayer, useDrmAuth } from "@cora/sdk";

// 1. 宿主 CrossHost/src/player/drmProviders.ts 调用 registerDrmProvider({ id: "youku", ... })
// 2. 应用层读取扫码登录态，一键呼出纯扫码浮层（零网页跳转）
const vipAuth = useDrmAuth("qqvideo");

// 3. 播控舞台直传 drmRequest，自动接管底层解码画布、选集与清晰度切换
<TVVideoPlayer
  scopeId="copyright-player"
  drmRequest={
    isNativeHost()
      ? { provider: "qqvideo", mediaId: episode.vid, collectionId: cover.cid, quality: defn, startSeconds: savedSec }
      : undefined
  }
  mediaKey={episode.vid}
  title={episode.title}
  topRightActions={
    <TVButton onSelect={() => void vipAuth.openLogin()}>
      {vipAuth.status.loggedIn ? "VIP 已登录" : "扫码登录 VIP"}
    </TVButton>
  }
  onSaveProgress={(pos, dur) => saveHistory(episode.vid, pos, dur)}
  onExit={() => nav.pop()}
/>
```

### 2.8 标准 UI 原语清单
尽量直接复用 SDK 原语，禁止各应用重复拷贝封装 `SettingsRow` / `Field` / `TabBar`：
- 容器与滚动：`<TVScrollView>`、`<TVNavigationStack>`、`<Shelf>`、`<PosterGrid columns={4|5|6}>`、`<Sheet>`
- 媒体舞台：`<TVVideoPlayer>`（支持直链 `src` 与版权 `drmRequest`）、`useDrmAuth`、`usePlaybackProgress`、`AudioSession` / `useAudioSession`
- 按钮与卡片：`<TVButton>`、`<Poster>`、`<TVCard>`、`<TVTabs>`、`<ProgressBar>`
- 表单与 tvOS 列表：`<TVTextField layout="stacked"|"inline">`、`<TVSection>`、`<TVListRow>`、`<TVToggleRow>`、`<TVCycleRow>`

### 2.9 Manifest 与 AI 工具契约
无论系统应用或开发期外部应用，均放在 `src/<system-apps|external-apps>/<app-id>/` 并注册至 [system-apps/index.ts](../TVWebUI/src/system-apps/index.ts) 或 [external-apps/index.ts](../TVWebUI/src/external-apps/index.ts)：

```ts
import type { ReactAppManifest } from "@cora/sdk";

export const manifest: ReactAppManifest = {
  id: "my-external-app",
  tier: "external",
  category: "影音娱乐",
  kind: "react",
  name: "我的应用",
  description: "一句话介绍。",
  tint: "#0A84FF",
  icon: { layers: [{ src: bg, depth: 0 }, { src: front, depth: 1 }] },
  entry: () => import("./App"),
  ai: {
    summary: "向 Cora AI 说明该应用能做什么。",
    getState: () => myStore.get(),
    tools: [
      {
        name: "search_items",
        description: "供 Cora AI 调用的技能",
        parameters: {
          query: { type: "string", description: "关键词", required: true }
        },
        handler(args, ctx) {
          ctx.launch({ route: "search", params: { query: String(args.query || "") } });
          return { ok: true };
        }
      }
    ]
  }
};
```

---

## 3. 运行时外部可安装 Web TVOS 应用规范（`Apps/<app-id>/`）

第三方或 AI 生成的免编译应用包放入仓库根目录 `Apps/<app-id>/`，在应用商店点击刷新即可加载：

```
Apps/my-tv-app/
├─ app.json       # 应用清单：id, name, description, tint, entry, icon
├─ icon.svg       # 5:3 图标（800×480）
└─ index.html     # 应用入口，宿主自动注入 window.CoraApp v2 SDK
```

`window.CoraApp` v2 已内置 **2D 空间导航与双向视口自动滚动**：
- HTML 中交互元素只需添加 `data-cora-focusable` 与 `data-cora-label="可读名称"`，使用 `calc(N * var(--u))` 排版；
- JS 通过 `window.CoraApp.storage.load()` / `.save(data)` 读写独立存储、`window.CoraApp.setContext()` / `.registerTool()` 暴露 AI 能力、`window.CoraApp.launchApp(id, route, params)` 联动其它应用。

---

## 4. Web 频道适配器规范（`Adapters/` + `TVWebUI/src/external-apps/<id>/`）

频道脚本（如 `Adapters/bilibili/adapter.js`）运行在 `CoraCore` / `CoraAdapterKit` 之上，通过 `Core.registerAIHandler(async (tool, args) => ...)` 暴露频道级动作，并在 `TVWebUI/src/external-apps/<id>/manifest.ts` 声明外部应用的图标与 AI 工具契约。

---

## 5. 开发调试与合规校验

```bash
./start.sh --dev            # 原生宿主 + Vite HMR
cd TVWebUI && npm run dev   # 只调 UI
cd TVWebUI && npm test      # Vitest 单元测试（含 SDK v2、焦点引擎与双层规范校验）
cd TVWebUI && npm run build # tsc -b 严格模式 + Vite 构建
cd CrossHost && npm run build
./cora status               # 通过原生 CLI 检查运行状态
```
