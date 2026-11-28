import type { TopShelfProvider } from "@cora/sdk";
import { fetchChannelFeed } from "./services/qqvideoApi";
import { getPlayHistory } from "./services/store";

export const provider: TopShelfProvider = {
  async load() {
    try {
      const feed = await fetchChannelFeed("choice", false);
      const candidates = feed.heroes.length > 0 ? feed.heroes : feed.shelves.flatMap((s) => s.items);
      const withArt = candidates.filter((it) => Boolean(it.backdropUrl || it.posterUrl));
      if (withArt.length > 0) {
        return {
          style: "carousel",
          items: withArt.slice(0, 5).map((it) => ({
            id: `qq-${it.cid}`,
            title: it.title,
            badge: it.badge || "极光热播",
            meta: [it.typeName, it.episodeText, it.area].filter((x): x is string => Boolean(x)),
            overview: it.subtitle || "点击进入腾讯视频详情选集与大屏播放舞台。",
            image: it.backdropUrl || it.posterUrl,
            actionLabel: "立即观看",
            action: { appId: "qqvideo", route: "detail", params: { cid: it.cid } }
          }))
        };
      }
    } catch {
      /* fallback to local history */
    }

    const recent = getPlayHistory("default").filter((h) => Boolean(h.posterUrl || h.backdropUrl));
    if (recent.length > 0) {
      return {
        style: "sectioned",
        sections: [
          {
            title: "继续观看 · 腾讯视频",
            items: recent.slice(0, 6).map((h) => ({
              id: `qq-hist-${h.cid}`,
              title: `${h.title} · ${h.episodeTitle}`,
              image: h.posterUrl || h.backdropUrl,
              aspect: "poster",
              action: { appId: "qqvideo", route: "play", params: { cid: h.cid, vid: h.vid } }
            }))
          }
        ]
      };
    }

    return null;
  }
};
