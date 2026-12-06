import {
  isUiSoundEnabled,
  playWebUiSound,
  type PlayTvSoundOptions,
  type TVSoundKind,
} from "../prefs/systemPrefs";
import type {
  AerialCacheSummary,
  AerialPlaylistResponse,
  AerialSceneItem,
  AIChatMessage,
  AIConfigSnapshot,
  AIConfigUpdate,
  AIStreamEvent,
  AirplayStatusInfo,
  CompanionConfigSnapshot,
  CompanionConfigUpdate,
  CompanionMood,
  CompanionTrigger,
  CoraCloudPairSession,
  CoraCloudStatus,
  DlnaCastStatePayload,
  DlnaStatusInfo,
  DrmAuthStatus,
  DrmKernelTick,
  DrmMediaRequest,
  TTSProvider,
  DisplayModeInfo,
  ExternalDriveInfo,
  FallbackVideoDirective,
  GameManifestItem,
  GamepadLayoutMode,
  HostChannelLifecycleInfo,
  HostLifecycleSnapshot,
  HardwareSpecsInfo,
  InstalledAppEntry,
  MarketAppEntry,
  MarketSourcesPayload,
  StoredMarketSource,
  NativeAudioFilterOptions,
  NativeAudioTrack,
  NativePlayerTick,
  NativePlayerTrack,
  NativeSubtitleOption,
  NetworkDiagnosticsInfo,
  NetworkQualityInfo,
  OpenPlayerOptions,
  RemoteCommand,
  RuntimeDepInfo,
  SpeedTestResult,
  SystemLogEntry,
  SystemStatusSnapshot,
  TVSystemPrefs,
  UIRpcRequest,
  UpdateCheckResult,
  OtaProgressSnapshot
} from "./types";

export type {
  AerialCacheSummary,
  AerialPlaylistResponse,
  AerialSceneItem,
  AIChatMessage,
  AIConfigSnapshot,
  AIConfigUpdate,
  AIProviderType,
  AIVisionMode,
  AIStreamEvent,
  AIToolTrace,
  AirplayStatusInfo,
  ConnectedPlayerInfo,
  DisplayModeInfo,
  DlnaCastStatePayload,
  DlnaStatusInfo,
  ExternalDriveInfo,
  FallbackVideoDirective,
  GameManifestItem,
  GamepadButtonName,
  GamepadLayoutMode,
  HostChannelLifecycleInfo,
  HostLifecycleSnapshot,
  HardwareSpecsInfo,
  InstalledAppEntry,
  MarketAppEntry,
  MarketAppRuntime,
  MarketSourcesPayload,
  StoredMarketSource,
  NativeAudioFilterOptions,
  NativeAudioTrack,
  NativePlayerTick,
  NativePlayerTrack,
  NativeSubtitleOption,
  NetworkDiagnosticsInfo,
  NetworkQualityInfo,
  OpenPlayerOptions,
  RemoteCommand,
  RuntimeDepInfo,
  SpeedTestResult,
  SystemLogEntry,
  SystemStatusSnapshot,
  SystemStorageInfo,
  TVSystemPrefs,
  TVUserProfile,
  TvosOsAdminStatus,
  UIRpcRequest,
  UpdateCheckResult,
  OtaProgressSnapshot,
  OtaUpdateStage,
  CompanionConfigSnapshot,
  CompanionConfigUpdate,
  CompanionMood,
  CompanionTrigger,
  CoraCloudPairSession,
  CoraCloudStatus,
  DrmAuthStatus,
  DrmKernelTick,
  DrmMediaRequest,
  TTSProvider
} from "./types";

interface ElectronCoraHost {
  postMessage: (msg: Record<string, unknown>) => void;
  onRemote?: (fn: (cmd: RemoteCommand) => void) => () => void;
  onPlayerTick?: (fn: (tick: NativePlayerTick) => void) => () => void;
  onDrmTick?: (fn: (tick: DrmKernelTick) => void) => () => void;
  onDrmAuth?: (fn: (status: DrmAuthStatus) => void) => () => void;
  invokeChannelRpc?: (payload: Record<string, unknown>) => Promise<Record<string, unknown>>;
  onLocalFolder?: (fn: (folder: { name: string; path: string }) => void) => () => void;
  onFallbackVideo?: (fn: (dir: FallbackVideoDirective) => void) => () => void;
  onAIEvent?: (fn: (ev: AIStreamEvent) => void) => () => void;
  onUIRpcRequest?: (fn: (req: UIRpcRequest) => void) => () => void;
  sendUIRpcResponse?: (resp: { reqId: string; result?: unknown; error?: string }) => void;
}

declare global {
  interface Window {
    coraHost?: ElectronCoraHost;
    __CORA_ON_REMOTE__?: (cmd: RemoteCommand) => void;
    __CORA_ON_PLAYER_TICK__?: (tick: NativePlayerTick) => void;
    __CORA_ON_LOCAL_FOLDER__?: (folder: { name: string; path: string }) => void;
    __CORA_FALLBACK_VIDEO__?: (dir: FallbackVideoDirective) => void;
    __CORA_ON_AI_EVENT__?: (ev: AIStreamEvent) => void;
  }
}

type RemoteListener = (cmd: RemoteCommand) => void;
type TickListener = (tick: NativePlayerTick) => void;
type DrmTickListener = (tick: DrmKernelTick) => void;
type DrmAuthListener = (status: DrmAuthStatus) => void;
type FolderListener = (folder: { name: string; path: string }) => void;
type FallbackListener = (dir: FallbackVideoDirective) => void;
type AIEventListener = (ev: AIStreamEvent) => void;
type UIRpcHandler = (req: UIRpcRequest) => Promise<unknown> | unknown;

