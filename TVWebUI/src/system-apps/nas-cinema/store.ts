import { NativeBridge } from "@cora/sdk";
import { DEFAULT_FANART_API_KEY, DEFAULT_TMDB_API_KEY } from "./services/tmdbScraper";
import type {
  DirSnapshotMap,
  NASMediaItem,
  ScrapeCacheMap,
  WatchHistory,
  WebDAVServerConfig
} from "./types";

export const STORAGE_KEY = "coraos_react_nas_store_v1";
const LEGACY_STORAGE_KEY = "mactv_react_nas_store_v1";

const ARTWORK_CACHE_HOSTS = new Set(["image.tmdb.org", "assets.fanart.tv"]);

export interface NASStore {
  tmdbKey: string;
  fanartKey: string;
  servers: WebDAVServerConfig[];
  items: NASMediaItem[];
  watchHistory: WatchHistory;
  watchHistoryByProfile: Record<string, WatchHistory>;
  scrapeCache: ScrapeCacheMap;
  dirSnapshots: DirSnapshotMap;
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
    if (typeof v === "number") out[k] = { pos: v, dur: 0 };
    else if (v && typeof v === "object" && "pos" in v) out[k] = v as { pos: number; dur: number };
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

function normalize(raw: Record<string, unknown> | null | undefined): NASStore {
  const r = raw || {};
  const watchHistory = normalizeHistory(r.watchHistory);
  return {
    tmdbKey: (r.tmdbKey as string) || (r.tmdbApiKey as string) || DEFAULT_TMDB_API_KEY,
    fanartKey: (r.fanartKey as string) || (r.fanartApiKey as string) || DEFAULT_FANART_API_KEY,
    servers: Array.isArray(r.servers) ? (r.servers as WebDAVServerConfig[]) : [],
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
        : {}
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
  const payload = { ...s, tmdbApiKey: s.tmdbKey, fanartApiKey: s.fanartKey };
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

/** 将 TMDB / Fanart.tv 远端图片 URL 转为本地磁盘缓存代理路径 */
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

/** 合并观看记录到条目上 */
export function enrichWithHistory(items: NASMediaItem[], history: WatchHistory): NASMediaItem[] {
  return items.map((it) => {
    let best: { id: string; pos: number; dur: number } | null = null;
    for (const f of it.files) {
      const h = history[f.id];
      if (h && h.pos > 10) best = { id: f.id, ...h };
    }
    if (!best) return it;
    return {
      ...it,
      watchProgressSeconds: best.pos,
      watchDurationSeconds: best.dur,
      lastPlayedFileID: best.id
    };
  });
}

export function progressOf(it: NASMediaItem): number | undefined {
  if (!it.watchProgressSeconds || !it.watchDurationSeconds) return undefined;
  return Math.min(1, it.watchProgressSeconds / it.watchDurationSeconds);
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
