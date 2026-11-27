/**
 * @cora/sdk —— CoraOS 应用开发者唯一入口。
 * 应用只能从这里导入系统能力，禁止直接 import src/system/* 的内部实现。
 */
export { Focusable, FocusGroup, FocusScope, useFocusable, useIsFocused } from "../system/focus/react";
export type { FocusableOptions } from "../system/focus/react";
export type { Direction } from "../system/focus/FocusEngine";
export { useSystem } from "../system/apps/AppManager";
export { useParallax } from "../system/motion/useParallax";
export { useDesignUnit } from "../system/motion/useDesignUnit";
export { spring, ease, duration, fade, stagger } from "../system/motion/tokens";
export { NativeBridge, isNativeHost } from "../system/bridge/nativeBridge";
/** Cora 语音输出（语音大模型合成 + 光灵呼吸联动） */
export { Speech as CoraSpeech } from "../system/ai/speech";
export {
  useSystemPrefs,
  updateSystemPrefs,
  triggerScreensaverNow,
  getActiveProfile,
  getSystemPrefs
} from "../system/prefs/systemPrefs";
export { PinPadSheet } from "../system/prefs/PinPadSheet";
export type {
  AIChatMessage,
  AIConfigSnapshot,
  AIConfigUpdate,
  AIProviderType,
  AIVisionMode,
  AIStreamEvent,
  CompanionConfigSnapshot,
  CompanionConfigUpdate,
  CompanionMood,
  TTSProvider,
  ConnectedPlayerInfo,
  DisplayModeInfo,
  ExternalDriveInfo,
  GameManifestItem,
  GamepadButtonName,
  InstalledAppEntry,
  NativeAudioTrack,
  NativePlayerTick,
  NetworkDiagnosticsInfo,
  RemoteCommand,
  RemoteSyncParams,
  SpeedTestResult,
  SystemLogEntry,
  SystemStatusSnapshot,
  SystemStorageInfo,
  TVSystemPrefs,
  TVUserProfile,
  UpdateCheckResult
} from "../system/bridge/nativeBridge";
export type {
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
export { TVButton, Poster, Shelf, Sheet, PageTransition, ProgressBar } from "./components";
export { QRCodeSVG, encodeQRMatrix } from "../system/home/QRCodeSVG";
