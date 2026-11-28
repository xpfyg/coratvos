import { getActiveProfile, getSystemPrefs, type ReactAppManifest } from "@cora/sdk";
import bg from "./icon/bg.svg";
import mid from "./icon/mid.svg";
import front from "./icon/front.svg";
import {
  fetchCollection,
  fetchSubjectDetail,
  readTopShelfCache,
  searchDoubanSubjects
} from "./services/doubanApi";
import { buildPlatformLinks, findNasMatch, loadWatchlist, setWatchStatus } from "./services/store";
import type { BrowseSection, DoubanMediaKind, WatchStatus } from "./types";

export const manifest: ReactAppManifest = {
  id: "douban",
  tier: "external",
  category: "影视口碑",
  kind: "react",
  name: "豆瓣电影",
  description: "豆瓣口碑热榜、Top 250、预告片与热评，一键联动 NAS 影院与全网片源。",
  tint: "#2E963D",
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
      "CoraOS 原生豆瓣电影应用：浏览一周口碑电影榜、影院热映、剧集榜与豆瓣 Top 250，按分类标签筛选或搜索影片，查看高清海报/演职员/预告片/豆瓣热评，管理个人「想看/看过」片单，并自动匹配 NAS 影院或联动 B站/爱奇艺/腾讯视频播放。",
    getState() {
      const profile = getActiveProfile(getSystemPrefs());
      const watchlist = loadWatchlist(profile.id);
      const cached = readTopShelfCache();
      return {
        profile: profile.name,
        wishCount: watchlist.filter((w) => w.status === "wish").length,
        watchedCount: watchlist.filter((w) => w.status === "watched").length,
        cachedHotTitles: (cached?.items || []).slice(0, 6).map((i) => ({
          id: i.id,
          title: i.title,
          rating: i.rating,
          year: i.year
        }))
      };
    },
    tools: [
      {
        name: "get_browse_state",
        description: "读取当前豆瓣电影浏览界面、热榜条目或正在查看的影片详情与精选短评",
        async handler() {
          const cached = readTopShelfCache();
          const items = cached?.items?.length ? cached.items : (await fetchCollection("movie_weekly_best", 0, 8, "movie")).items;
          const profile = getActiveProfile(getSystemPrefs());
          const watchlist = loadWatchlist(profile.id);
          return {
            ok: true,
            mounted: false,
            hotTitles: items.slice(0, 10).map((i) => ({
              id: i.id,
              title: i.title,
              rating: i.rating,
              year: i.year,
              kind: i.kind
            })),
            watchlistCount: watchlist.length
          };
        }
      },
      {
        name: "switch_section",
        description: "切换豆瓣电影页面栏目或分类标签",
        parameters: {
          section: {
            type: "string",
            description: "目标栏目：featured(精选) | movie(选电影) | tv(选剧集) | top250(Top 250) | watchlist(片单)",
            required: true,
            enum: ["featured", "movie", "tv", "top250", "watchlist"]
          },
          tag: {
            type: "string",
            description: "可选分类标签（如 热门、豆瓣高分、科幻、悬疑、国产剧、美剧 等）"
          }
        },
        handler(args, ctx) {
          const section = (String(args.section || "featured") as BrowseSection) || "featured";
          const tag = typeof args.tag === "string" ? args.tag.trim() : undefined;
          ctx.launch({ route: "browse", params: { section, tag } });
          return { ok: true, section, tag };
        }
      },
      {
        name: "search_movies",
        description: "按关键词在豆瓣电影搜索影片并返回评分结果，同时打开大屏搜索结果",
        parameters: {
          query: { type: "string", description: "电影或剧集名称、英文原名或人名", required: true }
        },
        async handler(args, ctx) {
          const query = String(args.query || "").trim();
          if (!query) return { ok: false, error: "请提供搜索关键词" };
          const list = await searchDoubanSubjects(query);
          ctx.launch({ route: "search", params: { query } });
          return {
            ok: true,
            query,
            count: list.length,
            results: list.slice(0, 10).map((it) => ({
              id: it.id,
              title: it.title,
              year: it.year,
              rating: it.rating,
              kind: it.kind
            }))
          };
        }
      },
      {
        name: "open_subject",
        description: "按豆瓣 subjectId 或片名打开影片详情页，并返回完整评分、演职员、预告与热评",
        parameters: {
          subjectId: { type: "string", description: "豆瓣条目 ID（如 1292052）" },
          title: { type: "string", description: "影片名称（未提供 subjectId 时按名称搜索并打开第一条匹配）" },
          mediaType: { type: "string", description: "可选类型 movie | tv", enum: ["movie", "tv"] }
        },
        async handler(args, ctx) {
          let subjectId = String(args.subjectId || "").trim();
          let mediaType = (args.mediaType === "tv" ? "tv" : "movie") as DoubanMediaKind;
          const title = String(args.title || "").trim();
          if (!subjectId && title) {
            const hits = await searchDoubanSubjects(title);
            if (hits.length === 0) return { ok: false, error: `豆瓣未找到「${title}」` };
            subjectId = hits[0].id;
            mediaType = hits[0].kind;
          }
          if (!subjectId) return { ok: false, error: "请提供 subjectId 或 title" };
          ctx.launch({ route: "detail", params: { subjectId, mediaType } });
          const detail = await fetchSubjectDetail(subjectId, mediaType);
          return {
            ok: true,
            subjectId,
            title: detail?.title || title,
            rating: detail?.rating,
            year: detail?.year,
            genres: detail?.genres,
            intro: detail?.intro?.slice(0, 180),
            topComments: detail?.comments.slice(0, 3).map((c) => c.content) || []
          };
        }
      },
      {
        name: "play_trailer",
        description: "播放当前详情影片或指定影片的官方高清预告片",
        parameters: {
          subjectId: { type: "string", description: "可选豆瓣条目 ID" },
          title: { type: "string", description: "可选影片名称" }
        },
        async handler(args, ctx) {
          let subjectId = String(args.subjectId || "").trim();
          let mediaType: DoubanMediaKind = "movie";
          const title = String(args.title || "").trim();
          if (!subjectId && title) {
            const hits = await searchDoubanSubjects(title);
            if (hits[0]) {
              subjectId = hits[0].id;
              mediaType = hits[0].kind;
            }
          }
          if (!subjectId) return { ok: false, error: "请先打开一部影片或指定影片名称" };
          ctx.launch({ route: "detail", params: { subjectId, mediaType, autoplayTrailer: true } });
          return { ok: true, subjectId, autoplayTrailer: true };
        }
      },
      {
        name: "manage_watchlist",
        description: "将影片标记为想看、看过，或从当前成员片单移除",
        parameters: {
          status: {
            type: "string",
            description: "wish(想看) | watched(看过) | remove(移出片单)",
            required: true,
            enum: ["wish", "watched", "remove"]
          },
          subjectId: { type: "string", description: "可选豆瓣条目 ID" },
          title: { type: "string", description: "可选片名" }
        },
        async handler(args) {
          const rawStatus = String(args.status || "");
          const nextStatus: WatchStatus | null = rawStatus === "wish" ? "wish" : rawStatus === "watched" ? "watched" : null;
          let subjectId = String(args.subjectId || "").trim();
          const title = String(args.title || "").trim();
          if (!subjectId && title) {
            const hits = await searchDoubanSubjects(title);
            if (hits[0]) subjectId = hits[0].id;
          }
          if (!subjectId) return { ok: false, error: "请提供影片 ID 或片名" };
          const detail = await fetchSubjectDetail(subjectId, "movie");
          if (!detail) return { ok: false, error: `未找到条目 ${subjectId}` };
          const profile = getActiveProfile(getSystemPrefs());
          setWatchStatus(profile.id, detail, nextStatus);
          return { ok: true, profile: profile.name, title: detail.title, status: nextStatus ?? "removed" };
        }
      },
      {
        name: "watch_on_platform",
        description: "联动打开 NAS 影院播放，或前往哔哩哔哩/爱奇艺/腾讯视频/YouTube 搜索观看该片",
        parameters: {
          platform: {
            type: "string",
            description: "目标平台：auto(自动优先 NAS 影院) | nas-cinema | bilibili | iqiyi | qqvideo | youtube-tv",
            required: true,
            enum: ["auto", "nas-cinema", "bilibili", "iqiyi", "qqvideo", "youtube-tv"]
          },
          title: { type: "string", description: "影片标题（默认使用当前详情页影片）" }
        },
        async handler(args, ctx) {
          const title = String(args.title || "").trim();
          const platform = String(args.platform || "auto");
          if (!title) return { ok: false, error: "请提供影片名称" };
          if (platform === "auto" || platform === "nas-cinema") {
            const hit = await findNasMatch(title);
            if (hit) {
              return { ok: true, platform: "nas-cinema", matchedTitle: hit.title, itemId: hit.id };
            }
            if (platform === "nas-cinema") {
              return { ok: false, error: `NAS 影院暂未收录《${title}》` };
            }
          }
          const links = buildPlatformLinks(title);
          const chosen = links.find((l) => l.appId === platform) || links.find((l) => l.appId === "bilibili") || links[0];
          ctx.toast(`正在打开 ${chosen.label}`);
          return { ok: true, platform: chosen.appId, searchUrl: chosen.searchUrl };
        }
      }
    ]
  }
};
