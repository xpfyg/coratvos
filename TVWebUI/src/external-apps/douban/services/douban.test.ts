import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AppAIRegistry } from "../../../system/ai/AppAIRegistry";
import { manifest as doubanManifest } from "../manifest";
import {
  normalizeCollectionItem,
  normalizeTagSubjectItem,
  toCachedDoubanImage,
  toProxiedTrailerUrl,
  upgradeDoubanPhotoUrl
} from "./doubanApi";
import {
  buildPlatformLinks,
  getWatchStatus,
  loadWatchlist,
  matchNasFromItems,
  setWatchStatus
} from "./store";

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    }
  };
}

describe("Douban Native TVOS App", () => {
  beforeEach(() => {
    Object.defineProperty(globalThis, "localStorage", {
      value: createMemoryStorage(),
      configurable: true
    });
  });

  afterEach(() => {
    AppAIRegistry.setApps([]);
    AppAIRegistry.clearAppRuntime("douban");
  });

  it("upgrades signed/small douban photo URLs and wraps with cache/media proxy", () => {
    const qnmob =
      "https://qnmob3-sign.doubanio.com/view/photo/large/public/p2545472803.jpg?sa_cv=0290e2&imageView2/0/q/80/w/9999/h/120/format/jpg";
    expect(upgradeDoubanPhotoUrl(qnmob, "poster")).toBe(
      "https://img3.doubanio.com/view/photo/l_ratio_poster/public/p2545472803.jpg"
    );
    expect(upgradeDoubanPhotoUrl(qnmob, "still")).toBe(
      "https://img3.doubanio.com/view/photo/l/public/p2545472803.jpg"
    );

    const cachedImg = toCachedDoubanImage(qnmob, "poster");
    expect(cachedImg).toBe(
      `/api/img-cache?url=${encodeURIComponent("https://img3.doubanio.com/view/photo/l_ratio_poster/public/p2545472803.jpg")}`
    );

    const rawTrailer = "http://vt3.doubanio.com/20261127/abc/view/movie/M/703250959.mp4";
    expect(toProxiedTrailerUrl(rawTrailer)).toBe(
      `/api/media-proxy?url=${encodeURIComponent("https://vt3.doubanio.com/20261127/abc/view/movie/M/703250959.mp4")}`
    );
  });

  it("normalizes collection and tag subject items", () => {
    const colCard = normalizeCollectionItem(
      {
        id: "1292052",
        title: "肖申克的救赎",
        type: "movie",
        rank: 1,
        card_subtitle: "1994 / 美国 / 剧情 犯罪 / 弗兰克·德拉邦特",
        rating: { value: 9.7, count: 3368558 },
        pic: { large: "https://img3.doubanio.com/view/photo/m_ratio_poster/public/p2936346968.jpg" },
        photos: ["https://img3.doubanio.com/view/photo/m/public/p456482220.jpg"],
        honor_infos: [{ title: "豆瓣电影Top250", rank: 1 }]
      },
      "movie"
    );

    expect(colCard).not.toBeNull();
    expect(colCard?.year).toBe("1994");
    expect(colCard?.rating).toBe(9.7);
    expect(colCard?.genres).toEqual(["剧情", "犯罪"]);
    expect(colCard?.countries).toEqual(["美国"]);
    expect(colCard?.posterUrl).toContain("/api/img-cache?url=");
    expect(colCard?.backdropUrl).toContain(encodeURIComponent("https://img3.doubanio.com/view/photo/l/public/p456482220.jpg"));

    const tagCard = normalizeTagSubjectItem(
      {
        id: "35235320",
        title: "两京十五日",
        rate: "8.4",
        episodes_info: "更新至18集",
        playable: true,
        cover: "https://img2.doubanio.com/view/photo/s_ratio_poster/public/p2937593221.jpg"
      },
      "tv"
    );
    expect(tagCard?.kind).toBe("tv");
    expect(tagCard?.rating).toBe(8.4);
    expect(tagCard?.episodesInfo).toBe("更新至18集");
  });

  it("isolates watchlist by user profile and supports wish/watched/remove", () => {
    const sample = {
      id: "1889243",
      title: "星际穿越",
      year: "2014",
      rating: 9.4,
      kind: "movie" as const,
      posterUrl: "/api/img-cache?url=test",
      genres: ["科幻", "冒险"]
    };

    setWatchStatus("default", sample, "wish");
    setWatchStatus("kids", sample, "watched");

    expect(getWatchStatus("default", "1889243")).toBe("wish");
    expect(getWatchStatus("kids", "1889243")).toBe("watched");

    setWatchStatus("default", sample, null);
    expect(loadWatchlist("default")).toHaveLength(0);
    expect(loadWatchlist("kids")).toHaveLength(1);
  });

  it("matches NAS cinema items and orders official streaming vendors first", () => {
    const hit = matchNasFromItems(
      [
        {
          id: "nas-1",
          title: "星际穿越",
          originalTitle: "Interstellar",
          year: "2014",
          kind: "movie",
          resolutionBadge: "4K DV"
        }
      ],
      "星际穿越",
      "Interstellar",
      "2014"
    );
    expect(hit).toEqual({
      id: "nas-1",
      title: "星际穿越",
      year: "2014",
      kind: "movie",
      resolutionBadge: "4K DV",
      rating: undefined
    });

    const links = buildPlatformLinks("肖申克的救赎", [
      { id: "youku", title: "优酷视频", paymentDesc: "VIP免费观看", isPaid: true },
      { id: "qq", title: "腾讯视频", paymentDesc: "VIP免费观看", isPaid: true }
    ]);
    expect(links[0].appId).toBe("qqvideo");
    expect(links[0].hasOfficialVendor).toBe(true);
    expect(links.some((l) => l.appId === "bilibili")).toBe(true);
  });

  it("registers AI-First contract tools in AppAIRegistry", async () => {
    AppAIRegistry.setApps([doubanManifest]);
    const list = await AppAIRegistry.describeAllApps();
    expect(list).toHaveLength(1);
    expect(list[0].id).toBe("douban");
    expect(list[0].kind).toBe("react");
    const toolNames = list[0].tools.map((t) => t.name);
    expect(toolNames).toEqual([
      "get_browse_state",
      "switch_section",
      "search_movies",
      "open_subject",
      "play_trailer",
      "manage_watchlist",
      "watch_on_platform"
    ]);
  });
});
