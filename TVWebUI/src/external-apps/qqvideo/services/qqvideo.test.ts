import { beforeEach, describe, expect, it } from "vitest";
import { parseChannelCards, parseGetInfoPayload, parseSearchItems } from "./qqvideoApi";
import {
  clearPlayHistory,
  clearSearchHistory,
  getPlayHistory,
  getSearchHistory,
  getWatchlist,
  isInWatchlist,
  recordPlayHistory,
  recordSearchKeyword,
  toggleWatchlist
} from "./store";

const storageMap = new Map<string, string>();
Object.defineProperty(globalThis, "localStorage", {
  value: {
    getItem: (k: string) => storageMap.get(k) ?? null,
    setItem: (k: string, v: string) => storageMap.set(k, v),
    removeItem: (k: string) => storageMap.delete(k),
    clear: () => storageMap.clear()
  },
  writable: true
});

describe("qqvideoApi parsers & store", () => {
  beforeEach(() => {
    storageMap.clear();
  });

  it("parses PageService CardList modules while filtering ads and wrapping qpic artwork", () => {
    const feed = parseChannelCards([
      {
        type: "pc_card_ad",
        children_list: { ad_list: { cards: [{ params: { ad_title: "广告", cid: "" } }] } }
      },
      {
        type: "pc_carousel",
        children_list: {
          ad_list: { cards: [{ params: { ad_title: "广告位", cid: "" } }] },
          list: {
            cards: [
              {
                params: {
                  cid: "mzc002006266llu",
                  mz_title: "多喜一家人",
                  stitle_pc: "家庭喜剧热播",
                  pic_1920x800: "http://tv.puui.qpic.cn/tv/0/hero.jpg",
                  pic_276x386: "https://tv.puui.qpic.cn/tv/0/poster.jpg",
                  uni_imgtag: JSON.stringify({
                    tag_2: { text: "上新" },
                    tag_4: { text: "更新至19集" }
                  }),
                  topic_label: "蒋欣|家庭|喜剧"
                }
              }
            ]
          }
        }
      },
      {
        type: "pc_shelves",
        id: "shelf-hot",
        params: { columnTitle: "重磅热播" },
        children_list: {
          list: {
            cards: [
              {
                params: {
                  cid: "mzc00200vkqr54u",
                  title: "九重紫",
                  rec_subtitle: "孟子义李昀锐两世因果",
                  new_pic_vt: "//vcover-vt-pic.puui.qpic.cn/vcover_vt_pic/0/jcz/260",
                  uni_imgtag: JSON.stringify({
                    tag_2: { text: "独播" },
                    tag_4: { text: "全34集" }
                  })
                }
              }
            ]
          }
        }
      }
    ]);

    expect(feed.heroes).toHaveLength(1);
    expect(feed.heroes[0].cid).toBe("mzc002006266llu");
    expect(feed.heroes[0].badge).toBe("上新");
    expect(feed.heroes[0].episodeText).toBe("更新至19集");
    expect(feed.heroes[0].backdropUrl.startsWith("/api/img-cache?url=")).toBe(true);

    expect(feed.shelves).toHaveLength(1);
    expect(feed.shelves[0].title).toBe("重磅热播");
    expect(feed.shelves[0].aspect).toBe("poster");
    expect(feed.shelves[0].items[0].cid).toBe("mzc00200vkqr54u");
    expect(feed.shelves[0].items[0].posterUrl).toContain(encodeURIComponent("https://vcover-vt-pic.puui.qpic.cn/vcover_vt_pic/0/jcz/260"));
  });

  it("strips HTML highlight markup from MbSearch results", () => {
    const cards = parseSearchItems([
      {
        doc: { dataType: 2, id: "mzc002001wf6pjn" },
        videoInfo: {
          title: "<em>庆余年</em>第三季",
          subTitle: "余年不尽共赴一梦",
          year: "2026",
          typeName: "电视剧",
          imgUrl: "https://vcover-vt-pic.puui.qpic.cn/vcover_vt_pic/0/qyn3/260",
          descrip: "范闲汇聚势力开启决战",
          episodeUpdated: "2026敬请期待",
          actors: ["张若昀", "李沁"]
        }
      }
    ]);

    expect(cards).toHaveLength(1);
    expect(cards[0].title).toBe("庆余年第三季");
    expect(cards[0].cid).toBe("mzc002001wf6pjn");
    expect(cards[0].tags).toContain("张若昀");
  });

  it("classifies vv.video.qq.com getinfo streams for full, preview, and vip_only", () => {
    const full = parseGetInfoPayload(
      `QZOutputJson=${JSON.stringify({
        em: 0,
        fl: { fi: [{ id: 10217, name: "shd", resolution: "720P" }] },
        vl: {
          vi: [
            {
              fn: "v4100nsh6z8.mp4",
              fvkey: "abc123vkey",
              st: 2,
              drm: 0,
              td: "2838.04",
              ti: "九重紫_01",
              ul: { ui: [{ url: "http://omex.tc.qq.com/test/" }] }
            }
          ]
        }
      })};`,
      "shd"
    );
    expect(full.state).toBe("full");
    expect(full.url).toBe(
      `/api/media-proxy?url=${encodeURIComponent("https://omex.tc.qq.com/test/v4100nsh6z8.mp4?vkey=abc123vkey")}`
    );

    const preview = parseGetInfoPayload(
      `QZOutputJson=${JSON.stringify({
        em: 0,
        vl: {
          vi: [
            {
              fn: "preview.mp4",
              fvkey: "previewkey",
              st: 8,
              drm: 0,
              td: "360",
              ti: "九重紫_03",
              ul: { ui: [{ url: "https://omex.tc.qq.com/test/" }] }
            }
          ]
        }
      })};`
    );
    expect(preview.state).toBe("preview");

    const drmLocked = parseGetInfoPayload(
      JSON.stringify({
        em: 0,
        vl: { vi: [{ fn: "locked.mp4", fvkey: "", st: 8, drm: 1, ul: { ui: [{ url: "https://omex.tc.qq.com/" }] } }] }
      })
    );
    expect(drmLocked.state).toBe("vip_only");
    expect(drmLocked.url).toBe("");
  });

  it("persists per-profile watchlist and watch history via qqvideoStore", () => {
    const card = {
      cid: "mzc00200vkqr54u",
      title: "九重紫",
      subtitle: "孟子义李昀锐两世因果",
      posterUrl: "/api/img-cache?url=a",
      backdropUrl: "/api/img-cache?url=b"
    };

    expect(isInWatchlist("master", card.cid)).toBe(false);
    expect(toggleWatchlist("master", card)).toBe(true);
    expect(getWatchlist("master")).toHaveLength(1);
    expect(getWatchlist("kids")).toHaveLength(0);
    expect(toggleWatchlist("master", card)).toBe(false);
    expect(getWatchlist("master")).toHaveLength(0);

    recordPlayHistory("master", {
      cid: card.cid,
      vid: "v4100nsh6z8",
      title: card.title,
      posterUrl: card.posterUrl,
      backdropUrl: card.backdropUrl,
      episodeTitle: "第1集",
      progressSec: 320,
      durationSec: 2800
    });
    expect(getPlayHistory("master")[0].vid).toBe("v4100nsh6z8");
    clearPlayHistory("master");
    expect(getPlayHistory("master")).toHaveLength(0);

    expect(recordSearchKeyword("九重紫")).toEqual(["九重紫"]);
    expect(recordSearchKeyword("庆余年")).toEqual(["庆余年", "九重紫"]);
    expect(recordSearchKeyword("九重紫")).toEqual(["九重紫", "庆余年"]);
    expect(getSearchHistory()).toEqual(["九重紫", "庆余年"]);
    clearSearchHistory();
    expect(getSearchHistory()).toEqual([]);
  });
});
