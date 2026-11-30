export interface NativeAudioTrack {
  id: number;
  label: string;
  codec?: string;
}

export interface NativePlayerTick {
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
export type TTSProvider = "off" | "mimo" | "doubao";

export interface CompanionConfigSnapshot {
  enabled: boolean;
  proactive: boolean;
  pausePeek: boolean;
  watchAlong: boolean;
  watchAlongIntervalMin: number;
  ttsProvider: TTSProvider;
  speakReplies: boolean;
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
  /** 主屏幕首行 Dock 系统应用顺序 */
  dockAppOrder?: string[];
  /** 主屏幕外部应用网格顺序 */
  externalAppOrder?: string[];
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

export interface SystemStatusSnapshot {
  platform: "darwin" | "win32" | "linux" | string;
  arch: string;
  deviceId?: string;
  hostname: string;
  serverURL: string;
  mdnsURL?: string;
  qrURL?: string;
  lanIPs?: string[];
  tvosMode: boolean;
  connectedClients: number;
  players: ConnectedPlayerInfo[];
  mpvAvailable: boolean;
  mpvVersion: string | null;
  ffmpegAvailable: boolean;
  hdrEnabled: boolean;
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

export interface ManagedContainerInfo {
  id: string;
  name: string;
  image: string;
  state: "running" | "exited" | "paused" | "created" | "restarting" | "other";
  status: string;
  ports: string;
  webUrl: string | null;
  presetId: string | null;
}

export interface ManagedHostUnitInfo {
  unit: string;
  title: string;
  category: "proxy" | "nas" | "network" | "container";
  installed: boolean;
  active: boolean;
  status: string;
}

export interface ServicePresetInfo {
  id: string;
  title: string;
  category: "nas" | "media" | "proxy" | "smarthome";
  description: string;
  image: string;
  containerName: string;
  defaultPort: number;
  memoryLimitMb: number;
  installed: boolean;
  running: boolean;
  webUrl: string | null;
}

export interface ServiceHostOverview {
  runtime: "docker" | "podman" | "none";
  runtimeVersion: string | null;
  runtimeReady: boolean;
  runtimeHint: string;
  memoryTier: "compact" | "balanced" | "full";
  recommendedServicesBudgetMB: number;
  containers: ManagedContainerInfo[];
  presets: ServicePresetInfo[];
  hostUnits: ManagedHostUnitInfo[];
}

export interface FallbackVideoDirective {
  action: "open" | "togglePlay" | "seek" | "seekDelta" | "setRate" | "setHold2x" | "stop";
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
