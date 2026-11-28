import { getActiveProfile, getSystemPrefs, NativeBridge, type ReactAppManifest } from "@cora/sdk";
import bg from "./icon/bg.svg";
import mid from "./icon/mid.svg";
import front from "./icon/front.svg";
import { fetchChannelFeed, fetchCoverDetail, QQ_CHANNELS, searchQQVideos } from "./services/qqvideoApi";
import { getPlayHistory, getWatchlist, toggleWatchlist } from "./services/store";
import type { QQChannelKey } from "./types";

export const manifest: ReactAppManifest = {
  id: "qqvideo",
  tier: "external",
  category: "流媒体",
  kind: "react",
  name: "腾讯视频",
  description: "极光视界，剧集选集、花絮预告与第一方 DRM 原生底层解码播放，全程不跳转网页。",
  tint: "#1684FC",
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
    summary:
      "CoraOS 原生腾讯视频 TVOS 应用：支持精选、电视剧、电影、综艺、动漫、纪录片、少儿频道浏览与分类筛选，全库关键词搜索，剧集详情与分集选集，在追片单/观看历史管理，并通过第一方 DRM 底层解码画布与原生扫码授权实现无网页跳转播放。",
    getState() {
      const profile = getActiveProfile(getSystemPrefs());
      const watchlist = getWatchlist(profile.id);
      const history = getPlayHistory(profile.id);
      return {
        profile: profile.name,
        watchlistCount: watchlist.length,
        historyCount: history.length,
        recentTitle: history[0] ? `${history[0].title} (${history[0].episodeTitle})` : undefined
      };
    },
    tools: [
      {
        name: "get_browse_state",
        description: "获取腾讯视频推荐热播片单、当前在追片单与最近观看历史",
        async handler() {
          const profile = getActiveProfile(getSystemPrefs());
          const feed = await fetchChannelFeed("choice", false);
          return {
            ok: true,
            profile: profile.name,
            heroes: feed.heroes.slice(0, 6).map((h) => ({
              cid: h.cid,
              title: h.title,
              badge: h.badge,
              episodeText: h.episodeText
            })),
            watchlist: getWatchlist(profile.id).slice(0, 8).map((w) => ({ cid: w.cid, title: w.title })),
            history: getPlayHistory(profile.id).slice(0, 6).map((h) => ({
              cid: h.cid,
              vid: h.vid,
              title: h.title,
              episodeTitle: h.episodeTitle
            }))
          };
        }
      },
      {
        name: "switch_channel",
        description: "切换腾讯视频顶部分类频道",
        parameters: {
          channel: {
            type: "string",
            description: "目标频道：choice(精选) | tv(电视剧) | movie(电影) | variety(综艺) | anime(动漫) | doco(纪录片) | child(少儿) | mine(我的片单)",
            required: true,
            enum: QQ_CHANNELS.map((c) => c.key)
          }
        },
        handler(args, ctx) {
          const ch = String(args.channel || "choice") as QQChannelKey;
          ctx.launch({ route: "browse", params: { channel: ch } });
          return { ok: true, channel: ch };
        }
      },
      {
        name: "search_videos",
        description: "在腾讯视频搜索剧集、电影、综艺、动漫或演员并返回结果",
        parameters: {
          query: { type: "string", description: "搜索关键词" },
          keyword: { type: "string", description: "搜索关键词（兼容参数）" }
        },
        async handler(args, ctx) {
          const q = String(args.query || args.keyword || "").trim();
          if (!q) return { ok: false, error: "请提供搜索关键词" };
          const list = await searchQQVideos(q, 0);
          ctx.launch({ route: "search", params: { query: q } });
          return {
            ok: true,
            query: q,
            count: list.length,
            results: list.slice(0, 10).map((it) => ({
              cid: it.cid,
              title: it.title,
              typeName: it.typeName,
              year: it.year,
              episodeText: it.episodeText
            }))
          };
        }
      },
      {
        name: "open_cover_detail",
        description: "打开指定影片或剧集的腾讯视频原生详情与选集页面",
        parameters: {
          cid: { type: "string", description: "腾讯视频专辑 CID" },
          title: { type: "string", description: "影片名称（未提供 cid 时自动搜索首位匹配）" }
        },
        async handler(args, ctx) {
          let cid = String(args.cid || "").trim();
          if (!cid && typeof args.title === "string" && args.title.trim()) {
            const hits = await searchQQVideos(args.title.trim(), 0);
            if (hits[0]) cid = hits[0].cid;
          }
          if (!cid) return { ok: false, error: "请提供 cid 或片名" };
          const det = await fetchCoverDetail(cid);
          ctx.launch({ route: "detail", params: { cid } });
          return { ok: true, cid, title: det?.title, episodeCount: det?.episodes.length || 0 };
        }
      },
      {
        name: "play_video",
        description: "播放指定腾讯视频剧集或电影（支持传入片名或 cid 与集数 vid）",
        parameters: {
          cid: { type: "string", description: "腾讯视频专辑 CID" },
          vid: { type: "string", description: "可选指定集数 VID" },
          title: { type: "string", description: "影片名称（未提供 cid 时自动检索首条结果）" }
        },
        async handler(args, ctx) {
          let cid = String(args.cid || "").trim();
          if (!cid && typeof args.title === "string" && args.title.trim()) {
            const hits = await searchQQVideos(args.title.trim(), 0);
            if (hits[0]) cid = hits[0].cid;
          }
          if (!cid) return { ok: false, error: "请提供 cid 或影片名" };
          const det = await fetchCoverDetail(cid);
          const vid = String(args.vid || det?.episodes[0]?.vid || "").trim();
          ctx.launch({ route: "play", params: { cid, vid } });
          return { ok: true, cid, vid, title: det?.title };
        }
      },
      {
        name: "manage_watchlist",
        description: "将指定腾讯视频影片加入或移出当前用户的在追片单",
        parameters: {
          cid: { type: "string", description: "腾讯视频专辑 CID" },
          title: { type: "string", description: "影片名称（未提供 cid 时自动检索）" }
        },
        async handler(args) {
          let cid = String(args.cid || "").trim();
          if (!cid && typeof args.title === "string" && args.title.trim()) {
            const hits = await searchQQVideos(args.title.trim(), 0);
            if (hits[0]) cid = hits[0].cid;
          }
          if (!cid) return { ok: false, error: "请提供 cid 或影片名" };
          const det = await fetchCoverDetail(cid);
          if (!det) return { ok: false, error: "未找到该片信息" };
          const profile = getActiveProfile(getSystemPrefs());
          const added = toggleWatchlist(profile.id, {
            cid: det.cid,
            title: det.title,
            subtitle: det.subtitle,
            posterUrl: det.posterUrl,
            backdropUrl: det.backdropUrl,
            episodeText: det.updateText,
            typeName: det.typeName
          });
          return { ok: true, profile: profile.name, title: det.title, inWatchlist: added };
        }
      },
      {
        name: "login_vip",
        description: "呼出腾讯视频官方微信/QQ 扫码授权浮层，登录后自动原地解锁 VIP 正片",
        async handler() {
          return await NativeBridge.drm.openAuth("qqvideo");
        }
      }
    ]
  }
};
