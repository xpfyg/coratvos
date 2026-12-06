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

export interface NativePlayerTick {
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

export type GamepadButtonName =
  | "up"
  | "down"
  | "left"
  | "right"
  | "a"
  | "b"
  | "x"
  | "y"
  | "start"
  | "select"
  | "l1"
  | "r1"
  | "l2"
  | "r2"
  | "l3"
  | "r3";

export type GamepadLayoutMode = "classic" | "fps";

export interface ConnectedPlayerInfo {
  playerIndex: number;
  clientId: string;
  label: string;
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
  keymap?: Partial<Record<GamepadButtonName, string>>;
  builtin?: boolean;
}

export type MarketAppRuntime = "cora-react" | "web-channel" | "web-app";

export interface InstalledAppEntry {
  id: string;
  name: string;
  description?: string;
  category?: string;
  tint?: string;
  version?: string;
  mtimeMs?: number;
  author?: string;
  runtime?: MarketAppRuntime;
  entryUrl: string;
  styleUrl?: string;
  iconUrl?: string;
  iconLayers?: Array<{ src: string; depth: number }>;
  topShelfUrl?: string;
  capabilities?: string[];
  mediaProxy?: {
    imageHosts?: string[];
    mediaHosts?: string[];
  };
  channel?: Record<string, unknown>;
  i18n?: Record<string, { name?: string; description?: string; category?: string }>;
  repoUrl?: string;
  sourceId?: string;
  ai?: {
    summary?: string;
    tools?: Array<{
      name: string;
      description: string;
      parameters?: Record<string, { type: "string" | "number" | "boolean"; description: string; required?: boolean; enum?: string[] }>;
    }>;
  };
}

export interface MarketAppEntry {
  id: string;
  name: string;
  description: string;
  category?: string;
  version: string;
  author?: string;
  license?: string;
  tint?: string;
  iconUrl?: string;
  iconLayers?: Array<{ src: string; depth: number }>;
  runtime: MarketAppRuntime;
  gitUrl: string;
  repoUrl?: string;
  branch?: string;
  downloadUrl?: string;
  minSystemVersion?: string;
  i18n?: Record<string, { name?: string; description?: string; category?: string }>;
}

export interface StoredMarketSource {
  id: string;
  url: string;
  name: string;
  description?: string;
  maintainer?: string;
  homepage?: string;
  updatedAt?: string;
  fetchedAt: number;
  i18n?: Record<string, { name?: string; description?: string }>;
  apps: MarketAppEntry[];
  lastError?: string | null;
}

export interface MarketSourcesPayload {
  officialUrl: string;
  sources: StoredMarketSource[];
}

export type AIProviderType = "openai" | "anthropic" | "gemini";
export type AIVisionMode = "auto" | "always" | "off";

export interface AIConfigSnapshot {
  provider: AIProviderType;
  baseURL: string;
  model: string;
  hasApiKey: boolean;
  maskedApiKey: string;
  enableHostCli: boolean;
  visionMode?: AIVisionMode;
  systemPromptExtra: string;
}

export interface AIConfigUpdate {
  provider?: AIProviderType;
  baseURL?: string;
  apiKey?: string;
  model?: string;
  enableHostCli?: boolean;
  visionMode?: AIVisionMode;
  systemPromptExtra?: string;
}

export interface AIToolTrace {
  name: string;
  args?: Record<string, unknown>;
  status: "running" | "done" | "error";
  summary?: string;
}

export interface AIChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  ts: number;
  tools?: AIToolTrace[];
  error?: string;
}

export type CompanionMood = "idle" | "happy" | "curious" | "thinking" | "sleepy" | "surprised" | "peek";
export type CompanionTrigger = "greeting" | "hesitation" | "pause" | "watch_along" | "say";
export type TTSProvider = "off" | "cloud" | "mimo" | "doubao";

