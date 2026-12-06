import { getActiveLocale, LOCALE_DESCRIPTORS, type ResolvedLocale } from "@cora/sdk";
import type {
  NASCastMember,
  NASEpisodeMeta,
  NASMediaItem,
  NASMetadataLang,
  NASVideoFile,
  ScrapeCacheEntry,
  ScrapeCacheMap,
  WebDAVServerConfig
} from "../types";
import { fetchAndParseNfo, type ParsedNfoData } from "./nfoParser";

export const DEFAULT_TMDB_API_KEY =
  (import.meta.env.VITE_TMDB_API_KEY as string | undefined) || "";
export const DEFAULT_TMDB_BASE_URL = "https://api.themoviedb.org/3";

const TMDB_POSTER_BASE = "https://image.tmdb.org/t/p/w500";
const TMDB_BACKDROP_BASE = "https://image.tmdb.org/t/p/w1280";
const TMDB_STILL_BASE = "https://image.tmdb.org/t/p/w780";
const TMDB_PROFILE_BASE = "https://image.tmdb.org/t/p/w185";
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
  tmdbBaseURL?: string;
  metadataLanguage?: NASMetadataLang;
  preferLocalNfo?: boolean;
  servers?: WebDAVServerConfig[];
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
  nfoMatchedCount: number;
}

export interface TMDBCandidate {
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

export function normalizeTmdbBaseURL(raw?: string): string {
  const cleaned = (raw || "").trim().replace(/\/+$/, "");
  if (!cleaned) return DEFAULT_TMDB_BASE_URL;
  if (cleaned.startsWith("http://") || cleaned.startsWith("https://")) return cleaned;
  return `https://${cleaned}`;
}

function resolveMetadataLang(setting?: NASMetadataLang): { tmdbLanguage: string; locale: ResolvedLocale } {
  const sysLocale = getActiveLocale();
  if (!setting || setting === "auto") {
    return {
      tmdbLanguage: LOCALE_DESCRIPTORS[sysLocale]?.tmdbLanguage || "zh-CN",
      locale: sysLocale
    };
  }
  const locale: ResolvedLocale =
    setting === "zh-TW" ? "zh-TW" : setting === "en-US" ? "en" : setting === "ja-JP" ? "ja" : "zh-CN";
  return { tmdbLanguage: setting, locale };
}

export function extractMediaBadges(fileName: string): string[] {
  const upper = fileName.toUpperCase();
  const badges: string[] = [];

  if (/\b(2160P|4K|UHD)\b/.test(upper) || /4K/.test(upper)) badges.push("4K");
  else if (/\b1080P\b/.test(upper) || /1080P/.test(upper)) badges.push("1080P");
  else if (/\b720P\b/.test(upper)) badges.push("720P");
  else if (/REMUX|BLURAY|BLU-RAY/.test(upper)) badges.push("BluRay");

  if (/\bDV\b|\bDOVI\b|DOLBY[\s._-]*VISION|杜比视界/.test(upper)) badges.push("DV");
  if (/HDR10\+/.test(upper)) badges.push("HDR10+");
  else if (/\bHDR\b|HDR10/.test(upper)) badges.push("HDR");

  if (/ATMOS|杜比全景声/.test(upper)) badges.push("Atmos");
  else if (/TRUEHD/.test(upper)) badges.push("TrueHD");
  else if (/DTS-HD|DTS:X|DTSX/.test(upper)) badges.push("DTS-HD");

  return badges;
}

export function extractSeasonEpisode(
  fileName: string,
  folderHint = ""
): { season?: number; episode?: number } {
  const stem = fileName.replace(/\.[^.]+$/, "");

  const m1 = stem.match(/(?:^|[^a-zA-Z0-9])S(\d{1,2})\s*E(\d{1,3})(?=$|[^a-zA-Z0-9])/i);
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
  const badges = extractMediaBadges(fileName);
  const hasHDR = badges.includes("HDR") || badges.includes("HDR10+") || badges.includes("DV");
  let resolutionBadge = "HD";
  if (badges.includes("4K")) resolutionBadge = hasHDR ? "4K HDR" : "4K UHD";
  else if (badges.includes("1080P")) resolutionBadge = hasHDR ? "1080P HDR" : "1080P";
  else if (badges.includes("BluRay")) resolutionBadge = "BluRay";

  const stem = fileName.replace(/\.[^.]+$/, "");
  const isLikelyTV = /(S\d{1,2}E\d{1,3}|第\d+[集话季]|EP\d{1,3}|Complete|全\d+集)/i.test(stem);

  const fromFile = stripReleaseNoise(stem);
  const chosen = fromFile.title.length <= 1 && parentFolder ? stripReleaseNoise(parentFolder) : fromFile;

  return {
    cleanTitle: chosen.title || stem,
    year: chosen.year,
    resolutionBadge,
    badges,
    isLikelyTV
  };
}

export function stripReleaseNoise(raw: string): { title: string; year: string } {
  let s = raw
    .replace(/^(\[[^\]]*\]|【[^】]*】)+/g, "")
    .replace(/[._]/g, " ");

