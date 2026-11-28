# CoraOS Marketplace Source & App Package Protocol (`v1` / `v2`)

CoraOS uses an open, decentralized **Market Source Protocol** (`coraos.market.v1`) paired with an extensible **App Package Manifest** (`coraos.app.v1` / `coraos.app.v2`). Any developer or community can host a static public HTTPS JSON URL (for example on GitHub Raw, jsDelivr, or GitHub Pages) as a market source, and distribute open-source TV applications as standalone Git repositories prefixed with `coratvos-<app-id>`.

---

## 1. Market Source Registry (`coraos.market.v1`)

A Market Source is any public HTTPS URL returning JSON matching the `coraos.market.v1` schema (for example: `https://raw.githubusercontent.com/xpfyg/coratvos-market/main/registry.json`).

### Top-Level Fields

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `schema` | `"coraos.market.v1"` | Yes | Protocol schema identifier. |
| `id` | `string` | Yes | Kebab-case unique identifier of this market source (e.g. `"coratvos-official-community"`). |
| `name` | `string` | Yes | Display name of the market source. |
| `description` | `string` | No | Short summary shown in App Store. |
| `maintainer` | `string` | No | Organization or maintainer name. |
| `homepage` | `string` | No | Source repository or website URL. |
| `updatedAt` | `string` | No | ISO-8601 timestamp (`YYYY-MM-DDTHH:mm:ssZ`). |
| `i18n` | `Record<Locale, { name?: string; description?: string }>` | No | Localized overrides (`zh-CN`, `zh-TW`, `en`, `ja`). |
| `apps` | `MarketAppEntry[]` | Yes | List of distributable applications. |

### `MarketAppEntry` Fields

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `id` | `string` | Yes | Kebab-case unique app ID (`[a-z0-9-]`), matches `app.json#id`. |
| `name` | `string` | Yes | App title (recommended ≤ 6 CJK chars / ≤ 14 ASCII chars). |
| `description` | `string` | Yes | Concise 1-sentence description for App Store cards. |
| `category` | `string` | No | Display category badge (e.g. `Streaming`, `Music`, `Discovery`). |
| `version` | `string` | Yes | SemVer string (e.g. `"1.1.0"`). Used for update comparison. |
| `author` | `string` | No | Author / maintainer name. |
| `license` | `string` | No | SPDX identifier (e.g. `"GPL-3.0-or-later"`, `"MIT"`). |
| `tint` | `string` | No | Hex accent color (e.g. `"#FB7299"`). |
| `iconUrl` | `string` | No | Fallback icon URL (SVG/PNG). |
| `iconLayers` | `Array<{ src: string; depth: number }>` | No | Multi-layer parallax tvOS icon URLs (`depth`: `0` background to `1.25` foreground). |
| `runtime` | `"cora-react" \| "web-channel" \| "web-app"` | Yes | Runtime architecture of the app package. |
| `gitUrl` | `string` | Yes | Public Git repository URL (e.g. `"https://github.com/xpfyg/coratvos-bilibili.git"`). |
| `repoUrl` | `string` | No | Browsable repository homepage (e.g. `"https://github.com/xpfyg/coratvos-bilibili"`). |
| `branch` | `string` | No | Git branch / tag to install from (defaults to `"main"`). |
| `downloadUrl` | `string` | No | Direct `.tar.gz` archive URL used as fast HTTPS fallback when `git` is unavailable. Auto-derived from GitHub `gitUrl` via `codeload.github.com` when omitted. |
| `minSystemVersion` | `string` | No | Minimum compatible CoraOS version (e.g. `"3.0.0"`). |
| `i18n` | `Record<Locale, { name?: string; description?: string; category?: string }>` | No | Localized metadata per UI language. |

---

## 2. App Package Manifest (`app.json`, `coraos.app.v2` / `v1`)

