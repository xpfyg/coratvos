import { useCallback, useSyncExternalStore } from "react";
import type {
  CustomWallpaperKind,
  DynamicWallpaperStyle,
  HomeFolderRecord,
  ScreensaverStyle,
  SystemLocaleSetting,
  TVSystemPrefs,
  TVUserProfile,
  WallpaperTopShelfMode
} from "../bridge/types";
import {
  getSoundPlaySeq,
  playTvSound,
  type PlayTvSoundOptions,
  type TVSoundKind,
} from "../sound/tvSoundEngine";

export {
  getSoundPlaySeq,
  type PlayTvSoundOptions,
  type TVSoundKind,
  type ScreensaverStyle,
  type SystemLocaleSetting,
  type DynamicWallpaperStyle,
  type WallpaperTopShelfMode,
  type CustomWallpaperKind
};

export const SYSTEM_PREFS_STORAGE_KEY = "coraos_system_prefs_v1";
const LEGACY_PREFS_STORAGE_KEY = "mactv_system_prefs_v1";

export const DEFAULT_PROFILES: TVUserProfile[] = [
  { id: "default", name: "主账号", color: "#0A84FF", isKids: false },
  { id: "kids", name: "儿童模式", color: "#30D158", isKids: true }
];

export const DEFAULT_SYSTEM_PREFS: TVSystemPrefs = {
  language: "auto",
  overscanScale: 1,
  screensaverMinutes: 5,
  screensaverStyle: "aerial",
  autoSleepMinutes: 0,
  uiSoundEnabled: true,
  reduceMotion: false,
  clock24h: true,
  subtitleScale: 1,
  preferredAudioLang: "zh",
  preferredSubLang: "zh",
  audioDelayMs: 0,
  proxyURL: "",
  matchFrameRate: false,
  matchDynamicRange: false,
  cecEnabled: true,
  cecPowerOnTv: true,
  cecStandbyTv: false,
  openAtLogin: false,
  startupAppId: "home",
  profiles: DEFAULT_PROFILES,
  activeProfileId: "default",
  pinCode: "",
  pinLockSettings: false,
  licenseKey: "",
  proTrialStartedAt: 0,
  devProPreview: false,
  uninstalledExternalAppIds: [],
  homeAppOrder: [],
  homeFolders: [],
  oobeCompleted: false,
  dockAppOrder: [],
  externalAppOrder: [],
  wallpaperStyle: "off",
  customWallpaperUrl: "",
  customWallpaperKind: "video",
  customWallpaperName: "",
  wallpaperTopShelfMode: "smart",
  wallpaperSound: false,
  aerialVideoDirs: [],
  dlnaEnabled: true,
  airplayEnabled: true,
  castingName: ""
};

export function inferWallpaperKindFromUrl(url: string): CustomWallpaperKind {
  const raw = String(url || "").trim();
  if (!raw) return "image";
  let pathname = raw.toLowerCase();
  try {
    pathname = new URL(raw, "http://127.0.0.1").pathname.toLowerCase();
  } catch {
    pathname = raw.split("?")[0].split("#")[0].toLowerCase();
  }
  if (
    pathname.endsWith(".mp4") ||
    pathname.endsWith(".webm") ||
    pathname.endsWith(".mov") ||
    pathname.endsWith(".m4v") ||
    pathname.endsWith(".ogg") ||
    pathname.endsWith(".ogv")
  ) {
    return "video";
  }
  return "image";
}

function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n));
}

function normalizeProfiles(raw: unknown): TVUserProfile[] {
  if (!Array.isArray(raw) || raw.length === 0) return DEFAULT_PROFILES;
  const out: TVUserProfile[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
    const id = typeof obj.id === "string" && obj.id.trim() ? obj.id.trim() : "";
    const name = typeof obj.name === "string" && obj.name.trim() ? obj.name.trim().slice(0, 14) : "";
    if (!id || !name || seen.has(id)) continue;
    seen.add(id);
    out.push({
      id,
      name,
      color: typeof obj.color === "string" && obj.color ? obj.color : "#0A84FF",
      isKids: Boolean(obj.isKids)
    });
  }
  return out.length > 0 ? out : DEFAULT_PROFILES;
}

function normalizeHomeFolders(raw: unknown): HomeFolderRecord[] {
  if (!Array.isArray(raw)) return [];
  const out: HomeFolderRecord[] = [];
  const seenFolderIds = new Set<string>();
  const seenAppIds = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
    const id = typeof obj.id === "string" ? obj.id.trim() : "";
    const name = typeof obj.name === "string" ? obj.name.trim().slice(0, 24) : "";
    if (!id || !name || seenFolderIds.has(id)) continue;
    const rawApps = Array.isArray(obj.appIds) ? obj.appIds : [];
    const appIds: string[] = [];
    for (const a of rawApps) {
      if (typeof a !== "string") continue;
      const clean = a.trim();
      if (!clean || seenAppIds.has(clean)) continue;
      seenAppIds.add(clean);
      appIds.push(clean);
    }
    if (appIds.length === 0) continue;
    seenFolderIds.add(id);
    out.push({ id, name, appIds });
  }
  return out;
}