  const yearMatches: Array<{ year: string; start: number; end: number; bracketed: boolean }> = [];
  const yearRe = /(?:^|([\s(\[]))((?:19[5-9]\d|20[0-3]\d))(?=$|[\s)\]])/g;
  for (let m = yearRe.exec(s); m !== null; m = yearRe.exec(s)) {
    const delim = m[1] || "";
    const y = m[2];
    const start = m.index + delim.length;
    const end = start + y.length;
    const afterChar = s[end] || "";
    const bracketed = (delim === "(" && afterChar === ")") || (delim === "[" && afterChar === "]");
    yearMatches.push({ year: y, start, end, bracketed });
  }
  const bracketedMatches = yearMatches.filter((m) => m.bracketed);
  const chosenYear =
    bracketedMatches.length > 0
      ? bracketedMatches[bracketedMatches.length - 1]
      : yearMatches.length > 0
        ? yearMatches[yearMatches.length - 1]
        : null;
  const cutoff = s.search(
    /\b(S\d{1,2}E?\d{0,3}|EP?\d{1,3}|2160p|1080p|720p|480p|4K|UHD|BluRay|Blu-Ray|REMUX|WEB-DL|WEBRip|HDTV|BDRip|x264|x265|H\s?264|H\s?265|HEVC|AVC|10bit|HDR\d*|DoVi|Atmos|TrueHD|DTS|AAC|FLAC|\d+K\d*FPS|\d+FPS)\b/i
  );
  if (cutoff >= 0) s = s.slice(0, cutoff);

  const finalizeTitle = (str: string) =>
    str
      .replace(/第\s*[0-9一二三四五六七八九十]+\s*[集话期]/g, " ")
      .replace(/[()[\]【】-]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();

  let year = chosenYear ? chosenYear.year : "";
  if (chosenYear && (cutoff < 0 || chosenYear.end <= cutoff)) {
    const withoutYear = finalizeTitle(`${s.slice(0, chosenYear.start)} ${s.slice(chosenYear.end)}`);
    if (withoutYear.length > 0) {
      return { title: withoutYear, year };
    }
    year = "";
  }

  return { title: finalizeTitle(s), year };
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

const TMDB_FETCH_TIMEOUT_MS = 12000;

function createFetchTimeout(timeoutMs = TMDB_FETCH_TIMEOUT_MS): {
  signal?: AbortSignal;
  cleanup: () => void;
} {
  if (typeof AbortController !== "undefined") {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    return { signal: controller.signal, cleanup: () => clearTimeout(timer) };
  }
  if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") {
    return { signal: AbortSignal.timeout(timeoutMs), cleanup: () => {} };
  }
  return { cleanup: () => {} };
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
      const { signal, cleanup } = createFetchTimeout(TMDB_FETCH_TIMEOUT_MS);
      try {
        const res = await fetch(url, signal ? { signal } : undefined);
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
      } finally {
        cleanup();
      }
    }
    return null;
  };
}

type FetchJSONFn = ReturnType<typeof createPoliteFetcher>;

interface TMDBLogoRaw {
  file_path?: string;
  iso_639_1?: string | null;
  vote_average?: number;
  width?: number;
}

function pickBestTMDBLogo(logos: TMDBLogoRaw[] | undefined, tmdbLang: string): string | undefined {
  if (!Array.isArray(logos) || logos.length === 0) return undefined;
  const shortLang = tmdbLang.split("-")[0].toLowerCase();
  const valid = logos.filter((l) => typeof l?.file_path === "string" && l.file_path.trim().length > 0);
  if (valid.length === 0) return undefined;

  const scoreLang = (iso?: string | null) => {
    const l = (iso || "").toLowerCase();
    if (l === shortLang || l === tmdbLang.toLowerCase()) return 4;
    if (l === "zh") return 3;
    if (l === "en") return 2;
    if (!l || l === "xx") return 1;
    return 0;
  };

  valid.sort((a, b) => {
    const ld = scoreLang(b.iso_639_1) - scoreLang(a.iso_639_1);
    if (ld !== 0) return ld;
    const pngA = a.file_path?.endsWith(".png") ? 1 : 0;
    const pngB = b.file_path?.endsWith(".png") ? 1 : 0;
    if (pngA !== pngB) return pngB - pngA;
    return (Number(b.vote_average) || 0) - (Number(a.vote_average) || 0);
  });

  const best = valid[0]?.file_path;
  return best ? `${TMDB_POSTER_BASE}${best}` : undefined;
}

export interface TMDBDetailBundle {
  tmdbID: number;
  kind: "movie" | "tvSeries";
  title: string;
  originalTitle: string;
  year: string;
  rating: number;
  overview: string;
  genres: string[];
  runtimeMin?: number;
  imdbID?: string;
  posterURL?: string;
  backdropURL?: string;
  logoURL?: string;
  cast: NASCastMember[];
  episodesMeta?: Record<string, NASEpisodeMeta>;
  similarTmdbIDs: number[];
}

