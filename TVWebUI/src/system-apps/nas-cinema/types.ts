export interface WebDAVServerConfig {
  id: string;
  name: string;
  baseURL: string;
  username: string;
  password: string;
  /** 指定要扫描的子目录相对路径列表（如 ["/电影", "/剧集/美剧"]），为空时扫描整个根目录 */
  selectedPaths?: string[];
  /** 是否递归扫描子目录（默认 true） */
  scanSubdirs?: boolean;
}

export interface NASVideoFile {
  id: string;
  serverID: string;
  fileName: string;
  parentFolder: string;
  remoteURL: string;
  sizeBytes: number;
  mtimeMs?: number;
  addedAt?: number;
  seasonNumber?: number;
  episodeNumber?: number;
  subtitleURLs: string[];
  nfoURL?: string;
  tvshowNfoURL?: string;
  localPosterURL?: string;
  localBackdropURL?: string;
  localLogoURL?: string;
  localThumbURL?: string;
  stillURL?: string;
  episodeTitle?: string;
  episodeOverview?: string;
}

export interface NASCastMember {
  id?: number;
  name: string;
  role?: string;
  profileURL?: string;
  kind?: "cast" | "director";
}

export interface NASEpisodeMeta {
  season: number;
  episode: number;
  title?: string;
  overview?: string;
  stillURL?: string;
  airDate?: string;
  runtimeMin?: number;
}

export interface NASMediaItem {
  id: string;
  kind: "movie" | "tvSeries" | "other";
  title: string;
  originalTitle: string;
  year: string;
  rating: number;
  overview: string;
  genres: string[];
  posterURL?: string;
  backdropURL?: string;
  logoURL?: string;
  fallbackPosterURL?: string;
  fallbackBackdropURL?: string;
  fallbackLogoURL?: string;
  tmdbID?: number;
  imdbID?: string;
  tvdbID?: number;
  runtimeMin?: number;
  badges?: string[];
  cast?: NASCastMember[];
  episodesMeta?: Record<string, NASEpisodeMeta>;
  similarTmdbIDs?: number[];
  metadataSource?: "nfo" | "tmdb" | "hybrid" | "filename";
  addedAt?: number;
  manualMatch?: boolean;
  watched?: boolean;
  resolutionBadge: string;
  files: NASVideoFile[];
  watchProgressSeconds?: number;
  watchDurationSeconds?: number;
  lastPlayedFileID?: string;
}

export type WatchHistory = Record<
  string,
  { pos: number; dur: number; watched?: boolean; updatedAt?: number }
>;

export interface ScrapeCacheEntry {
  status: "hit" | "miss";
  updatedAt: number;
  kind?: "movie" | "tvSeries" | "other";
  title?: string;
  originalTitle?: string;
  year?: string;
  rating?: number;
  overview?: string;
  genres?: string[];
  posterURL?: string;
  backdropURL?: string;
  logoURL?: string;
  tmdbID?: number;
  imdbID?: string;
  tvdbID?: number;
  runtimeMin?: number;
  cast?: NASCastMember[];
  episodesMeta?: Record<string, NASEpisodeMeta>;
  similarTmdbIDs?: number[];
  scrapedLang?: string;
  manualMatch?: boolean;
  nfoHash?: string;
  /** 兼容历史缓存字段 */
  fanartChecked?: boolean;
}

export type ScrapeCacheMap = Record<string, ScrapeCacheEntry>;

export interface DirSnapshotEntry {
  marker: string;
  hasSubdirs: boolean;
  files: NASVideoFile[];
  updatedAt: number;
}

export type DirSnapshotMap = Record<string, DirSnapshotEntry>;

export interface WebDAVFolderNode {
  name: string;
  relativePath: string;
  fullURL: string;
}

export interface WebDAVBrowseResult {
  currentPath: string;
  folders: WebDAVFolderNode[];
  videoCountInCurrent: number;
}

export interface WebDAVRawFileEntry {
  name: string;
  relativePath: string;
  fullURL: string;
  sizeBytes: number;
  isVideo: boolean;
  subtitleURLs: string[];
  badges: string[];
}

export interface WebDAVRawBrowseResult {
  currentPath: string;
  folders: WebDAVFolderNode[];
  files: WebDAVRawFileEntry[];
}

export interface DiscoveredWebDAVService {
  name: string;
  host: string;
  port: number;
  path: string;
  url: string;
  protocol: "http" | "https";
  vendorHint?: string;
  source: "mdns" | "probe";
}

export type NASSortBy = "recent" | "rating" | "year" | "title";
export type NASSortOrder = "desc" | "asc";
export type NASMetadataLang = "auto" | "zh-CN" | "zh-TW" | "en-US" | "ja-JP";
export type NasTabId = "home" | "movies" | "series" | "files" | "search" | "settings";

export interface NASSettings {
  autoScanOnLaunch: boolean;
  preferLocalNfo: boolean;
  metadataLanguage: NASMetadataLang;
  tmdbBaseURL: string;
  autoPlayNextEpisode: boolean;
  preferExternalSubtitles: boolean;
  subtitleScale: number;
  subtitleDelayDefaultSec: number;
  openSubtitlesKey: string;
  sortBy: NASSortBy;
  sortOrder: NASSortOrder;
}
