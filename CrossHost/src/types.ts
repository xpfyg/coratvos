export type TVSceneMode =
  | "launcher"
  | "nas.browse"
  | "nas.play"
  | "game.browse"
  | "game.play"
  | "app.installed"
  | "settings"
  | "media.browse"
  | "media.play"
  | "web.tv"
  | "web.generic";

export interface TextInputSession {
  active: boolean;
  sessionId: string;
  label: string;
  placeholder: string;
  value: string;
  secure?: boolean;
}

export interface StreamingChannel {
  id: string;
  title: string;
  subtitle: string;
  badge: string;
  url: string;
  adapterId: string;
  accentHex: string;
  secondaryHex: string;
  symbolName: string;
  userAgentMode?: "smart-tv" | "desktop";
  allowedHosts?: string[];
  allowedPathPrefixes?: string[];
  playPathPrefixes?: string[];
  sceneHint?: TVSceneMode;
  backBehavior?: "play-to-home" | "history";
  preloadIsolation?: boolean;
  searchUrlTemplate?: string;
  adapterCssPath?: string;
  adapterJsPath?: string;
}

/** 系统内置核心应用快捷入口 */
export const SYSTEM_APP_SHORTCUTS: StreamingChannel[] = [
  {
    id: "nas-cinema",
    title: "NAS 私人影院",
    subtitle: "WebDAV 蓝光原盘直连 · TMDB 自动海报墙 · 杜比硬解",
    badge: "系统应用",
    url: "cora://nas",
    adapterId: "native-nas",
    accentHex: "#0EA5E9",
    secondaryHex: "#1E293B",
    symbolName: "externaldrive.connected.to.line.below.fill"
  },
  {
    id: "ai-arcade",
    title: "游戏工坊",
    subtitle: "JS / HTML5 创意游戏主机 · 手机扫码化身 P1–P4 手柄",
    badge: "系统应用",
    url: "cora://arcade",
    adapterId: "ai-arcade",
    accentHex: "#5E5CE6",
    secondaryHex: "#24175C",
    symbolName: "gamecontroller.fill"
  },
  {
    id: "cora-board",
    title: "Cora 看板",
    subtitle: "AI 原生电视备忘与追剧清单看板",
    badge: "系统应用",
    url: "cora://board",
    adapterId: "native-board",
    accentHex: "#0EA5E9",
    secondaryHex: "#0369A1",
    symbolName: "rectangle.grid.2x2.fill"
  },
  {
    id: "app-store",
    title: "应用商店",
    subtitle: "管理外部扩展应用与市场源应用包",
    badge: "系统应用",
    url: "cora://store",
    adapterId: "native-store",
    accentHex: "#007AFF",
    secondaryHex: "#0A1F4D",
    symbolName: "bag.fill"
  }
];

export const DEFAULT_CHANNELS: StreamingChannel[] = [...SYSTEM_APP_SHORTCUTS];

export interface PlayerTelemetry {
  title: string;
  author: string;
  bvid: string;
  duration: number;
  currentTime: number;
  paused: boolean;
  playbackRate: number;
  danmakuEnabled: boolean;
  danmakuHalfScreen: boolean;
  danmakuOpacity: number;
  qualityText: string;
  qualities: string[];
  liked: boolean;
  fullscreen: boolean;
  activeTab: string;
  subtitlesEnabled: boolean;
  audioTracks: string[];
  currentAudioTrack: string;
}

export function createEmptyPlayerTelemetry(): PlayerTelemetry {
  return {
    title: "",
    author: "",
    bvid: "",
    duration: 0,
    currentTime: 0,
    paused: true,
    playbackRate: 1,
    danmakuEnabled: true,
    danmakuHalfScreen: false,
    danmakuOpacity: 0.85,
    qualityText: "自动",
    qualities: [],
    liked: false,
    fullscreen: false,
    activeTab: "home",
    subtitlesEnabled: true,
    audioTracks: [],
    currentAudioTrack: ""
  };
}

export interface AudioDeviceInfo {
  id: string;
  name: string;
  active: boolean;
  driver?: string;
  isHdmi?: boolean;
}

export interface NativeAudioTrack {
  id: number;
  label: string;
  codec?: string;
}

export interface NativeSubtitleOption {
  url?: string;
  path?: string;
  title?: string;
  lang?: string;
  headers?: Record<string, string>;
}

export interface NativeAudioFilterOptions {
  nightMode?: boolean;
  dialogueEnhance?: boolean;
}