export async function fetchTMDBDetailBundle(
  kind: "movie" | "tvSeries",
  tmdbID: number,
  opts: {
    tmdbKey: string;
    tmdbBaseURL?: string;
    metadataLanguage?: NASMetadataLang;
    seasonNumbers?: number[];
  },
  customFetchJSON?: FetchJSONFn
): Promise<TMDBDetailBundle | null> {
  const apiKey = opts.tmdbKey.trim();
  if (!apiKey || !tmdbID) return null;

  const base = normalizeTmdbBaseURL(opts.tmdbBaseURL);
  const { tmdbLanguage } = resolveMetadataLang(opts.metadataLanguage);
  const shortLang = tmdbLanguage.split("-")[0];
  const ep = kind === "tvSeries" ? "tv" : "movie";
  const fetchJSON = customFetchJSON || createPoliteFetcher(0);

  const params = new URLSearchParams({
    api_key: apiKey,
    language: tmdbLanguage,
    append_to_response: "credits,images,recommendations",
    include_image_language: `${shortLang},zh,en,null`
  });

  const data = await fetchJSON<Record<string, unknown>>(
    `${base}/${ep}/${tmdbID}?${params.toString()}`
  );
  if (!data || !data.id) return null;

  const genresRaw = Array.isArray(data.genres) ? (data.genres as Array<{ name?: string }>) : [];
  const genres = genresRaw.map((g) => g.name || "").filter(Boolean);

  const credits = (data.credits as { cast?: Array<Record<string, unknown>>; crew?: Array<Record<string, unknown>> }) || {};
  const castList: NASCastMember[] = [];
  for (const crew of credits.crew || []) {
    if (String(crew.job || "").toLowerCase() === "director" && crew.name) {
      castList.push({
        id: Number(crew.id) || undefined,
        name: String(crew.name),
        role: "Director",
        profileURL: crew.profile_path ? `${TMDB_PROFILE_BASE}${String(crew.profile_path)}` : undefined,
        kind: "director"
      });
      if (castList.length >= 2) break;
    }
  }
  for (const member of (credits.cast || []).slice(0, 14)) {
    if (!member.name) continue;
    castList.push({
      id: Number(member.id) || undefined,
      name: String(member.name),
      role: member.character ? String(member.character) : undefined,
      profileURL: member.profile_path ? `${TMDB_PROFILE_BASE}${String(member.profile_path)}` : undefined,
      kind: "cast"
    });
  }

  const images = (data.images as { logos?: TMDBLogoRaw[] }) || {};
  const logoURL = pickBestTMDBLogo(images.logos, tmdbLanguage);

  const recs = (data.recommendations as { results?: Array<{ id?: number }> })?.results || [];
  const similarTmdbIDs = recs.map((r) => Number(r.id)).filter((id) => Number.isFinite(id) && id > 0).slice(0, 12);

  const runtimeVal =
    typeof data.runtime === "number"
      ? data.runtime
      : Array.isArray(data.episode_run_time) && typeof data.episode_run_time[0] === "number"
        ? data.episode_run_time[0]
        : undefined;

  let episodesMeta: Record<string, NASEpisodeMeta> | undefined;
  if (kind === "tvSeries" && opts.seasonNumbers && opts.seasonNumbers.length > 0) {
    episodesMeta = {};
    const uniqueSeasons = Array.from(new Set(opts.seasonNumbers.filter((n) => Number.isFinite(n) && n >= 0)));
    for (const sNum of uniqueSeasons) {
      const sParams = new URLSearchParams({ api_key: apiKey, language: tmdbLanguage });
      const seasonData = await fetchJSON<{
        episodes?: Array<{
          episode_number?: number;
          season_number?: number;
          name?: string;
          overview?: string;
          still_path?: string;
          air_date?: string;
          runtime?: number;
        }>;
      }>(`${base}/tv/${tmdbID}/season/${sNum}?${sParams.toString()}`);

      for (const epItem of seasonData?.episodes || []) {
        const epNo = Number(epItem.episode_number);
        const sNo = Number(epItem.season_number ?? sNum);
        if (!Number.isFinite(epNo)) continue;
        const epKey = `S${String(sNo).padStart(2, "0")}E${String(epNo).padStart(2, "0")}`;
        episodesMeta[epKey] = {
          season: sNo,
          episode: epNo,
          title: epItem.name || undefined,
          overview: epItem.overview || undefined,
          stillURL: epItem.still_path ? `${TMDB_STILL_BASE}${epItem.still_path}` : undefined,
          airDate: epItem.air_date || undefined,
          runtimeMin: typeof epItem.runtime === "number" ? epItem.runtime : undefined
        };
      }
    }
  }

  return {
    tmdbID: Number(data.id),
    kind,
    title: String(data.title || data.name || ""),
    originalTitle: String(data.original_title || data.original_name || ""),
    year: String(data.release_date || data.first_air_date || "").slice(0, 4),
    rating: Number(data.vote_average || 0),
    overview: String(data.overview || ""),
    genres,
    runtimeMin: runtimeVal && runtimeVal > 0 ? Math.round(runtimeVal) : undefined,
    imdbID: typeof data.imdb_id === "string" && data.imdb_id ? data.imdb_id : undefined,
    posterURL: data.poster_path ? `${TMDB_POSTER_BASE}${String(data.poster_path)}` : undefined,
    backdropURL: data.backdrop_path ? `${TMDB_BACKDROP_BASE}${String(data.backdrop_path)}` : undefined,
    logoURL,
    cast: castList,
    episodesMeta,
    similarTmdbIDs
  };
}