Every standalone `coratvos-*` repository MUST include an `app.json` at repository root and commit ready-to-run artifacts (`dist/`, `adapter/`, `server/`) so end-users can install directly over Git/HTTPS without running a local toolchain. `coraos.app.v2` is backwards-compatible with `coraos.app.v1`.

```jsonc
{
  "schema": "coraos.app.v2",
  "id": "my-media-app",
  "name": "Example Media",
  "description": "Zero-coupling CoraOS plugin app",
  "category": "Streaming",
  "version": "1.1.0",
  "author": "xpfyg",
  "license": "GPL-3.0-or-later",
  "tint": "#1684FC",
  "runtime": "cora-react", // or "web-channel" | "web-app"
  "capabilities": ["music-player"],
  "mediaProxy": {
    "imageHosts": ["cdn.example.com"],
    "mediaHosts": ["stream.example.com"],
    "headers": {
      "User-Agent": "Mozilla/5.0 ...",
      "Referer": "https://example.com/"
    },
    "defaultMediaMime": "video/mp4"
  },
  "serverEntry": "server/index.cjs",
  "drmProvider": "server/drmProvider.cjs",
  "icon": "assets/bg.svg",
  "iconLayers": [
    { "src": "assets/bg.svg", "depth": 0 },
    { "src": "assets/front.svg", "depth": 1 }
  ],
  "i18n": {
    "en": { "name": "Example Media", "category": "Streaming", "description": "..." }
  }
}
```

### Runtime Types

#### A. `"cora-react"` (Native CoraOS React + `@cora/sdk` ESM Package)
- `entry`: Relative path to ES module bundle (e.g. `"dist/bundle.js"`).
- `style`: Optional relative path to stylesheet (e.g. `"dist/style.css"`).
- `bundle.js` default-exports or named-exports `manifest: ReactAppManifest` (`kind: "react"`, `entry: () => Promise.resolve({ default: App })`, optional `topShelf`, optional `ai`).
- Host `TVWebUI` injects `globalThis.__CORA_RUNTIME__` (`React`, `ReactDOM`, `jsxRuntime`, `MotionReact`, `CoraSDK`), allowing standalone React apps to share `FocusEngine`, `AudioSession`, `useDrmAuth`, and `AppAIRegistry` without bundling duplicate runtimes.

#### B. `"web-channel"` (Electron `WebContentsView` + Adapter Injection)
- `channel`:
  - `url`: Target streaming URL (e.g. `"https://www.bilibili.com"`).
  - `userAgent`: `"smart-tv"` | `"desktop"` (default `"desktop"`).
  - `allowedHosts`: Optional hostname allowlist.
  - `allowedPathPrefixes`: Optional pathname allowlist prefixes.
  - `playPathPrefixes`: Pathname prefixes identifying video playback pages (e.g. `["/video/", "/bangumi/play/"]`) for neutral `"media.play"` / `"media.browse"` scene detection.
  - `sceneHint`: Neutral initial scene (`"media.browse" | "media.play" | "web.tv" | "web.generic"`).
  - `backBehavior`: `"play-to-home"` (return to channel home when inside `playPathPrefixes`, otherwise exit to CoraOS launcher) | `"history"` (default).
  - `preloadIsolation`: Optional `boolean` for zero-flash early CSS isolation (`cora-tv-isolated`) in `preload-channel.ts`.
  - `searchUrlTemplate`: Optional template for generic search redirect (`https://so.example.com/q_{query}`).
  - `adapterCss` / `adapterJs`: Relative paths inside package or `"generic"` for generic fallback adapter.
  - `accentHex` / `secondaryHex` / `symbolName`: Theme metadata for mobile remotes & Switcher cards.
- `topShelfEntry`: Optional ES module exporting `provider` (`TopShelfProvider`).
- `ai`: Optional `{ summary, tools }` specification forwarded to `coraAgent`.

#### C. `"web-app"` (Sandboxed HTML5 App Package)
- `entry`: HTML entry point relative to package root (e.g. `"index.html"`).
- Rendered in `InstalledAppStage` with `window.CoraApp` v2.0 (`storage`, `launchApp`, `setContext`, `registerTool`, `toast`, `exit`).

