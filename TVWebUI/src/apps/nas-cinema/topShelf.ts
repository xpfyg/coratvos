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
    const items = enrichWithHistory(scoped, history).filter((i) => i.backdropURL);
    if (items.length === 0) return null;

    const resume = items
      .filter((i) => (progressOf(i) ?? 0) > 0.01 && (progressOf(i) ?? 0) < 0.97)
      .slice(0, 3);
    const top = items
      .filter((i) => !resume.includes(i))
      .sort((a, b) => b.rating - a.rating)
      .slice(0, 5 - resume.length);

    const heroes: ShelfHeroItem[] = [...resume, ...top].map((it) => {
      const p = progressOf(it);
      const remaining =
        p && it.watchDurationSeconds && it.watchProgressSeconds
          ? `剩余 ${formatTime(it.watchDurationSeconds - it.watchProgressSeconds)}`
          : undefined;
      return {
        id: it.id,
        title: it.title,
        logo: resolveArtworkURL(it.logoURL),
        meta: [
          it.year,
          it.genres.slice(0, 2).join(" / "),
          it.rating > 0 ? `★ ${it.rating.toFixed(1)}` : "",
          it.resolutionBadge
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
