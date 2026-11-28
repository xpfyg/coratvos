export type QQChannelKey =
  | "choice"
  | "tv"
  | "movie"
  | "variety"
  | "anime"
  | "doco"
  | "child"
  | "mine";

export interface QQChannelDef {
  key: QQChannelKey;
  label: string;
  channelId: string;
  subtitle: string;
}

export interface QQMediaCard {
  cid: string;
  vid?: string;
  title: string;
  subtitle: string;
  posterUrl: string;
  backdropUrl: string;
  badge?: string;
  episodeText?: string;
  year?: string;
  area?: string;
  typeName?: string;
  tags: string[];
  synopsis?: string;
}

export interface QQShelfRow {
  id: string;
  title: string;
  aspect: "poster" | "landscape";
  items: QQMediaCard[];
}

export interface QQChannelFeed {
  heroes: QQMediaCard[];
  shelves: QQShelfRow[];
}

export interface QQEpisodeItem {
  vid: string;
  cid: string;
  title: string;
  playTitle: string;
  subtitle: string;
  durationSec: number;
  imageUrl: string;
  isTrailer: boolean;
  badge?: string;
}

export interface QQEpisodeTab {
  label: string;
  begin: number;
  end: number;
  pageContext: string;
  selected: boolean;
}

export interface QQCoverDetail {
  cid: string;
  title: string;
  subtitle: string;
  year: string;
  typeName: string;
  updateText: string;
  freeCount: number;
  synopsis: string;
  posterUrl: string;
  backdropUrl: string;
  genres: string[];
  actors: string[];
  episodes: QQEpisodeItem[];
  trailers: QQEpisodeItem[];
  episodeTabs: QQEpisodeTab[];
  clipVids: string[];
  related: QQMediaCard[];
}

export interface QQQualityOption {
  id: string;
  name: "sd" | "hd" | "shd" | "fhd";
  label: string;
  resolution: string;
}

export interface QQResolvedStream {
  ok: boolean;
  state: "full" | "preview" | "vip_only";
  url: string;
  durationSec: number;
  title: string;
  qualities: QQQualityOption[];
  currentDefn: string;
  message?: string;
}

export interface QQWatchItem {
  cid: string;
  title: string;
  subtitle: string;
  posterUrl: string;
  backdropUrl: string;
  badge?: string;
  episodeText?: string;
  typeName?: string;
  addedAt: number;
}

export interface QQHistoryItem {
  cid: string;
  vid: string;
  title: string;
  posterUrl: string;
  backdropUrl: string;
  episodeTitle: string;
  progressSec: number;
  durationSec: number;
  updatedAt: number;
}