export function normalizeSystemPrefs(raw?: unknown): TVSystemPrefs {
  const r = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const audioLang = r.preferredAudioLang;
  const subLang = r.preferredSubLang;

  const rawOverscan = typeof r.overscanScale === "number" && Number.isFinite(r.overscanScale)
    ? r.overscanScale
    : DEFAULT_SYSTEM_PREFS.overscanScale;
  const rawSubScale = typeof r.subtitleScale === "number" && Number.isFinite(r.subtitleScale)
    ? r.subtitleScale
    : DEFAULT_SYSTEM_PREFS.subtitleScale;
  const rawDelay = typeof r.audioDelayMs === "number" && Number.isFinite(r.audioDelayMs)
    ? r.audioDelayMs
    : DEFAULT_SYSTEM_PREFS.audioDelayMs;
  const rawScreensaver = typeof r.screensaverMinutes === "number" && Number.isFinite(r.screensaverMinutes)
    ? r.screensaverMinutes
    : DEFAULT_SYSTEM_PREFS.screensaverMinutes;
  const rawSleep = typeof r.autoSleepMinutes === "number" && Number.isFinite(r.autoSleepMinutes)
    ? r.autoSleepMinutes
    : DEFAULT_SYSTEM_PREFS.autoSleepMinutes;

  const profiles = normalizeProfiles(r.profiles);
  const rawActiveId = typeof r.activeProfileId === "string" ? r.activeProfileId : DEFAULT_SYSTEM_PREFS.activeProfileId;
  const activeProfileId = profiles.some((p) => p.id === rawActiveId) ? rawActiveId : profiles[0].id;
  const rawPin = typeof r.pinCode === "string" ? r.pinCode.trim() : "";
  const pinCode = /^\d{4}$/.test(rawPin) ? rawPin : "";

  const rawLanguage = r.language;
  const language: SystemLocaleSetting =
    rawLanguage === "auto" ||
    rawLanguage === "zh-CN" ||
    rawLanguage === "zh-TW" ||
    rawLanguage === "en" ||
    rawLanguage === "ja"
      ? rawLanguage
      : DEFAULT_SYSTEM_PREFS.language!;

  const rawScreensaverStyle = r.screensaverStyle;
  const screensaverStyle: ScreensaverStyle =
    rawScreensaverStyle === "aerial" ||
    rawScreensaverStyle === "gallery" ||
    rawScreensaverStyle === "aurora" ||
    rawScreensaverStyle === "minimal" ||
    rawScreensaverStyle === "cosmos"
      ? rawScreensaverStyle
      : DEFAULT_SYSTEM_PREFS.screensaverStyle;

  const normalizeIdList = (rawList: unknown): string[] =>
    Array.isArray(rawList)
      ? Array.from(
          new Set(
            rawList
              .filter((x): x is string => typeof x === "string" && x.trim().length > 0)
              .map((x) => x.trim())
          )
        )
      : [];

  const dockAppOrder = normalizeIdList(r.dockAppOrder);
  const externalAppOrder = normalizeIdList(r.externalAppOrder);
  const rawHomeOrder = normalizeIdList(r.homeAppOrder);
  const homeAppOrder =
    rawHomeOrder.length > 0
      ? rawHomeOrder
      : dockAppOrder.length > 0 || externalAppOrder.length > 0
        ? Array.from(new Set([...dockAppOrder, ...externalAppOrder]))
        : [];

  const rawWallpaperStyle = r.wallpaperStyle;
  const wallpaperStyle: DynamicWallpaperStyle =
    rawWallpaperStyle === "off" ||
    rawWallpaperStyle === "aurora-flow" ||
    rawWallpaperStyle === "cyber-prism" ||
    rawWallpaperStyle === "deep-ocean" ||
    rawWallpaperStyle === "molten-gold" ||
    rawWallpaperStyle === "custom"
      ? rawWallpaperStyle
      : DEFAULT_SYSTEM_PREFS.wallpaperStyle!;

  const customWallpaperUrl =
    typeof r.customWallpaperUrl === "string" ? r.customWallpaperUrl.trim() : "";

  const customWallpaperKind: CustomWallpaperKind =
    r.customWallpaperKind === "video" || r.customWallpaperKind === "image"
      ? r.customWallpaperKind
      : customWallpaperUrl
        ? inferWallpaperKindFromUrl(customWallpaperUrl)
        : "video";

  const customWallpaperName =
    typeof r.customWallpaperName === "string" ? r.customWallpaperName.trim().slice(0, 80) : "";

  const rawTopShelfMode = r.wallpaperTopShelfMode;
  const wallpaperTopShelfMode: WallpaperTopShelfMode =
    rawTopShelfMode === "smart" ||
    rawTopShelfMode === "shelf_priority" ||
    rawTopShelfMode === "wallpaper_only"
      ? rawTopShelfMode
      : DEFAULT_SYSTEM_PREFS.wallpaperTopShelfMode!;

  return {
    language,
    overscanScale: Number(clamp(rawOverscan, 0.9, 1).toFixed(2)),
    screensaverMinutes: Math.max(0, Math.round(rawScreensaver)),
    screensaverStyle,
    autoSleepMinutes: Math.max(0, Math.round(rawSleep)),
    uiSoundEnabled: typeof r.uiSoundEnabled === "boolean" ? r.uiSoundEnabled : DEFAULT_SYSTEM_PREFS.uiSoundEnabled,
    reduceMotion: typeof r.reduceMotion === "boolean" ? r.reduceMotion : DEFAULT_SYSTEM_PREFS.reduceMotion,
    clock24h: typeof r.clock24h === "boolean" ? r.clock24h : DEFAULT_SYSTEM_PREFS.clock24h,
    subtitleScale: Number(clamp(rawSubScale, 0.75, 1.5).toFixed(2)),
    preferredAudioLang: audioLang === "zh" || audioLang === "en" || audioLang === "orig" ? audioLang : "zh",
    preferredSubLang: subLang === "zh" || subLang === "en" || subLang === "off" ? subLang : "zh",
    audioDelayMs: Math.round(clamp(rawDelay, -200, 300)),
    proxyURL: typeof r.proxyURL === "string" ? r.proxyURL.trim() : "",
    matchFrameRate: typeof r.matchFrameRate === "boolean" ? r.matchFrameRate : DEFAULT_SYSTEM_PREFS.matchFrameRate,
    matchDynamicRange: typeof r.matchDynamicRange === "boolean" ? r.matchDynamicRange : DEFAULT_SYSTEM_PREFS.matchDynamicRange,
    cecEnabled: typeof r.cecEnabled === "boolean" ? r.cecEnabled : DEFAULT_SYSTEM_PREFS.cecEnabled,
    cecPowerOnTv: typeof r.cecPowerOnTv === "boolean" ? r.cecPowerOnTv : DEFAULT_SYSTEM_PREFS.cecPowerOnTv,
    cecStandbyTv: typeof r.cecStandbyTv === "boolean" ? r.cecStandbyTv : DEFAULT_SYSTEM_PREFS.cecStandbyTv,
    openAtLogin: typeof r.openAtLogin === "boolean" ? r.openAtLogin : DEFAULT_SYSTEM_PREFS.openAtLogin,
    startupAppId: typeof r.startupAppId === "string" && r.startupAppId.trim() ? r.startupAppId.trim() : "home",
    profiles,
    activeProfileId,
    pinCode,
    pinLockSettings: typeof r.pinLockSettings === "boolean" ? r.pinLockSettings : DEFAULT_SYSTEM_PREFS.pinLockSettings,
    licenseKey: typeof r.licenseKey === "string" ? r.licenseKey.trim().toUpperCase() : "",
    proTrialStartedAt:
      typeof r.proTrialStartedAt === "number" && Number.isFinite(r.proTrialStartedAt) && r.proTrialStartedAt > 0
        ? Math.floor(r.proTrialStartedAt)
        : 0,
    devProPreview: typeof r.devProPreview === "boolean" ? r.devProPreview : false,
    uninstalledExternalAppIds: normalizeIdList(r.uninstalledExternalAppIds),
    homeAppOrder,
    homeFolders: normalizeHomeFolders(r.homeFolders),
    oobeCompleted: typeof r.oobeCompleted === "boolean" ? r.oobeCompleted : DEFAULT_SYSTEM_PREFS.oobeCompleted,
    dockAppOrder,
    externalAppOrder,
    wallpaperStyle,
    customWallpaperUrl,
    customWallpaperKind,
    customWallpaperName,
    wallpaperTopShelfMode,
    wallpaperSound: typeof r.wallpaperSound === "boolean" ? r.wallpaperSound : DEFAULT_SYSTEM_PREFS.wallpaperSound,
    aerialVideoDirs: normalizeIdList(r.aerialVideoDirs),
    dlnaEnabled: typeof r.dlnaEnabled === "boolean" ? r.dlnaEnabled : DEFAULT_SYSTEM_PREFS.dlnaEnabled,
    airplayEnabled: typeof r.airplayEnabled === "boolean" ? r.airplayEnabled : DEFAULT_SYSTEM_PREFS.airplayEnabled,
    castingName: typeof r.castingName === "string" ? r.castingName.trim().slice(0, 64) : DEFAULT_SYSTEM_PREFS.castingName
  };
}

