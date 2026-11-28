export type TVSceneMode =
  | "launcher"
  | "nas.browse"
  | "nas.play"
  | "game.browse"
  | "game.play"
  | "app.installed"
  | "settings"
  | "bilibili.browse"
  | "bilibili.play"
  | "youtube.tv"
  | "web.generic";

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
    subtitle: "管理外部扩展应用与运行时应用包",
    badge: "系统应用",
    url: "cora://store",
    adapterId: "native-store",
    accentHex: "#007AFF",
    secondaryHex: "#0A1F4D",
    symbolName: "bag.fill"
  }
];

/** 外部流媒体与影视扩展应用（对应 TVWebUI/src/external-apps/ + Adapters/） */
export const EXTERNAL_STREAMING_CHANNELS: StreamingChannel[] = [
  {
    id: "bilibili",
    title: "哔哩哔哩 TV",
    subtitle: "Apple TV+ 大屏重绘 · 弹幕与选集联动",
    badge: "外部应用",
    url: "https://www.bilibili.com",
    adapterId: "bilibili",
    accentHex: "#FB7299",
    secondaryHex: "#00AEEC",
    symbolName: "play.tv.fill"
  },
  {
    id: "youtube-tv",
    title: "YouTube TV",
    subtitle: "官方十尺大屏界面 · 纯遥控器焦点操控",
    badge: "外部应用",
    url: "https://www.youtube.com/tv",
    adapterId: "youtube-tv",
    accentHex: "#FF0033",
    secondaryHex: "#99001F",
    symbolName: "play.rectangle.fill"
  },
  {
    id: "iqiyi",
    title: "爱奇艺大屏舱",
    subtitle: "网页会员直通 · 智能全屏嗅探",
    badge: "外部应用",
    url: "https://www.iqiyi.com",
    adapterId: "generic",
    accentHex: "#00CC4C",
    secondaryHex: "#006B28",
    symbolName: "film.stack.fill"
  },
  {
    id: "qqvideo",
    title: "腾讯视频",
    subtitle: "极光视界 · 剧集选集 · 原生腾讯解码内核",
    badge: "外部应用",
    url: "cora://qqvideo",
    adapterId: "native-qqvideo",
    accentHex: "#1684FC",
    secondaryHex: "#0A1E46",
    symbolName: "sparkles.tv.fill"
  },
  {
    id: "douban",
    title: "豆瓣电影",
    subtitle: "口碑热榜 · Top250 · 影评预告 · 全网联动",
    badge: "外部应用",
    url: "cora://douban",
    adapterId: "native-douban",
    accentHex: "#2E963D",
    secondaryHex: "#174A1F",
    symbolName: "star.bubble.fill"
  }
];

export const DEFAULT_CHANNELS: StreamingChannel[] = [
  ...SYSTEM_APP_SHORTCUTS,
  ...EXTERNAL_STREAMING_CHANNELS
];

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

export interface NativePlayerTickPayload {
  isActive: boolean;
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