export interface CompanionConfigSnapshot {
  enabled: boolean;
  proactive: boolean;
  pausePeek: boolean;
  watchAlong: boolean;
  watchAlongIntervalMin: number;
  ttsProvider: TTSProvider;
  speakReplies: boolean;
  cloud?: { baseURL: string; voice: string; hasApiKey: boolean; maskedApiKey: string };
  mimo: { baseURL: string; model: string; voice: string; style: string; hasApiKey: boolean; maskedApiKey: string };
  doubao: {
    appId: string;
    cluster: string;
    voiceType: string;
    speedRatio: number;
    hasAccessToken: boolean;
    maskedAccessToken: string;
  };
}

export interface CompanionConfigUpdate {
  enabled?: boolean;
  proactive?: boolean;
  pausePeek?: boolean;
  watchAlong?: boolean;
  watchAlongIntervalMin?: number;
  ttsProvider?: TTSProvider;
  speakReplies?: boolean;
  cloud?: Partial<{ baseURL: string; apiKey: string; voice: string }>;
  mimo?: Partial<{ baseURL: string; apiKey: string; model: string; voice: string; style: string }>;
  doubao?: Partial<{ appId: string; accessToken: string; cluster: string; voiceType: string; speedRatio: number }>;
}

export interface AIStreamEvent {
  type: "thinking" | "tool_call" | "tool_result" | "assistant_message" | "error" | "done" | "companion";
  runId: string;
  tool?: string;
  args?: Record<string, unknown>;
  summary?: string;
  ok?: boolean;
  text?: string;
  error?: string;
  message?: AIChatMessage;
  /** companion 事件 */
  trigger?: CompanionTrigger;
  mood?: CompanionMood;
  speak?: boolean;
  ttlMs?: number;
}

export interface UIRpcRequest {
  reqId: string;
  method: string;
  params?: Record<string, unknown>;
}

export interface TVUserProfile {
  id: string;
  name: string;
  color: string;
  isKids: boolean;
}

export interface DisplayModeInfo {
  id: string;
  width: number;
  height: number;
  refreshHz: number;
  label: string;
  active: boolean;
}

export interface ExternalDriveInfo {
  id: string;
  name: string;
  path: string;
  kind: "usb" | "network" | "disk";
  freeBytes: number | null;
  totalBytes: number | null;
}

export interface NetworkDiagnosticsInfo {
  hostname: string;
  dnsServers: string[];
  interfaces: Array<{ name: string; address: string; family: string }>;
}

export interface SystemLogEntry {
  id: number;
  ts: string;
  level: "info" | "warn" | "error";
  tag: string;
  message: string;
}

export interface SpeedTestResult {
  nasTarget: string;
  nasMbps: number | null;
  tmdbRttMs: number | null;
  fanartRttMs: number | null;
}

export interface UpdateCheckResult {
  currentCommit: string;
  branch: string;
  behindCount: number;
  hasUpdate: boolean;
  message: string;
  currentVersion?: string;
  latestVersion?: string;
  publishedAt?: string | null;
  releaseNotes?: string;
  releaseUrl?: string | null;
  repo?: string;
  installKind?: string;
  platformLabel?: string;
  updateTrack?: "app" | "os-slot";
  baseOsVersion?: string;
  activeSlot?: string;
  osSlotAssetName?: string | null;
  osSlotAssetSize?: number | null;
  assetName?: string | null;
  assetSize?: number | null;
  downloadUrl?: string | null;
  sha256?: string | null;
  forceUpdate?: boolean;
  source?: "github" | "cloud" | "git";
}

export type OtaUpdateStage =
  | "idle"
  | "checking"
  | "downloading"
  | "verifying"
  | "installing"
  | "restarting"
  | "done"
  | "error";

export interface OtaProgressSnapshot {
  active: boolean;
  stage: OtaUpdateStage;
  percent: number;
  downloadedBytes: number;
  totalBytes: number | null;
  speedBps: number;
  targetVersion: string | null;
  assetName: string | null;
  updateTrack: "app" | "os-slot" | null;
  message: string;
  error: string | null;
  updatedAt: number;
}

export interface HardwareSpecsInfo {
  deviceModel: string;
  cpuModel: string;
  cpuCores: number;
  gpuModel: string;
  memoryTotalBytes: number;
  memoryAvailableBytes: number;
  osName: string;
  kernelVersion: string;
  arch: string;
  uptimeSeconds: number;
}

