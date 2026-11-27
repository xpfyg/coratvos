export interface WebDAVServerConfig {
  id: string;
  name: string;
  baseURL: string;
  username: string;
  password: string;
  /** 指定要扫描的子目录相对路径列表（如 ["/电影", "/剧集/美剧"]），为空时扫描整个根目录 */
  selectedPaths?: string[];
}

export interface NASVideoFile {
  id: string;
  serverID: string;
  fileName: string;
  parentFolder: string;
  remoteURL: string;
  sizeBytes: number;
  mtimeMs?: number;
  seasonNumber?: number;
  episodeNumber?: number;
  subtitleURLs: string[];
}

export interface NASMediaItem {
  id: string;
  kind: "movie" | "tvSeries";
  title: string;
  originalTitle: string;
  year: string;
  rating: number;
  overview: string;
  genres: string[];
  posterURL?: string;
  backdropURL?: string;
  logoURL?: string;
  tmdbID?: number;
  tvdbID?: number;
  resolutionBadge: string;
  files: NASVideoFile[];
  watchProgressSeconds?: number;
  watchDurationSeconds?: number;
  lastPlayedFileID?: string;
}

export type WatchHistory = Record<string, { pos: number; dur: number }>;

export interface ScrapeCacheEntry {
  status: "hit" | "miss";
  updatedAt: number;
  kind?: "movie" | "tvSeries";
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
  tvdbID?: number;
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