export function getActiveProfile(prefs: TVSystemPrefs): TVUserProfile {
  return prefs.profiles.find((p) => p.id === prefs.activeProfileId) || prefs.profiles[0] || DEFAULT_PROFILES[0];
}

function readLocalPrefs(): TVSystemPrefs {
  try {
    if (typeof localStorage === "undefined") return DEFAULT_SYSTEM_PREFS;
    const raw =
      localStorage.getItem(SYSTEM_PREFS_STORAGE_KEY) ||
      localStorage.getItem(LEGACY_PREFS_STORAGE_KEY);
    return normalizeSystemPrefs(raw ? JSON.parse(raw) : null);
  } catch {
    return DEFAULT_SYSTEM_PREFS;
  }
}

export function applyPrefsToDOM(prefs: TVSystemPrefs) {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  root.style.setProperty("--overscan-scale", String(prefs.overscanScale));
  root.style.setProperty("--sub-scale", String(prefs.subtitleScale));
  root.dataset.reduceMotion = prefs.reduceMotion ? "true" : "false";
}

let currentPrefs: TVSystemPrefs = readLocalPrefs();
applyPrefsToDOM(currentPrefs);

const listeners = new Set<() => void>();
const screensaverListeners = new Set<() => void>();
const oobeListeners = new Set<() => void>();

