import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  getActiveProfile,
  TVNavigationStack,
  useAIAction,
  useAIContext,
  useAppStore,
  useNavigationStack,
  useRemoteProfile,
  useSystem,
  useSystemPrefs,
  type AppProps,
  type TVRouteBase
} from "@cora/sdk";
import {
  fetchCollection,
  fetchFeaturedShelves,
  fetchSubjectDetail,
  fetchTagSubjects,
  MOVIE_TAGS,
  searchDoubanSubjects,
  TV_TAGS
} from "./services/doubanApi";
import { buildPlatformLinks, doubanStore, findNasMatch, setWatchStatus } from "./services/store";
import type {
  BrowseSection,
  DoubanMediaKind,
  DoubanShelfRow,
  DoubanSubjectCard,
  DoubanSubjectDetail,
  DoubanTrailer,
  SortMode,
  WatchStatus,
  WatchlistItem
} from "./types";
import { HomeBrowse } from "./screens/HomeBrowse";
import { DetailView } from "./screens/DetailView";
import { SearchSheet } from "./screens/SearchSheet";
import "./douban.css";

const EMPTY_WATCHLIST: WatchlistItem[] = [];

interface DetailRecord {
  detail: DoubanSubjectDetail | null;
  loading: boolean;
  error: string | null;
}

type DoubanRoute =
  | ({ key: "browse" } & TVRouteBase)
  | ({ key: string; subjectId: string; kind: DoubanMediaKind } & TVRouteBase);