export interface RuntimeDepInfo {
  id: string;
  name: string;
  description: string;
  required: boolean;
  installed: boolean;
  canAutoInstall: boolean;
  packageManager: string | null;
  binaryPath: string | null;
  version: string | null;
  installHint: string;
}

export type SystemLocaleSetting = "auto" | "zh-CN" | "zh-TW" | "en" | "ja";
export type ResolvedLocale = "zh-CN" | "zh-TW" | "en" | "ja";
export type CommercialEdition = "community" | "pro";

export type ScreensaverStyle = "aerial" | "gallery" | "aurora" | "minimal" | "cosmos";
export type DynamicWallpaperStyle = "off" | "aurora-flow" | "cyber-prism" | "deep-ocean" | "molten-gold" | "custom";
export type WallpaperTopShelfMode = "smart" | "shelf_priority" | "wallpaper_only";
export type CustomWallpaperKind = "video" | "image";

export interface HomeFolderRecord {
  id: string;
  name: string;
  appIds: string[];
}

export interface TVSystemPrefs {
  language?: SystemLocaleSetting;
  overscanScale: number;
  screensaverMinutes: number;
  screensaverStyle: ScreensaverStyle;
  autoSleepMinutes: number;
  uiSoundEnabled: boolean;
  reduceMotion: boolean;
  clock24h: boolean;
  subtitleScale: number;
  preferredAudioLang: "zh" | "en" | "orig";
  preferredSubLang: "zh" | "en" | "off";
  audioDelayMs: number;
  proxyURL: string;
  matchFrameRate: boolean;
  matchDynamicRange: boolean;
  cecEnabled: boolean;
  cecPowerOnTv: boolean;
  cecStandbyTv: boolean;
  openAtLogin: boolean;
  startupAppId: string;
  profiles: TVUserProfile[];
  activeProfileId: string;
  pinCode: string;
  pinLockSettings: boolean;
  /** Commercial Open-Core licensing & Pro entitlement fields */
  licenseKey?: string;
  proTrialStartedAt?: number;
  devProPreview?: boolean;
  /** 用户通过应用商店移出桌面的外部应用 ID 列表（系统应用不可卸载） */
  uninstalledExternalAppIds?: string[];
  /** 主屏幕全部应用（系统 + 外部混合）统一顺序 */
  homeAppOrder?: string[];
  /** 主屏幕应用文件夹列表 */
  homeFolders?: HomeFolderRecord[];
  /** 是否已完成首次开箱向导 */
  oobeCompleted?: boolean;
  /** @deprecated 兼容旧版分离顺序，迁移至 homeAppOrder */
  dockAppOrder?: string[];
  /** @deprecated 兼容旧版分离顺序，迁移至 homeAppOrder */
  externalAppOrder?: string[];
  /** 主屏幕动态壁纸样式 */
  wallpaperStyle?: DynamicWallpaperStyle;
  /** 自定义壁纸 URL（本地代理流或远程直链） */
  customWallpaperUrl?: string;
  /** 自定义壁纸媒体类型 */
  customWallpaperKind?: CustomWallpaperKind;
  /** 自定义壁纸文件/显示名称 */
  customWallpaperName?: string;
  /** 自定义动态壁纸与 TopShelf 共存策略 */
  wallpaperTopShelfMode?: WallpaperTopShelfMode;
  /** 视频动态壁纸是否播放环境原声 */
  wallpaperSound?: boolean;
  /** 本地 / NAS 4K 航拍屏保视频目录 */
  aerialVideoDirs?: string[];
  /** 是否开启内置 DLNA/UPnP 无线投屏接收 */
  dlnaEnabled?: boolean;
  /** 是否开启 UxPlay AirPlay 无线镜像与音频接收 */
  airplayEnabled?: boolean;
  /** 无线投屏设备显示名称 */
  castingName?: string;
}