function emitPrefs() {
  for (const fn of listeners) fn();
}

export function getSystemPrefs(): TVSystemPrefs {
  return currentPrefs;
}

export function isUiSoundEnabled(): boolean {
  return currentPrefs.uiSoundEnabled;
}

export function updateSystemPrefs(
  patch: Partial<TVSystemPrefs>,
  options: { syncHost?: boolean } = {}
): TVSystemPrefs {
  currentPrefs = normalizeSystemPrefs({ ...currentPrefs, ...patch });
  applyPrefsToDOM(currentPrefs);
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(SYSTEM_PREFS_STORAGE_KEY, JSON.stringify(currentPrefs));
    }
  } catch {
    /* ignore quota errors */
  }
  emitPrefs();

  if (options.syncHost !== false && typeof fetch !== "undefined") {
    void fetch("/api/system/prefs", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(currentPrefs)
    }).catch(() => {});
  }
  return currentPrefs;
}

export async function hydrateSystemPrefsFromHost(): Promise<TVSystemPrefs> {
  if (typeof fetch === "undefined") return currentPrefs;
  try {
    const res = await fetch("/api/system/status");
    if (!res.ok) return currentPrefs;
    const snap = (await res.json()) as { prefs?: Partial<TVSystemPrefs>; openAtLogin?: boolean };
    const patch: Partial<TVSystemPrefs> = { ...(snap?.prefs || {}) };
    if (typeof snap?.openAtLogin === "boolean" && patch.openAtLogin === undefined) {
      patch.openAtLogin = snap.openAtLogin;
    }
    if (Object.keys(patch).length > 0) {
      return updateSystemPrefs(patch, { syncHost: false });
    }
  } catch {
    /* standalone web preview */
  }
  return currentPrefs;
}

export function useSystemPrefs(): [TVSystemPrefs, (patch: Partial<TVSystemPrefs>) => void] {
  const prefs = useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    () => currentPrefs,
    () => DEFAULT_SYSTEM_PREFS
  );
  const setPrefs = useCallback((patch: Partial<TVSystemPrefs>) => {
    updateSystemPrefs(patch);
  }, []);
  return [prefs, setPrefs];
}

export function triggerScreensaverNow() {
  for (const fn of screensaverListeners) fn();
}

export function onScreensaverTrigger(fn: () => void): () => void {
  screensaverListeners.add(fn);
  return () => screensaverListeners.delete(fn);
}

export function triggerOobeNow() {
  for (const fn of oobeListeners) fn();
}

export function onOobeTrigger(fn: () => void): () => void {
  oobeListeners.add(fn);
  return () => oobeListeners.delete(fn);
}

/** 为跨平台宿主（Electron / Linux TVOS）提供 Apple tvOS 物理建模触感音效 */
export function playWebUiSound(kind: TVSoundKind = "focus", opts?: PlayTvSoundOptions) {
  if (!currentPrefs.uiSoundEnabled || typeof window === "undefined") return;
  playTvSound(kind, opts);
}
