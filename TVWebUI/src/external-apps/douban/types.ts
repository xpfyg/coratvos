export type DoubanMediaKind = "movie" | "tv";

export type BrowseSection = "featured" | "movie" | "tv" | "top250" | "watchlist";

export type SortMode = "recommend" | "time" | "rank";

export type WatchStatus = "wish" | "watched";

export interface DoubanSubjectCard {
  id: string;
  title: string;
  originalTitle?: string;
  year: string;
  rating: number;
  ratingCount?: number;
  kind: DoubanMediaKind;
  posterUrl: string;
  backdropUrl?: string;
  subtitle: string;
  genres: string[];
  countries: string[];
  overview?: string;
  rank?: number;
  honorTitle?: string;
  episodesInfo?: string;
  isPlayable?: boolean;
}

export interface DoubanShelfRow {
  id: string;
  title: string;
  items: DoubanSubjectCard[];
}

export interface DoubanCastMember {
  id: string;
  name: string;
  latinName?: string;
  role: string;
  avatarUrl: string;
}

export interface DoubanComment {
  id: string;
  author: string;
  avatarUrl: string;
  rating: number;
  content: string;
  voteCount: number;
  createTime: string;
  location?: string;
}

export interface DoubanTrailer {
  id: string;
  title: string;
  runtime: string;
  coverUrl: string;
  videoUrl: string;
  rawVideoUrl: string;
}

export interface DoubanVendor {
  id: string;
  title: string;
  paymentDesc: string;
  isPaid: boolean;
}

export interface DoubanSubjectDetail {
  id: string;
  title: string;
  originalTitle: string;
  year: string;
  kind: DoubanMediaKind;
  rating: number;
  ratingCount: number;
  starCount: number;
  posterUrl: string;
  backdropUrl: string;
  genres: string[];
  countries: string[];
  durations: string[];
  episodesCount: number;
  pubdates: string[];
  aka: string[];
  intro: string;
  honorTitles: string[];
  directors: string[];
  actors: string[];
  cast: DoubanCastMember[];
  stills: string[];
  trailers: DoubanTrailer[];
  comments: DoubanComment[];
  recommendations: DoubanSubjectCard[];
  vendors: DoubanVendor[];
}

export interface WatchlistItem {
  id: string;
  title: string;
  year: string;
  rating: number;
  kind: DoubanMediaKind;
  posterUrl: string;
  backdropUrl?: string;
  subtitle: string;
  genres: string[];
  status: WatchStatus;
  updatedAt: number;
}

export interface NasMatchedItem {
  id: string;
  title: string;
  year: string;
  kind: "movie" | "tvSeries";
  resolutionBadge?: string;
  rating?: number;
}

export interface StreamingSearchLink {
  appId: string;
  label: string;
  searchUrl: string;
  hasOfficialVendor: boolean;
  vendorHint?: string;
}
