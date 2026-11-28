import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  getActiveProfile,
  TVNavigationStack,
  useAIAction,
  useAIContext,
  useAppStore,
  useDrmAuth,
  useNavigationStack,
  useRemoteProfile,
  useSystem,
  useSystemPrefs,
  type AppProps,
  type TVRouteBase
} from "@cora/sdk";
import {
  fetchChannelFeed,
  fetchCoverDetail,
  fetchEpisodePage,
  fetchTaggedCatalog,
  QQ_CHANNELS
} from "./services/qqvideoApi";
import {
  clearPlayHistory,
  getCoverHistory,
  isInWatchlist,
  qqvideoStore,
  recordPlayHistory,
  toggleWatchlist
} from "./services/store";
import type {
  QQChannelFeed,
  QQChannelKey,
  QQCoverDetail,
  QQEpisodeItem,
  QQHistoryItem,
  QQMediaCard,
  QQWatchItem
} from "./types";
import { HomeBrowse } from "./screens/HomeBrowse";
import { DetailView } from "./screens/DetailView";
import { PlayerStage } from "./screens/PlayerStage";
import { SearchSheet } from "./screens/SearchSheet";
import "./qqvideo.css";

const EMPTY_WATCHLIST: QQWatchItem[] = [];
const EMPTY_HISTORY: QQHistoryItem[] = [];

interface DetailEntry {
  detail: QQCoverDetail | null;
  loading: boolean;
  episodes: QQEpisodeItem[];
  activeTabIndex: number;
  episodesLoading: boolean;
}

type QQRoute =
  | ({ key: "browse"; routeType: "browse" } & TVRouteBase)
  | ({ key: string; routeType: "detail"; cid: string; seed?: Partial<QQMediaCard> } & TVRouteBase)
  | ({
      key: string;
      routeType: "player";
      cid: string;
      title: string;
      posterUrl: string;
      backdropUrl: string;
      episode: QQEpisodeItem;
      episodeList: QQEpisodeItem[];
      initialProgressSec?: number;
    } & TVRouteBase);

function extractQueryParamFromUrl(rawUrl: unknown): string {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) return "";
  try {
    const u = new URL(rawUrl);
    return (u.searchParams.get("q") || u.searchParams.get("query") || "").trim();
  } catch {
    return "";
  }
}

