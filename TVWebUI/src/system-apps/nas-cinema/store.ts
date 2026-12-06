import { NativeBridge } from "@cora/sdk";
import { DEFAULT_TMDB_API_KEY, DEFAULT_TMDB_BASE_URL } from "./services/tmdbScraper";
import type {
  DirSnapshotMap,
  NASMediaItem,
  NASSettings,
  NASSortBy,
  NASSortOrder,
  ScrapeCacheMap,
  WatchHistory,
  WebDAVServerConfig
} from "./types";

export const STORAGE_KEY = "coraos_react_nas_store_v1";
const LEGACY_STORAGE_KEY = "mactv_react_nas_store_v1";

const ARTWORK_CACHE_HOSTS = new Set(["image.tmdb.org"]);

export const DEFAULT_NAS_SETTINGS: NASSettings = {
  autoScanOnLaunch: true,
  preferLocalNfo: true,
  metadataLanguage: "auto",
  tmdbBaseURL: DEFAULT_TMDB_BASE_URL,
  autoPlayNextEpisode: true,
  preferExternalSubtitles: true,
  subtitleScale: 1,
  subtitleDelayDefaultSec: 0,
  openSubtitlesKey: "",
  sortBy: "recent",
  sortOrder: "desc"
};

export interface NASStore {
  tmdbKey: string;
  /** 兼容历史数据结构字段（已废弃，不再读取或展示） */
  fanartKey?: string;
  servers: WebDAVServerConfig[];
  items: NASMediaItem[];
  watchHistory: WatchHistory;
  watchHistoryByProfile: Record<string, WatchHistory>;
  scrapeCache: ScrapeCacheMap;
  dirSnapshots: DirSnapshotMap;
  settings: NASSettings;
}

const KIDS_SAFE_GENRES = new Set([
  "动画", "家庭", "音乐", "纪录",
  "動畫", "紀錄", "音樂",
  "Animation", "Family", "Music", "Documentary",
  "アニメーション", "ファミリー", "音楽", "ドキュメンタリー"
]);

function normalizeHistory(raw: unknown): WatchHistory {
  const out: WatchHistory = {};
  if (!raw || typeof raw !== "object") return out;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v === "number") {
      out[k] = { pos: v, dur: 0 };
    } else if (v && typeof v === "object" && "pos" in v) {
      const obj = v as { pos: unknown; dur?: unknown; watched?: unknown; updatedAt?: unknown };
      out[k] = {
        pos: Number(obj.pos) || 0,
        dur: Number(obj.dur) || 0,
        watched: typeof obj.watched === "boolean" ? obj.watched : undefined,
        updatedAt: typeof obj.updatedAt === "number" ? obj.updatedAt : undefined
      };
    }
  }
  return out;
}

function normalizeHistoryByProfile(raw: unknown, fallbackDefault: WatchHistory): Record<string, WatchHistory> {
  const out: Record<string, WatchHistory> = {};
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    for (const [pid, hist] of Object.entries(raw as Record<string, unknown>)) {
      out[pid] = normalizeHistory(hist);
    }
  }
  if (!out.default || Object.keys(out.default).length === 0) {
    out.default = fallbackDefault;
  }
  return out;
}

function normalizeSettings(raw: unknown): NASSettings {
  const r = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const sortBy = r.sortBy === "rating" || r.sortBy === "year" || r.sortBy === "title" || r.sortBy === "recent"
    ? r.sortBy
    : DEFAULT_NAS_SETTINGS.sortBy;
  const sortOrder = r.sortOrder === "asc" || r.sortOrder === "desc" ? r.sortOrder : DEFAULT_NAS_SETTINGS.sortOrder;
  const metadataLanguage =
    r.metadataLanguage === "auto" ||
    r.metadataLanguage === "zh-CN" ||
    r.metadataLanguage === "zh-TW" ||
    r.metadataLanguage === "en-US" ||
    r.metadataLanguage === "ja-JP"
      ? r.metadataLanguage
      : DEFAULT_NAS_SETTINGS.metadataLanguage;
  const scaleNum = Number(r.subtitleScale);
  const delayNum = Number(r.subtitleDelayDefaultSec);

  return {
    autoScanOnLaunch: typeof r.autoScanOnLaunch === "boolean" ? r.autoScanOnLaunch : DEFAULT_NAS_SETTINGS.autoScanOnLaunch,
    preferLocalNfo: typeof r.preferLocalNfo === "boolean" ? r.preferLocalNfo : DEFAULT_NAS_SETTINGS.preferLocalNfo,
    metadataLanguage,
    tmdbBaseURL: typeof r.tmdbBaseURL === "string" && r.tmdbBaseURL.trim()
      ? r.tmdbBaseURL.trim().replace(/\/+$/, "")
      : DEFAULT_NAS_SETTINGS.tmdbBaseURL,
    autoPlayNextEpisode:
      typeof r.autoPlayNextEpisode === "boolean"
        ? r.autoPlayNextEpisode
        : DEFAULT_NAS_SETTINGS.autoPlayNextEpisode,
    preferExternalSubtitles:
      typeof r.preferExternalSubtitles === "boolean"
        ? r.preferExternalSubtitles
        : DEFAULT_NAS_SETTINGS.preferExternalSubtitles,
    subtitleScale: Number.isFinite(scaleNum) && scaleNum >= 0.7 && scaleNum <= 1.6 ? scaleNum : DEFAULT_NAS_SETTINGS.subtitleScale,
    subtitleDelayDefaultSec: Number.isFinite(delayNum) && Math.abs(delayNum) <= 30 ? delayNum : DEFAULT_NAS_SETTINGS.subtitleDelayDefaultSec,
    openSubtitlesKey: typeof r.openSubtitlesKey === "string" ? r.openSubtitlesKey : DEFAULT_NAS_SETTINGS.openSubtitlesKey,
    sortBy,
    sortOrder
  };
}

