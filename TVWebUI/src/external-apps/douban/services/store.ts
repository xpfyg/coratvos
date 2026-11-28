import { createAppStore, NativeBridge } from "@cora/sdk";
import type {
  DoubanSubjectCard,
  DoubanSubjectDetail,
  DoubanVendor,
  NasMatchedItem,
  StreamingSearchLink,
  WatchStatus,
  WatchlistItem
} from "../types";

const LEGACY_WATCHLIST_KEY = "coraos.douban.watchlist.v1";
const LEGACY_SEARCH_HISTORY_KEY = "coraos.douban.searches.v1";

export const HOT_SEARCH_KEYWORDS = [
  "肖申克的救赎",
  "星际穿越",
  "流浪地球",
  "千与千寻",
  "漫长的季节",
  "繁花",
  "奥本海默",
  "周处除三害"
];

interface DoubanPersistState extends Record<string, unknown> {
  watchlists: Record<string, WatchlistItem[]>;
  searchHistory: string[];
}

function readLegacyInitial(): DoubanPersistState {
  let watchlists: Record<string, WatchlistItem[]> = {};
  let searchHistory: string[] = [];
  try {
    const rawWl = localStorage.getItem(LEGACY_WATCHLIST_KEY);
    if (rawWl) {
      const parsed = JSON.parse(rawWl) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        watchlists = parsed as Record<string, WatchlistItem[]>;
      }
    }
    const rawSh = localStorage.getItem(LEGACY_SEARCH_HISTORY_KEY);
    if (rawSh) {
      const parsed = JSON.parse(rawSh) as unknown;
      if (Array.isArray(parsed)) {
        searchHistory = parsed.map(String).filter(Boolean).slice(0, 8);
      }
    }
  } catch {
    /* ignore */
  }
  return { watchlists, searchHistory };
}

export const doubanStore = createAppStore<DoubanPersistState>("douban", readLegacyInitial());

export function loadWatchlist(profileId = "default"): WatchlistItem[] {
  const map = doubanStore.get().watchlists;
  const list = map[profileId];
  return Array.isArray(list) ? list : [];
}

export function getWatchStatus(profileId: string, subjectId: string): WatchStatus | null {
  const hit = loadWatchlist(profileId).find((item) => item.id === subjectId);
  return hit ? hit.status : null;
}

export function setWatchStatus(
  profileId: string,
  subject: Pick<DoubanSubjectCard | DoubanSubjectDetail, "id" | "title" | "year" | "rating" | "kind" | "posterUrl" | "backdropUrl" | "genres"> & {
    subtitle?: string;
  },
  status: WatchStatus | null
): WatchlistItem[] {
  let updatedList: WatchlistItem[] = [];
  doubanStore.set((prev) => {
    const current = Array.isArray(prev.watchlists[profileId]) ? prev.watchlists[profileId] : [];
    const filtered = current.filter((item) => item.id !== subject.id);
    if (status === null) {
      updatedList = filtered;
    } else {
      const entry: WatchlistItem = {
        id: subject.id,
        title: subject.title,
        year: subject.year,
        rating: subject.rating,
        kind: subject.kind,
        posterUrl: subject.posterUrl,
        backdropUrl: subject.backdropUrl,
        subtitle: subject.subtitle || [subject.year, subject.genres.slice(0, 2).join(" / ")].filter(Boolean).join(" · "),
        genres: subject.genres || [],
        status,
        updatedAt: Date.now()
      };
      updatedList = [entry, ...filtered];
    }
    return {
      ...prev,
      watchlists: {
        ...prev.watchlists,
        [profileId]: updatedList
      }
    };
  });
  return updatedList;
}

export function loadSearchHistory(): string[] {
  const list = doubanStore.get().searchHistory;
  return Array.isArray(list) ? list.slice(0, 8) : [];
}

export function recordSearchKeyword(keyword: string): string[] {
  const clean = keyword.trim();
  if (!clean) return loadSearchHistory();
  let nextHistory: string[] = [];
  doubanStore.set((prev) => {
    const existing = Array.isArray(prev.searchHistory) ? prev.searchHistory : [];
    nextHistory = [clean, ...existing.filter((k) => k !== clean)].slice(0, 8);
    return { ...prev, searchHistory: nextHistory };
  });
  return nextHistory;
}

function normalizeTitleKey(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\s·•:：\-—_.,，。!?！？'"“”‘’()（）\[\]【】]/g, "");
}