export interface AerialSceneItem {
  id: string;
  kicker: string;
  title: string;
  subtitle: string;
  source: "builtin-cache" | "local-dir" | "remote";
  url: string;
  videoUrl: string;
  mime: string;
  ready: boolean;
  cached: boolean;
  sizeBytes: number;
  durationHintSec?: number;
}

export interface AerialCacheStats {
  cachedCount: number;
  cachedBytes: number;
  localCount: number;
  maxCacheBytes: number;
  diskFreeBytes: number | null;
}

export interface AerialPlaylistResponse {
  ok: boolean;
  memoryTier: "standard" | "compact";
  networkOnline: boolean;
  lowBandwidthHint: boolean;
  cachingActive: boolean;
  dirs: string[];
  cachedCount: number;
  items: AerialSceneItem[];
  stats: AerialCacheStats;
}

export interface AirplayStatusInfo {
  available: boolean;
  running: boolean;
  mirroring?: boolean;
  enabled?: boolean;
  name: string;
  binaryPath?: string | null;
  lastError?: string | null;
}

export interface DlnaStatusInfo {
  running: boolean;
  enabled?: boolean;
  friendlyName: string;
  udn?: string;
  transportState?: "STOPPED" | "PLAYING" | "PAUSED_PLAYBACK" | "TRANSITIONING" | "NO_MEDIA_PRESENT";
  currentUri?: string;
  title?: string;
  artist?: string;
  posterUrl?: string;
  positionSec?: number;
  durationSec?: number;
  sessionId?: string | null;
}

export interface NetworkQualityInfo {
  online: boolean;
  weakNetwork: boolean;
  rttMs: number | null;
}

export interface AerialCacheSummary {
  enabled: boolean;
  memoryTier: "standard" | "compact";
  caching: boolean;
  cachedCount: number;
  cachedBytes: number;
  localCount: number;
  lowBandwidthHint: boolean;
  networkOnline: boolean;
}

export interface DlnaCastStatePayload {
  sessionId?: string;
  state: "PLAYING" | "PAUSED_PLAYBACK" | "STOPPED" | "TRANSITIONING";
  position?: number;
  duration?: number;
  reason?: "user_back" | "ended" | "error";
}

export interface SystemStorageInfo {
  artworkCacheBytes: number;
  artworkCacheCount: number;
  diskFreeBytes: number | null;
  diskTotalBytes: number | null;
  mediaItemCount: number;
  scrapeCacheCount: number;
  negativeCacheCount: number;
}

export interface ApHotspotInfo {
  active: boolean;
  ssid: string;
  password: string;
  portalUrl: string;
}

export interface TvosOsAdminStatus {
  isStandaloneOs: boolean;
  hostRole?: "standalone-os" | "nas-overlay" | "desktop-host";
  isKioskSession?: boolean;
  activeSlot?: "a" | "b" | null;
  hostname: string;
  timezone: string;
  sshEnabled: boolean;
  webTermEnabled?: boolean;
  tunReady: boolean;
  ipv4Method: "auto" | "manual";
  activeConnection: string | null;
  ipAddress: string;
  prefixLength: number;
  gateway: string;
  customDns: string[];
}

export interface SystemStatusSnapshot {
  platform: "darwin" | "win32" | "linux" | string;
  arch: string;
  systemVersion?: string;
  hardware?: HardwareSpecsInfo;
  deviceId?: string;
  hostname: string;
  serverURL: string;
  mdnsURL?: string;
  qrURL?: string;
  lanIPs?: string[];
  apHotspot?: ApHotspotInfo | null;
  osAdmin?: TvosOsAdminStatus | null;
  tvosMode: boolean;
  memoryTier?: "standard" | "compact";
  connectedClients: number;
  players: ConnectedPlayerInfo[];
  mpvAvailable: boolean;
  mpvVersion: string | null;
  ffmpegAvailable: boolean;
  hdrSupported?: boolean;
  hdrEnabled: boolean;
  audioPassthroughSupported?: boolean;
  audioPassthrough: boolean;
  audioDevice?: string;
  passthroughDetail?: string;
  volume?: number;
  isMuted?: boolean;
  audioDevices: Array<{ id: string; name: string; active: boolean; driver?: string; isHdmi?: boolean }>;
  wifi: {
    supported: boolean;
    connectedSsid: string | null;
    networks: Array<{ ssid: string; signal: number; secure: boolean; active: boolean }>;
  };
  bluetooth: {
    supported: boolean;
    powered?: boolean;
    canControl?: boolean;
    controllerAddress?: string;
    devices: Array<{
      mac: string;
      name: string;
      connected: boolean;
      paired: boolean;
      kind?: "audio" | "gamepad" | "keyboard" | "mouse" | "phone" | "other";
      rssi?: number;
      battery?: number;
    }>;
  };
  cecSupported: boolean;
  openAtLogin?: boolean;
  networkInfo?: NetworkDiagnosticsInfo;
  storage?: SystemStorageInfo;
  prefs?: Partial<TVSystemPrefs>;
  airplay?: AirplayStatusInfo;
  dlna?: DlnaStatusInfo;
  networkQuality?: NetworkQualityInfo;
  aerialCache?: AerialCacheSummary;
}