const DoubanApp: React.FC<AppProps> = ({ launch }) => {
  const { launch: launchApp, toast } = useSystem();
  const [sysPrefs] = useSystemPrefs();
  const activeProfile = getActiveProfile(sysPrefs);

  const [watchlist] = useAppStore(doubanStore, (s) => s.watchlists[activeProfile.id] || EMPTY_WATCHLIST);

  const nav = useNavigationStack<DoubanRoute>({ key: "browse" });

  const [section, setSection] = useState<BrowseSection>("featured");
  const [shelves, setShelves] = useState<DoubanShelfRow[]>([]);
  const [shelvesLoading, setShelvesLoading] = useState(true);

  const [movieTag, setMovieTag] = useState<string>(MOVIE_TAGS[0]);
  const [tvTag, setTvTag] = useState<string>(TV_TAGS[0]);
  const [sortMode, setSortMode] = useState<SortMode>("recommend");
  const [catalogItems, setCatalogItems] = useState<DoubanSubjectCard[]>([]);
  const [catalogLoading, setCatalogLoading] = useState(false);

  const [top250RangeStart, setTop250RangeStart] = useState(0);
  const [top250Items, setTop250Items] = useState<DoubanSubjectCard[]>([]);
  const [top250Loading, setTop250Loading] = useState(false);

  const [watchlistTab, setWatchlistTab] = useState<WatchStatus>("wish");

  const [searchOpen, setSearchOpen] = useState(false);
  const [searchInitialQuery, setSearchInitialQuery] = useState("");
  const [focusSubject, setFocusSubject] = useState<DoubanSubjectCard | null>(null);

  const [detailMap, setDetailMap] = useState<Record<string, DetailRecord>>({});
  const [externalTrailer, setExternalTrailer] = useState<DoubanTrailer | null>(null);

  const launchHandledRef = useRef(false);

  const loadFeatured = useCallback(async (forceRefresh = false) => {
    setShelvesLoading(true);
    try {
      const data = await fetchFeaturedShelves(forceRefresh);
      setShelves(data);
    } finally {
      setShelvesLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadFeatured(false);
  }, [loadFeatured]);

  const loadCatalog = useCallback(
    async (kind: DoubanMediaKind, tag: string, sort: SortMode, start = 0, append = false) => {
      setCatalogLoading(true);
      try {
        const list = await fetchTagSubjects(kind, tag, sort, start, 24);
        setCatalogItems((prev) => {
          if (!append) return list;
          const seen = new Set(prev.map((p) => p.id));
          return [...prev, ...list.filter((it) => !seen.has(it.id))];
        });
      } finally {
        setCatalogLoading(false);
      }
    },
    []
  );

  useEffect(() => {
    if (section === "movie") {
      void loadCatalog("movie", movieTag, sortMode, 0, false);
    } else if (section === "tv") {
      void loadCatalog("tv", tvTag, sortMode, 0, false);
    }
  }, [section, movieTag, tvTag, sortMode, loadCatalog]);

  const loadTop250 = useCallback(async (start: number) => {
    setTop250Loading(true);
    try {
      const res = await fetchCollection("movie_top250", start, 50, "movie");
      setTop250Items(res.items);
    } finally {
      setTop250Loading(false);
    }
  }, []);

  useEffect(() => {
    if (section === "top250") {
      void loadTop250(top250RangeStart);
    }
  }, [section, top250RangeStart, loadTop250]);

  const openSubject = useCallback(
    async (subjectId: string, kindHint: DoubanMediaKind = "movie", autoplayTrailer = false) => {
      const cleanId = subjectId.trim();
      if (!cleanId) return null;
      setExternalTrailer(null);
      nav.push({ key: `detail-${cleanId}`, subjectId: cleanId, kind: kindHint });
      setDetailMap((prev) => ({
        ...prev,
        [cleanId]: prev[cleanId]?.detail
          ? prev[cleanId]
          : { detail: null, loading: true, error: null }
      }));

      const detail = await fetchSubjectDetail(cleanId, kindHint);
      setDetailMap((prev) => ({
        ...prev,
        [cleanId]: {
          detail,
          loading: false,
          error: detail ? null : "未能获取豆瓣影片详情"
        }
      }));
      if (autoplayTrailer && detail?.trailers[0]) {
        setExternalTrailer(detail.trailers[0]);
      }
      return detail;
    },
    [nav]
  );

  useEffect(() => {
    if (launchHandledRef.current) return;
    launchHandledRef.current = true;

    const params = launch.params || {};
    if (launch.route === "detail" && typeof params.subjectId === "string" && params.subjectId) {
      const kind: DoubanMediaKind = params.mediaType === "tv" ? "tv" : "movie";
      void openSubject(params.subjectId, kind, Boolean(params.autoplayTrailer));
    } else if (launch.route === "search") {
      const q = typeof params.query === "string" ? params.query : "";
      setSearchInitialQuery(q);
      setSearchOpen(true);
    } else if (launch.route === "browse") {
      const sec = params.section;
      if (sec === "featured" || sec === "movie" || sec === "tv" || sec === "top250" || sec === "watchlist") {
        setSection(sec);
      }
      if (typeof params.tag === "string" && params.tag) {
        if (sec === "tv") setTvTag(params.tag);
        else setMovieTag(params.tag);
      }
    }
  }, [launch, openSubject]);

  const activeRoute = nav.current;
  const activeDetailId = activeRoute.key === "browse" ? null : (activeRoute as { subjectId: string }).subjectId;
  const currentDetail = activeDetailId ? detailMap[activeDetailId]?.detail || null : null;

  const currentWatchStatus: WatchStatus | null = useMemo(() => {
    if (!currentDetail) return null;
    return watchlist.find((w) => w.id === currentDetail.id)?.status ?? null;
  }, [currentDetail, watchlist]);

  const handleToggleWatchStatus = useCallback(
    (targetStatus: WatchStatus) => {
      if (!currentDetail) return;
      const nextStatus: WatchStatus | null = currentWatchStatus === targetStatus ? null : targetStatus;
      setWatchStatus(activeProfile.id, currentDetail, nextStatus);
      if (nextStatus === "wish") toast(`已将《${currentDetail.title}》加入想看`);
      else if (nextStatus === "watched") toast(`已标记《${currentDetail.title}》为看过`);
      else toast(`已从片单移除《${currentDetail.title}》`);
    },
    [currentDetail, currentWatchStatus, activeProfile.id, toast]
  );

  useRemoteProfile({
    scene: "app.installed",
    activeAppName: currentDetail ? `豆瓣 · ${currentDetail.title}` : "豆瓣电影"
  });

  const visibleSample = useMemo(() => {
    if (section === "featured") return shelves[0]?.items.slice(0, 12) || [];
    if (section === "movie" || section === "tv") return catalogItems.slice(0, 12);
    if (section === "top250") return top250Items.slice(0, 12);
    return watchlist.slice(0, 12);
  }, [section, shelves, catalogItems, top250Items, watchlist]);

  useAIContext({
    screen: activeDetailId ? "detail" : searchOpen ? "search" : `browse.${section}`,
    profile: activeProfile.name,
    section,
    activeTag: section === "movie" ? movieTag : section === "tv" ? tvTag : null,
    focusedSubject: focusSubject
      ? { id: focusSubject.id, title: focusSubject.title, rating: focusSubject.rating, year: focusSubject.year }
      : null,
    detail: currentDetail
      ? {
          id: currentDetail.id,
          title: currentDetail.title,
          originalTitle: currentDetail.originalTitle,
          year: currentDetail.year,
          rating: currentDetail.rating,
          genres: currentDetail.genres,
          watchStatus: currentWatchStatus,
          trailerCount: currentDetail.trailers.length,
          topComments: currentDetail.comments.slice(0, 3).map((c) => c.content)
        }
      : null,
    visibleItems: visibleSample.map((it) => ({
      id: it.id,
      title: it.title,
      rating: it.rating,
      year: it.year
    })),
    watchlistStats: {
      wish: watchlist.filter((w) => w.status === "wish").length,
      watched: watchlist.filter((w) => w.status === "watched").length
    }
  });

  useAIAction("get_browse_state", () => ({
    ok: true,
    screen: activeDetailId ? "detail" : searchOpen ? "search" : "browse",
    section,
    detail: currentDetail
      ? {
          id: currentDetail.id,
          title: currentDetail.title,
          rating: currentDetail.rating,
          year: currentDetail.year,
          genres: currentDetail.genres,
          intro: currentDetail.intro,
          comments: currentDetail.comments.slice(0, 4).map((c) => ({ author: c.author, content: c.content }))
        }
      : null,
    items: visibleSample.map((it) => ({ id: it.id, title: it.title, rating: it.rating, year: it.year }))
  }));

  useAIAction("switch_section", (args) => {
    const nextSec = String(args.section || "featured") as BrowseSection;
    if (!["featured", "movie", "tv", "top250", "watchlist"].includes(nextSec)) {
      return { ok: false, error: `未知栏目：${nextSec}` };
    }
    nav.reset({ key: "browse" });
    setSearchOpen(false);
    setSection(nextSec);
    if (typeof args.tag === "string" && args.tag.trim()) {
      const tag = args.tag.trim();
      if (nextSec === "tv") setTvTag(tag);
      else if (nextSec === "movie") setMovieTag(tag);
    }
    return { ok: true, section: nextSec, tag: args.tag || null };
  });

  useAIAction("search_movies", async (args) => {
    const query = String(args.query || "").trim();
    if (!query) return { ok: false, error: "请提供搜索关键词" };
    nav.reset({ key: "browse" });
    setSearchInitialQuery(query);
    setSearchOpen(true);
    const list = await searchDoubanSubjects(query);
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
  });

  useAIAction("open_subject", async (args) => {
    let subjectId = String(args.subjectId || "").trim();
    let mediaType: DoubanMediaKind = args.mediaType === "tv" ? "tv" : "movie";
    const title = String(args.title || "").trim();
    if (!subjectId && title) {
      const hits = await searchDoubanSubjects(title);
      if (hits.length === 0) return { ok: false, error: `豆瓣未找到「${title}」` };
      subjectId = hits[0].id;
      mediaType = hits[0].kind;
    }
    if (!subjectId) return { ok: false, error: "请提供 subjectId 或 title" };
    setSearchOpen(false);
    const detail = await openSubject(subjectId, mediaType);
    return {
      ok: !!detail,
      subjectId,
      title: detail?.title || title,
      rating: detail?.rating,
      year: detail?.year,
      genres: detail?.genres,
      intro: detail?.intro?.slice(0, 200),
      comments: detail?.comments.slice(0, 3).map((c) => c.content) || []
    };
  });

  useAIAction("play_trailer", async (args) => {
    const subjectId = String(args.subjectId || "").trim();
    const title = String(args.title || "").trim();
    if (!subjectId && !title && currentDetail) {
      if (!currentDetail.trailers[0]) {
        return { ok: false, error: `《${currentDetail.title}》暂无可用预告片` };
      }
      setExternalTrailer(currentDetail.trailers[0]);
      return { ok: true, title: currentDetail.title, trailer: currentDetail.trailers[0].title };
    }
    let targetId = subjectId;
    let kind: DoubanMediaKind = "movie";
    if (!targetId && title) {
      const hits = await searchDoubanSubjects(title);
      if (hits[0]) {
        targetId = hits[0].id;
        kind = hits[0].kind;
      }
    }
    if (!targetId) return { ok: false, error: "请先打开一部影片或指定片名" };
    const detail = await openSubject(targetId, kind, true);
    if (!detail?.trailers[0]) return { ok: false, error: `《${detail?.title || title}》暂无预告片` };
    return { ok: true, title: detail.title, trailer: detail.trailers[0].title };
  });

  useAIAction("manage_watchlist", async (args) => {
    const rawStatus = String(args.status || "");
    const nextStatus: WatchStatus | null = rawStatus === "wish" ? "wish" : rawStatus === "watched" ? "watched" : null;
    const subjectId = String(args.subjectId || "").trim();
    const title = String(args.title || "").trim();

    let target = currentDetail;
    if ((!target && (subjectId || title)) || (subjectId && target?.id !== subjectId)) {
      let id = subjectId;
      let kind: DoubanMediaKind = "movie";
      if (!id && title) {
        const hits = await searchDoubanSubjects(title);
        if (hits[0]) {
          id = hits[0].id;
          kind = hits[0].kind;
        }
      }
      if (id) target = await fetchSubjectDetail(id, kind);
    }
    if (!target) return { ok: false, error: "请先指定或打开一部影片" };

    setWatchStatus(activeProfile.id, target, nextStatus);
    toast(
      nextStatus === "wish"
        ? `已加入想看：${target.title}`
        : nextStatus === "watched"
          ? `已标记看过：${target.title}`
          : `已移出片单：${target.title}`
    );
    return { ok: true, title: target.title, status: nextStatus ?? "removed" };
  });

  useAIAction("watch_on_platform", async (args) => {
    const platform = String(args.platform || "auto");
    const targetTitle = String(args.title || currentDetail?.title || "").trim();
    if (!targetTitle) return { ok: false, error: "请先打开影片或指定片名" };

    if (platform === "auto" || platform === "nas-cinema") {
      const nasHit = await findNasMatch(targetTitle, currentDetail?.originalTitle, currentDetail?.year);
      if (nasHit) {
        toast(`正在打开 NAS 影院播放：${nasHit.title}`);
        launchApp("nas-cinema", { route: "play", params: { itemId: nasHit.id } });
        return { ok: true, platform: "nas-cinema", title: nasHit.title, itemId: nasHit.id };
      }
      if (platform === "nas-cinema") {
        return { ok: false, error: `NAS 影院片库中暂未找到《${targetTitle}》` };
      }
    }

    const links = buildPlatformLinks(targetTitle, currentDetail?.vendors || []);
    const chosen = links.find((l) => l.appId === platform) || links.find((l) => l.appId === "bilibili") || links[0];
    toast(`正在前往 ${chosen.label}`);
    launchApp(chosen.appId, { route: "search", params: { url: chosen.searchUrl } });
    return { ok: true, platform: chosen.appId, label: chosen.label };
  });

  return (
    <div className="db-root">
      <TVNavigationStack
        stack={nav.stack}
        onPop={() => {
          setExternalTrailer(null);
          nav.pop();
        }}
        renderScreen={(route) => {
          if (route.key === "browse") {
            return (
              <HomeBrowse
                section={section}
                shelves={shelves}
                shelvesLoading={shelvesLoading}
                movieTag={movieTag}
                tvTag={tvTag}
                sortMode={sortMode}
                catalogItems={catalogItems}
                catalogLoading={catalogLoading}
                top250Items={top250Items}
                top250RangeStart={top250RangeStart}
                top250Loading={top250Loading}
                watchlist={watchlist}
                watchlistTab={watchlistTab}
                onChangeSection={setSection}
                onChangeMovieTag={setMovieTag}
                onChangeTvTag={setTvTag}
                onChangeSort={setSortMode}
                onLoadMoreCatalog={() => {
                  const kind: DoubanMediaKind = section === "tv" ? "tv" : "movie";
                  const tag = section === "tv" ? tvTag : movieTag;
                  void loadCatalog(kind, tag, sortMode, catalogItems.length, true);
                }}
                onChangeTop250Range={setTop250RangeStart}
                onChangeWatchlistTab={setWatchlistTab}
                onRefresh={() => {
                  if (section === "featured") void loadFeatured(true);
                  else if (section === "movie") void loadCatalog("movie", movieTag, sortMode, 0, false);
                  else if (section === "tv") void loadCatalog("tv", tvTag, sortMode, 0, false);
                  else if (section === "top250") void loadTop250(top250RangeStart);
                }}
                onOpenSearch={() => {
                  setSearchInitialQuery("");
                  setSearchOpen(true);
                }}
                onSelectSubject={(it) => void openSubject(it.id, it.kind)}
                onFocusSubjectChange={setFocusSubject}
              />
            );
          }

          const dRoute = route as { key: string; subjectId: string; kind: DoubanMediaKind };
          const rec = detailMap[dRoute.subjectId] || { detail: null, loading: true, error: null };
          const status = rec.detail
            ? watchlist.find((w) => w.id === rec.detail!.id)?.status ?? null
            : null;
          return (
            <DetailView
              detail={rec.detail}
              loading={rec.loading}
              errorText={rec.error}
              watchStatus={status}
              externalTrailer={externalTrailer}
              onCloseExternalTrailer={() => setExternalTrailer(null)}
              onToggleWatchStatus={handleToggleWatchStatus}
              onOpenSubject={(it) => void openSubject(it.id, it.kind)}
              onBack={() => {
                setExternalTrailer(null);
                nav.pop();
              }}
            />
          );
        }}
      />

      <SearchSheet
        open={searchOpen}
        initialQuery={searchInitialQuery}
        onClose={() => setSearchOpen(false)}
        onSelectSubject={(it) => void openSubject(it.id, it.kind)}
      />
    </div>
  );
};

export default DoubanApp;