export function matchNasFromItems(
  nasItems: Array<{ id: string; title: string; originalTitle?: string; year?: string; kind?: string; resolutionBadge?: string; rating?: number }>,
  title: string,
  originalTitle?: string,
  year?: string
): NasMatchedItem | null {
  const q1 = normalizeTitleKey(title);
  const q2 = originalTitle ? normalizeTitleKey(originalTitle) : "";
  if (!q1 && !q2) return null;

  for (const item of nasItems) {
    const t1 = normalizeTitleKey(item.title || "");
    const t2 = item.originalTitle ? normalizeTitleKey(item.originalTitle) : "";
    const exactMatch =
      (q1 && (t1 === q1 || t2 === q1)) ||
      (q2 && (t1 === q2 || t2 === q2));
    if (exactMatch) {
      if (!year || !item.year || item.year === year) {
        return {
          id: item.id,
          title: item.title,
          year: item.year || "",
          kind: item.kind === "tvSeries" ? "tvSeries" : "movie",
          resolutionBadge: item.resolutionBadge,
          rating: item.rating
        };
      }
    }
  }

  for (const item of nasItems) {
    const t1 = normalizeTitleKey(item.title || "");
    const t2 = item.originalTitle ? normalizeTitleKey(item.originalTitle) : "";
    const fuzzyMatch =
      (q1.length >= 2 && ((t1 && (t1.includes(q1) || q1.includes(t1))) || (t2 && (t2.includes(q1) || q1.includes(t2))))) ||
      (q2.length >= 3 && ((t1 && t1.includes(q2)) || (t2 && t2.includes(q2))));
    if (fuzzyMatch) {
      return {
        id: item.id,
        title: item.title,
        year: item.year || "",
        kind: item.kind === "tvSeries" ? "tvSeries" : "movie",
        resolutionBadge: item.resolutionBadge,
        rating: item.rating
      };
    }
  }

  return null;
}

/**
 * 检查本地 NAS 影院片库是否已收录该影片（仅读取持久存储，不直接 import nas-cinema 内部模块）。
 */
export async function findNasMatch(
  title: string,
  originalTitle?: string,
  year?: string
): Promise<NasMatchedItem | null> {
  try {
    const persistent = await NativeBridge.loadPersistentStore();
    if (Array.isArray(persistent?.items) && persistent.items.length > 0) {
      return matchNasFromItems(
        persistent.items as Array<{ id: string; title: string; originalTitle?: string; year?: string; kind?: string; resolutionBadge?: string; rating?: number }>,
        title,
        originalTitle,
        year
      );
    }
  } catch {
    /* ignore in standalone browser */
  }

  for (const key of ["coraos_react_nas_store_v1", "mactv_react_nas_store_v1", "mactv.nas.store.v3"]) {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) continue;
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      if (Array.isArray(parsed.items) && parsed.items.length > 0) {
        const hit = matchNasFromItems(
          parsed.items as Array<{ id: string; title: string; originalTitle?: string; year?: string; kind?: string; resolutionBadge?: string; rating?: number }>,
          title,
          originalTitle,
          year
        );
        if (hit) return hit;
      }
    } catch {
      /* ignore */
    }
  }
  return null;
}

/**
 * 构造流媒体联动搜片链接，并结合豆瓣官方 `vendors` 标注正版可看平台排在前面。
 */
export function buildPlatformLinks(title: string, vendors: DoubanVendor[] = []): StreamingSearchLink[] {
  const clean = title.trim();
  const encoded = encodeURIComponent(clean);

  const findVendor = (keywords: string[]) =>
    vendors.find((v) => keywords.some((k) => v.id.toLowerCase().includes(k) || v.title.toLowerCase().includes(k)));

  const iqiyiVendor = findVendor(["iqiyi", "爱奇艺"]);
  const qqVendor = findVendor(["qq", "tencent", "腾讯"]);
  const biliVendor = findVendor(["bili", "哔哩"]);

  const all: StreamingSearchLink[] = [
    {
      appId: "iqiyi",
      label: "爱奇艺搜索",
      searchUrl: `https://www.iqiyi.com/search/${encoded}.html`,
      hasOfficialVendor: !!iqiyiVendor,
      vendorHint: iqiyiVendor?.paymentDesc || (iqiyiVendor ? "正版片源" : undefined)
    },
    {
      appId: "qqvideo",
      label: "腾讯视频搜索",
      searchUrl: `https://v.qq.com/x/search/?q=${encoded}`,
      hasOfficialVendor: !!qqVendor,
      vendorHint: qqVendor?.paymentDesc || (qqVendor ? "正版片源" : undefined)
    },
    {
      appId: "bilibili",
      label: "哔哩哔哩搜索",
      searchUrl: `https://search.bilibili.com/all?keyword=${encoded}`,
      hasOfficialVendor: !!biliVendor,
      vendorHint: biliVendor?.paymentDesc || "解说 / 正片"
    },
    {
      appId: "youtube-tv",
      label: "YouTube 搜预告",
      searchUrl: `https://www.youtube.com/tv#/results?search_query=${encoded}`,
      hasOfficialVendor: false
    }
  ];

  return all.sort((a, b) => Number(b.hasOfficialVendor) - Number(a.hasOfficialVendor));
}