const QQVideoApp: React.FC<AppProps> = ({ launch }) => {
  const { toast } = useSystem();
  const [sysPrefs] = useSystemPrefs();
  const activeProfile = getActiveProfile(sysPrefs);
  const vipAuth = useDrmAuth("qqvideo");

  const [watchlist] = useAppStore(qqvideoStore, (s) => s.watchlists[activeProfile.id] || EMPTY_WATCHLIST);
  const [history] = useAppStore(qqvideoStore, (s) => s.history[activeProfile.id] || EMPTY_HISTORY);
  const [preferredDefn] = useAppStore(qqvideoStore, (s) => s.preferredDefn);

  const nav = useNavigationStack<QQRoute>({ key: "browse", routeType: "browse" });

  const [channel, setChannel] = useState<QQChannelKey>("choice");
  const [activeTag, setActiveTag] = useState<string>("全部");
  const [mineTab, setMineTab] = useState<"watchlist" | "history">("watchlist");
  const [feedMap, setFeedMap] = useState<Partial<Record<QQChannelKey, QQChannelFeed>>>({});
  const [feedLoading, setFeedLoading] = useState(false);

  const [tagItems, setTagItems] = useState<QQMediaCard[]>([]);
  const [tagLoading, setTagLoading] = useState(false);

  const [searchOpen, setSearchOpen] = useState(false);
  const [searchInitialQuery, setSearchInitialQuery] = useState("");
  const [detailMap, setDetailMap] = useState<Record<string, DetailEntry>>({});
  const handledLaunchRef = useRef<string>("");

  const currentFeed = feedMap[channel] || { heroes: [], shelves: [] };

  const loadChannelFeed = useCallback(async (ch: QQChannelKey, force = false) => {
    if (ch === "mine") return;
    setFeedLoading(true);
    try {
      const feed = await fetchChannelFeed(ch, force);
      setFeedMap((prev) => ({ ...prev, [ch]: feed }));
    } finally {
      setFeedLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadChannelFeed(channel, false);
  }, [channel, loadChannelFeed]);

  useEffect(() => {
    if (activeTag === "全部" || channel === "mine") {
      setTagItems([]);
      return;
    }
    let alive = true;
    setTagLoading(true);
    void fetchTaggedCatalog(channel, activeTag, feedMap[channel]).then((list) => {
      if (!alive) return;
      setTagItems(list);
      setTagLoading(false);
    });
    return () => {
      alive = false;
    };
  }, [channel, activeTag, feedMap]);

  const openCoverDetail = useCallback(
    async (cid: string, seed?: Partial<QQMediaCard>) => {
      const routeKey = `detail:${cid}`;
      nav.push({ key: routeKey, routeType: "detail", cid, seed });
      setDetailMap((prev) => ({
        ...prev,
        [cid]: prev[cid] || {
          detail: null,
          loading: true,
          episodes: [],
          activeTabIndex: 0,
          episodesLoading: false
        }
      }));
      const det = await fetchCoverDetail(cid, seed);
      setDetailMap((prev) => ({
        ...prev,
        [cid]: {
          detail: det,
          loading: false,
          episodes: det?.episodes || [],
          activeTabIndex: 0,
          episodesLoading: false
        }
      }));
    },
    [nav]
  );

  const playCoverEpisode = useCallback(
    (
      cover: { cid: string; title: string; posterUrl: string; backdropUrl: string },
      ep: QQEpisodeItem,
      episodeList: QQEpisodeItem[]
    ) => {
      const hist = getCoverHistory(activeProfile.id, cover.cid);
      const initialProgressSec = hist && hist.vid === ep.vid ? hist.progressSec : 0;
      nav.push({
        key: `play:${cover.cid}:${ep.vid}`,
        routeType: "player",
        cid: cover.cid,
        title: cover.title,
        posterUrl: cover.posterUrl,
        backdropUrl: cover.backdropUrl,
        episode: ep,
        episodeList,
        initialProgressSec
      });
    },
    [activeProfile.id, nav]
  );

  // Handle cross-app deep links (search / detail / play)
  useEffect(() => {
    const signature = JSON.stringify(launch || {});
    if (!launch?.route || handledLaunchRef.current === signature) return;
    handledLaunchRef.current = signature;

    const params = launch.params || {};
    if (launch.route === "browse" && typeof params.channel === "string") {
      const ch = params.channel as QQChannelKey;
      if (QQ_CHANNELS.some((c) => c.key === ch)) {
        nav.reset({ key: "browse", routeType: "browse" });
        setChannel(ch);
        setActiveTag("全部");
      }
    } else if (launch.route === "search") {
      const q =
        (typeof params.query === "string" && params.query.trim()) ||
        (typeof params.keyword === "string" && params.keyword.trim()) ||
        extractQueryParamFromUrl(params.url);
      if (q) {
        setSearchInitialQuery(q);
        setSearchOpen(true);
      } else {
        setSearchOpen(true);
      }
    } else if (launch.route === "detail" && typeof params.cid === "string" && params.cid.trim()) {
      void openCoverDetail(params.cid.trim());
    } else if (launch.route === "play" && typeof params.cid === "string" && params.cid.trim()) {
      const cid = params.cid.trim();
      const targetVid = typeof params.vid === "string" ? params.vid.trim() : "";
      void fetchCoverDetail(cid).then((det) => {
        if (!det) return;
        const list = det.episodes.length ? det.episodes : det.trailers;
        const ep = (targetVid && list.find((e) => e.vid === targetVid)) || list[0];
        if (ep) {
          playCoverEpisode(det, ep, list);
        } else {
          void openCoverDetail(cid);
        }
      });
    }
  }, [launch, openCoverDetail, playCoverEpisode]);

  const activeRoute = nav.current;
  const activeDetailRecord = activeRoute.routeType === "detail" ? detailMap[activeRoute.cid] : undefined;

  useRemoteProfile(
    activeRoute.routeType === "player"
      ? null
      : {
          scene: "app.installed",
          activeAppName: activeDetailRecord?.detail?.title ? `腾讯视频 · ${activeDetailRecord.detail.title}` : "腾讯视频"
        }
  );

  useAIContext({
    appId: "qqvideo",
    profile: activeProfile.name,
    route: activeRoute.routeType,
    channel,
    activeTag,
    searchOpen,
    detailTitle: activeDetailRecord?.detail?.title,
    episodeCount: activeDetailRecord?.episodes.length,
    playingTitle: activeRoute.routeType === "player" ? activeRoute.episode.playTitle : undefined,
    watchlistCount: watchlist.length,
    historyCount: history.length
  });

  useAIAction("switch_channel", (args) => {
    const ch = String(args.channel || "choice") as QQChannelKey;
    if (QQ_CHANNELS.some((c) => c.key === ch)) {
      nav.reset({ key: "browse", routeType: "browse" });
      setChannel(ch);
      setActiveTag("全部");
      return { ok: true, channel: ch };
    }
    return { ok: false, error: `未知频道 ${ch}` };
  });

  useAIAction("search_videos", (args) => {
    const kw = String(args.query || args.keyword || "").trim();
    if (!kw) return { ok: false, error: "请提供搜索关键词" };
    setSearchInitialQuery(kw);
    setSearchOpen(true);
    return { ok: true, query: kw };
  });

  useAIAction("open_cover_detail", async (args) => {
    const cid = String(args.cid || "").trim();
    if (!cid) return { ok: false, error: "缺少 cid" };
    await openCoverDetail(cid);
    return { ok: true, cid };
  });

  useAIAction("play_video", async (args) => {
    const cid = String(args.cid || "").trim();
    const vid = String(args.vid || "").trim();
    if (!cid) return { ok: false, error: "缺少 cid" };
    const det = await fetchCoverDetail(cid);
    if (!det) return { ok: false, error: "未找到对应影片" };
    const list = det.episodes.length ? det.episodes : det.trailers;
    const ep = (vid && list.find((e) => e.vid === vid)) || list[0];
    if (!ep) return { ok: false, error: "该影片暂无可播放剧集" };
    playCoverEpisode(det, ep, list);
    return { ok: true, title: det.title, episode: ep.playTitle };
  });

  const handleSelectEpisodeTab = async (cid: string, tabIdx: number) => {
    const rec = detailMap[cid];
    const tab = rec?.detail?.episodeTabs[tabIdx];
    if (!rec || !tab) return;
    setDetailMap((prev) => ({
      ...prev,
      [cid]: { ...prev[cid], activeTabIndex: tabIdx, episodesLoading: true }
    }));
    const page = await fetchEpisodePage(cid, tab.pageContext);
    setDetailMap((prev) => ({
      ...prev,
      [cid]: {
        ...prev[cid],
        episodes: page.episodes.length > 0 ? page.episodes : prev[cid].episodes,
        episodesLoading: false
      }
    }));
  };

  const handleSaveProgress = useCallback(
    (
      coverMeta: { cid: string; title: string; posterUrl: string; backdropUrl: string },
      ep: QQEpisodeItem,
      currentSec: number,
      durationSec: number
    ) => {
      recordPlayHistory(activeProfile.id, {
        cid: coverMeta.cid,
        vid: ep.vid,
        title: coverMeta.title,
        posterUrl: coverMeta.posterUrl,
        backdropUrl: coverMeta.backdropUrl,
        episodeTitle: ep.playTitle || ep.title,
        progressSec: currentSec,
        durationSec
      });
    },
    [activeProfile.id]
  );

  const handleToggleWatch = (card: QQMediaCard) => {
    const added = toggleWatchlist(activeProfile.id, card);
    toast(added ? `已将《${card.title}》加入在追片单` : `已从在追片单移除《${card.title}》`);
  };

  const handleResumeHistory = async (item: QQHistoryItem) => {
    const det = await fetchCoverDetail(item.cid, {
      cid: item.cid,
      title: item.title,
      posterUrl: item.posterUrl,
      backdropUrl: item.backdropUrl
    });
    const list = det?.episodes.length ? det.episodes : [];
    const ep = list.find((e) => e.vid === item.vid) || {
      vid: item.vid,
      cid: item.cid,
      title: item.episodeTitle,
      playTitle: `${item.title} ${item.episodeTitle}`,
      subtitle: "",
      durationSec: item.durationSec,
      imageUrl: item.backdropUrl || item.posterUrl,
      isTrailer: false
    };
    playCoverEpisode(
      {
        cid: item.cid,
        title: item.title,
        posterUrl: item.posterUrl,
        backdropUrl: item.backdropUrl
      },
      ep,
      list.length > 0 ? list : [ep]
    );
  };

  return (
    <>
      <TVNavigationStack
        stack={nav.stack}
        onPop={nav.pop}
        renderScreen={(route) => {
          if (route.routeType === "detail") {
            const rec = detailMap[route.cid] || {
              detail: null,
              loading: true,
              episodes: [],
              activeTabIndex: 0,
              episodesLoading: false
            };
            const det = rec.detail;
            return (
              <DetailView
                detail={det}
                loading={rec.loading}
                episodes={rec.episodes}
                activeTabIndex={rec.activeTabIndex}
                episodesLoading={rec.episodesLoading}
                inWatchlist={isInWatchlist(activeProfile.id, route.cid)}
                historyItem={getCoverHistory(activeProfile.id, route.cid)}
                vipAuth={vipAuth.status}
                onOpenVipLogin={() => void vipAuth.openLogin()}
                onSelectEpisodeTab={(idx) => void handleSelectEpisodeTab(route.cid, idx)}
                onPlayEpisode={(ep, list) => {
                  if (!det) return;
                  playCoverEpisode(det, ep, list);
                }}
                onToggleWatchlist={() => {
                  if (!det) return;
                  handleToggleWatch({
                    cid: det.cid,
                    title: det.title,
                    subtitle: det.subtitle,
                    posterUrl: det.posterUrl,
                    backdropUrl: det.backdropUrl,
                    episodeText: det.updateText,
                    typeName: det.typeName,
                    tags: det.genres
                  });
                }}
                onOpenCover={(card) => void openCoverDetail(card.cid, card)}
                onSearchActor={(actor) => {
                  setSearchInitialQuery(actor);
                  setSearchOpen(true);
                }}
                onBack={() => nav.pop()}
              />
            );
          }

          if (route.routeType === "player") {
            return (
              <PlayerStage
                cover={{
                  cid: route.cid,
                  title: route.title,
                  posterUrl: route.posterUrl,
                  backdropUrl: route.backdropUrl
                }}
                episode={route.episode}
                episodeList={route.episodeList}
                initialProgressSec={route.initialProgressSec}
                initialDefn={preferredDefn}
                onSaveProgress={(ep, currentSec, durationSec) =>
                  handleSaveProgress(route, ep, currentSec, durationSec)
                }
                onSwitchEpisode={(ep) => {
                  playCoverEpisode(
                    {
                      cid: route.cid,
                      title: route.title,
                      posterUrl: route.posterUrl,
                      backdropUrl: route.backdropUrl
                    },
                    ep,
                    route.episodeList
                  );
                }}
                onExit={() => nav.pop()}
              />
            );
          }

          return (
            <HomeBrowse
              channel={channel}
              activeTag={activeTag}
              feed={currentFeed}
              feedLoading={feedLoading}
              tagItems={tagItems}
              tagLoading={tagLoading}
              watchlist={watchlist}
              history={history}
              mineTab={mineTab}
              vipAuth={vipAuth.status}
              isInWatchlistFn={(cid) => isInWatchlist(activeProfile.id, cid)}
              onSelectChannel={(ch) => {
                setChannel(ch);
                setActiveTag("全部");
              }}
              onSelectTag={setActiveTag}
              onSelectMineTab={setMineTab}
              onOpenVipLogin={() => void vipAuth.openLogin()}
              onLogoutVip={() => {
                void vipAuth.logout().then(() => toast("已退出腾讯视频 VIP 会话"));
              }}
              onOpenSearch={() => {
                setSearchInitialQuery("");
                setSearchOpen(true);
              }}
              onRefresh={() => void loadChannelFeed(channel, true)}
              onOpenDetail={(card) => void openCoverDetail(card.cid, card)}
              onResumeHistory={(h) => void handleResumeHistory(h)}
              onClearHistory={() => {
                clearPlayHistory(activeProfile.id);
                toast("已清空腾讯视频观看历史");
              }}
            />
          );
        }}
      />

      <SearchSheet
        open={searchOpen}
        initialQuery={searchInitialQuery}
        onClose={() => setSearchOpen(false)}
        onSelectCard={(card) => void openCoverDetail(card.cid, card)}
      />
    </>
  );
};

export default QQVideoApp;
