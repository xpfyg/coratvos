import { useCallback, useSyncExternalStore } from "react";
import type { TVSystemPrefs, TVUserProfile } from "../bridge/types";

export const SYSTEM_PREFS_STORAGE_KEY = "coraos_system_prefs_v1";
const LEGACY_PREFS_STORAGE_KEY = "mactv_system_prefs_v1";

export const DEFAULT_PROFILES: TVUserProfile[] = [
  { id: "default", name: "主账号", color: "#0A84FF", isKids: false },
  { id: "kids", name: "儿童模式", color: "#30D158", isKids: true }
];

export const DEFAULT_SYSTEM_PREFS: TVSystemPrefs = {
  overscanScale: 1,
  screensaverMinutes: 5,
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
  pinLockSettings: false
};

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

  return {
    overscanScale: Number(clamp(rawOverscan, 0.9, 1).toFixed(2)),
    screensaverMinutes: Math.max(0, Math.round(rawScreensaver)),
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
    pinLockSettings: typeof r.pinLockSettings === "boolean" ? r.pinLockSettings : DEFAULT_SYSTEM_PREFS.pinLockSettings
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

let sharedAudioCtx: AudioContext | null = null;

/** 为跨平台宿主（Electron / Linux TVOS）提供轻柔的 tvOS 焦点与确认音效 */
export function playWebUiSound(kind: "focus" | "select" | "back") {
  if (!currentPrefs.uiSoundEnabled || typeof window === "undefined") return;
  const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctx) return;

  try {
    if (!sharedAudioCtx) sharedAudioCtx = new Ctx();
    if (sharedAudioCtx.state === "suspended") void sharedAudioCtx.resume();

    const now = sharedAudioCtx.currentTime;
    const osc = sharedAudioCtx.createOscillator();
    const gain = sharedAudioCtx.createGain();
    osc.type = kind === "focus" ? "sine" : "triangle";

    if (kind === "focus") {
      osc.frequency.setValueAtTime(640, now);
      osc.frequency.exponentialRampToValueAtTime(790, now + 0.02);
      gain.gain.setValueAtTime(0.022, now);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.026);
      osc.connect(gain).connect(sharedAudioCtx.destination);
      osc.start(now);
      osc.stop(now + 0.028);
    } else if (kind === "select") {
      osc.frequency.setValueAtTime(520, now);
      osc.frequency.exponentialRampToValueAtTime(840, now + 0.036);
      gain.gain.setValueAtTime(0.036, now);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.045);
      osc.connect(gain).connect(sharedAudioCtx.destination);
      osc.start(now);
      osc.stop(now + 0.048);
    } else {
      osc.frequency.setValueAtTime(560, now);
      osc.frequency.exponentialRampToValueAtTime(340, now + 0.038);
      gain.gain.setValueAtTime(0.032, now);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.046);
      osc.connect(gain).connect(sharedAudioCtx.destination);
      osc.start(now);
      osc.stop(now + 0.05);
    }
  } catch {
    /* ignore audio autoplay blocks */
  }
}
