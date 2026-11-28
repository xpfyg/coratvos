import type { TopShelfProvider } from "@cora/sdk";
import { fetchQishuiFeed } from "./services/qishuiApi";
import { qishuiStore } from "./services/playerBridge";

export const loadTopShelf: TopShelfProvider["load"] = async () => {
  try {
    const feed = await fetchQishuiFeed({ queue: "explore", first: true, limit: 8 });
    const withCovers = feed.items.filter((t) => Boolean(t.coverUrl));
    if (withCovers.length > 0) {
      return {
        style: "carousel",
        items: withCovers.slice(0, 5).map((t) => ({
          id: `qm-${t.id}`,
          title: t.title,
          badge: "汽水推荐",
          meta: [t.artist, t.album || "单曲"].filter(Boolean),
          overview: `立即进入「${t.title}」沉浸播放与逐字滚动歌词舞台，退回桌面不断播。`,
          image: t.coverUrl || "",
          actionLabel: "立即播放",
          action: { appId: "qishui-music", route: "search-play", params: { query: `${t.title} ${t.artist}` } }
        }))
      };
    }
  } catch {
    /* fallback to local recent tracks */
  }

  const local = qishuiStore.get().recentTracks.filter((t) => Boolean(t.coverUrl));
  if (local.length > 0) {
    return {
      style: "sectioned",
      sections: [
        {
          title: "最近聆听",
          items: local.slice(0, 6).map((t) => ({
            id: `qm-recent-${t.id}`,
            title: t.title,
            image: t.coverUrl || "",
            aspect: "poster",
            action: { appId: "qishui-music", route: "now-playing" }
          }))
        }
      ]
    };
  }
  return null;
};