export interface HostChannelLifecycleInfo {
  id: string;
  title: string;
  badge: string;
  accentHex: string;
  secondaryHex: string;
  scene: string;
  state: "active" | "suspended";
  memoryMB: number;
  lastActiveAt: number;
  snapshotDataUrl: string | null;
  url: string;
}

export interface HostLifecycleSnapshot {
  channels: HostChannelLifecycleInfo[];
  hostMemoryMB: number;
  systemFreeMB: number;
  systemTotalMB: number;
  lowMemory?: boolean;
  memoryWarn?: boolean;
  memoryTier?: "compact" | "balanced" | "full";
  maxSuspendedChannels?: number;
}

export interface CoraCloudStatus {
  loggedIn: boolean;
  cloudUrl: string;
  email: string;
  displayName: string;
  proPlan: "none" | "annual" | "lifetime" | "oem";
  proExpiresAt: string | null;
  licenseKey: string | null;
  aiCreditsBalance: number;
  aiCreditsUsed: number;
  aiGatewayBaseURL: string;
  aiModel: string;
  lastSyncedAt: number;
}

export interface CoraCloudPairSession {
  ok: boolean;
  userCode?: string;
  deviceSecret?: string;
  verificationUrl?: string;
  expiresIn?: number;
  intervalSeconds?: number;
  error?: string;
}

export interface FallbackVideoDirective {
  action: "open" | "togglePlay" | "play" | "pause" | "seek" | "seekDelta" | "setRate" | "setHold2x" | "stop";
  url?: string;
  startSeconds?: number;
  time?: number;
  delta?: number;
  rate?: number;
  active?: boolean;
}

export interface DrmMediaRequest {
  provider: string;
  mediaId: string;
  collectionId?: string;
  quality?: string;
  startSeconds?: number;
  extra?: Record<string, unknown>;
}

export interface DrmKernelTick {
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

/**
 * 遥控器 / CoraOS 原生宿主下发的统一指令。
 * - nav:     key = up | down | left | right | select | back
 * - touch:   action = move | end，dx/dy 为手指相对触控板中心的位置（-1..1），用于焦点视差
 * - player:  action = togglePlay | seekTo | seekDelta | holdRateStart | holdRateEnd
 * - gamepad: playerIndex (0..3), button / pressed / axes
 * - game:    action = menu | restart | exit
 * - ai:      action = toggle | open | close | ask
 * - home / open_channel / nas / media / search / text_input …
 */
export interface RemoteCommand {
  type: string;
  key?: string;
  action?: string;
  value?: number;
  volume?: number;
  isMuted?: boolean;
  passthrough?: boolean;
  dx?: number;
  dy?: number;
  sx?: number;
  sy?: number;
  playerIndex?: number;
  button?: string;
  pressed?: boolean;
  axes?: number[];
  rightAxes?: [number, number];
  target?: string;
  moveMode?: "wasd" | "arrows" | "pad";
  lookMode?: "mouse" | "rstick";
  gameId?: string;
  url?: string;
  stringValue?: string;
  channelId?: string;
  text?: string;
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
