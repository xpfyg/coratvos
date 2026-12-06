/**
 * @cora/sdk v2.0 —— CoraOS 应用开发者唯一入口。
 * 应用只能从这里导入系统能力，禁止直接 import src/system/* 的内部实现。
 */
export { Focusable, FocusGroup, FocusScope, useFocusable, useIsFocused } from "../system/focus/react";
export type { FocusableOptions, TVScrollMode } from "../system/focus/react";
export type { Direction } from "../system/focus/FocusEngine";
export { useSystem } from "../system/apps/AppManager";
export { useIsAppActive } from "../system/apps/AppHost";
export { useParallax } from "../system/motion/useParallax";
export { useDesignUnit } from "../system/motion/useDesignUnit";
export { spring, ease, duration, fade, stagger } from "../system/motion/tokens";
export { NativeBridge, isNativeHost } from "../system/bridge/nativeBridge";
export { AppAIRegistry } from "../system/ai/AppAIRegistry";
/** Cora 语音输出（语音大模型合成 + 光灵呼吸联动） */
export { Speech as CoraSpeech } from "../system/ai/speech";
export {
  useSystemPrefs,
  updateSystemPrefs,
  triggerScreensaverNow,
  getActiveProfile,
  getSystemPrefs,
  inferWallpaperKindFromUrl
} from "../system/prefs/systemPrefs";
export {
  useI18n,
  t,
  translate,
  getActiveLocale,
  resolveSystemLocale,
  localizeAppManifest,
  localizeProfileName,
  registerAppI18n,
  useAppI18n,
  LOCALE_DESCRIPTORS,
  LANGUAGE_CYCLE_ORDER
} from "../system/i18n";
export type {
  SystemLocaleSetting,
  ResolvedLocale,
  LocaleDescriptor,
  AppLocalizedStrings,
  AppLocalizedMeta,
  TranslationKey
} from "../system/i18n";
export {
  useCommercialEntitlement,
  getEntitlementSnapshot,
  validateProLicenseKey,
  generateProLicenseKey,
  hasProFeature,
  TRIAL_DAYS
} from "../system/commercial/entitlements";
export type {
  CommercialEdition,
  LicensePlan,
  ProFeatureId,
  EntitlementSnapshot,
  LicenseValidationResult
} from "../system/commercial/entitlements";
export { PinPadSheet } from "../system/prefs/PinPadSheet";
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
  AirplayStatusInfo,
  CompanionConfigSnapshot,
  CompanionConfigUpdate,
  CompanionMood,
  CoraCloudPairSession,
  CoraCloudStatus,
  DlnaCastStatePayload,
  DlnaStatusInfo,
  DrmAuthStatus,
  DrmKernelTick,
  DrmMediaRequest,
  TTSProvider,
  ConnectedPlayerInfo,
  DisplayModeInfo,
  ExternalDriveInfo,
  GameManifestItem,
  GamepadButtonName,
  GamepadLayoutMode,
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
  RemoteSyncParams,
  SpeedTestResult,
  SystemLogEntry,
  SystemStatusSnapshot,
  SystemStorageInfo,
  TVSystemPrefs,
  TVUserProfile,
  TvosOsAdminStatus,
  UpdateCheckResult,
  OtaProgressSnapshot,
  OtaUpdateStage,
  HardwareSpecsInfo
} from "../system/bridge/nativeBridge";
export type {
  ScreensaverStyle,
  RuntimeDepInfo,
  DynamicWallpaperStyle,
  WallpaperTopShelfMode,
  CustomWallpaperKind
} from "../system/bridge/types";
export type {
  AppTier,
  AppManifest,
  ReactAppManifest,
  WebAppManifest,
  InstalledAppManifest,
  AppProps,
  AppIconSpec,
  IconLayer,
  LaunchParams,
  DeepLink,
  TopShelfContent,
  TopShelfProvider,
  ShelfHeroItem,
  ShelfPosterItem,
  AppAISpec,
  AppAIToolSpec,
  AppAIToolContext,
  AIToolParamSpec
} from "../system/apps/types";
export {
  useBack,
  useRemoteCommand,
  useRemoteProfile,
  useInputPassthrough,
  useRawKey,
  useAIContext,
  useAIAction
} from "./hooks";
export {
  TVScrollView,
  TVButton,
  TVTabs,
  Poster,
  Shelf,
  PosterGrid,
  TVCard,
  TVTextField,
  TVSection,
  TVListRow,
  TVToggleRow,
  TVCycleRow,
  Sheet,
  ProgressBar
} from "./components";
export type { TVButtonProps, TVTabItem, PosterProps, TVCardProps, TVTextFieldProps } from "./components";
export { TVNavigationStack, useNavigationStack } from "./navigation";
export type { TVRouteBase, NavigationStackController } from "./navigation";
export { createAppStore, useAppStore, shallowEqual } from "./storage";
export type { AppStoreInstance, AppStoreSetter } from "./storage";
export {
  TVVideoPlayer,
  TVPlayerViewController,
  usePlaybackProgress,
  createProgressTracker
} from "./video";
export type {
  TVVideoPlayerProps,
  TVVideoQualityOption,
  PlaybackProgressOptions,
  TVPlayerQuickAction,
  TVPlayerExtraTab,
  TVPlayerEpisodeItem,
  TVPlayerSubtitleOption,
  TVPlayerViewControllerProps
} from "./video";
export { useDrmAuth, acquireUnderlaySurface, releaseUnderlaySurface } from "./drm";
export type { DrmAuthController } from "./drm";
export { resolveCachedImageUrl, resolveProxiedMediaUrl } from "./media";
export { QRCodeSVG, encodeQRMatrix } from "../system/home/QRCodeSVG";
export { AudioSession, useAudioSession, useAudioTime } from "./audio";
export type {
  AudioLyricWord,
  AudioLyricLine,
  AudioRepeatMode,
  AudioTrackItem,
  AudioStreamResolved,
  AudioProviderAdapter,
  AudioSessionSnapshot
} from "./audio";
