import { getActiveProfile, getSystemPrefs, type ShelfHeroItem, type TopShelfProvider } from "@cora/sdk";
import {
  enrichWithHistory,
  filterItemsForProfile,
  formatTime,
  getProfileWatchHistory,
  loadStore,
  progressOf,
  resolveArtworkURL
} from "./store";
import type { NASMediaItem } from "./types";

function candidateScore(it: NASMediaItem): [number, number, number, number] {
  const p = progressOf(it) ?? 0;
  const inResume = p > 0.01 && p < 0.97 ? 1 : 0;
  const filesCount = Array.isArray(it.files) ? it.files.length : 0;
  const rating = Number.isFinite(Number(it.rating)) ? Number(it.rating) : 0;
  return [inResume, p, filesCount, rating];
}

function isBetterCandidate(next: NASMediaItem, cur: NASMediaItem): boolean {
  const a = candidateScore(next);
  const b = candidateScore(cur);
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return a[i] > b[i];
  }
  return false;
}

function dedupeCandidates(items: NASMediaItem[]): NASMediaItem[] {
  const byKey = new Map<string, NASMediaItem>();
  for (const it of items) {
    const key = it.tmdbID ? `${it.kind}:tmdb:${it.tmdbID}` : `${it.kind}:title:${it.title}`;
    const existing = byKey.get(key);
    if (!existing || isBetterCandidate(it, existing)) {
      byKey.set(key, it);
    }
  }
  return Array.from(byKey.values());
}

/**
 * NAS 影院 Top Shelf：优先「继续观看」，不足 5 条时用高分条目补齐。
 * 仅使用有 TMDB backdrop 的条目（保证全幅画面质量）。
 */
export const provider: TopShelfProvider = {
  async load() {
    const store = await loadStore();
    const profile = getActiveProfile(getSystemPrefs());
    const history = getProfileWatchHistory(store, profile.id);
    const scoped = filterItemsForProfile(store.items, profile.isKids);
    const items = dedupeCandidates(enrichWithHistory(scoped, history).filter((i) => i.backdropURL));
    if (items.length === 0) return null;

    const resume = items
      .filter((i) => (progressOf(i) ?? 0) > 0.01 && (progressOf(i) ?? 0) < 0.97)
      .slice(0, 3);
    const top = items
      .filter((i) => !resume.includes(i))
      .sort((a, b) => {
        const ra = Number.isFinite(Number(a.rating)) ? Number(a.rating) : 0;
        const rb = Number.isFinite(Number(b.rating)) ? Number(b.rating) : 0;
        return rb - ra;
      })
      .slice(0, 5 - resume.length);

    const heroes: ShelfHeroItem[] = [...resume, ...top].map((it) => {
      const p = progressOf(it);
      const remaining =
        p && it.watchDurationSeconds && it.watchProgressSeconds
          ? `剩余 ${formatTime(it.watchDurationSeconds - it.watchProgressSeconds)}`
          : undefined;
      const ratingNum = Number(it.rating);
      const genreText = Array.isArray(it.genres) ? it.genres.filter(Boolean).slice(0, 2).join(" / ") : "";
      const qualityBadges =
        Array.isArray(it.badges) && it.badges.length > 0
          ? it.badges.filter(Boolean).slice(0, 2)
          : it.resolutionBadge
            ? [it.resolutionBadge]
            : [];
      return {
        id: it.id,
        title: it.title,
        logo: resolveArtworkURL(it.logoURL),
        meta: [
          it.year,
          genreText,
          Number.isFinite(ratingNum) && ratingNum > 0 ? `★ ${ratingNum.toFixed(1)}` : "",
          ...qualityBadges
        ].filter(Boolean),
        overview: it.overview?.replace(/^[\s\u3000]+/, ""),
        image: resolveArtworkURL(it.backdropURL!) || it.backdropURL!,
        progress: p,
        actionLabel: p ? (remaining ? `继续播放 · ${remaining}` : "继续播放") : it.kind === "tvSeries" ? "选集观看" : "播放",
        action: { appId: "nas-cinema", route: "play", params: { itemId: it.id } }
      };
    });
    return { style: "carousel", items: heroes };
  }
};
