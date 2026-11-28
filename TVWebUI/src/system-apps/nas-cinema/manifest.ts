import type { ReactAppManifest } from "@cora/sdk";
import bg from "./icon/bg.svg";
import mid from "./icon/mid.svg";
import front from "./icon/front.svg";
import { loadLocalStore } from "./store";

export const manifest: ReactAppManifest = {
  id: "nas-cinema",
  tier: "system",
  category: "系统媒体库",
  kind: "react",
  name: "NAS 影院",
  description: "连接 WebDAV 或本机文件夹，自动生成海报墙，原生硬解 4K HDR。",
  tint: "#1A7BFF",
  icon: {
    layers: [
      { src: bg, depth: 0 },
      { src: mid, depth: 0.45 },
      { src: front, depth: 1 }
    ]
  },
  topShelf: () => import("./topShelf").then((m) => m.provider),
  entry: () => import("./App"),
  ai: {
    summary: "本地与 WebDAV 私人影视库，支持查看片库、按片名续播或从头播放、切换字幕与重新刮削扫描。",
    getState() {
      const store = loadLocalStore();
      return {
        serverCount: store.servers.length,
        mediaCount: store.items.length,
        titles: store.items.slice(0, 30).map((it) => ({
          id: it.id,
          title: it.title,
          kind: it.kind,
          year: it.year,
          rating: it.rating
        }))
      };
    },
    tools: [
      {
        name: "list_media",
        description: "列出 NAS 影院片库中的电影与剧集（支持关键词筛选）",
        parameters: {
          query: { type: "string", description: "可选片名或类型筛选词" }
        },
        handler(args) {
          const q = String(args.query || "").trim().toLowerCase();
          const store = loadLocalStore();
          const filtered = q
            ? store.items.filter(
                (i) =>
                  i.title.toLowerCase().includes(q) ||
                  i.originalTitle.toLowerCase().includes(q) ||
                  i.genres.some((g) => g.toLowerCase().includes(q))
              )
            : store.items;
          return {
            ok: true,
            total: filtered.length,
            items: filtered.slice(0, 25).map((i) => ({
              id: i.id,
              title: i.title,
              kind: i.kind,
              year: i.year,
              rating: i.rating,
              resolution: i.resolutionBadge
            }))
          };
        }
      },
      {
        name: "play_media",
        description: "根据影片 ID 或片名在 NAS 影院中打开并播放指定影片",
        parameters: {
          query: { type: "string", description: "影片名称或 ID", required: true }
        },
        handler(args, ctx) {
          const q = String(args.query || "").trim();
          if (!q) return { ok: false, error: "请提供影片名称或 ID" };
          const store = loadLocalStore();
          const lower = q.toLowerCase();
          const hit =
            store.items.find((i) => i.id === q) ||
            store.items.find((i) => i.title.toLowerCase() === lower) ||
            store.items.find(
              (i) => i.title.toLowerCase().includes(lower) || i.originalTitle.toLowerCase().includes(lower)
            );
          if (!hit) {
            ctx.launch();
            return { ok: false, error: `片库中未找到「${q}」` };
          }
          ctx.launch({ route: "play", params: { itemId: hit.id } });
          return { ok: true, launched: hit.title, itemId: hit.id };
        }
      },
      {
        name: "rescan_library",
        description: "触发 NAS 影院增量扫描片库与海报刮削"
      },
      {
        name: "toggle_subtitles",
        description: "开关 NAS 影院外挂字幕显示"
      }
    ]
  }
};
