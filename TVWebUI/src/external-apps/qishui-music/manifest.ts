import type { ReactAppManifest } from "@cora/sdk";
import { AudioSession } from "@cora/sdk";
import bg from "./icon/bg.svg";
import front from "./icon/front.svg";
import { qishuiStore } from "./services/playerBridge";

export const manifest: ReactAppManifest = {
  id: "qishui-music",
  tier: "external",
  category: "音乐电台",
  kind: "react",
  name: "汽水音乐",
  description: "Apple Music 沉浸黑胶舞台与逐字动态歌词 · 场景电台与个性化推荐，支持退回桌面后台连播。",
  tint: "#FA243C",
  icon: {
    layers: [
      { src: bg, depth: 0 },
      { src: front, depth: 1.25 }
    ]
  },
  topShelf: () => import("./topShelf").then((m) => ({ load: m.loadTopShelf })),
  entry: () => import("./App"),
  ai: {
    summary:
      "CoraOS 原生音乐播放器（汽水音乐）：支持个性化推荐流、熟悉/新鲜电台模式、情绪场景电台、歌曲与歌单搜索、逐字歌词以及系统级后台连续播放。",
    getState: () => {
      const audio = AudioSession.getSnapshot();
      const store = qishuiStore.get();
      return {
        nowPlaying:
          audio.ownerAppId === "qishui-music" && audio.currentTrack
            ? {
                title: audio.currentTrack.title,
                artist: audio.currentTrack.artist,
                isPlaying: audio.isPlaying,
                currentTime: Math.round(audio.currentTime),
                duration: Math.round(audio.duration)
              }
            : null,
        likedCount: store.localLikedTracks.length,
        recentCount: store.recentTracks.length,
        lastSceneName: store.lastSceneName || null
      };
    },
    tools: [
      {
        name: "play_recommend",
        description: "播放汽水音乐个性推荐电台或指定场景/偏好电台（如“运动”“助眠”“新鲜”）",
        parameters: {
          mode: {
            type: "string",
            description: "推荐偏好模式：default（默认）、familiar（熟悉风格）、fresh（新鲜探索）"
          },
          sceneQuery: {
            type: "string",
            description: "可选场景名称关键词，例如 车载 / 运动 / 助眠 / 专注 / Chill"
          }
        },
        handler(args, ctx) {
          ctx.launch({ route: "ai-radio", params: args });
          return { ok: true, launched: "ai-radio", ...args };
        }
      },
      {
        name: "search_and_play",
        description: "在汽水音乐中搜索歌曲或歌手并立即播放最匹配的单曲",
        parameters: {
          query: { type: "string", description: "歌名、歌手或关键词", required: true }
        },
        handler(args, ctx) {
          ctx.launch({ route: "search-play", params: { query: String(args.query || "") } });
          return { ok: true, query: String(args.query || "") };
        }
      },
      {
        name: "search_music",
        description: "打开汽水音乐搜索页查找歌曲或歌单",
        parameters: {
          query: { type: "string", description: "搜索关键词", required: true }
        },
        handler(args, ctx) {
          ctx.launch({ route: "search", params: { query: String(args.query || "") } });
          return { ok: true, query: String(args.query || "") };
        }
      },
      {
        name: "open_now_playing",
        description: "打开汽水音乐全屏正在播放与滚动歌词舞台",
        parameters: {},
        handler(_args, ctx) {
          ctx.launch({ route: "now-playing" });
          return { ok: true };
        }
      }
    ]
  }
};
