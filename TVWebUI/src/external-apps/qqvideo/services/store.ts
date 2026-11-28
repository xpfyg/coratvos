import { createAppStore } from "@cora/sdk";
import type { QQHistoryItem, QQMediaCard, QQWatchItem } from "../types";

export type QQVideoStoreState = {
  watchlists: Record<string, QQWatchItem[]>;
  history: Record<string, QQHistoryItem[]>;
  searchHistory: string[];
  preferredDefn: "sd" | "hd" | "shd" | "fhd";
};

export const qqvideoStore = createAppStore<QQVideoStoreState>("qqvideo", {
  watchlists: {},
  history: {},
  searchHistory: [],
  preferredDefn: "fhd"
});

export function getWatchlist(profileId: string): QQWatchItem[] {
  return qqvideoStore.get().watchlists[profileId] || [];
}

export function isInWatchlist(profileId: string, cid: string): boolean {
  return getWatchlist(profileId).some((item) => item.cid === cid);
}

export function toggleWatchlist(
  profileId: string,
  card: Pick<QQMediaCard, "cid" | "title" | "subtitle" | "posterUrl" | "backdropUrl" | "badge" | "episodeText" | "typeName">
): boolean {
  const prev = qqvideoStore.get();
  const list = prev.watchlists[profileId] || [];
  const exists = list.some((item) => item.cid === card.cid);
  const nextList = exists
    ? list.filter((item) => item.cid !== card.cid)
    : [
        {
          cid: card.cid,
          title: card.title,
          subtitle: card.subtitle,
          posterUrl: card.posterUrl,
          backdropUrl: card.backdropUrl,
          badge: card.badge,
          episodeText: card.episodeText,
          typeName: card.typeName,
          addedAt: Date.now()
        },
        ...list
      ].slice(0, 80);

  qqvideoStore.set({
    ...prev,
    watchlists: {
      ...prev.watchlists,
      [profileId]: nextList
    }
  });
  return !exists;
}

export function getPlayHistory(profileId: string): QQHistoryItem[] {
  return qqvideoStore.get().history[profileId] || [];
}

export function getCoverHistory(profileId: string, cid: string): QQHistoryItem | null {
  return getPlayHistory(profileId).find((item) => item.cid === cid) || null;
}

export function recordPlayHistory(
  profileId: string,
  entry: Omit<QQHistoryItem, "updatedAt">
) {
  if (!entry.cid || !entry.vid) return;
  const prev = qqvideoStore.get();
  const list = prev.history[profileId] || [];
  const nextList: QQHistoryItem[] = [
    { ...entry, updatedAt: Date.now() },
    ...list.filter((item) => item.cid !== entry.cid)
  ].slice(0, 60);

  qqvideoStore.set({
    ...prev,
    history: {
      ...prev.history,
      [profileId]: nextList
    }
  });
}

export function clearPlayHistory(profileId: string) {
  const prev = qqvideoStore.get();
  qqvideoStore.set({
    ...prev,
    history: {
      ...prev.history,
      [profileId]: []
    }
  });
}

export function setPreferredDefn(defn: QQVideoStoreState["preferredDefn"]) {
  const prev = qqvideoStore.get();
  qqvideoStore.set({ ...prev, preferredDefn: defn });
}

export function getSearchHistory(): string[] {
  return qqvideoStore.get().searchHistory || [];
}

export function recordSearchKeyword(keyword: string): string[] {
  const clean = keyword.trim();
  if (!clean) return getSearchHistory();
  const prev = qqvideoStore.get();
  const cur = prev.searchHistory || [];
  const next = [clean, ...cur.filter((k) => k !== clean)].slice(0, 10);
  qqvideoStore.set({ ...prev, searchHistory: next });
  return next;
}

export function clearSearchHistory(): void {
  const prev = qqvideoStore.get();
  qqvideoStore.set({ ...prev, searchHistory: [] });
}
