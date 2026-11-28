import type { ShelfHeroItem, TopShelfContent, TopShelfProvider } from "@cora/sdk";
import {
  fetchCollection,
  isTopShelfCacheFresh,
  readTopShelfCache,
  writeTopShelfCache
} from "./services/doubanApi";
import type { DoubanSubjectCard } from "./types";

function toHeroItems(items: DoubanSubjectCard[]): ShelfHeroItem[] {
  return items
    .filter((it) => it.backdropUrl || it.posterUrl)
    .slice(0, 5)
    .map((it) => {
      const image = it.backdropUrl || it.posterUrl;
      const meta = [
        it.year,
        it.genres.slice(0, 2).join(" / "),
        it.rating > 0 ? `豆瓣 ★ ${it.rating.toFixed(1)}` : "",
        it.honorTitle || (it.rank ? `榜第 ${it.rank} 名` : "")
      ].filter(Boolean);

      return {
        id: it.id,
        title: it.title,
        meta,
        overview: it.overview || it.subtitle || "豆瓣高分口碑佳作精选",
        image,
        actionLabel: "查看口碑与片源",
        action: {
          appId: "douban",
          route: "detail",
          params: { subjectId: it.id, mediaType: it.kind }
        }
      };
    });
}

async function refreshTopShelfCacheInBackground(): Promise<DoubanSubjectCard[]> {
  try {
    const res = await fetchCollection("movie_weekly_best", 0, 6, "movie", false);
    const items = res.items.filter((i) => i.backdropUrl || i.posterUrl);
    if (items.length > 0) {
      writeTopShelfCache(items);
      return items;
    }
  } catch {
    /* ignore */
  }
  return [];
}

/**
 * 豆瓣电影 Top Shelf 提供者：
 * 优先同步读缓存以保证 < 300ms 响应；若无缓存则限时 260ms 尝试拉取一周口碑榜并异步写缓存。
 */
export const provider: TopShelfProvider = {
  async load(): Promise<TopShelfContent | null> {
    const cached = readTopShelfCache();
    if (cached && cached.items.length > 0) {
      if (!isTopShelfCacheFresh(cached)) {
        void refreshTopShelfCacheInBackground();
      }
      const heroes = toHeroItems(cached.items);
      return heroes.length > 0 ? { style: "carousel", items: heroes } : null;
    }

    const bgPromise = refreshTopShelfCacheInBackground();
    const race = await Promise.race<DoubanSubjectCard[] | null>([
      bgPromise,
      new Promise<null>((resolve) => window.setTimeout(() => resolve(null), 260))
    ]);

    if (race && race.length > 0) {
      const heroes = toHeroItems(race);
      return heroes.length > 0 ? { style: "carousel", items: heroes } : null;
    }

    return null;
  }
};
