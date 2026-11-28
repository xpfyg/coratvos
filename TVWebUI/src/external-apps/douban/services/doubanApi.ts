import { NativeBridge, resolveCachedImageUrl, resolveProxiedMediaUrl } from "@cora/sdk";
import type {
  DoubanCastMember,
  DoubanComment,
  DoubanMediaKind,
  DoubanShelfRow,
  DoubanSubjectCard,
  DoubanSubjectDetail,
  DoubanTrailer,
  DoubanVendor,
  SortMode
} from "../types";

const DOUBAN_HEADERS_MOBILE = {
  "User-Agent":
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36",
  Referer: "https://m.douban.com/movie/"
};

const DOUBAN_HEADERS_WEB = {
  "User-Agent":
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36",
  Referer: "https://movie.douban.com/"
};

const API_CACHE_KEY = "coraos.douban.api.v1";
export const TOP_SHELF_CACHE_KEY = "coraos.douban.topshelf.v1";
const API_CACHE_TTL_MS = 20 * 60 * 1000;
const TOP_SHELF_TTL_MS = 30 * 60 * 1000;
const MAX_LOCAL_CACHE_ENTRIES = 60;

export const MOVIE_TAGS = [
  "热门",
  "豆瓣高分",
  "最新",
  "冷门佳片",
  "华语",
  "欧美",
  "韩国",
  "日本",
  "科幻",
  "悬疑",
  "喜剧",
  "动画"
] as const;

export const TV_TAGS = [
  "热门",
  "国产剧",
  "美剧",
  "英剧",
  "韩剧",
  "日剧",
  "日本动画",
  "纪录片",
  "综艺"
] as const;

export const FEATURED_COLLECTIONS = [
  { id: "movie_weekly_best", title: "一周口碑电影榜", kind: "movie" as const },
  { id: "movie_showing", title: "影院热映", kind: "movie" as const },
  { id: "tv_hot", title: "近期热门剧集", kind: "tv" as const },
  { id: "tv_chinese_best_weekly", title: "华语口碑剧集榜", kind: "tv" as const },
  { id: "movie_top250", title: "豆瓣电影 Top 250", kind: "movie" as const }
];

interface MemCacheEntry {
  ts: number;
  data: unknown;
}

const memCache = new Map<string, MemCacheEntry>();

function isDoubanImageHost(url: string): boolean {
  try {
    const u = new URL(url);
    return u.hostname === "doubanio.com" || u.hostname.endsWith(".doubanio.com");
  } catch {
    return false;
  }
}

/**
 * 将豆瓣缩略图或带签名的小图地址统一升级为高清图。
 */