### Extensible Core Capabilities (`coraos.app.v2`)

1. **`capabilities?: string[]`**:
   - Declares semantic capabilities exposed to the OS shell without hardcoding app IDs (for example `"music-player"` enables CoraOS Control Center's idle music launcher button).
2. **`mediaProxy`**:
   - System core only includes TMDB/Fanart by default (`nas-cinema`). Any installed app needing hotlink-protected artwork caching (`/api/img-cache?url=...`) or Range media streaming (`/api/media-proxy?url=...`) declares its upstream domains (`imageHosts`, `mediaHosts`), optional `headers`, and `defaultMediaMime` (`"video/mp4"` | `"audio/mp4"`).
   - Both `CrossHost` proxy endpoints and `TVWebUI` `@cora/sdk` (`resolveCachedImageUrl` / `resolveProxiedMediaUrl`) dynamically synchronize these domain rules whenever apps are installed or uninstalled.
3. **`serverEntry?: string`**:
   - CommonJS module inside the package exporting `createAppService(ctx)` which returns `{ handleRequest(operation: string, params: Record<string, unknown>): Promise<unknown>, dispose?: () => void }`.
   - Host injects `ctx`: `{ appId, appDir, userDataDir, sessionFetch, cookies, safeStorage }`.
   - Reachable from WebUI (`POST /api/app-rpc/:appId`) and Web Channels (`window.coraChannelHost.invoke("app.rpc", { appId, operation, params })`).
4. **`drmProvider?: string`**:
   - CommonJS module inside the package exporting `drmProvider: DrmProviderSpec` (or `default`). Registered dynamically into `CrossHost` DRM kernel registry when the app is installed and unregistered on uninstall.

---

## 3. Neutral Remote & Linked Input Protocol (`v2`)

- **Neutral Scene Identifiers**:
  - `launcher`, `nas.browse`, `nas.play`, `game.browse`, `game.play`, `app.installed`, `settings`, `media.browse`, `media.play`, `web.tv`, `web.generic`.
- **Neutral Media Action Command**:
  - `{ type: "media", action: "tab" | "refresh" | "drawer" | "subtitle.toggle" | "subtitle.secondary" | "quality" | "like" | "triple", stringValue?, value? }` replaces legacy vendor-specific commands.
- **TV <-> Mobile Linked Text Input**:
  - Host broadcasts `ServerStateSnapshot.textInput`: `{ active: boolean, sessionId: string, label: string, placeholder: string, value: string, secure?: boolean }` whenever an editable field gains/loses focus or changes value on TV (`TVWebUI` or Web Channel).
  - Mobile controllers automatically pop up a native input sheet when `textInput.active === true`, stream edits live via `{ type: "text_input", action: "update" | "submit" | "dismiss", text?, target?: sessionId }`, and dismiss cleanly when finished.

---

## 4. Host Installation & Verification Lifecycle

1. User adds a market source HTTPS URL in **CoraOS -> App Store -> Add Market Source**.
2. `CrossHost` (`MarketService`) fetches & validates JSON (`schema === "coraos.market.v1"`), persisting added sources in `<userDataDir>/CoraOS/market_sources.json`.
3. When user clicks **Install / Update**, `CrossHost` downloads `<gitUrl>` via `git clone --depth 1 --branch <branch>` (or HTTPS `.tar.gz` fallback from `downloadUrl` / `codeload.github.com`) into a staging folder, verifies `app.json`, stamps `.cora-install.json`, and atomically swaps into `<userDataDir>/CoraOS/Apps/<app-id>/`.
4. `LocalControlServer` refreshes `/api/apps`, `ChannelViewManager`, and `AppPluginHost` (`serverEntry`, `drmProvider`, `mediaProxy`), pushing the updated `ServerStateSnapshot` to `TVWebUI` and mobile remotes.