function normalizeServers(raw: unknown): WebDAVServerConfig[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((s): s is WebDAVServerConfig => Boolean(s && typeof s === "object" && "baseURL" in s))
    .map((s) => ({
      ...s,
      scanSubdirs: s.scanSubdirs !== false
    }));
}

function normalize(raw: Record<string, unknown> | null | undefined): NASStore {
  const r = raw || {};
  const watchHistory = normalizeHistory(r.watchHistory);
  return {
    tmdbKey: (r.tmdbKey as string) || (r.tmdbApiKey as string) || DEFAULT_TMDB_API_KEY,
    fanartKey: typeof r.fanartKey === "string" ? r.fanartKey : "",
    servers: normalizeServers(r.servers),
    items: Array.isArray(r.items) ? (r.items as NASMediaItem[]) : [],
    watchHistory,
    watchHistoryByProfile: normalizeHistoryByProfile(r.watchHistoryByProfile, watchHistory),
    scrapeCache:
      r.scrapeCache && typeof r.scrapeCache === "object" && !Array.isArray(r.scrapeCache)
        ? (r.scrapeCache as ScrapeCacheMap)
        : {},
    dirSnapshots:
      r.dirSnapshots && typeof r.dirSnapshots === "object" && !Array.isArray(r.dirSnapshots)
        ? (r.dirSnapshots as DirSnapshotMap)
        : {},
    settings: normalizeSettings(r.settings)
  };
}

export function getProfileWatchHistory(
  store: Pick<NASStore, "watchHistory" | "watchHistoryByProfile">,
  profileId: string
): WatchHistory {
  if (store.watchHistoryByProfile && store.watchHistoryByProfile[profileId]) {
    return store.watchHistoryByProfile[profileId];
  }
  return profileId === "default" ? store.watchHistory : {};
}

export function filterItemsForProfile(items: NASMediaItem[], isKids: boolean): NASMediaItem[] {
  if (!isKids) return items;
  return items.filter((it) => it.genres.some((g) => KIDS_SAFE_GENRES.has(g)));
}

/** 同步读取 localStorage 缓存（首帧可用） */
export function loadLocalStore(): NASStore {
  try {
    const raw = localStorage.getItem(STORAGE_KEY) || localStorage.getItem(LEGACY_STORAGE_KEY);
    return normalize(raw ? JSON.parse(raw) : null);
  } catch {
    return normalize(null);
  }
}

/** 读取原生持久化（CoraOS 用户数据目录/nas_store.json），失败时回落到 localStorage */
export async function loadStore(): Promise<NASStore> {
  try {
    const raw = await NativeBridge.loadPersistentStore();
    if (raw && Object.keys(raw).length > 0) {
      return normalize(raw);
    }
  } catch {
    /* 无原生服务 */
  }
  return loadLocalStore();
}

export function saveStore(s: NASStore) {
  const payload = { ...s, tmdbApiKey: s.tmdbKey };
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // localStorage 容量受限时保留核心影库和刮削缓存，裁剪目录快照
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...payload, dirSnapshots: {} }));
    } catch {
      /* quota */
    }
  }
  void NativeBridge.savePersistentStore(payload);
}