export interface OpenPlayerOptions {
  url: string;
  audioUrl?: string;
  authHeader?: string;
  headers?: Record<string, string>;
  startSeconds?: number;
  title?: string;
  subtitles?: NativeSubtitleOption[];
  subDelay?: number;
  audioFilter?: NativeAudioFilterOptions;
}

export interface NativePlayerTrack {
  id: number;
  type: "audio" | "sub" | "video";
  title?: string;
  lang?: string;
  codec?: string;
  selected: boolean;
  external?: boolean;
}

export interface NativePlayerTickPayload {
  isActive: boolean;
  url?: string;
  isPlaying: boolean;
  isBuffering: boolean;
  currentTime: number;
  duration: number;
  playbackRate: number;
  isBoosting2x: boolean;
  audioTracks: NativeAudioTrack[];
  selectedAudioTrack: number;
  embeddedSubtitleText?: string | null;
  error?: string | null;
  engine?: "mpv" | "fallback";
  fallbackStreamURL?: string | null;
  audioOutputMode?: "passthrough" | "exclusive-pcm" | "pcm" | null;
  audioOutputSummary?: string | null;
  videoDynamicRange?: "dolbyvision" | "hdr10" | "hlg" | "sdr" | null;
  videoColorSummary?: string | null;
  paused?: boolean;
  position?: number;
  rate?: number;
  buffering?: boolean;
  title?: string | null;
  tracks?: NativePlayerTrack[];
  subtitleTracks?: NativePlayerTrack[];
  selectedSubtitleTrack?: number | "no";
  subDelay?: number;
  audioFilter?: NativeAudioFilterOptions;
}

export interface RemoteCommand {
  type: string;
  key?: string;
  dx?: number;
  dy?: number;
  sx?: number;
  sy?: number;
  button?: string;
  pressed?: boolean;
  playerIndex?: number;
  axes?: number[];
  rightAxes?: [number, number];
  target?: string;
  moveMode?: "wasd" | "arrows" | "pad";
  lookMode?: "mouse" | "rstick";
  channelId?: string;
  gameId?: string;
  url?: string;
  text?: string;
  action?: string;
  value?: number;
  stringValue?: string;
  sessionId?: string;
  title?: string;
  subtitle?: string;
  posterUrl?: string;
  headers?: Record<string, string>;
  startSeconds?: number;
  position?: number;
  webdav?: {
    name: string;
    baseURL: string;
    username: string;
    password: string;
    tmdbApiKey?: string;
    fanartApiKey?: string;
    selectedPaths?: string[];
  };
}

export interface GameManifestItem {
  id: string;
  title: string;
  subtitle?: string;
  author?: string;
  genre?: string;
  players?: string;
  url: string;
  sourceUrl?: string;
  localized?: boolean;
  cover?: string;
  tint?: string;
  controlsHint?: string;
  keymap?: Record<string, string>;
  builtin?: boolean;
}

export interface ConnectedPlayerInfo {
  playerIndex: number;
  clientId: string;
  label: string;
}

export interface ServerStateSnapshot {
  type: "state";
  deviceId?: string;
  hostName: string;
  serverURL: string;
  mdnsURL?: string;
  qrURL?: string;
  lanIPs?: string[];
  locale?: "zh-CN" | "zh-TW" | "en" | "ja";
  edition?: "community" | "pro";
  scene: TVSceneMode;
  gamepadLayout?: "classic" | "fps";
  activeGameId?: string | null;
  activeChannelId: string | null;
  activeAppName: string;
  volume: number;
  isMuted: boolean;
  accessibilityGranted: boolean;
  screenLocked: boolean;
  autoUnlockConfigured: boolean;
  connectedClients: number;
  players: ConnectedPlayerInfo[];
  player: PlayerTelemetry;
  channels: StreamingChannel[];
  webdavServers: Array<{ id: string; name: string; baseURL: string; username: string }>;
  textInput?: TextInputSession | null;
}

export interface DrmMediaRequest {
  provider: string;
  mediaId: string;
  collectionId?: string;
  quality?: string;
  startSeconds?: number;
  extra?: Record<string, unknown>;
}

export interface DrmKernelTickPayload {
  isActive: boolean;
  provider: string | null;
  mediaId: string | null;
  isPlaying: boolean;
  isBuffering: boolean;
  currentTime: number;
  duration: number;
  playbackRate: number;
  activeQuality: string;
  qualities: Array<{ id: string; label: string; vipOnly?: boolean }>;
  isPreview: boolean;
  previewDurationSec: number;
  ended: boolean;
  error?: string | null;
}

export interface DrmAuthStatus {
  provider: string;
  loggedIn: boolean;
  userId?: string;
  nick?: string;
  avatar?: string;
  loginType?: string;
  vipLabel?: string;
}