export async function searchTMDBCandidates(
  query: string,
  opts: {
    tmdbKey: string;
    tmdbBaseURL?: string;
    metadataLanguage?: NASMetadataLang;
    kind?: "movie" | "tvSeries" | "all";
    year?: string;
  }
): Promise<TMDBCandidate[]> {
  const apiKey = opts.tmdbKey.trim();
  const cleanQ = query.trim();
  if (!apiKey || !cleanQ) return [];

  const base = normalizeTmdbBaseURL(opts.tmdbBaseURL);
  const { tmdbLanguage, locale } = resolveMetadataLang(opts.metadataLanguage);
  const genreMap = GENRE_MAPS[locale] || GENRE_MAPS["zh-CN"];
  const fetchJSON = createPoliteFetcher(0);

  const endpoints =
    opts.kind === "movie" ? ["movie"] : opts.kind === "tvSeries" ? ["tv"] : ["movie", "tv"];
  const out: TMDBCandidate[] = [];

  for (const ep of endpoints) {
    const params = new URLSearchParams({
      api_key: apiKey,
      language: tmdbLanguage,
      query: cleanQ,
      include_adult: "false"
    });
    if (opts.year) params.set(ep === "tv" ? "first_air_date_year" : "year", opts.year);

    const json = await fetchJSON<{ results?: Array<Record<string, unknown>> }>(
      `${base}/search/${ep}?${params.toString()}`
    );
    for (const hit of (json?.results || []).slice(0, 8)) {
      if (!hit.id) continue;
      out.push({
        tmdbID: Number(hit.id),
        kind: ep === "tv" ? "tvSeries" : "movie",
        title: String(hit.title || hit.name || cleanQ),
        originalTitle: String(hit.original_title || hit.original_name || ""),
        year: String(hit.release_date || hit.first_air_date || "").slice(0, 4),
        rating: Number(hit.vote_average || 0),
        overview: String(hit.overview || ""),
        posterURL: hit.poster_path ? `${TMDB_POSTER_BASE}${String(hit.poster_path)}` : undefined,
        backdropURL: hit.backdrop_path ? `${TMDB_BACKDROP_BASE}${String(hit.backdrop_path)}` : undefined,
        genres: ((hit.genre_ids as number[]) || []).map((g) => genreMap[g]).filter(Boolean)
      });
    }
  }

  return out;
}

