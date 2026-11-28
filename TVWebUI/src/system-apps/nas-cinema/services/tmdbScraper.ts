import { getActiveLocale, LOCALE_DESCRIPTORS, type ResolvedLocale } from "@cora/sdk";
import type { NASMediaItem, NASVideoFile, ScrapeCacheEntry, ScrapeCacheMap } from "../types";

export const DEFAULT_TMDB_API_KEY =
  (import.meta.env.VITE_TMDB_API_KEY as string | undefined) || "";
export const DEFAULT_FANART_API_KEY =
  (import.meta.env.VITE_FANART_API_KEY as string | undefined) || "";

const TMDB_POSTER_BASE = "https://image.tmdb.org/t/p/w500";
const TMDB_BACKDROP_BASE = "https://image.tmdb.org/t/p/w1280";
const MISS_TTL_MS = 7 * 24 * 60 * 60 * 1000;

const GENRE_MAPS: Record<ResolvedLocale, Record<number, string>> = {
  "zh-CN": {
    28: "动作", 12: "冒险", 16: "动画", 35: "喜剧", 80: "犯罪",
    99: "纪录", 18: "剧情", 10751: "家庭", 14: "奇幻", 36: "历史",
    27: "恐怖", 10402: "音乐", 9648: "悬疑", 10749: "爱情", 878: "科幻",
    53: "惊悚", 10752: "战争", 37: "西部", 10759: "动作冒险", 10765: "科幻奇幻"
  },
  "zh-TW": {
    28: "動作", 12: "冒險", 16: "動畫", 35: "喜劇", 80: "犯罪",
    99: "紀錄", 18: "劇情", 10751: "家庭", 14: "奇幻", 36: "歷史",
    27: "恐怖", 10402: "音樂", 9648: "懸疑", 10749: "愛情", 878: "科幻",
    53: "驚悚", 10752: "戰爭", 37: "西部", 10759: "動作冒險", 10765: "科幻奇幻"
  },
  en: {
    28: "Action", 12: "Adventure", 16: "Animation", 35: "Comedy", 80: "Crime",
    99: "Documentary", 18: "Drama", 10751: "Family", 14: "Fantasy", 36: "History",
    27: "Horror", 10402: "Music", 9648: "Mystery", 10749: "Romance", 878: "Sci-Fi",
    53: "Thriller", 10752: "War", 37: "Western", 10759: "Action & Adventure", 10765: "Sci-Fi & Fantasy"
  },
  ja: {
    28: "アクション", 12: "アドベンチャー", 16: "アニメーション", 35: "コメディ", 80: "犯罪",
    99: "ドキュメンタリー", 18: "ドラマ", 10751: "ファミリー", 14: "ファンタジー", 36: "歴史",
    27: "ホラー", 10402: "音楽", 9648: "ミステリー", 10749: "ロマンス", 878: "SF",
    53: "スリラー", 10752: "戦争", 37: "西部劇", 10759: "アクション＆アドベンチャー", 10765: "SF＆ファンタジー"
  }
};

export interface ScrapeOptions {
  tmdbKey: string;
  fanartKey?: string;
  existingItems?: NASMediaItem[];
  scrapeCache?: ScrapeCacheMap;
  forceFull?: boolean;
  requestIntervalMs?: number;
  onProgress?: (msg: string) => void;
}

export interface ScrapeResult {
  items: NASMediaItem[];
  scrapeCache: ScrapeCacheMap;
  newlyScraped: number;
  reusedCount: number;
  fanartBackfilled: number;
}

export function extractSeasonEpisode(
  fileName: string,
  folderHint = ""
): { season?: number; episode?: number } {
  const stem = fileName.replace(/\.[^.]+$/, "");

  const m1 = stem.match(/\bS(\d{1,2})\s*E(\d{1,3})\b/i);
  if (m1) return { season: Number(m1[1]), episode: Number(m1[2]) };

  const m2 = stem.match(/(?:^|[\s._\-[])E?P?(\d{1,3})(?:$|[\s._\-\]])/i);
  if (m2 && Number(m2[1]) < 300 && (stem.length <= 8 || /\bEP?\d{1,3}\b/i.test(stem))) {
    const fs = folderHint.match(/S(?:eason)?\s*(\d{1,2})/i);
    return { season: fs ? Number(fs[1]) : 1, episode: Number(m2[1]) };
  }

  const m3 = stem.match(/第\s*(\d{1,3})\s*[集话期]/);
  if (m3) return { season: 1, episode: Number(m3[1]) };

  return {};
}