export function upgradeDoubanPhotoUrl(
  rawUrl: string | undefined,
  variant: "poster" | "still" | "avatar" = "poster"
): string {
  if (!rawUrl) return "";
  let clean = rawUrl.trim();
  if (clean.startsWith("//")) clean = `https:${clean}`;
  if (clean.startsWith("http://")) clean = clean.replace(/^http:\/\//, "https://");

  if (variant === "avatar") {
    return clean;
  }

  const photoMatch = clean.match(/\/view\/photo\/[^/]+\/public\/(p\d+)\.(jpg|jpeg|png|webp)/i);
  if (photoMatch) {
    const pid = photoMatch[1];
    if (variant === "still") {
      return `https://img3.doubanio.com/view/photo/l/public/${pid}.jpg`;
    }
    return `https://img3.doubanio.com/view/photo/l_ratio_poster/public/${pid}.jpg`;
  }

  return clean.split("?")[0];
}

/**
 * 包装豆瓣防盗链图片为本地 `/api/img-cache?url=...`（CrossHost 注入 Referer 缓存落地）。
 */
export function toCachedDoubanImage(
  rawUrl: string | undefined,
  variant: "poster" | "still" | "avatar" = "poster"
): string {
  const upgraded = upgradeDoubanPhotoUrl(rawUrl, variant);
  return resolveCachedImageUrl(upgraded);
}

/**
 * 包装豆瓣预告片直链为本地流媒体代理 `/api/media-proxy?url=...`（穿透 Referer 403 并支持 Range）。
 */
export function toProxiedTrailerUrl(rawVideoUrl: string | undefined): string {
  return resolveProxiedMediaUrl(rawVideoUrl);
}

function readLocalCache<T>(key: string): T | null {
  const mem = memCache.get(key);
  if (mem && Date.now() - mem.ts < API_CACHE_TTL_MS) {
    return mem.data as T;
  }
  try {
    const raw = localStorage.getItem(API_CACHE_KEY);
    if (!raw) return null;
    const map = JSON.parse(raw) as Record<string, MemCacheEntry>;
    const hit = map[key];
    if (hit && Date.now() - hit.ts < API_CACHE_TTL_MS) {
      memCache.set(key, hit);
      return hit.data as T;
    }
  } catch {
    /* ignore */
  }
  return null;
}

function writeLocalCache(key: string, data: unknown) {
  const entry: MemCacheEntry = { ts: Date.now(), data };
  memCache.set(key, entry);
  try {
    const raw = localStorage.getItem(API_CACHE_KEY);
    const map: Record<string, MemCacheEntry> = raw ? (JSON.parse(raw) as Record<string, MemCacheEntry>) : {};
    map[key] = entry;
    const entries = Object.entries(map).sort((a, b) => b[1].ts - a[1].ts).slice(0, MAX_LOCAL_CACHE_ENTRIES);
    localStorage.setItem(API_CACHE_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch {
    /* ignore quota errors */
  }
}

async function proxyGetJson<T>(
  url: string,
  options: { referer?: "mobile" | "web"; skipCache?: boolean; cacheKey?: string } = {}
): Promise<T | null> {
  const cacheKey = options.cacheKey || url;
  if (!options.skipCache) {
    const cached = readLocalCache<T>(cacheKey);
    if (cached !== null) return cached;
  }

  const headers = options.referer === "web" ? DOUBAN_HEADERS_WEB : DOUBAN_HEADERS_MOBILE;
  try {
    const res = await NativeBridge.proxyFetch({ url, method: "GET", headers });
    if (res.ok && res.body) {
      const parsed = JSON.parse(res.body) as T;
      writeLocalCache(cacheKey, parsed);
      return parsed;
    }
  } catch {
    /* ignore and try fallback */
  }
  return null;
}

function toNumber(v: unknown, fallback = 0): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function parseCardSubtitle(subtitle: string): { year: string; countries: string[]; genres: string[] } {
  const parts = subtitle.split("/").map((s) => s.trim()).filter(Boolean);
  let year = "";
  let countries: string[] = [];
  let genres: string[] = [];
  if (parts.length > 0 && /^\d{4}$/.test(parts[0])) {
    year = parts[0];
    if (parts[1]) countries = parts[1].split(/\s+/).filter(Boolean);
    if (parts[2]) genres = parts[2].split(/\s+/).filter(Boolean);
  } else if (parts.length >= 2) {
    countries = parts[0].split(/\s+/).filter(Boolean);
    genres = parts[1].split(/\s+/).filter(Boolean);
  }
  return { year, countries, genres };
}

/**
 * 将 Rexxar `subject_collection_items` 或推荐条目归一化为统一卡片模型。
 */
export function normalizeCollectionItem(
  raw: Record<string, unknown>,
  fallbackKind: DoubanMediaKind = "movie"
): DoubanSubjectCard | null {
  const id = String(raw.id || "").trim();
  const title = String(raw.title || "").trim();
  if (!id || !title) return null;

  const ratingObj = (raw.rating && typeof raw.rating === "object" ? raw.rating : {}) as Record<string, unknown>;
  const rating = toNumber(ratingObj.value ?? raw.rate, 0);
  const ratingCount = toNumber(ratingObj.count, 0) || undefined;
  const picObj = (raw.pic && typeof raw.pic === "object" ? raw.pic : {}) as Record<string, unknown>;
  const coverObj = (raw.cover && typeof raw.cover === "object" ? raw.cover : {}) as Record<string, unknown>;
  const rawPoster = String(picObj.large || picObj.normal || raw.cover_url || coverObj.url || "");
  const rawPhotos = Array.isArray(raw.photos) ? (raw.photos as string[]) : [];
  const rawBackdrop = rawPhotos[0] || "";

  const subtitle = String(raw.card_subtitle || raw.info || "").trim();
  const parsedSub = parseCardSubtitle(subtitle);
  const yearMatch = String(raw.year || "").match(/\d{4}/);
  const year = yearMatch ? yearMatch[0] : parsedSub.year;

  const typeStr = String(raw.type || raw.subtype || "").toLowerCase();
  const kind: DoubanMediaKind = typeStr === "tv" || raw.is_tv === true ? "tv" : fallbackKind;
  const honors = Array.isArray(raw.honor_infos) ? (raw.honor_infos as Array<{ title?: string }>) : [];
  const rankNum = typeof raw.rank === "number" ? raw.rank : typeof raw.rank_value === "number" ? raw.rank_value : undefined;

  return {
    id,
    title,
    year,
    rating,
    ratingCount,
    kind,
    posterUrl: toCachedDoubanImage(rawPoster, "poster"),
    backdropUrl: rawBackdrop ? toCachedDoubanImage(rawBackdrop, "still") : undefined,
    subtitle,
    genres: parsedSub.genres,
    countries: parsedSub.countries,
    overview: typeof raw.description === "string" && raw.description ? raw.description : typeof raw.comment === "string" ? raw.comment : undefined,
    rank: rankNum,
    honorTitle: honors[0]?.title,
    episodesInfo: typeof raw.episodes_info === "string" ? raw.episodes_info : undefined,
    isPlayable: Boolean(raw.has_linewatch)
  };
}

/**
 * 将 `j/search_subjects` 分类列表条目归一化为卡片模型。
 */
export function normalizeTagSubjectItem(
  raw: Record<string, unknown>,
  kind: DoubanMediaKind
): DoubanSubjectCard | null {
  const id = String(raw.id || "").trim();
  const title = String(raw.title || "").trim();
  if (!id || !title) return null;

  const rating = toNumber(raw.rate, 0);
  const episodesInfo = typeof raw.episodes_info === "string" ? raw.episodes_info : "";
  const posterUrl = toCachedDoubanImage(String(raw.cover || ""), "poster");

  return {
    id,
    title,
    year: "",
    rating,
    kind,
    posterUrl,
    subtitle: [episodesInfo, rating > 0 ? `豆瓣 ${rating.toFixed(1)}` : ""].filter(Boolean).join(" · "),
    genres: [],
    countries: [],
    episodesInfo,
    isPlayable: Boolean(raw.playable)
  };
}

const FALLBACK_SEEDS: DoubanSubjectCard[] = [
  {
    id: "1292052",
    title: "肖申克的救赎",
    originalTitle: "The Shawshank Redemption",
    year: "1994",
    rating: 9.7,
    ratingCount: 3368558,
    kind: "movie",
    posterUrl: toCachedDoubanImage("https://img3.doubanio.com/view/photo/l_ratio_poster/public/p2936346968.jpg", "poster"),
    subtitle: "1994 / 美国 / 剧情 犯罪 / 弗兰克·德拉邦特",
    genres: ["剧情", "犯罪"],
    countries: ["美国"],
    overview: "希望让人自由。",
    rank: 1,
    honorTitle: "豆瓣电影Top250"
  },
  {
    id: "1291546",
    title: "霸王别姬",
    year: "1993",
    rating: 9.6,
    kind: "movie",
    posterUrl: toCachedDoubanImage("https://img3.doubanio.com/view/photo/l_ratio_poster/public/p2561716440.jpg", "poster"),
    subtitle: "1993 / 中国大陆 中国香港 / 剧情 爱情 同性 / 陈凯歌",
    genres: ["剧情", "爱情"],
    countries: ["中国大陆"],
    overview: "风华绝代。",
    rank: 2,
    honorTitle: "豆瓣电影Top250"
  },
  {
    id: "1889243",
    title: "星际穿越",
    originalTitle: "Interstellar",
    year: "2014",
    rating: 9.4,
    kind: "movie",
    posterUrl: toCachedDoubanImage("https://img3.doubanio.com/view/photo/l_ratio_poster/public/p2614988097.jpg", "poster"),
    subtitle: "2014 / 美国 英国 / 剧情 科幻 冒险 / 克里斯托弗·诺兰",
    genres: ["科幻", "冒险"],
    countries: ["美国"],
    overview: "爱是一种力量，让我们超越时空维度感知它的存在。",
    rank: 8,
    honorTitle: "豆瓣电影Top250"
  },
  {
    id: "26266893",
    title: "流浪地球",
    year: "2019",
    rating: 7.9,
    kind: "movie",
    posterUrl: toCachedDoubanImage("https://img3.doubanio.com/view/photo/l_ratio_poster/public/p2545472803.jpg", "poster"),
    subtitle: "2019 / 中国大陆 / 科幻 冒险 灾难 / 郭帆",
    genres: ["科幻", "冒险"],
    countries: ["中国大陆"],
    overview: "太阳即将毁灭，人类开启“流浪地球”计划。"
  }
];

export async function fetchCollection(
  collectionId: string,
  start = 0,
  count = 20,
  fallbackKind: DoubanMediaKind = "movie",
  skipCache = false
): Promise<{ items: DoubanSubjectCard[]; total: number }> {
  const url = `https://m.douban.com/rexxar/api/v2/subject_collection/${encodeURIComponent(collectionId)}/items?start=${start}&count=${count}`;
  const data = await proxyGetJson<{ total?: number; subject_collection_items?: Record<string, unknown>[] }>(url, {
    referer: "mobile",
    skipCache
  });
  if (!data || !Array.isArray(data.subject_collection_items)) {
    if (collectionId === "movie_top250" || collectionId === "movie_weekly_best") {
      return { items: FALLBACK_SEEDS, total: FALLBACK_SEEDS.length };
    }
    return { items: [], total: 0 };
  }
  const items = data.subject_collection_items
    .map((item) => normalizeCollectionItem(item, fallbackKind))
    .filter((item): item is DoubanSubjectCard => item !== null);
  return {
    items,
    total: toNumber(data.total, items.length)
  };
}

export interface TopShelfCachePayload {
  ts: number;
  items: DoubanSubjectCard[];
}

export function readTopShelfCache(): TopShelfCachePayload | null {
  try {
    const raw = localStorage.getItem(TOP_SHELF_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as TopShelfCachePayload;
    if (Array.isArray(parsed.items) && parsed.items.length > 0) {
      return parsed;
    }
  } catch {
    /* ignore */
  }
  return null;
}

export function isTopShelfCacheFresh(payload: TopShelfCachePayload | null): boolean {
  if (!payload) return false;
  return Date.now() - payload.ts < TOP_SHELF_TTL_MS;
}

export function writeTopShelfCache(items: DoubanSubjectCard[]) {
  if (items.length === 0) return;
  try {
    const payload: TopShelfCachePayload = { ts: Date.now(), items: items.slice(0, 6) };
    localStorage.setItem(TOP_SHELF_CACHE_KEY, JSON.stringify(payload));
  } catch {
    /* ignore */
  }
}

export async function fetchFeaturedShelves(forceRefresh = false): Promise<DoubanShelfRow[]> {
  const results = await Promise.all(
    FEATURED_COLLECTIONS.map(async (col) => {
      const res = await fetchCollection(col.id, 0, 18, col.kind, forceRefresh);
      return { id: col.id, title: col.title, items: res.items };
    })
  );
  const nonEmpty = results.filter((r) => r.items.length > 0);
  const heroSource = nonEmpty[0]?.items.filter((i) => i.backdropUrl || i.posterUrl) || [];
  if (heroSource.length > 0) {
    writeTopShelfCache(heroSource.slice(0, 5));
  }
  return nonEmpty.length > 0 ? nonEmpty : [{ id: "fallback", title: "豆瓣高分经典", items: FALLBACK_SEEDS }];
}

export async function fetchTagSubjects(
  kind: DoubanMediaKind,
  tag: string,
  sort: SortMode = "recommend",
  start = 0,
  limit = 24
): Promise<DoubanSubjectCard[]> {
  const url = `https://movie.douban.com/j/search_subjects?type=${kind}&tag=${encodeURIComponent(tag)}&sort=${sort}&page_limit=${limit}&page_start=${start}`;
  const data = await proxyGetJson<{ subjects?: Record<string, unknown>[] }>(url, { referer: "web" });
  if (!data || !Array.isArray(data.subjects)) return [];
  return data.subjects
    .map((item) => normalizeTagSubjectItem(item, kind))
    .filter((item): item is DoubanSubjectCard => item !== null);
}

export async function searchDoubanSubjects(query: string): Promise<DoubanSubjectCard[]> {
  const q = query.trim();
  if (!q) return [];

  const v2Url = `https://m.douban.com/rexxar/api/v2/search/subjects?type=movie&q=${encodeURIComponent(q)}&count=20`;
  const v2Data = await proxyGetJson<{
    subjects?: { items?: Array<{ target_type?: string; target?: Record<string, unknown> }> };
  }>(v2Url, { referer: "mobile" });

  const v2Items = (v2Data?.subjects?.items || [])
    .map((entry) => {
      if (!entry?.target) return null;
      const kind: DoubanMediaKind = entry.target_type === "tv" ? "tv" : "movie";
      return normalizeCollectionItem(entry.target, kind);
    })
    .filter((x): x is DoubanSubjectCard => x !== null);

  if (v2Items.length > 0) return v2Items;

  // 回退 suggest 接口
  const suggestUrl = `https://movie.douban.com/j/subject_suggest?q=${encodeURIComponent(q)}`;
  const suggestData = await proxyGetJson<Array<Record<string, unknown>>>(suggestUrl, { referer: "web" });
  if (!Array.isArray(suggestData)) return [];

  return suggestData
    .map((item): DoubanSubjectCard | null => {
      const id = String(item.id || "").trim();
      const title = String(item.title || "").trim();
      if (!id || !title) return null;
      const kind: DoubanMediaKind = item.type === "tv" ? "tv" : "movie";
      return {
        id,
        title,
        originalTitle: typeof item.sub_title === "string" ? item.sub_title : undefined,
        year: String(item.year || ""),
        rating: 0,
        kind,
        posterUrl: toCachedDoubanImage(String(item.img || ""), "poster"),
        subtitle: [item.year, item.sub_title].filter(Boolean).map(String).join(" · "),
        genres: [],
        countries: []
      };
    })
    .filter((x): x is DoubanSubjectCard => x !== null);
}

export async function fetchSubjectDetail(
  subjectId: string,
  kindHint: DoubanMediaKind = "movie"
): Promise<DoubanSubjectDetail | null> {
  const cleanId = subjectId.trim();
  if (!cleanId) return null;

  const altKind: DoubanMediaKind = kindHint === "movie" ? "tv" : "movie";
  let resolvedKind: DoubanMediaKind = kindHint;
  let detailRaw = await proxyGetJson<Record<string, unknown>>(
    `https://m.douban.com/rexxar/api/v2/${kindHint}/${encodeURIComponent(cleanId)}`,
    { referer: "mobile" }
  );

  if (!detailRaw || !detailRaw.id) {
    const altRaw = await proxyGetJson<Record<string, unknown>>(
      `https://m.douban.com/rexxar/api/v2/${altKind}/${encodeURIComponent(cleanId)}`,
      { referer: "mobile" }
    );
    if (altRaw && altRaw.id) {
      detailRaw = altRaw;
      resolvedKind = altKind;
    }
  }

  if (!detailRaw || !detailRaw.id) {
    const abs = await proxyGetJson<{ subject?: Record<string, unknown> }>(
      `https://movie.douban.com/j/subject_abstract?subject_id=${encodeURIComponent(cleanId)}`,
      { referer: "web" }
    );
    if (abs?.subject) {
      const s = abs.subject;
      const sc = (s.short_comment && typeof s.short_comment === "object" ? s.short_comment : {}) as Record<string, unknown>;
      return {
        id: cleanId,
        title: String(s.title || cleanId),
        originalTitle: "",
        year: String(s.release_year || ""),
        kind: s.is_tv ? "tv" : resolvedKind,
        rating: toNumber(s.rate, 0),
        ratingCount: 0,
        starCount: toNumber(s.star, 0),
        posterUrl: "",
        backdropUrl: "",
        genres: Array.isArray(s.types) ? s.types.map(String) : [],
        countries: s.region ? [String(s.region)] : [],
        durations: s.duration ? [String(s.duration)] : [],
        episodesCount: toNumber(s.episodes_count, 0),
        pubdates: [],
        aka: [],
        intro: "",
        honorTitles: [],
        directors: Array.isArray(s.directors) ? s.directors.map(String) : [],
        actors: Array.isArray(s.actors) ? s.actors.map(String) : [],
        cast: [],
        stills: [],
        trailers: [],
        comments: sc.content
          ? [
              {
                id: "abstract-cmt",
                author: String(sc.author || "豆瓣影迷"),
                avatarUrl: "",
                rating: 5,
                content: String(sc.content),
                voteCount: 0,
                createTime: ""
              }
            ]
          : [],
        recommendations: [],
        vendors: []
      };
    }
    return null;
  }

  // 并发拉取演职员、剧照、热评与同类推荐
  const basePath = `https://m.douban.com/rexxar/api/v2/${resolvedKind}/${encodeURIComponent(cleanId)}`;
  const [creditsRes, photosRes, interestsRes, recsRes] = await Promise.all([
    proxyGetJson<{ items?: Record<string, unknown>[] }>(`${basePath}/credits`, { referer: "mobile" }),
    proxyGetJson<{ photos?: Array<{ image?: { large?: { url?: string }; normal?: { url?: string } } }> }>(
      `${basePath}/photos?type=S&count=8`,
      { referer: "mobile" }
    ),
    proxyGetJson<{ interests?: Record<string, unknown>[] }>(`${basePath}/interests?count=8&order_by=hot`, {
      referer: "mobile"
    }),
    proxyGetJson<Record<string, unknown>[]>(`${basePath}/recommendations?count=10`, { referer: "mobile" })
  ]);

  const ratingObj = (detailRaw.rating && typeof detailRaw.rating === "object" ? detailRaw.rating : {}) as Record<string, unknown>;
  const picObj = (detailRaw.pic && typeof detailRaw.pic === "object" ? detailRaw.pic : {}) as Record<string, unknown>;
  const coverObj = (detailRaw.cover && typeof detailRaw.cover === "object" ? detailRaw.cover : {}) as Record<string, unknown>;
  const coverImg = (coverObj.image && typeof coverObj.image === "object" ? coverObj.image : {}) as Record<string, unknown>;
  const coverLarge = (coverImg.large && typeof coverImg.large === "object" ? coverImg.large : {}) as Record<string, unknown>;

  const rawPoster = String(coverLarge.url || picObj.large || picObj.normal || detailRaw.cover_url || "");
  const posterUrl = toCachedDoubanImage(rawPoster, "poster");

  const stills: string[] = [];
  for (const ph of photosRes?.photos || []) {
    const rawStill = ph?.image?.large?.url || ph?.image?.normal?.url || "";
    if (!rawStill) continue;
    const cachedStill = toCachedDoubanImage(rawStill, "still");
    if (cachedStill && !stills.includes(cachedStill)) {
      stills.push(cachedStill);
    }
  }

  const rawTrailers = Array.isArray(detailRaw.trailers) ? (detailRaw.trailers as Record<string, unknown>[]) : [];
  const trailers: DoubanTrailer[] = rawTrailers
    .filter((t) => typeof t.video_url === "string" && t.video_url)
    .map((t, idx) => ({
      id: String(t.id || idx),
      title: String(t.title || "官方预告片"),
      runtime: String(t.runtime || ""),
      coverUrl: toCachedDoubanImage(String(t.cover_url || ""), "still"),
      videoUrl: toProxiedTrailerUrl(String(t.video_url)),
      rawVideoUrl: String(t.video_url)
    }));

  const backdropUrl = stills[0] || trailers[0]?.coverUrl || posterUrl;

  const cast: DoubanCastMember[] = (creditsRes?.items || [])
    .slice(0, 16)
    .map((c, idx) => {
      const avObj = (c.avatar && typeof c.avatar === "object" ? c.avatar : {}) as Record<string, unknown>;
      const roles = Array.isArray(c.roles) ? c.roles.map(String) : [];
      return {
        id: String(c.id || idx),
        name: String(c.name || ""),
        latinName: typeof c.latin_name === "string" ? c.latin_name : undefined,
        role: String(c.character || roles.join(" / ") || ""),
        avatarUrl: toCachedDoubanImage(String(avObj.large || avObj.normal || ""), "avatar")
      };
    })
    .filter((c) => c.name);

  const comments: DoubanComment[] = (interestsRes?.interests || [])
    .map((it, idx) => {
      const userObj = (it.user && typeof it.user === "object" ? it.user : {}) as Record<string, unknown>;
      const rObj = (it.rating && typeof it.rating === "object" ? it.rating : {}) as Record<string, unknown>;
      const locObj = (userObj.loc && typeof userObj.loc === "object" ? userObj.loc : {}) as Record<string, unknown>;
      return {
        id: String(it.id || idx),
        author: String(userObj.name || "豆瓣网友"),
        avatarUrl: toCachedDoubanImage(String(userObj.avatar || ""), "avatar"),
        rating: toNumber(rObj.value ?? rObj.star_count, 0),
        content: String(it.comment || "").trim(),
        voteCount: toNumber(it.vote_count, 0),
        createTime: String(it.create_time || "").slice(0, 10),
        location: typeof it.ip_location === "string" && it.ip_location ? it.ip_location : typeof locObj.name === "string" ? locObj.name : undefined
      };
    })
    .filter((c) => c.content);

  const recommendations: DoubanSubjectCard[] = Array.isArray(recsRes)
    ? recsRes
        .map((r) => normalizeCollectionItem(r, resolvedKind))
        .filter((x): x is DoubanSubjectCard => x !== null)
    : [];

  const rawVendors = Array.isArray(detailRaw.vendors) ? (detailRaw.vendors as Record<string, unknown>[]) : [];
  const vendors: DoubanVendor[] = rawVendors
    .map((v) => ({
      id: String(v.id || ""),
      title: String(v.title || ""),
      paymentDesc: String(v.payment_desc || ""),
      isPaid: Boolean(v.is_paid)
    }))
    .filter((v) => v.id && v.title);

  const directors = Array.isArray(detailRaw.directors)
    ? (detailRaw.directors as Array<{ name?: string }>).map((d) => String(d.name || "")).filter(Boolean)
    : [];
  const actors = Array.isArray(detailRaw.actors)
    ? (detailRaw.actors as Array<{ name?: string }>).map((a) => String(a.name || "")).filter(Boolean)
    : [];
  const honorTitles = Array.isArray(detailRaw.honor_infos)
    ? (detailRaw.honor_infos as Array<{ title?: string; rank?: number }>)
        .map((h) => (h.rank ? `${h.title} · 第 ${h.rank} 名` : String(h.title || "")))
        .filter(Boolean)
    : [];

  return {
    id: String(detailRaw.id || cleanId),
    title: String(detailRaw.title || cleanId),
    originalTitle: String(detailRaw.original_title || ""),
    year: String(detailRaw.year || ""),
    kind: detailRaw.is_tv === true || resolvedKind === "tv" ? "tv" : "movie",
    rating: toNumber(ratingObj.value, 0),
    ratingCount: toNumber(ratingObj.count, 0),
    starCount: toNumber(ratingObj.star_count, 0),
    posterUrl,
    backdropUrl,
    genres: Array.isArray(detailRaw.genres) ? detailRaw.genres.map(String) : [],
    countries: Array.isArray(detailRaw.countries) ? detailRaw.countries.map(String) : [],
    durations: Array.isArray(detailRaw.durations) ? detailRaw.durations.map(String) : [],
    episodesCount: toNumber(detailRaw.episodes_count, 0),
    pubdates: Array.isArray(detailRaw.pubdate) ? detailRaw.pubdate.map(String) : [],
    aka: Array.isArray(detailRaw.aka) ? detailRaw.aka.map(String) : [],
    intro: String(detailRaw.intro || "").trim(),
    honorTitles,
    directors,
    actors,
    cast,
    stills,
    trailers,
    comments,
    recommendations,
    vendors
  };
}