/** 将 TMDB 远端图片 URL 转为本地磁盘缓存代理路径 */
export function resolveArtworkURL(url?: string): string | undefined {
  if (!url) return undefined;
  if (url.startsWith("/api/img-cache")) return url;
  try {
    const parsed = new URL(url);
    if (parsed.protocol === "https:" && ARTWORK_CACHE_HOSTS.has(parsed.hostname)) {
      return `/api/img-cache?url=${encodeURIComponent(url)}`;
    }
  } catch {
    /* 非标准 URL 原样返回 */
  }
  return url;
}

export function isFileWatched(fileId: string, history: WatchHistory = {}): boolean {
  const h = history?.[fileId];
  if (!h) return false;
  if (h.watched) return true;
  if (h.dur > 0 && (h.pos >= h.dur - 4 || h.pos / h.dur >= 0.94)) return true;
  return false;
}

export function computeResumeSeconds(fileId: string, history: WatchHistory = {}): number {
  const h = history?.[fileId];
  if (!h || h.watched) return 0;
  if (h.pos > 5 && (h.dur <= 0 || (h.pos < h.dur - 4 && h.pos / h.dur < 0.94))) {
    return h.pos;
  }
  return 0;
}

/** 合并观看记录到条目上 */
export function enrichWithHistory(items: NASMediaItem[], history: WatchHistory): NASMediaItem[] {
  return items.map((it) => {
    let best: { id: string; pos: number; dur: number; updatedAt: number; watched: boolean } | null = null;
    let watchedCount = 0;

    for (const f of it.files) {
      const h = history[f.id];
      const fWatched = isFileWatched(f.id, history);
      if (fWatched) watchedCount++;
      if (!h) continue;
      if (h.pos > 10 || fWatched) {
        const ts = h.updatedAt ?? 0;
        if (!best || ts >= best.updatedAt) {
          best = { id: f.id, pos: h.pos, dur: h.dur, updatedAt: ts, watched: fWatched };
        }
      }
    }

    const allWatched = it.files.length > 0 && watchedCount === it.files.length;
    const latestFileAdded = it.addedAt ?? it.files.reduce((mx, f) => Math.max(mx, f.addedAt ?? 0), 0);

    if (!best) {
      return {
        ...it,
        addedAt: latestFileAdded || it.addedAt,
        watched: allWatched || undefined
      };
    }

    return {
      ...it,
      addedAt: latestFileAdded || it.addedAt,
      watched: allWatched,
      watchProgressSeconds: best.watched ? best.dur : best.pos,
      watchDurationSeconds: best.dur,
      lastPlayedFileID: best.id
    };
  });
}

export function progressOf(it: NASMediaItem): number | undefined {
  if (!it.watchProgressSeconds || !it.watchDurationSeconds) return undefined;
  return Math.min(1, it.watchProgressSeconds / it.watchDurationSeconds);
}

export function sortMediaItems(
  items: NASMediaItem[],
  sortBy: NASSortBy,
  sortOrder: NASSortOrder
): NASMediaItem[] {
  const dir = sortOrder === "asc" ? 1 : -1;
  return [...items].sort((a, b) => {
    if (sortBy === "rating") {
      if (a.rating !== b.rating) return (a.rating - b.rating) * dir;
    } else if (sortBy === "year") {
      const ya = Number(a.year) || 0;
      const yb = Number(b.year) || 0;
      if (ya !== yb) return (ya - yb) * dir;
    } else if (sortBy === "recent") {
      const aa = a.addedAt ?? 0;
      const ab = b.addedAt ?? 0;
      if (aa !== ab) return (aa - ab) * dir;
    }
    return a.title.localeCompare(b.title, "zh-CN", { numeric: true }) * (sortBy === "title" ? dir : 1);
  });
}

export function buildEpisodeKey(season?: number, episode?: number): string {
  return `S${String(season ?? 1).padStart(2, "0")}E${String(episode ?? 0).padStart(2, "0")}`;
}

export function episodeLabel(f: { seasonNumber?: number; episodeNumber?: number }, idx: number) {
  return f.seasonNumber && f.episodeNumber
    ? `S${String(f.seasonNumber).padStart(2, "0")}E${String(f.episodeNumber).padStart(2, "0")}`
    : `第 ${idx + 1} 集`;
}

export function formatTime(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return "0:00";
  const t = Math.floor(sec);
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = t % 60;
  const p = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${p(m)}:${p(s)}` : `${m}:${p(s)}`;
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "";
  const gb = bytes / (1024 * 1024 * 1024);
  if (gb >= 1) return `${gb.toFixed(gb >= 10 ? 1 : 2)} GB`;
  const mb = bytes / (1024 * 1024);
  return `${Math.max(1, Math.round(mb))} MB`;
}