async function searchTMDBSingle(
  query: string,
  year: string,
  preferredKind: "movie" | "tvSeries",
  opts: {
    apiKey: string;
    baseURL: string;
    tmdbLanguage: string;
    locale: ResolvedLocale;
  },
  fetchJSON: FetchJSONFn
): Promise<TMDBCandidate | null> {
  const endpoints = preferredKind === "tvSeries" ? ["tv", "movie"] : ["movie", "tv"];
  const genreMap = GENRE_MAPS[opts.locale] || GENRE_MAPS["zh-CN"];

  for (const ep of endpoints) {
    const tryYears = year ? [year, ""] : [""];
    for (const yr of tryYears) {
      const params = new URLSearchParams({
        api_key: opts.apiKey,
        language: opts.tmdbLanguage,
        query,
        include_adult: "false"
      });
      if (yr) params.set(ep === "tv" ? "first_air_date_year" : "year", yr);

      const json = await fetchJSON<{ results?: Array<Record<string, unknown>> }>(
        `${opts.baseURL}/search/${ep}?${params.toString()}`
      );
      const hit = json?.results?.[0];
      if (!hit) continue;

      return {
        tmdbID: Number(hit.id),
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

export async function createManualMatchOverride(
  candidate: TMDBCandidate,
  targetItem: NASMediaItem,
  opts: {
    tmdbKey: string;
    tmdbBaseURL?: string;
    metadataLanguage?: NASMetadataLang;
  }
): Promise<NASMediaItem> {
  const seasonNumbers =
    candidate.kind === "tvSeries"
      ? Array.from(new Set(targetItem.files.map((f) => f.seasonNumber ?? 1)))
      : undefined;

  const bundle = await fetchTMDBDetailBundle(candidate.kind, candidate.tmdbID, {
    tmdbKey: opts.tmdbKey,
    tmdbBaseURL: opts.tmdbBaseURL,
    metadataLanguage: opts.metadataLanguage,
    seasonNumbers
  });

  const poster = bundle?.posterURL || candidate.posterURL;
  const backdrop = bundle?.backdropURL || candidate.backdropURL;
  const logo = bundle?.logoURL;

  return {
    ...targetItem,
    kind: candidate.kind,
    title: bundle?.title || candidate.title,
    originalTitle: bundle?.originalTitle || candidate.originalTitle,
    year: bundle?.year || candidate.year || targetItem.year,
    rating: bundle?.rating ?? candidate.rating ?? targetItem.rating,
    overview: bundle?.overview || candidate.overview || targetItem.overview,
    genres: bundle?.genres.length ? bundle.genres : candidate.genres,
    posterURL: targetItem.files[0]?.localPosterURL || poster,
    backdropURL: targetItem.files[0]?.localBackdropURL || backdrop,
    logoURL: targetItem.files[0]?.localLogoURL || logo,
    fallbackPosterURL: poster,
    fallbackBackdropURL: backdrop,
    fallbackLogoURL: logo,
    tmdbID: candidate.tmdbID,
    imdbID: bundle?.imdbID,
    runtimeMin: bundle?.runtimeMin,
    cast: bundle?.cast,
    episodesMeta: bundle?.episodesMeta,
    similarTmdbIDs: bundle?.similarTmdbIDs,
    metadataSource: "tmdb",
    manualMatch: true
  };
}

function buildAuthMap(servers?: WebDAVServerConfig[]): Map<string, string | undefined> {
  const map = new Map<string, string | undefined>();
  for (const s of servers || []) {
    if (!s.username && !s.password) continue;
    const raw = `${s.username}:${s.password}`;
    const bytes = new TextEncoder().encode(raw);
    let bin = "";
    bytes.forEach((b) => (bin += String.fromCharCode(b)));
    map.set(s.id, `Basic ${btoa(bin)}`);
  }
  return map;
}

function mergeMultiVersionMovies(items: NASMediaItem[]): NASMediaItem[] {
  const byMovieKey = new Map<string, NASMediaItem>();
  const passthrough: NASMediaItem[] = [];

  for (const item of items) {
    if (item.kind !== "movie") {
      passthrough.push(item);
      continue;
    }
    const mergeKey = item.tmdbID
      ? `tmdb:${item.tmdbID}`
      : item.metadataSource === "nfo" && item.title
        ? `nfo:${item.title.toLowerCase()}|${item.year}`
        : "";
    if (!mergeKey) {
      passthrough.push(item);
      continue;
    }
    const existing = byMovieKey.get(mergeKey);
    if (!existing) {
      byMovieKey.set(mergeKey, item);
      continue;
    }
    const mergedFiles = [...existing.files, ...item.files].sort((a, b) => {
      const ba = extractMediaBadges(a.fileName).includes("4K") ? 1 : 0;
      const bb = extractMediaBadges(b.fileName).includes("4K") ? 1 : 0;
      if (ba !== bb) return bb - ba;
      return b.sizeBytes - a.sizeBytes;
    });
    const badgeSet = new Set<string>([
      ...(existing.badges || []),
      ...(item.badges || []),
      ...mergedFiles.flatMap((f) => extractMediaBadges(f.fileName))
    ]);
    byMovieKey.set(mergeKey, {
      ...existing,
      posterURL: existing.posterURL || item.posterURL,
      backdropURL: existing.backdropURL || item.backdropURL,
      logoURL: existing.logoURL || item.logoURL,
      fallbackPosterURL: existing.fallbackPosterURL || item.fallbackPosterURL,
      fallbackBackdropURL: existing.fallbackBackdropURL || item.fallbackBackdropURL,
      fallbackLogoURL: existing.fallbackLogoURL || item.fallbackLogoURL,
      badges: Array.from(badgeSet),
      addedAt: Math.max(existing.addedAt || 0, item.addedAt || 0) || undefined,
      files: mergedFiles
    });
  }

  return [...Array.from(byMovieKey.values()), ...passthrough];
}

/** Infuse 双引擎混合刮削：本地 NFO/图片优先 + TMDB 单请求（append_to_response=credits,images,recommendations） */
export async function scrapeMediaIncremental(
  files: NASVideoFile[],
  options: ScrapeOptions
): Promise<ScrapeResult> {
  const {
    tmdbKey,
    tmdbBaseURL,
    metadataLanguage = "auto",
    preferLocalNfo = true,
    servers,
    existingItems = [],
    scrapeCache = {},
    forceFull = false,
    requestIntervalMs = 100,
    onProgress
  } = options;

  const baseURL = normalizeTmdbBaseURL(tmdbBaseURL);
  const { tmdbLanguage, locale } = resolveMetadataLang(metadataLanguage);
  const authByServer = buildAuthMap(servers);

  const existingById = new Map<string, NASMediaItem>();
  const existingByFileId = new Map<string, NASMediaItem>();
  for (const it of existingItems) {
    if (it.tmdbID || it.manualMatch || it.metadataSource === "nfo") {
      existingById.set(it.id, it);
      for (const f of it.files) {
        existingByFileId.set(f.id, it);
      }
    }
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
    badges: string[];
    files: NASVideoFile[];
  }

  const map = new Map<string, GroupBucket>();
  for (const file of files) {
    const info = parseMediaFilename(file.fileName, file.parentFolder);
    const isTV = Boolean(
      file.seasonNumber !== undefined ||
      file.episodeNumber !== undefined ||
      info.isLikelyTV ||
      file.tvshowNfoURL
    );
    const kind = isTV ? "tvSeries" : "movie";
    const key = isTV ? `tv|${info.cleanTitle.toLowerCase()}|${info.year}` : `movie|${file.id}`;
    const cacheKey = `${kind}|${info.cleanTitle.toLowerCase()}|${info.year}`;

    const existing = map.get(key);
    if (existing) {
      existing.files.push(file);
      for (const b of info.badges) {
        if (!existing.badges.includes(b)) existing.badges.push(b);
      }
    } else {
      map.set(key, {
        key,
        cacheKey,
        parsedTitle: info.cleanTitle,
        year: info.year,
        kind,
        badge: info.resolutionBadge,
        badges: [...info.badges],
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
  const concurrency = 3;
  let cursor = 0;
  let newlyScraped = 0;
  let reusedCount = 0;
  let nfoMatchedCount = 0;

  async function resolveGroupEpisodeMeta(
    kind: "movie" | "tvSeries",
    files: NASVideoFile[],
    baseEpisodesMeta: Record<string, NASEpisodeMeta> | undefined,
    authHeader?: string
  ): Promise<{ episodesMeta?: Record<string, NASEpisodeMeta>; files: NASVideoFile[] }> {
    if (kind !== "tvSeries") {
      return { episodesMeta: baseEpisodesMeta, files };
    }
    const mergedMeta: Record<string, NASEpisodeMeta> = { ...(baseEpisodesMeta || {}) };
    const enrichedFiles: NASVideoFile[] = [];

    for (let idx = 0; idx < files.length; idx++) {
      const f = files[idx];
      const season = f.seasonNumber ?? 1;
      const episode = f.episodeNumber ?? idx + 1;
      const epKey = `S${String(season).padStart(2, "0")}E${String(episode).padStart(2, "0")}`;

      let epNfo: ParsedNfoData | null = null;
      if (preferLocalNfo && f.nfoURL && f.nfoURL !== f.tvshowNfoURL) {
        epNfo = await fetchAndParseNfo(f.nfoURL, authHeader);
      }

      const existing = mergedMeta[epKey];
      const localThumb = preferLocalNfo ? (f.localThumbURL || f.stillURL) : undefined;
      const resolvedTitle = (preferLocalNfo ? epNfo?.title : undefined) || existing?.title || f.episodeTitle;
      const resolvedOverview = (preferLocalNfo ? epNfo?.overview : undefined) || existing?.overview || f.episodeOverview;
      const resolvedStill = localThumb || existing?.stillURL || f.stillURL || f.localThumbURL;
      const resolvedSeason = epNfo?.season ?? existing?.season ?? season;
      const resolvedEpisode = epNfo?.episode ?? existing?.episode ?? episode;

      if (resolvedTitle || resolvedOverview || resolvedStill || existing) {
        mergedMeta[epKey] = {
          season: resolvedSeason,
          episode: resolvedEpisode,
          title: resolvedTitle,
          overview: resolvedOverview,
          stillURL: resolvedStill,
          airDate: existing?.airDate,
          runtimeMin: epNfo?.runtimeMin ?? existing?.runtimeMin
        };
      }

      enrichedFiles.push({
        ...f,
        stillURL: resolvedStill,
        episodeTitle: resolvedTitle,
        episodeOverview: resolvedOverview
      });
    }

    return {
      episodesMeta: Object.keys(mergedMeta).length > 0 ? mergedMeta : undefined,
      files: enrichedFiles
    };
  }

  async function resolveGroup(g: GroupBucket): Promise<NASMediaItem> {
    const now = Date.now();
    const firstFile = g.files[0];
    const authHeader = firstFile ? authByServer.get(firstFile.serverID) : undefined;
    const localPoster = g.files.find((f) => f.localPosterURL)?.localPosterURL;
    const localBackdrop = g.files.find((f) => f.localBackdropURL)?.localBackdropURL;
    const localLogo = g.files.find((f) => f.localLogoURL)?.localLogoURL;
    const addedAt = g.files.reduce((mx, f) => Math.max(mx, f.addedAt || f.mtimeMs || 0), 0) || now;

    const cachedEntry = !forceFull ? nextCache[g.cacheKey] : undefined;
    const existingItem = !forceFull
      ? (existingById.get(g.key) || (firstFile ? existingByFileId.get(firstFile.id) : undefined))
      : undefined;
    const seasonNumbers = g.kind === "tvSeries"
      ? Array.from(new Set(g.files.map((f) => f.seasonNumber ?? 1)))
      : undefined;

    // 0) 手动修正匹配锁（除非 forceFull，否则直接保留）
    if (!forceFull && existingItem?.manualMatch) {
      reusedCount++;
      return {
        ...existingItem,
        posterURL: preferLocalNfo && localPoster ? localPoster : existingItem.posterURL,
        backdropURL: preferLocalNfo && localBackdrop ? localBackdrop : existingItem.backdropURL,
        logoURL: preferLocalNfo && localLogo ? localLogo : existingItem.logoURL,
        badges: g.badges,
        resolutionBadge: g.badge,
        addedAt,
        files: g.files
      };
    }

    // 1) 本地 NFO 优先策略
    const nfoTarget = preferLocalNfo
      ? (g.kind === "tvSeries" ? firstFile?.tvshowNfoURL || firstFile?.nfoURL : firstFile?.nfoURL || firstFile?.tvshowNfoURL)
      : undefined;

    const canReuseHit = Boolean(
      (existingItem || cachedEntry?.status === "hit") &&
      (!cachedEntry?.scrapedLang || cachedEntry.scrapedLang === tmdbLanguage)
    );

    if (canReuseHit && !forceFull) {
      reusedCount++;
      const tmdbPoster = cachedEntry?.posterURL || existingItem?.fallbackPosterURL || existingItem?.posterURL;
      const tmdbBackdrop = cachedEntry?.backdropURL || existingItem?.fallbackBackdropURL || existingItem?.backdropURL;
      const tmdbLogo = cachedEntry?.logoURL || existingItem?.fallbackLogoURL || existingItem?.logoURL;
      const resolvedKind = (cachedEntry?.kind || existingItem?.kind || g.kind) as NASMediaItem["kind"];
      const epResolved = await resolveGroupEpisodeMeta(
        resolvedKind === "tvSeries" ? "tvSeries" : "movie",
        g.files,
        cachedEntry?.episodesMeta ?? existingItem?.episodesMeta,
        authHeader
      );

      return {
        id: g.key,
        kind: resolvedKind,
        title: cachedEntry?.title || existingItem?.title || g.parsedTitle,
        originalTitle: cachedEntry?.originalTitle ?? existingItem?.originalTitle ?? "",
        year: cachedEntry?.year || existingItem?.year || g.year,
        rating: cachedEntry?.rating ?? existingItem?.rating ?? 0,
        overview: cachedEntry?.overview ?? existingItem?.overview ?? "",
        genres: cachedEntry?.genres ?? existingItem?.genres ?? [],
        posterURL: (preferLocalNfo && localPoster) || tmdbPoster,
        backdropURL: (preferLocalNfo && localBackdrop) || tmdbBackdrop,
        logoURL: (preferLocalNfo && localLogo) || tmdbLogo,
        fallbackPosterURL: tmdbPoster,
        fallbackBackdropURL: tmdbBackdrop,
        fallbackLogoURL: tmdbLogo,
        tmdbID: cachedEntry?.tmdbID ?? existingItem?.tmdbID,
        imdbID: cachedEntry?.imdbID ?? existingItem?.imdbID,
        tvdbID: cachedEntry?.tvdbID ?? existingItem?.tvdbID,
        runtimeMin: cachedEntry?.runtimeMin ?? existingItem?.runtimeMin,
        cast: cachedEntry?.cast ?? existingItem?.cast,
        episodesMeta: epResolved.episodesMeta,
        similarTmdbIDs: cachedEntry?.similarTmdbIDs ?? existingItem?.similarTmdbIDs,
        metadataSource: existingItem?.metadataSource || "tmdb",
        addedAt,
        badges: g.badges,
        resolutionBadge: g.badge,
        files: epResolved.files
      };
    }

    let nfoData: ParsedNfoData | null = null;
    if (nfoTarget) {
      nfoData = await fetchAndParseNfo(nfoTarget, authHeader);
    }

    if (nfoData && (nfoData.title || nfoData.tmdbID)) {
      nfoMatchedCount++;
      const nfoKind: "movie" | "tvSeries" =
        nfoData.type === "tvshow" || nfoData.type === "episode" || g.kind === "tvSeries"
          ? "tvSeries"
          : "movie";

      // 若 NFO 带 tmdbID 且配置了 TMDB Key，可用单请求补充演职员/ClearLogo/分集剧照/推荐
      let bundle: TMDBDetailBundle | null = null;
      if (tmdbKey.trim() && nfoData.tmdbID) {
        bundle = await fetchTMDBDetailBundle(
          nfoKind,
          nfoData.tmdbID,
          { tmdbKey, tmdbBaseURL: baseURL, metadataLanguage, seasonNumbers },
          fetchJSON
        );
      }

      const finalTitle = nfoData.title || bundle?.title || g.parsedTitle;
      const tmdbPoster = bundle?.posterURL;
      const tmdbBackdrop = bundle?.backdropURL;
      const tmdbLogo = bundle?.logoURL;
      const epResolved = await resolveGroupEpisodeMeta(nfoKind, g.files, bundle?.episodesMeta, authHeader);

      const cacheEntry: ScrapeCacheEntry = {
        status: "hit",
        updatedAt: now,
        kind: nfoKind,
        title: finalTitle,
        originalTitle: nfoData.originalTitle || bundle?.originalTitle || "",
        year: nfoData.year || bundle?.year || g.year,
        rating: nfoData.rating ?? bundle?.rating ?? 0,
        overview: nfoData.overview || bundle?.overview || "",
        genres: nfoData.genres.length > 0 ? nfoData.genres : (bundle?.genres || []),
        posterURL: tmdbPoster,
        backdropURL: tmdbBackdrop,
        logoURL: tmdbLogo,
        tmdbID: nfoData.tmdbID || bundle?.tmdbID,
        imdbID: nfoData.imdbID || bundle?.imdbID,
        tvdbID: nfoData.tvdbID,
        runtimeMin: nfoData.runtimeMin || bundle?.runtimeMin,
        cast: bundle?.cast?.length ? bundle.cast : nfoData.cast,
        episodesMeta: epResolved.episodesMeta,
        similarTmdbIDs: bundle?.similarTmdbIDs,
        scrapedLang: tmdbLanguage
      };
      nextCache[g.cacheKey] = cacheEntry;

      return {
        id: g.key,
        kind: nfoKind,
        title: finalTitle,
        originalTitle: cacheEntry.originalTitle || "",
        year: cacheEntry.year || g.year,
        rating: cacheEntry.rating || 0,
        overview: cacheEntry.overview || "",
        genres: cacheEntry.genres || [],
        posterURL: localPoster || tmdbPoster,
        backdropURL: localBackdrop || tmdbBackdrop,
        logoURL: localLogo || tmdbLogo,
        fallbackPosterURL: tmdbPoster,
        fallbackBackdropURL: tmdbBackdrop,
        fallbackLogoURL: tmdbLogo,
        tmdbID: cacheEntry.tmdbID,
        imdbID: cacheEntry.imdbID,
        tvdbID: cacheEntry.tvdbID,
        runtimeMin: cacheEntry.runtimeMin,
        cast: cacheEntry.cast,
        episodesMeta: cacheEntry.episodesMeta,
        similarTmdbIDs: cacheEntry.similarTmdbIDs,
        metadataSource: bundle ? "hybrid" : "nfo",
        addedAt,
        badges: g.badges,
        resolutionBadge: g.badge,
        files: epResolved.files
      };
    }

    // 2) 负向缓存命中 -> 跳过 TMDB，归入 "other"
    if (
      !forceFull &&
      cachedEntry?.status === "miss" &&
      now - cachedEntry.updatedAt < MISS_TTL_MS &&
      (!cachedEntry.scrapedLang || cachedEntry.scrapedLang === tmdbLanguage)
    ) {
      reusedCount++;
      return {
        id: g.key,
        kind: "other",
        title: g.parsedTitle,
        originalTitle: "",
        year: g.year,
        rating: 0,
        overview: firstFile?.fileName || "",
        genres: [],
        posterURL: preferLocalNfo ? localPoster : undefined,
        backdropURL: preferLocalNfo ? localBackdrop : undefined,
        logoURL: preferLocalNfo ? localLogo : undefined,
        metadataSource: "filename",
        addedAt,
        badges: g.badges,
        resolutionBadge: g.badge,
        files: g.files
      };
    }

    // 3) 在线 TMDB 搜索 + 单请求 append_to_response=credits,images,recommendations
    let pending = inFlightScrape.get(g.cacheKey);
    if (!pending) {
      pending = (async (): Promise<ScrapeCacheEntry> => {
        let matched: TMDBCandidate | null = null;
        if (tmdbKey.trim()) {
          for (const q of buildSearchQueries(g.parsedTitle)) {
            matched = await searchTMDBSingle(
              q,
              g.year,
              g.kind,
              { apiKey: tmdbKey.trim(), baseURL, tmdbLanguage, locale },
              fetchJSON
            );
            if (matched) break;
          }
        }
        if (!matched) {
          return { status: "miss", updatedAt: Date.now(), scrapedLang: tmdbLanguage };
        }

        const bundle = await fetchTMDBDetailBundle(
          matched.kind,
          matched.tmdbID,
          {
            tmdbKey: tmdbKey.trim(),
            tmdbBaseURL: baseURL,
            metadataLanguage,
            seasonNumbers: matched.kind === "tvSeries" ? seasonNumbers : undefined
          },
          fetchJSON
        );

        return {
          status: "hit",
          updatedAt: Date.now(),
          kind: matched.kind,
          title: bundle?.title || matched.title,
          originalTitle: bundle?.originalTitle || matched.originalTitle,
          year: bundle?.year || matched.year || g.year,
          rating: bundle?.rating ?? matched.rating,
          overview: bundle?.overview || matched.overview,
          genres: bundle?.genres.length ? bundle.genres : matched.genres,
          posterURL: bundle?.posterURL || matched.posterURL,
          backdropURL: bundle?.backdropURL || matched.backdropURL,
          logoURL: bundle?.logoURL,
          tmdbID: matched.tmdbID,
          imdbID: bundle?.imdbID,
          runtimeMin: bundle?.runtimeMin,
          cast: bundle?.cast,
          episodesMeta: bundle?.episodesMeta,
          similarTmdbIDs: bundle?.similarTmdbIDs,
          scrapedLang: tmdbLanguage
        };
      })().finally(() => inFlightScrape.delete(g.cacheKey));
      inFlightScrape.set(g.cacheKey, pending);
    }

    const result = await pending;
    if (result.status === "hit") {
      const resolvedKind = (result.kind || g.kind) as NASMediaItem["kind"];
      const epResolved = await resolveGroupEpisodeMeta(
        resolvedKind === "tvSeries" ? "tvSeries" : "movie",
        g.files,
        result.episodesMeta,
        authHeader
      );
      const nextResult = epResolved.episodesMeta !== result.episodesMeta
        ? { ...result, episodesMeta: epResolved.episodesMeta }
        : result;
      nextCache[g.cacheKey] = nextResult;
      newlyScraped++;
      return {
        id: g.key,
        kind: resolvedKind,
        title: nextResult.title || g.parsedTitle,
        originalTitle: nextResult.originalTitle || "",
        year: nextResult.year || g.year,
        rating: nextResult.rating || 0,
        overview: nextResult.overview || "",
        genres: nextResult.genres || [],
        posterURL: (preferLocalNfo && localPoster) || nextResult.posterURL,
        backdropURL: (preferLocalNfo && localBackdrop) || nextResult.backdropURL,
        logoURL: (preferLocalNfo && localLogo) || nextResult.logoURL,
        fallbackPosterURL: nextResult.posterURL,
        fallbackBackdropURL: nextResult.backdropURL,
        fallbackLogoURL: nextResult.logoURL,
        tmdbID: nextResult.tmdbID,
        imdbID: nextResult.imdbID,
        runtimeMin: nextResult.runtimeMin,
        cast: nextResult.cast,
        episodesMeta: nextResult.episodesMeta,
        similarTmdbIDs: nextResult.similarTmdbIDs,
        metadataSource: "tmdb",
        addedAt,
        badges: g.badges,
        resolutionBadge: g.badge,
        files: epResolved.files
      };
    }

    if (tmdbKey.trim()) {
      nextCache[g.cacheKey] = result;
    }
    newlyScraped++;
    return {
      id: g.key,
      kind: "other",
      title: g.parsedTitle,
      originalTitle: "",
      year: g.year,
      rating: 0,
      overview: firstFile?.fileName || "",
      genres: [],
      posterURL: preferLocalNfo ? localPoster : undefined,
      backdropURL: preferLocalNfo ? localBackdrop : undefined,
      logoURL: preferLocalNfo ? localLogo : undefined,
      metadataSource: "filename",
      addedAt,
      badges: g.badges,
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
      onProgress?.(`正在匹配元数据与海报 (${out.length}/${groups.length})：${item.title}`);
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, groups.length) }, () => worker()));

  const merged = mergeMultiVersionMovies(out);

  const sorted = merged.sort((a, b) => {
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
    nfoMatchedCount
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
    existingItems,
    onProgress
  });
  return res.items;
}