const remoteListeners = new Set<RemoteListener>();
const tickListeners = new Set<TickListener>();
const drmTickListeners = new Set<DrmTickListener>();
const drmAuthListeners = new Set<DrmAuthListener>();
const folderListeners = new Set<FolderListener>();
const fallbackListeners = new Set<FallbackListener>();
const aiEventListeners = new Set<AIEventListener>();
let uiRpcHandler: UIRpcHandler | null = null;
let lastVolumePassthrough = false;

const emitRemote = (cmd: RemoteCommand) => {
  if (cmd.type === "volume_hud" && typeof cmd.passthrough === "boolean") {
    lastVolumePassthrough = cmd.passthrough;
  }
  if (cmd.type === "ui_sound") {
    const rawKind = String((cmd as unknown as { kind?: string }).kind || "focus");
    const kind: TVSoundKind =
      rawKind === "select" ||
      rawKind === "back" ||
      rawKind === "boundary" ||
      rawKind === "toggle_on" ||
      rawKind === "toggle_off" ||
      rawKind === "launch" ||
      rawKind === "ai"
        ? rawKind
        : "focus";
    const dir = (cmd as unknown as { dir?: PlayTvSoundOptions["dir"] }).dir;
    NativeBridge.sound(kind, dir ? { dir } : undefined);
    return;
  }
  for (const fn of remoteListeners) fn(cmd);
};
let latestPlayerTick: NativePlayerTick = {
  isActive: false,
  isPlaying: false,
  paused: true,
  isBuffering: false,
  buffering: false,
  currentTime: 0,
  position: 0,
  duration: 0,
  playbackRate: 1,
  rate: 1,
  isBoosting2x: false,
  audioTracks: [],
  selectedAudioTrack: 0,
  tracks: [],
  subtitleTracks: [],
  selectedSubtitleTrack: "no",
  subDelay: 0,
  audioFilter: { nightMode: false, dialogueEnhance: false }
};

const emitTick = (tick: NativePlayerTick) => {
  latestPlayerTick = tick;
  for (const fn of tickListeners) fn(tick);
};
const emitDrmTick = (tick: DrmKernelTick) => {
  for (const fn of drmTickListeners) fn(tick);
};
const emitDrmAuth = (status: DrmAuthStatus) => {
  for (const fn of drmAuthListeners) fn(status);
};
const emitFolder = (folder: { name: string; path: string }) => {
  for (const fn of folderListeners) fn(folder);
};
const emitFallback = (dir: FallbackVideoDirective) => {
  for (const fn of fallbackListeners) fn(dir);
};
const emitAIEvent = (ev: AIStreamEvent) => {
  for (const fn of aiEventListeners) fn(ev);
};

if (typeof window !== "undefined") {
  window.__CORA_ON_REMOTE__ = emitRemote;
  window.__CORA_ON_PLAYER_TICK__ = emitTick;
  window.__CORA_ON_LOCAL_FOLDER__ = emitFolder;
  window.__CORA_FALLBACK_VIDEO__ = emitFallback;
  window.__CORA_ON_AI_EVENT__ = emitAIEvent;

  window.coraHost?.onRemote?.(emitRemote);
  window.coraHost?.onPlayerTick?.(emitTick);
  window.coraHost?.onDrmTick?.(emitDrmTick);
  window.coraHost?.onDrmAuth?.(emitDrmAuth);
  window.coraHost?.onLocalFolder?.(emitFolder);
  window.coraHost?.onFallbackVideo?.(emitFallback);
  window.coraHost?.onAIEvent?.(emitAIEvent);
  window.coraHost?.onUIRpcRequest?.(async (req) => {
    try {
      const result = uiRpcHandler ? await uiRpcHandler(req) : null;
      window.coraHost?.sendUIRpcResponse?.({ reqId: req.reqId, result });
    } catch (err) {
      window.coraHost?.sendUIRpcResponse?.({
        reqId: req.reqId,
        error: err instanceof Error ? err.message : String(err)
      });
    }
  });
}

/** 是否运行在 CoraOS 跨平台原生宿主中 */
export const isNativeHost = (): boolean => typeof window !== "undefined" && !!window.coraHost;

function postNative(type: string, payload: Record<string, unknown> = {}) {
  if (typeof window === "undefined") return;
  const msg = { type, ...payload };
  window.coraHost?.postMessage(msg);
}

export type RemoteScene =
  | "launcher"
  | "nas.browse"
  | "nas.play"
  | "game.browse"
  | "game.play"
  | "app.installed"
  | "settings";

export interface RemoteSyncParams {
  scene: RemoteScene;
  activeAppName: string;
  activeGameId?: string | null;
  gamepadLayout?: GamepadLayoutMode;
  player?: {
    title?: string;
    duration?: number;
    currentTime?: number;
    paused?: boolean;
    subtitlesEnabled?: boolean;
  };
  webdavServers?: Array<{ id: string; name: string; baseURL: string; username: string }>;
}

const videoOpenListeners = new Set<() => void>();

function postPlayerCommand(action: string, payload: Record<string, unknown> = {}) {
  if (isNativeHost()) {
    postNative(`nativePlayer.${action}`, payload);
    return;
  }
  if (typeof fetch === "function") {
    void fetch("/api/player/command", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action, ...payload })
    }).catch(() => {});
  }
}