export function parseMediaFilename(fileName: string, parentFolder = "") {
  const upper = fileName.toUpperCase();
  const hasHDR = /HDR|DOVI|\.DV\.|DOLBY/.test(upper);
  let resolutionBadge = "HD";
  if (/2160P|4K|UHD/.test(upper)) resolutionBadge = hasHDR ? "4K HDR" : "4K UHD";
  else if (/1080P/.test(upper)) resolutionBadge = hasHDR ? "1080P HDR" : "1080P";
  else if (/BLURAY|REMUX/.test(upper)) resolutionBadge = "BluRay";

  const stem = fileName.replace(/\.[^.]+$/, "");
  const isLikelyTV = /(S\d{1,2}E\d{1,3}|第\d+[集话季]|EP\d{1,3}|Complete|全\d+集)/i.test(stem);

  const fromFile = stripReleaseNoise(stem);
  const chosen = fromFile.title.length <= 1 && parentFolder ? stripReleaseNoise(parentFolder) : fromFile;

  return {
    cleanTitle: chosen.title || stem,
    year: chosen.year,
    resolutionBadge,
    isLikelyTV
  };
}

function stripReleaseNoise(raw: string): { title: string; year: string } {
  let s = raw
    .replace(/^(\[[^\]]*\]|【[^】]*】)+/g, "")
    .replace(/[._]/g, " ");

  const ym = s.match(/(?:^|[\s([[])((?:19[5-9]\d|20[0-3]\d))(?:$|[\s)\]])/);
  const year = ym ? ym[1] : "";

  const cutoff = s.search(
    /\b(S\d{1,2}E?\d{0,3}|EP?\d{1,3}|2160p|1080p|720p|480p|4K|UHD|BluRay|Blu-Ray|REMUX|WEB-DL|WEBRip|HDTV|BDRip|x264|x265|H\s?264|H\s?265|HEVC|AVC|10bit|HDR\d*|DoVi|Atmos|TrueHD|DTS|AAC|FLAC|60fps|120fps)\b/i
  );
  if (cutoff > 0) s = s.slice(0, cutoff);

  if (year) s = s.replace(year, " ");
  s = s
    .replace(/第\s*[0-9一二三四五六七八九十]+\s*[集话期]/g, " ")
    .replace(/[()[\]【】-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  return { title: s, year };
}

function buildSearchQueries(cleanTitle: string): string[] {
  const out = [cleanTitle];
  const cjk = cleanTitle.match(/([\u4e00-\u9fa5]+[0-9\u4e00-\u9fa5：:·\s]*)/)?.[1]?.trim();
  if (cjk && cjk !== cleanTitle) out.push(cjk);

  const latin = cleanTitle.match(/([A-Za-z][A-Za-z0-9\s'&-]{2,})/)?.[1]?.trim();
  if (latin && latin !== cleanTitle) out.push(latin);

  return Array.from(new Set(out));
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function createPoliteFetcher(minIntervalMs: number) {
  let nextSlotAt = 0;

  async function waitSlot() {
    if (minIntervalMs <= 0) return;
    const now = Date.now();
    const waitMs = Math.max(0, nextSlotAt - now);
    nextSlotAt = Math.max(now, nextSlotAt) + minIntervalMs;
    if (waitMs > 0) await sleep(waitMs);
  }

  return async function fetchJSON<T = Record<string, unknown>>(url: string): Promise<T | null> {
    for (let attempt = 0; attempt < 2; attempt++) {
      await waitSlot();
      try {
        const res = await fetch(url);
        if (res.status === 429 && attempt === 0) {
          const retryHeader = res.headers?.get?.("Retry-After");
          const retrySec = Number(retryHeader);
          const delayMs = Number.isFinite(retrySec) && retrySec > 0
            ? Math.min(10000, Math.max(1000, retrySec * 1000))
            : 2500;
          await sleep(delayMs);
          continue;
        }
        if (res.status === 404 || !res.ok) return null;
        return (await res.json()) as T;
      } catch {
        return null;
      }
    }
    return null;
  };
}

type FetchJSONFn = ReturnType<typeof createPoliteFetcher>;

interface TMDBMatch {
  tmdbID: number;
  kind: "movie" | "tvSeries";
  title: string;
  originalTitle: string;
  year: string;
  rating: number;
  overview: string;
  posterURL?: string;
  backdropURL?: string;
  genres: string[];
}

async function searchTMDBSingle(
  query: string,
  year: string,
  preferredKind: "movie" | "tvSeries",
  apiKey: string,
  fetchJSON: FetchJSONFn,
  locale: ResolvedLocale
): Promise<TMDBMatch | null> {
  const endpoints = preferredKind === "tvSeries" ? ["tv", "movie"] : ["movie", "tv"];
  const tmdbLanguage = LOCALE_DESCRIPTORS[locale]?.tmdbLanguage || "zh-CN";
  const genreMap = GENRE_MAPS[locale] || GENRE_MAPS["zh-CN"];

  for (const ep of endpoints) {
    const tryYears = year ? [year, ""] : [""];
    for (const yr of tryYears) {
      const params = new URLSearchParams({
        api_key: apiKey,
        language: tmdbLanguage,
        query,
        include_adult: "false"
      });
      if (yr) params.set(ep === "tv" ? "first_air_date_year" : "year", yr);

      const json = await fetchJSON<{ results?: Array<Record<string, unknown>> }>(
        `https://api.themoviedb.org/3/search/${ep}?${params.toString()}`
      );
      const hit = json?.results?.[0];
      if (!hit) continue;

      return {
        tmdbID: hit.id as number,
        kind: ep === "tv" ? "tvSeries" : "movie",
        title: String(hit.title || hit.name || query),
        originalTitle: String(hit.original_title || hit.original_name || ""),
        year: String(hit.release_date || hit.first_air_date || "").slice(0, 4),
        rating: Number(hit.vote_average || 0),
        overview: String(hit.overview || ""),
        posterURL: hit.poster_path ? `${TMDB_POSTER_BASE}${String(hit.poster_path)}` : undefined,
        backdropURL: hit.backdrop_path ? `${TMDB_BACKDROP_BASE}${String(hit.backdrop_path)}` : undefined,
        genres: ((hit.genre_ids as number[]) || []).map((g) => genreMap[g]).filter(Boolean)
      };
    }
  }
  return null;
}

interface FanartImageItem {
  url?: string;
  lang?: string;
  likes?: string | number;
}

function fanartLangPriority(lang?: string): number {
  const l = (lang || "").toLowerCase();
  if (l === "zh" || l === "cn" || l === "tw" || l === "zh-cn" || l === "zh-tw") return 3;
  if (l === "en") return 2;
  if (l === "00" || l === "") return 1;
  return 0;
}

function pickFanartImage(list?: FanartImageItem[]): string | undefined {
  if (!Array.isArray(list) || list.length === 0) return undefined;
  const valid = list.filter((item) => typeof item?.url === "string" && item.url.trim().length > 0);
  if (valid.length === 0) return undefined;
  valid.sort((a, b) => {
    const langDiff = fanartLangPriority(b.lang) - fanartLangPriority(a.lang);
    if (langDiff !== 0) return langDiff;
    return (Number(b.likes) || 0) - (Number(a.likes) || 0);
  });
  return valid[0]?.url?.trim();
}

interface FanartAssets {
  tvdbID?: number;
  logoURL?: string;
  backdropURL?: string;
  posterURL?: string;
}

async function fetchFanartForMedia(
  spec: {
    kind: "movie" | "tvSeries";
    tmdbID: number;
    tvdbID?: number;
    tmdbKey: string;
    fanartKey: string;
  },
  fetchJSON: FetchJSONFn
): Promise<FanartAssets> {
  const fKey = spec.fanartKey.trim();
  if (!fKey || !spec.tmdbID) return {};

  if (spec.kind === "movie") {
    const data = await fetchJSON<Record<string, FanartImageItem[]>>(
      `https://webservice.fanart.tv/v3/movies/${spec.tmdbID}?api_key=${encodeURIComponent(fKey)}`
    );
    if (!data) return {};
    return {
      logoURL:
        pickFanartImage(data.hdmovielogo) ||
        pickFanartImage(data.movielogo) ||
        pickFanartImage(data.hdmovieclearart),
      backdropURL: pickFanartImage(data.moviebackground) || pickFanartImage(data.moviethumb),
      posterURL: pickFanartImage(data.movieposter)
    };
  }

  let tvdbID = spec.tvdbID;
  if (!tvdbID && spec.tmdbKey.trim()) {
    const ext = await fetchJSON<{ tvdb_id?: number }>(
      `https://api.themoviedb.org/3/tv/${spec.tmdbID}/external_ids?api_key=${encodeURIComponent(spec.tmdbKey.trim())}`
    );
    if (ext?.tvdb_id) tvdbID = Number(ext.tvdb_id);
  }
  if (!tvdbID) return {};

  const data = await fetchJSON<Record<string, FanartImageItem[]>>(
    `https://webservice.fanart.tv/v3/tv/${tvdbID}?api_key=${encodeURIComponent(fKey)}`
  );
  if (!data) return { tvdbID };

  return {
    tvdbID,
    logoURL:
      pickFanartImage(data.hdtvlogo) ||
      pickFanartImage(data.clearlogo) ||
      pickFanartImage(data.clearart),
    backdropURL: pickFanartImage(data.tvbackground) || pickFanartImage(data.tvthumb),
    posterURL: pickFanartImage(data.tvposter)
  };
}

/** 增量刮削：优先复用持久化缓存与已有条目，仅对新增条目请求 TMDB / Fanart.tv */
export async function scrapeMediaIncremental(
  files: NASVideoFile[],
  options: ScrapeOptions
): Promise<ScrapeResult> {
  const {
    tmdbKey,
    fanartKey = "",
    existingItems = [],
    scrapeCache = {},
    forceFull = false,
    requestIntervalMs = 100,
    onProgress
  } = options;

  const existingById = new Map<string, NASMediaItem>();
  for (const it of existingItems) {
    if (it.tmdbID) existingById.set(it.id, it);
  }

  const nextCache: ScrapeCacheMap = forceFull ? {} : { ...scrapeCache };
  const fetchJSON = createPoliteFetcher(requestIntervalMs);

  interface GroupBucket {
    key: string;
    cacheKey: string;
    parsedTitle: string;
    year: string;
    kind: "movie" | "tvSeries";
    badge: string;
    files: NASVideoFile[];
  }

  const map = new Map<string, GroupBucket>();
  for (const file of files) {
    const info = parseMediaFilename(file.fileName, file.parentFolder);
    const isTV = Boolean(file.seasonNumber !== undefined || file.episodeNumber !== undefined || info.isLikelyTV);
    const kind = isTV ? "tvSeries" : "movie";
    const key = isTV ? `tv|${info.cleanTitle.toLowerCase()}|${info.year}` : `movie|${file.id}`;
    const cacheKey = `${kind}|${info.cleanTitle.toLowerCase()}|${info.year}`;

    const existing = map.get(key);
    if (existing) {
      existing.files.push(file);
    } else {
      map.set(key, {
        key,
        cacheKey,
        parsedTitle: info.cleanTitle,
        year: info.year,
        kind,
        badge: info.resolutionBadge,
        files: [file]
      });
    }
  }

  const groups = Array.from(map.values());
  for (const g of groups) {
    g.files.sort((a, b) => {
      const sa = a.seasonNumber ?? 1;
      const sb = b.seasonNumber ?? 1;
      if (sa !== sb) return sa - sb;
      const ea = a.episodeNumber ?? 9999;
      const eb = b.episodeNumber ?? 9999;
      if (ea !== eb) return ea - eb;
      return a.fileName.localeCompare(b.fileName, "zh-CN", { numeric: true });
    });
  }

  const out: NASMediaItem[] = [];
  const inFlightScrape = new Map<string, Promise<ScrapeCacheEntry>>();
  const inFlightFanart = new Map<string, Promise<FanartAssets>>();
  const concurrency = 3;
  let cursor = 0;
  let newlyScraped = 0;
  let reusedCount = 0;
  let fanartBackfilled = 0;

  async function resolveGroup(g: GroupBucket): Promise<NASMediaItem> {
    const now = Date.now();
    const cachedEntry = !forceFull ? nextCache[g.cacheKey] : undefined;
    const existingItem = !forceFull ? existingById.get(g.key) : undefined;

    // 1) 命中现有条目或正向刮削缓存 -> 零 TMDB 请求
    if (existingItem || cachedEntry?.status === "hit") {
      const baseKind = (cachedEntry?.kind || existingItem?.kind || g.kind) as "movie" | "tvSeries";
      const tmdbID = cachedEntry?.tmdbID ?? existingItem?.tmdbID;
      let tvdbID = cachedEntry?.tvdbID ?? existingItem?.tvdbID;
      let logoURL = cachedEntry?.logoURL ?? existingItem?.logoURL;
      let posterURL = cachedEntry?.posterURL ?? existingItem?.posterURL;
      let backdropURL = cachedEntry?.backdropURL ?? existingItem?.backdropURL;

      const needsFanart = Boolean(fanartKey.trim()) && Boolean(tmdbID) && !logoURL && !cachedEntry?.fanartChecked;
      if (needsFanart && tmdbID) {
        const fKey = `${baseKind}:${tmdbID}`;
        let pending = inFlightFanart.get(fKey);
        if (!pending) {
          pending = fetchFanartForMedia(
            { kind: baseKind, tmdbID, tvdbID, tmdbKey, fanartKey },
            fetchJSON
          ).finally(() => inFlightFanart.delete(fKey));
          inFlightFanart.set(fKey, pending);
        }
        const fanart = await pending;
        logoURL = fanart.logoURL || logoURL;
        tvdbID = fanart.tvdbID || tvdbID;
        posterURL = posterURL || fanart.posterURL;
        backdropURL = backdropURL || fanart.backdropURL;
        fanartBackfilled++;
      } else {
        reusedCount++;
      }

      const item: NASMediaItem = {
        id: g.key,
        kind: g.files.length > 1 ? "tvSeries" : baseKind,
        title: cachedEntry?.title || existingItem?.title || g.parsedTitle,
        originalTitle: cachedEntry?.originalTitle ?? existingItem?.originalTitle ?? "",
        year: cachedEntry?.year || existingItem?.year || g.year,
        rating: cachedEntry?.rating ?? existingItem?.rating ?? 0,
        overview: cachedEntry?.overview ?? existingItem?.overview ?? "",
        genres: cachedEntry?.genres ?? existingItem?.genres ?? [],
        posterURL,
        backdropURL,
        logoURL,
        tmdbID,
        tvdbID,
        resolutionBadge: g.badge,
        files: g.files
      };

      if (!cachedEntry || needsFanart) {
        nextCache[g.cacheKey] = {
          status: "hit",
          updatedAt: now,
          kind: baseKind,
          title: item.title,
          originalTitle: item.originalTitle,
          year: item.year,
          rating: item.rating,
          overview: item.overview,
          genres: item.genres,
          posterURL: item.posterURL,
          backdropURL: item.backdropURL,
          logoURL: item.logoURL,
          tmdbID: item.tmdbID,
          tvdbID: item.tvdbID,
          fanartChecked: Boolean(cachedEntry?.fanartChecked || needsFanart)
        };
      }
      return item;
    }

    // 2) 命中负向缓存（7 天内未匹配过的冷门片名） -> 跳过网络请求
    if (cachedEntry?.status === "miss" && now - cachedEntry.updatedAt < MISS_TTL_MS) {
      reusedCount++;
      return {
        id: g.key,
        kind: g.kind,
        title: g.parsedTitle,
        originalTitle: "",
        year: g.year,
        rating: 0,
        overview: g.files[0]?.fileName || "",
        genres: [],
        resolutionBadge: g.badge,
        files: g.files
      };
    }

    // 3) 真正新增的条目 -> 刮削 TMDB + Fanart.tv，并同 key 并发去重
    let pending = inFlightScrape.get(g.cacheKey);
    if (!pending) {
      pending = (async (): Promise<ScrapeCacheEntry> => {
        let matched: TMDBMatch | null = null;
        if (tmdbKey.trim()) {
          const activeLocale = getActiveLocale();
          for (const q of buildSearchQueries(g.parsedTitle)) {
            matched = await searchTMDBSingle(q, g.year, g.kind, tmdbKey.trim(), fetchJSON, activeLocale);
            if (matched) break;
          }
        }
        if (!matched) {
          return { status: "miss", updatedAt: Date.now() };
        }

        let fanart: FanartAssets = {};
        const hasFanartKey = Boolean(fanartKey.trim());
        if (hasFanartKey) {
          fanart = await fetchFanartForMedia(
            { kind: matched.kind, tmdbID: matched.tmdbID, tmdbKey, fanartKey },
            fetchJSON
          );
        }

        return {
          status: "hit",
          updatedAt: Date.now(),
          kind: matched.kind,
          title: matched.title,
          originalTitle: matched.originalTitle,
          year: matched.year || g.year,
          rating: matched.rating,
          overview: matched.overview,
          genres: matched.genres,
          posterURL: matched.posterURL || fanart.posterURL,
          backdropURL: matched.backdropURL || fanart.backdropURL,
          logoURL: fanart.logoURL,
          tmdbID: matched.tmdbID,
          tvdbID: fanart.tvdbID,
          fanartChecked: hasFanartKey
        };
      })().finally(() => inFlightScrape.delete(g.cacheKey));
      inFlightScrape.set(g.cacheKey, pending);
    }

    const result = await pending;
    if (result.status === "hit") {
      nextCache[g.cacheKey] = result;
      newlyScraped++;
      return {
        id: g.key,
        kind: g.files.length > 1 ? "tvSeries" : (result.kind || g.kind),
        title: result.title || g.parsedTitle,
        originalTitle: result.originalTitle || "",
        year: result.year || g.year,
        rating: result.rating || 0,
        overview: result.overview || "",
        genres: result.genres || [],
        posterURL: result.posterURL,
        backdropURL: result.backdropURL,
        logoURL: result.logoURL,
        tmdbID: result.tmdbID,
        tvdbID: result.tvdbID,
        resolutionBadge: g.badge,
        files: g.files
      };
    }

    if (tmdbKey.trim()) {
      nextCache[g.cacheKey] = result;
    }
    newlyScraped++;
    return {
      id: g.key,
      kind: g.kind,
      title: g.parsedTitle,
      originalTitle: "",
      year: g.year,
      rating: 0,
      overview: g.files[0]?.fileName || "",
      genres: [],
      resolutionBadge: g.badge,
      files: g.files
    };
  }

  async function worker() {
    while (cursor < groups.length) {
      const idx = cursor++;
      const g = groups[idx];
      const item = await resolveGroup(g);
      out.push(item);
      onProgress?.(`正在匹配海报与艺术字 (${out.length}/${groups.length})：${item.title}`);
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, groups.length) }, () => worker()));

  const sorted = out.sort((a, b) => {
    const hasA = a.posterURL ? 1 : 0;
    const hasB = b.posterURL ? 1 : 0;
    if (hasA !== hasB) return hasB - hasA;
    if (a.rating !== b.rating) return b.rating - a.rating;
    return a.title.localeCompare(b.title, "zh-CN");
  });

  return {
    items: sorted,
    scrapeCache: nextCache,
    newlyScraped,
    reusedCount,
    fanartBackfilled
  };
}

/** 兼容旧调用签名 */
export async function groupAndScrapeTMDB(
  files: NASVideoFile[],
  apiKey: string,
  existingItems: NASMediaItem[] = [],
  onProgress?: (msg: string) => void
): Promise<NASMediaItem[]> {
  const res = await scrapeMediaIncremental(files, {
    tmdbKey: apiKey,
    fanartKey: DEFAULT_FANART_API_KEY,
    existingItems,
    onProgress
  });
  return res.items;
}