export const NativeBridge = {
  sound(kind: TVSoundKind = "focus", opts?: PlayTvSoundOptions) {
    if (!isUiSoundEnabled()) return;
    playWebUiSound(kind, opts);
    postNative("sound", opts?.dir ? { kind, dir: opts.dir } : { kind });
  },

  openExternalChannel(channelId: string, targetUrl?: string) {
    postNative("openExternalChannel", targetUrl ? { channelId, targetUrl } : { channelId });
  },

  toggleFullscreen() {
    postNative("toggleFullscreen");
  },

  pickLocalFolder() {
    postNative("pickLocalFolder");
  },

  sendHostKeyEvent(ev: { type: "keyDown" | "keyUp"; keyCode: string }) {
    postNative("sendHostKeyEvent", ev);
  },

  reportFallbackTelemetry(payload: {
    isActive: boolean;
    isPlaying: boolean;
    isBuffering: boolean;
    currentTime: number;
    duration: number;
    playbackRate: number;
    isBoosting2x: boolean;
    error?: string | null;
  }) {
    postNative("fallbackPlayer.telemetry", payload);
  },

  /** 底层 mpv / ffmpeg 硬解播放器 */
  player: {
    open(urlOrOptions: string | OpenPlayerOptions, authHeader?: string, startSeconds = 0) {
      for (const fn of videoOpenListeners) {
        try {
          fn();
        } catch {
          /* ignore */
        }
      }
      const opts: OpenPlayerOptions =
        typeof urlOrOptions === "string"
          ? { url: urlOrOptions, authHeader: authHeader || undefined, startSeconds }
          : {
              ...urlOrOptions,
              startSeconds:
                typeof urlOrOptions.startSeconds === "number" ? urlOrOptions.startSeconds : startSeconds
            };
      if (isNativeHost()) {
        postNative("nativePlayer.open", {
          ...opts,
          authHeader: opts.authHeader || "",
          startSeconds: opts.startSeconds ?? 0
        });
      } else if (typeof fetch === "function") {
        void fetch("/api/player/open", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(opts)
        }).catch(() => {});
      }
    },
    onOpen(fn: () => void): () => void {
      videoOpenListeners.add(fn);
      return () => {
        videoOpenListeners.delete(fn);
      };
    },
    togglePlay() {
      postPlayerCommand("togglePlay");
    },
    seek(time: number) {
      postPlayerCommand("seek", { time });
    },
    seekDelta(delta: number) {
      postPlayerCommand("seekDelta", { delta });
    },
    setRate(rate: number) {
      postPlayerCommand("setRate", { rate });
    },
    setHold2x(active: boolean) {
      postPlayerCommand("setHold2x", { active });
    },
    selectAudio(index: number) {
      postPlayerCommand("selectAudio", { index });
    },
    addSubtitle(sub: NativeSubtitleOption) {
      if (isNativeHost()) {
        postNative("nativePlayer.addSubtitle", { ...sub });
      } else if (typeof fetch === "function") {
        void fetch("/api/player/command", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "addSubtitle", sub })
        }).catch(() => {});
      }
    },
    setSubtitleTrack(trackId: number | "no") {
      postPlayerCommand("setSubtitleTrack", { trackId });
    },
    setSubtitleDelay(seconds: number) {
      postPlayerCommand("setSubtitleDelay", { seconds });
    },
    setAudioFilter(filter: NativeAudioFilterOptions) {
      postPlayerCommand("setAudioFilter", {
        filter,
        nightMode: Boolean(filter?.nightMode),
        dialogueEnhance: Boolean(filter?.dialogueEnhance)
      });
    },
    stop() {
      postPlayerCommand("stop");
    },
    async getStatus(): Promise<NativePlayerTick> {
      if (isNativeHost()) {
        try {
          const res = await window.coraHost?.invokeChannelRpc?.({ action: "player.getStatus" });
          const status = res?.status as NativePlayerTick | undefined;
          if (status && typeof status === "object") {
            latestPlayerTick = status;
            return status;
          }
        } catch {
          /* fallback to cached tick */
        }
        return latestPlayerTick;
      }
      if (typeof fetch === "function") {
        try {
          const res = await fetch("/api/player/status");
          if (res.ok) {
            const data = (await res.json()) as Record<string, unknown>;
            if (data && typeof data === "object" && typeof data.isActive === "boolean") {
              latestPlayerTick = data as unknown as NativePlayerTick;
              return latestPlayerTick;
            }
          }
        } catch {
          /* fallback to cached tick */
        }
      }
      return latestPlayerTick;
    }
  },

  /** 版权流媒体第一方 DRM 解码底层画布与官方扫码授权会话 */
  drm: {
    open(req: DrmMediaRequest) {
      for (const fn of videoOpenListeners) {
        try {
          fn();
        } catch {
          /* ignore */
        }
      }
      postNative("drmPlayer.open", {
        provider: req.provider,
        mediaId: req.mediaId,
        collectionId: req.collectionId || "",
        quality: req.quality || "fhd",
        startSeconds: req.startSeconds || 0
      });
    },
    togglePlay() {
      postNative("drmPlayer.togglePlay");
    },
    seek(time: number) {
      postNative("drmPlayer.seek", { time });
    },
    seekDelta(delta: number) {
      postNative("drmPlayer.seekDelta", { delta });
    },
    setRate(rate: number) {
      postNative("drmPlayer.setRate", { rate });
    },
    setQuality(quality: string) {
      postNative("drmPlayer.setQuality", { quality });
    },
    stop() {
      postNative("drmPlayer.stop");
    },
    onTick(fn: DrmTickListener) {
      drmTickListeners.add(fn);
      return () => {
        drmTickListeners.delete(fn);
      };
    },
    async getAuthStatus(provider: string): Promise<DrmAuthStatus> {
      try {
        const res = await window.coraHost?.invokeChannelRpc?.({ action: "drm.authStatus", provider });
        if (res && typeof res === "object") {
          return {
            provider,
            loggedIn: Boolean(res.loggedIn),
            userId: typeof res.userId === "string" ? res.userId : undefined,
            nick: typeof res.nick === "string" ? res.nick : undefined,
            avatar: typeof res.avatar === "string" ? res.avatar : undefined,
            loginType: typeof res.loginType === "string" ? res.loginType : undefined,
            vipLabel: typeof res.vipLabel === "string" ? res.vipLabel : undefined
          };
        }
      } catch {
        /* ignore */
      }
      return { provider, loggedIn: false };
    },
    async openAuth(provider: string): Promise<{ ok: boolean; error?: string }> {
      try {
        const res = await window.coraHost?.invokeChannelRpc?.({ action: "drm.openAuth", provider });
        if (res && typeof res === "object") {
          return {
            ok: Boolean(res.ok),
            error: typeof res.error === "string" ? res.error : undefined
          };
        }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
      return { ok: false, error: "当前非 CoraOS 原生宿主环境" };
    },
    closeAuth() {
      postNative("drmPlayer.closeAuth");
    },
    async logout(provider: string): Promise<DrmAuthStatus> {
      try {
        const res = await window.coraHost?.invokeChannelRpc?.({ action: "drm.logout", provider });
        if (res && typeof res === "object") {
          return { provider, loggedIn: Boolean(res.loggedIn) };
        }
      } catch {
        /* ignore */
      }
      return { provider, loggedIn: false };
    },
    onAuthChange(fn: DrmAuthListener) {
      drmAuthListeners.add(fn);
      return () => {
        drmAuthListeners.delete(fn);
      };
    }
  },

  syncRemoteState(params: RemoteSyncParams) {
    postNative("syncState", {
      scene: params.scene,
      activeAppName: params.activeAppName,
      activeGameId: params.activeGameId ?? null,
      gamepadLayout: params.gamepadLayout,
      player: params.player || {},
      webdavServers: (params.webdavServers || []).map((s) => ({
        id: s.id,
        name: s.name,
        baseURL: s.baseURL,
        username: s.username
      }))
    });
  },

  /** CoraOS 可安装 Web 应用包管理（Apps/<id>/） */
  apps: {
    async listInstalled(): Promise<InstalledAppEntry[]> {
      try {
        const res = await fetch("/api/apps");
        if (!res.ok) return [];
        const data = (await res.json()) as { apps?: InstalledAppEntry[] };
        return Array.isArray(data.apps) ? data.apps : [];
      } catch {
        return [];
      }
    },
    openFolder() {
      postNative("openAppsFolder");
    },
    async uninstallPackage(appId: string): Promise<{ ok: boolean; error?: string }> {
      try {
        const res = await fetch(`/api/apps?id=${encodeURIComponent(appId)}`, { method: "DELETE" });
        return await res.json();
      } catch {
        return { ok: false, error: "卸载请求失败" };
      }
    }
  },

  /** 去中心化市场源协议（coraos.market.v1）：添加/刷新市场源并从 Git 仓库安装应用 */
  market: {
    async listSources(): Promise<MarketSourcesPayload> {
      try {
        const res = await fetch("/api/market/sources");
        if (!res.ok) return { officialUrl: "", sources: [] };
        return (await res.json()) as MarketSourcesPayload;
      } catch {
        return { officialUrl: "", sources: [] };
      }
    },
    async addSource(url: string): Promise<{
      ok: boolean;
      error?: string;
      officialUrl?: string;
      source?: StoredMarketSource;
      sources?: StoredMarketSource[];
    }> {
      const res = await fetch("/api/market/sources", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url })
      });
      return res.json();
    },
    async removeSource(id: string): Promise<{ ok: boolean; officialUrl?: string; sources?: StoredMarketSource[] }> {
      const res = await fetch(`/api/market/sources?id=${encodeURIComponent(id)}`, { method: "DELETE" });
      return res.json();
    },
    async refreshSources(id?: string): Promise<{ ok: boolean; officialUrl?: string; sources?: StoredMarketSource[] }> {
      const res = await fetch("/api/market/refresh", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(id ? { id } : {})
      });
      return res.json();
    },
    async installApp(spec: {
      sourceId?: string;
      app: MarketAppEntry;
    }): Promise<{
      ok: boolean;
      appId?: string;
      version?: string;
      method?: string;
      apps?: InstalledAppEntry[];
      error?: string;
    }> {
      const res = await fetch("/api/market/install", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(spec)
      });
      return res.json();
    }
  },

  /** Cora AI Agent 与系统级控制 */
  /** Cora 电视伴侣：主动互动触发、语音大模型播报（MiMo / 豆包）、长期记忆 */
  companion: {
    async getConfig(): Promise<CompanionConfigSnapshot> {
      const res = await fetch("/api/ai/companion/config");
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    },
    async saveConfig(patch: CompanionConfigUpdate): Promise<{ ok: boolean; config: CompanionConfigSnapshot }> {
      const res = await fetch("/api/ai/companion/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch)
      });
      return res.json();
    },
    async trigger(trigger: CompanionTrigger, context: Record<string, unknown> = {}): Promise<{ ok: boolean; text?: string; reason?: string }> {
      const res = await fetch("/api/ai/companion/trigger", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ trigger, context })
      });
      return res.json();
    },
    async tts(spec: {
      text: string;
      mood?: CompanionMood;
      purpose?: "reply" | "companion" | "test";
      provider?: TTSProvider;
    }): Promise<{ ok: boolean; mimeType?: string; base64?: string; error?: string; skipped?: boolean }> {
      const res = await fetch("/api/ai/tts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(spec)
      });
      return res.json();
    },
    async forgetMemory(): Promise<{ ok: boolean }> {
      const res = await fetch("/api/ai/memory/forget", { method: "POST" });
      return res.json();
    }
  },

  ai: {
    async getConfig(): Promise<AIConfigSnapshot> {
      const res = await fetch("/api/ai/config");
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    },
    async saveConfig(patch: AIConfigUpdate): Promise<{ ok: boolean; config: AIConfigSnapshot }> {
      const res = await fetch("/api/ai/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch)
      });
      return res.json();
    },
    async testConnection(patch?: AIConfigUpdate): Promise<{ ok: boolean; reply?: string; error?: string }> {
      const res = await fetch("/api/ai/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch || {})
      });
      return res.json();
    },
    async getHistory(): Promise<{ messages: AIChatMessage[]; running: boolean }> {
      const res = await fetch("/api/ai/history");
      if (!res.ok) return { messages: [], running: false };
      return res.json();
    },
    async clearHistory(): Promise<{ ok: boolean }> {
      const res = await fetch("/api/ai/clear", { method: "POST" });
      return res.json();
    },
    async sendMessage(
      text: string,
      opts?: { includeScreen?: boolean }
    ): Promise<{ ok: boolean; message?: AIChatMessage; error?: string }> {
      const res = await fetch("/api/ai/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text, includeScreen: opts?.includeScreen })
      });
      return res.json();
    },
    /** 边缘光状态：由统一系统级 HUD 同步到主窗口与所有原生 Web 频道覆盖层（不再内缩 WebContentsView） */
    setHudState(state: {
      visible: boolean;
      captureInput: boolean;
      phase?: "idle" | "listening" | "thinking" | "acting" | "speaking" | "error";
      echo?: string;
      lineText?: string;
      showInput?: boolean;
      needsKey?: boolean;
      remoteVoice?: string | null;
    }) {
      postNative("ai.hudState", { open: state.captureInput, ...state });
    },
    setHudOpen(open: boolean) {
      postNative("ai.hudState", { open, visible: open, captureInput: open });
    },
    async callChannelTool(
      channelId: string,
      tool: string,
      args: Record<string, unknown> = {}
    ): Promise<unknown> {
      const res = await fetch("/api/ai/channel-tool", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ channelId, tool, args })
      });
      return res.json();
    },
    onEvent(fn: AIEventListener) {
      aiEventListeners.add(fn);
      return () => {
        aiEventListeners.delete(fn);
      };
    }
  },

  /** 游戏工坊目录与自定义 JS/HTML5 游戏管理 */
  games: {
    async list(): Promise<GameManifestItem[]> {
      try {
        const res = await fetch("/api/games");
        if (!res.ok) return [];
        const data = (await res.json()) as { games?: GameManifestItem[] };
        return Array.isArray(data.games) ? data.games : [];
      } catch {
        return [];
      }
    },
    async addUrlGame(spec: {
      title?: string;
      url?: string;
      htmlContent?: string;
      fileName?: string;
      subtitle?: string;
      players?: string;
    }): Promise<GameManifestItem[]> {
      const res = await fetch("/api/games", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(spec)
      });
      const data = (await res.json().catch(() => ({}))) as { games?: GameManifestItem[]; error?: string };
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      return Array.isArray(data.games) ? data.games : [];
    },
    async removeGame(id: string): Promise<GameManifestItem[]> {
      const res = await fetch(`/api/games?id=${encodeURIComponent(id)}`, { method: "DELETE" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as { games?: GameManifestItem[] };
      return Array.isArray(data.games) ? data.games : [];
    },
    openFolder() {
      postNative("openGamesFolder");
    }
  },

  /** 跨平台 / Linux TVOS 系统硬件控制 */
  system: {
    async getStatus(refreshAudio = false): Promise<SystemStatusSnapshot> {
      const res = await fetch(refreshAudio ? "/api/system/status?refreshAudio=1" : "/api/system/status");
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    },
    async setAudioPassthrough(enabled: boolean): Promise<{ ok: boolean; audioPassthrough: boolean }> {
      const res = await fetch("/api/system/audio-passthrough", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled })
      });
      return res.json();
    },
    async selectAudioDevice(id: string): Promise<{ ok: boolean }> {
      const res = await fetch("/api/system/audio-device", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id })
      });
      return res.json();
    },
    async scanWifi(): Promise<SystemStatusSnapshot["wifi"]> {
      const res = await fetch("/api/system/wifi/scan", { method: "POST" });
      return res.json();
    },
    async connectWifi(ssid: string, password = ""): Promise<{ ok: boolean; error?: string }> {
      const res = await fetch("/api/system/wifi/connect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ssid, password })
      });
      return res.json();
    },
    async scanBluetooth(): Promise<SystemStatusSnapshot["bluetooth"]> {
      const res = await fetch("/api/system/bluetooth/scan", { method: "POST" });
      return res.json();
    },
    async setBluetoothPower(enabled: boolean): Promise<{ ok: boolean; powered?: boolean; error?: string }> {
      const res = await fetch("/api/system/bluetooth/power", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled })
      });
      return res.json();
    },
    async pairBluetooth(
      mac: string,
      action: "connect" | "disconnect" | "unpair"
    ): Promise<{ ok: boolean; error?: string }> {
      const res = await fetch("/api/system/bluetooth/pair", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mac, action })
      });
      return res.json();
    },
    async powerAction(action: "sleep" | "reboot" | "poweroff" | "fullscreen" | "quit"): Promise<{ ok: boolean }> {
      const res = await fetch("/api/system/power", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action })
      });
      return res.json();
    },
    async setVolume(spec: {
      volume?: number;
      delta?: number;
      toggleMute?: boolean;
    }): Promise<{ ok: boolean; volume: number; isMuted: boolean; passthrough?: boolean }> {
      const res = await fetch("/api/system/volume", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(spec)
      });
      const data = (await res.json()) as {
        ok: boolean;
        volume: number;
        isMuted: boolean;
        passthrough?: boolean;
      };
      if (res.ok && data?.ok && typeof data.volume === "number") {
        if (typeof data.passthrough === "boolean" || !isNativeHost()) {
          emitRemote({
            type: "volume_hud",
            volume: data.volume,
            isMuted: Boolean(data.isMuted),
            passthrough: typeof data.passthrough === "boolean" ? data.passthrough : lastVolumePassthrough
          });
        }
      }
      return data;
    },
    async savePrefs(prefs: Partial<TVSystemPrefs>): Promise<{ ok: boolean; prefs: TVSystemPrefs }> {
      const res = await fetch("/api/system/prefs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(prefs)
      });
      return res.json();
    },
    async clearCache(
      target: "artwork" | "negative_scrape"
    ): Promise<{ ok: boolean; freedBytes?: number; removedEntries?: number }> {
      const res = await fetch("/api/system/cache/clear", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ target })
      });
      return res.json();
    },
    async listDisplayModes(): Promise<DisplayModeInfo[]> {
      const res = await fetch("/api/system/display/modes");
      if (!res.ok) return [];
      const data = (await res.json()) as { modes?: DisplayModeInfo[] };
      return Array.isArray(data.modes) ? data.modes : [];
    },
    async setDisplayMode(spec: { width: number; height: number; refreshHz: number }): Promise<{ ok: boolean }> {
      const res = await fetch("/api/system/display/mode", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(spec)
      });
      return res.json();
    },
    async cecAction(action: "wake_tv" | "standby_tv"): Promise<{ ok: boolean }> {
      const res = await fetch("/api/system/cec/action", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action })
      });
      return res.json();
    },
    async listDrives(): Promise<ExternalDriveInfo[]> {
      const res = await fetch("/api/system/drives");
      if (!res.ok) return [];
      const data = (await res.json()) as { drives?: ExternalDriveInfo[] };
      return Array.isArray(data.drives) ? data.drives : [];
    },
    async addDriveToNas(spec: { name: string; path: string }): Promise<{ ok: boolean; alreadyExists?: boolean }> {
      const res = await fetch("/api/system/drives/add-to-nas", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(spec)
      });
      return res.json();
    },
    async mountSmb(spec: {
      url: string;
      username?: string;
      password?: string;
      addToNas?: boolean;
    }): Promise<{ ok: boolean; localPath?: string; name?: string; error?: string }> {
      const res = await fetch("/api/system/smb/mount", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(spec)
      });
      return res.json();
    },
    async getNetworkInfo(): Promise<NetworkDiagnosticsInfo> {
      const res = await fetch("/api/system/network-info");
      return res.json();
    },
    async configureNetwork(spec: {
      mode: "auto" | "manual";
      ipAddress?: string;
      prefixLength?: number;
      gateway?: string;
      dns?: string;
    }): Promise<{ ok: boolean; message: string }> {
      const res = await fetch("/api/system/network/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(spec)
      });
      return res.json();
    },
    async ejectDrive(path: string): Promise<{ ok: boolean; message: string }> {
      const res = await fetch("/api/system/drives/eject", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path })
      });
      return res.json();
    },
    async osAdminAction(spec: {
      action: "set_hostname" | "set_timezone" | "set_ssh" | "factory_reset";
      value?: string;
    }): Promise<{ ok: boolean; message: string }> {
      const res = await fetch("/api/system/os-admin", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(spec)
      });
      return res.json();
    },
    async runSpeedTest(): Promise<SpeedTestResult> {
      const res = await fetch("/api/system/speedtest", { method: "POST" });
      return res.json();
    },
    async getLogs(): Promise<SystemLogEntry[]> {
      const res = await fetch("/api/system/logs");
      if (!res.ok) return [];
      const data = (await res.json()) as { entries?: SystemLogEntry[] };
      return Array.isArray(data.entries) ? data.entries : [];
    },
    async clearLogs(): Promise<{ ok: boolean }> {
      const res = await fetch("/api/system/logs", { method: "DELETE" });
      return res.json();
    },
    async checkUpdate(mode?: "auto" | "app" | "os-slot"): Promise<UpdateCheckResult> {
      const qs = mode && mode !== "auto" ? `?mode=${encodeURIComponent(mode)}` : "";
      const res = await fetch(`/api/system/update/check${qs}`);
      return res.json();
    },
    async applyUpdate(mode?: "auto" | "app" | "os-slot"): Promise<{ ok: boolean; message: string }> {
      const qs = mode && mode !== "auto" ? `?mode=${encodeURIComponent(mode)}` : "";
      const res = await fetch(`/api/system/update/apply${qs}`, { method: "POST" });
      return res.json();
    },
    async startUpdate(
      mode?: "auto" | "app" | "os-slot"
    ): Promise<{ ok: boolean; async?: boolean; message?: string; progress?: OtaProgressSnapshot | null }> {
      const params = new URLSearchParams({ async: "1" });
      if (mode && mode !== "auto") params.set("mode", mode);
      const res = await fetch(`/api/system/update/apply?${params.toString()}`, { method: "POST" });
      return res.json();
    },
    async getUpdateProgress(): Promise<OtaProgressSnapshot> {
      const res = await fetch("/api/system/update/progress");
      return res.json();
    },
    async listDeps(): Promise<RuntimeDepInfo[]> {
      try {
        const res = await fetch("/api/system/deps");
        if (!res.ok) return [];
        const data = (await res.json()) as { deps?: RuntimeDepInfo[] };
        return Array.isArray(data.deps) ? data.deps : [];
      } catch {
        return [];
      }
    },
    async installDep(id: string): Promise<{
      ok: boolean;
      installedIds: string[];
      failedIds: string[];
      message: string;
      deps?: RuntimeDepInfo[];
    }> {
      const res = await fetch("/api/system/deps/install", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id })
      });
      return res.json();
    },
    async pickWallpaperFile(): Promise<{
      ok: boolean;
      canceled?: boolean;
      url?: string;
      kind?: "video" | "image";
      name?: string;
      sizeBytes?: number;
      error?: string;
    }> {
      const res = await fetch("/api/system/wallpaper/pick", { method: "POST" });
      return res.json();
    },
    async uploadWallpaperFile(file: File): Promise<{
      ok: boolean;
      url?: string;
      kind?: "video" | "image";
      name?: string;
      sizeBytes?: number;
      error?: string;
    }> {
      const res = await fetch(`/api/system/wallpaper/upload?name=${encodeURIComponent(file.name)}`, {
        method: "POST",
        headers: { "Content-Type": file.type || "application/octet-stream" },
        body: file
      });
      return res.json();
    },
    async clearWallpaperFile(): Promise<{ ok: boolean }> {
      const res = await fetch("/api/system/wallpaper", { method: "DELETE" });
      return res.json();
    }
  },

  /** 4K 航拍屏保与本地/NAS 视频目录缓存 */
  screensaver: {
    async getAerials(): Promise<AerialPlaylistResponse> {
      try {
        const res = await fetch("/api/screensaver/aerials");
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json();
      } catch {
        return {
          ok: false,
          memoryTier: "standard",
          networkOnline: typeof navigator !== "undefined" ? navigator.onLine !== false : true,
          lowBandwidthHint: false,
          cachingActive: false,
          dirs: [],
          cachedCount: 0,
          items: [],
          stats: {
            cachedCount: 0,
            cachedBytes: 0,
            localCount: 0,
            maxCacheBytes: 0,
            diskFreeBytes: null
          }
        };
      }
    },
    async refreshAerials(dirs?: string[]): Promise<AerialPlaylistResponse & { started?: boolean; skippedReason?: string }> {
      try {
        const res = await fetch("/api/screensaver/cache/refresh", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(dirs ? { force: true, dirs } : { force: true })
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json();
      } catch {
        return {
          ok: false,
          started: false,
          memoryTier: "standard",
          networkOnline: false,
          lowBandwidthHint: true,
          cachingActive: false,
          dirs: dirs ?? [],
          cachedCount: 0,
          items: [],
          stats: {
            cachedCount: 0,
            cachedBytes: 0,
            localCount: 0,
            maxCacheBytes: 0,
            diskFreeBytes: null
          }
        };
      }
    }
  },

  /** 无线投屏（DLNA MediaRenderer & UxPlay AirPlay） */
  casting: {
    async getStatus(): Promise<{ ok: boolean; dlna?: DlnaStatusInfo; airplay?: AirplayStatusInfo }> {
      try {
        const res = await fetch("/api/casting/status");
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json();
      } catch {
        return { ok: false };
      }
    },
    async reportDlnaState(payload: DlnaCastStatePayload): Promise<{ ok: boolean }> {
      try {
        const res = await fetch("/api/casting/dlna/state", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload)
        });
        return res.json();
      } catch {
        return { ok: false };
      }
    },
    async stopDlna(): Promise<{ ok: boolean }> {
      try {
        const res = await fetch("/api/casting/dlna/stop", { method: "POST" });
        return res.json();
      } catch {
        return { ok: false };
      }
    },
    async toggleService(
      service: "dlna" | "airplay",
      enabled: boolean,
      name?: string
    ): Promise<{ ok: boolean; dlna?: DlnaStatusInfo; airplay?: AirplayStatusInfo }> {
      try {
        const res = await fetch("/api/casting/toggle", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ service, enabled, name })
        });
        return res.json();
      } catch {
        return { ok: false };
      }
    }
  },

  /** Cora Cloud 官网账号：扫码绑定、一键激活 Pro 与云端 AI 网关免配 */
  cloud: {
    async getStatus(): Promise<CoraCloudStatus> {
      try {
        const res = await fetch("/api/cloud/status");
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json();
      } catch {
        return {
          loggedIn: false,
          cloudUrl: "https://coratvos.netlify.app",
          email: "",
          displayName: "",
          proPlan: "none",
          proExpiresAt: null,
          licenseKey: null,
          aiCreditsBalance: 0,
          aiCreditsUsed: 0,
          aiGatewayBaseURL: "",
          aiModel: "cora-omni",
          lastSyncedAt: 0
        };
      }
    },
    async startPairing(cloudUrl?: string): Promise<CoraCloudPairSession> {
      const res = await fetch("/api/cloud/pair/start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(cloudUrl ? { cloudUrl } : {})
      });
      return res.json();
    },
    async pollPairing(deviceSecret: string): Promise<{
      status: "pending" | "approved" | "expired" | "error";
      accountStatus?: CoraCloudStatus;
      error?: string;
    }> {
      const res = await fetch("/api/cloud/pair/poll", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ deviceSecret })
      });
      return res.json();
    },
    async login(spec: {
      email: string;
      password: string;
      cloudUrl?: string;
    }): Promise<{ ok: boolean; status?: CoraCloudStatus; error?: string }> {
      const res = await fetch("/api/cloud/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(spec)
      });
      return res.json();
    },
    async sync(): Promise<{ ok: boolean; status: CoraCloudStatus; error?: string }> {
      const res = await fetch("/api/cloud/sync", { method: "POST" });
      return res.json();
    },
    async logout(): Promise<{ ok: boolean; status: CoraCloudStatus }> {
      const res = await fetch("/api/cloud/logout", { method: "POST" });
      return res.json();
    }
  },

  /** tvOS 应用生命周期与内存水位监控 */
  lifecycle: {
    async getSnapshot(): Promise<HostLifecycleSnapshot> {
      try {
        const res = await fetch("/api/system/lifecycle");
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json();
      } catch {
        return { channels: [], hostMemoryMB: 0, systemFreeMB: 0, systemTotalMB: 0 };
      }
    },
    async killChannel(channelId: string): Promise<void> {
      postNative("lifecycle.killChannel", { channelId });
      try {
        await fetch("/api/system/lifecycle", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "kill", id: channelId })
        });
      } catch {
        /* ignore in standalone browser */
      }
    },
    async killAllChannels(): Promise<void> {
      postNative("lifecycle.killAll");
      try {
        await fetch("/api/system/lifecycle", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "kill_all" })
        });
      } catch {
        /* ignore */
      }
    }
  },

  /** 通过原生宿主做无 CORS 的 HTTP / WebDAV PROPFIND 代理 */
  async proxyFetch(spec: {
    url: string;
    method?: string;
    headers?: Record<string, string>;
    body?: string;
  }): Promise<{ ok: boolean; status: number; body: string; error?: string }> {
    const res = await fetch("/api/proxy", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(spec)
    });
    return res.json();
  },

  async scanLocalFolder(path: string): Promise<
    Array<{
      fileName: string;
      parentFolder: string;
      fullURL: string;
      sizeBytes: number;
      subtitleURLs: string[];
    }>
  > {
    const res = await fetch(`/api/local-scan?path=${encodeURIComponent(path)}`);
    return res.json();
  },

  async loadPersistentStore(): Promise<Record<string, unknown>> {
    const res = await fetch("/api/nas-store");
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  },

  async savePersistentStore(payload: Record<string, unknown>): Promise<void> {
    try {
      await fetch("/api/nas-store", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });
    } catch {
      /* 浏览器调试环境无原生服务 */
    }
  },

  /** 通用每应用独立宿主持久化存储（/api/app-store/:appId） */
  appStore: {
    async load(appId: string): Promise<Record<string, unknown>> {
      const cleanId = appId.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 64);
      if (!cleanId) return {};
      try {
        const res = await fetch(`/api/app-store/${encodeURIComponent(cleanId)}`);
        if (!res.ok) return {};
        const data = (await res.json()) as unknown;
        return data && typeof data === "object" && !Array.isArray(data) ? (data as Record<string, unknown>) : {};
      } catch {
        return {};
      }
    },
    async save(appId: string, payload: Record<string, unknown>): Promise<void> {
      const cleanId = appId.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 64);
      if (!cleanId) return;
      try {
        await fetch(`/api/app-store/${encodeURIComponent(cleanId)}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload)
        });
      } catch {
        /* 浏览器调试环境无原生服务 */
      }
    },
    async clear(appId: string): Promise<void> {
      const cleanId = appId.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 64);
      if (!cleanId) return;
      try {
        await fetch(`/api/app-store/${encodeURIComponent(cleanId)}`, { method: "DELETE" });
      } catch {
        /* 浏览器调试环境无原生服务 */
      }
    }
  },

  syncTextInput(payload: {
    active: boolean;
    sessionId: string;
    label?: string;
    placeholder?: string;
    value?: string;
    secure?: boolean;
  }) {
    postNative("textInput.sync", payload);
  },

  registerUIRpcHandler(fn: UIRpcHandler | null) {
    uiRpcHandler = fn;
  },

  onRemoteCommand(fn: RemoteListener) {
    remoteListeners.add(fn);
    return () => {
      remoteListeners.delete(fn);
    };
  },

  onPlayerTick(fn: TickListener) {
    tickListeners.add(fn);
    return () => {
      tickListeners.delete(fn);
    };
  },

  onLocalFolderPicked(fn: FolderListener) {
    folderListeners.add(fn);
    return () => {
      folderListeners.delete(fn);
    };
  },

  onFallbackVideo(fn: FallbackListener) {
    fallbackListeners.add(fn);
    return () => {
      fallbackListeners.delete(fn);
    };
  }
};
