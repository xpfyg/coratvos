import React, { useEffect, useState } from "react";
import { Disc3, Heart, History, LogOut, Play, Radio, Search, Sparkles, User } from "lucide-react";
import {
  FocusGroup,
  Poster,
  PosterGrid,
  Shelf,
  TVButton,
  TVCard,
  TVScrollView,
  TVTabs,
  TVTextField,
  useAppStore,
  useAudioSession,
  useSystem
} from "@cora/sdk";
import {
  fetchQishuiFeed,
  fetchQishuiModes,
  fetchRecentPlayed,
  fetchUserPlaylists,
  logoutQishui,
  searchQishuiPlaylists,
  searchQishuiSongs,
  type QishuiCollection,
  type QishuiSceneMode,
  type QishuiTrack,
  type QishuiUserProfile
} from "../services/qishuiApi";
import { playQishuiQueue, qishuiStore, startQishuiRadio } from "../services/playerBridge";

export type HomeTabId = "listen-now" | "radio" | "search" | "library";

interface Props {
  tab: HomeTabId;
  onTabChange: (t: HomeTabId) => void;
  user: QishuiUserProfile | null;
  onUserChange: (u: QishuiUserProfile | null) => void;
  initialSearchQuery?: string;
  onOpenLogin: () => void;
  onOpenNowPlaying: () => void;
  onOpenCollection: (col: QishuiCollection) => void;
}

const HOME_TABS = [
  { id: "listen-now", label: "现在就听", icon: <Sparkles size="0.95em" /> },
  { id: "radio", label: "场景电台", icon: <Radio size="0.95em" /> },
  { id: "search", label: "搜索", icon: <Search size="0.95em" /> },
  { id: "library", label: "资料库", icon: <Heart size="0.95em" /> }
];

const SEARCH_KIND_TABS = [
  { id: "track", label: "单曲" },
  { id: "playlist", label: "歌单" }
];

export const MusicHome: React.FC<Props> = ({
  tab,
  onTabChange,
  user,
  onUserChange,
  initialSearchQuery = "",
  onOpenLogin,
  onOpenNowPlaying,
  onOpenCollection
}) => {
  const { toast } = useSystem();
  const audio = useAudioSession();
  const [localStore] = useAppStore(qishuiStore);

  const [exploreSongs, setExploreSongs] = useState<QishuiTrack[]>([]);
  const [scenes, setScenes] = useState<QishuiSceneMode[]>([]);
  const [loadingHome, setLoadingHome] = useState(true);

  const [query, setQuery] = useState(initialSearchQuery);
  const [searchKind, setSearchKind] = useState<"track" | "playlist">("track");
  const [searchedSongs, setSearchedSongs] = useState<QishuiTrack[]>([]);
  const [searchedPlaylists, setSearchedPlaylists] = useState<QishuiCollection[]>([]);
  const [searching, setSearching] = useState(false);

  const [cloudPlaylists, setCloudPlaylists] = useState<QishuiCollection[]>([]);
  const [cloudRecent, setCloudRecent] = useState<QishuiTrack[]>([]);

  useEffect(() => {
    let alive = true;
    setLoadingHome(true);
    void Promise.all([
      fetchQishuiFeed({ queue: "explore", first: true, limit: 18 }).catch(() => ({ items: [] as QishuiTrack[] })),
      fetchQishuiModes().catch(() => [] as QishuiSceneMode[])
    ]).then(([feed, modeList]) => {
      if (!alive) return;
      setExploreSongs(feed.items);
      setScenes(modeList);
      setLoadingHome(false);
    });
    return () => {
      alive = false;
    };
  }, [user?.id]);

  useEffect(() => {
    if (!user) {
      setCloudPlaylists([]);
      setCloudRecent([]);
      return;
    }
    let alive = true;
    void Promise.all([
      fetchUserPlaylists().catch(() => [] as QishuiCollection[]),
      fetchRecentPlayed().catch(() => [] as QishuiTrack[])
    ]).then(([pls, recent]) => {
      if (!alive) return;
      setCloudPlaylists(pls);
      setCloudRecent(recent);
    });
    return () => {
      alive = false;
    };
  }, [user]);

  useEffect(() => {
    if (initialSearchQuery && initialSearchQuery !== query) {
      setQuery(initialSearchQuery);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialSearchQuery]);

  const runSearch = async (text: string) => {
    const clean = text.trim();
    if (!clean) return;
    setSearching(true);
    try {
      const [songsRes, plsRes] = await Promise.all([
        searchQishuiSongs(clean, 25, 0),
        searchQishuiPlaylists(clean, 20, 0)
      ]);
      setSearchedSongs(songsRes.items);
      setSearchedPlaylists(plsRes.items);
    } catch (err) {
      toast(err instanceof Error ? err.message : "搜索失败");
    } finally {
      setSearching(false);
    }
  };

  useEffect(() => {
    if (tab === "search" && query.trim() && searchedSongs.length === 0 && !searching) {
      void runSearch(query);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab]);

  const playAndOpen = async (tracks: QishuiTrack[], idx: number, radioFallback: { queue: "fm" | "explore" } | null = null) => {
    await playQishuiQueue(tracks, idx, radioFallback);
    onOpenNowPlaying();
  };

  const launchRadio = async (opts: { preference?: "familiar" | "fresh"; scene?: string; sceneName?: string }) => {
    toast(opts.sceneName ? `正在开启「${opts.sceneName}」电台…` : "正在调频汽水推荐电台…");
    try {
      const items = await startQishuiRadio({ queue: "fm", ...opts });
      if (items.length > 0) onOpenNowPlaying();
      else toast("暂未获取到电台曲目");
    } catch (err) {
      toast(err instanceof Error ? err.message : "启动电台失败");
    }
  };

  const recentList = cloudRecent.length > 0 ? cloudRecent : localStore.recentTracks;

  return (
    <TVScrollView className="qm-home-root">
      {/* Apple Music 顶部栏 */}
      <header className="qm-header">
        <div className="qm-brand">
          <span className="qm-brand-badge">
            <Disc3 size="1em" />
          </span>
          <span className="qm-brand-name">汽水音乐</span>
        </div>

        <TVTabs
          id="qm-main-tabs"
          variant="glass"
          items={HOME_TABS}
          value={tab}
          onChange={(v) => onTabChange(v as HomeTabId)}
        />

        <FocusGroup id="qm-header-right" className="qm-header-right">
          {audio.currentTrack && (
            <TVButton
              variant="solid"
              icon={<Disc3 size="1em" />}
              aiLabel={`返回正在播放：${audio.currentTrack.title}`}
              onSelect={onOpenNowPlaying}
            >
              正在播放 · {audio.currentTrack.title}
            </TVButton>
          )}
          <TVButton
            icon={<User size="1em" />}
            aiLabel={user ? `已登录 ${user.nickname}` : "抖音扫码登录汽水音乐"}
            onSelect={() => {
              if (!user) onOpenLogin();
              else onTabChange("library");
            }}
          >
            {user ? user.nickname : "扫码登录"}
          </TVButton>
        </FocusGroup>
      </header>

      {/* ==================== 1. 现在就听 ==================== */}
      {tab === "listen-now" && (
        <div className="qm-section-stack">
          <section className="qm-hero">
            <div className="qm-hero-copy">
              <div className="qm-hero-kicker t-footnote">APPLE MUSIC PARADIGM · QISHUI LIVE</div>
              <h1 className="t-title1">个性推荐漫游</h1>
              <p className="t-callout t-secondary">
                基于实时曲风偏好开启无限连播电台，退回桌面或浏览其他应用时自动保持后台无缝发声。
              </p>
              <FocusGroup id="qm-hero-btns" className="qm-hero-actions">
                <TVButton
                  autoFocus
                  variant="solid"
                  size="lg"
                  icon={<Play size="1em" fill="currentColor" />}
                  aiLabel="开启个性推荐电台"
                  onSelect={() => void launchRadio({})}
                >
                  开启漫游电台
                </TVButton>
                <TVButton
                  icon={<Heart size="1em" />}
                  aiLabel="播放熟悉红心偏好电台"
                  onSelect={() => void launchRadio({ preference: "familiar", sceneName: "熟悉偏好" })}
                >
                  熟悉偏好
                </TVButton>
                <TVButton
                  icon={<Sparkles size="1em" />}
                  aiLabel="播放新鲜发现电台"
                  onSelect={() => void launchRadio({ preference: "fresh", sceneName: "新鲜探索" })}
                >
                  新鲜探索
                </TVButton>
              </FocusGroup>
            </div>
            {exploreSongs[0]?.coverUrl && (
              <div className="qm-hero-mosaic">
                {exploreSongs.slice(0, 4).map((t) => (
                  <img key={t.id} src={t.coverUrl} alt={t.title} />
                ))}
              </div>
            )}
          </section>

          {loadingHome && exploreSongs.length === 0 ? (
            <div className="qm-empty-box t-callout t-secondary">正在从汽水曲库拉取每日推荐流…</div>
          ) : (
            exploreSongs.length > 0 && (
              <Shelf id="qm-explore-shelf" title="为你推荐单曲">
                {exploreSongs.map((t, idx) => (
                  <Poster
                    key={t.id}
                    aspect="square"
                    image={t.coverUrl}
                    title={t.title}
                    subtitle={t.artist}
                    badge={audio.currentTrack?.id === t.id ? "播放中" : undefined}
                    onSelect={() => void playAndOpen(exploreSongs, idx, { queue: "explore" })}
                  />
                ))}
              </Shelf>
            )
          )}

          {scenes.length > 0 && (
            <Shelf id="qm-quick-scenes" title="此刻场景电台">
              {scenes.slice(0, 10).map((sc) => (
                <Poster
                  key={sc.id}
                  aspect="square"
                  image={sc.coverUrl}
                  title={sc.name}
                  subtitle={sc.group}
                  onSelect={() => void launchRadio({ scene: sc.id, sceneName: sc.name })}
                />
              ))}
            </Shelf>
          )}
        </div>
      )}

      {/* ==================== 2. 场景电台 ==================== */}
      {tab === "radio" && (
        <div className="qm-section-stack">
          <div className="qm-subhead">
            <h2 className="t-title2">场景与情绪电台</h2>
            <span className="t-callout t-secondary">选择任意客厅氛围，一键开启连续流</span>
          </div>
          {scenes.length === 0 ? (
            <div className="qm-empty-box t-callout t-secondary">暂未获取到场景列表，请检查网络或 CrossHost 代理</div>
          ) : (
            <PosterGrid id="qm-scenes-grid" columns={5}>
              {scenes.map((sc, idx) => (
                <Poster
                  key={sc.id}
                  autoFocus={idx === 0}
                  aspect="square"
                  image={sc.coverUrl}
                  title={sc.name}
                  subtitle={sc.group}
                  onSelect={() => void launchRadio({ scene: sc.id, sceneName: sc.name })}
                />
              ))}
            </PosterGrid>
          )}
        </div>
      )}

      {/* ==================== 3. 搜索 ==================== */}
      {tab === "search" && (
        <div className="qm-section-stack">
          <FocusGroup id="qm-search-bar" className="qm-search-row">
            <TVTextField
              autoFocus
              wide
              icon={<Search size="1em" />}
              placeholder="输入歌名、歌手或歌单关键词，按确认键搜索…"
              value={query}
              onChange={setQuery}
              onSubmit={(val) => void runSearch(val)}
            />
            <TVButton
              variant="solid"
              icon={<Search size="1em" />}
              aiLabel="执行音乐搜索"
              onSelect={() => void runSearch(query)}
            >
              {searching ? "搜索中…" : "搜索"}
            </TVButton>
          </FocusGroup>

          <TVTabs
            id="qm-search-kind"
            variant="pill"
            items={SEARCH_KIND_TABS}
            value={searchKind}
            onChange={(v) => setSearchKind(v as "track" | "playlist")}
          />

          {searchKind === "track" ? (
            searchedSongs.length > 0 ? (
              <PosterGrid id="qm-search-tracks" columns={5}>
                {searchedSongs.map((t, idx) => (
                  <Poster
                    key={t.id}
                    aspect="square"
                    image={t.coverUrl}
                    title={t.title}
                    subtitle={t.artist}
                    badge={audio.currentTrack?.id === t.id ? "播放中" : undefined}
                    onSelect={() => void playAndOpen(searchedSongs, idx, null)}
                  />
                ))}
              </PosterGrid>
            ) : (
              <div className="qm-empty-box t-callout t-secondary">
                {searching ? "正在搜索汽水音乐曲库…" : "输入关键词即可搜索汽水音乐百万曲库"}
              </div>
            )
          ) : searchedPlaylists.length > 0 ? (
            <PosterGrid id="qm-search-playlists" columns={5}>
              {searchedPlaylists.map((pl) => (
                <Poster
                  key={pl.id}
                  aspect="square"
                  image={pl.coverUrl}
                  title={pl.name}
                  subtitle={pl.creatorName || (pl.trackCount ? `${pl.trackCount} 首` : "汽水歌单")}
                  onSelect={() => onOpenCollection(pl)}
                />
              ))}
            </PosterGrid>
          ) : (
            <div className="qm-empty-box t-callout t-secondary">
              {searching ? "正在搜索歌单…" : "暂无歌单搜索结果"}
            </div>
          )}
        </div>
      )}

      {/* ==================== 4. 资料库 ==================== */}
      {tab === "library" && (
        <div className="qm-section-stack">
          <FocusGroup id="qm-account-card">
            <TVCard variant="glass" padding="md" className="qm-account-banner" aiLabel={user ? `账号 ${user.nickname}` : "登录汽水音乐账号"}>
              <div className="qm-account-left">
                <span className="qm-account-avatar">
                  {user?.avatarUrl ? <img src={user.avatarUrl} alt={user.nickname} /> : <User size="1.4em" />}
                </span>
                <div>
                  <div className="t-title3">{user ? user.nickname : "未登录汽水账号（游客推荐模式）"}</div>
                  <div className="t-callout t-secondary">
                    {user
                      ? user.isVip
                        ? "已授权同步云端歌单与喜欢列表"
                        : "已登录汽水音乐 · 可同步歌单与红心收藏"
                      : "用抖音扫码授权即可同步我的歌单与云端红心收藏"}
                  </div>
                </div>
              </div>
              {user ? (
                <TVButton
                  icon={<LogOut size="1em" />}
                  aiLabel="退出汽水音乐账号"
                  onSelect={() => {
                    void logoutQishui().then(() => {
                      onUserChange(null);
                      toast("已退出汽水音乐登录");
                    });
                  }}
                >
                  退出登录
                </TVButton>
              ) : (
                <TVButton autoFocus variant="solid" icon={<User size="1em" />} aiLabel="立即抖音扫码登录" onSelect={onOpenLogin}>
                  抖音扫码登录
                </TVButton>
              )}
            </TVCard>
          </FocusGroup>

          {cloudPlaylists.length > 0 && (
            <Shelf id="qm-cloud-playlists" title="我的歌单与收藏">
              {cloudPlaylists.map((pl) => (
                <Poster
                  key={pl.id}
                  aspect="square"
                  image={pl.coverUrl}
                  title={pl.name}
                  subtitle={pl.trackCount ? `${pl.trackCount} 首` : pl.isLiked ? "我喜欢的音乐" : "收藏歌单"}
                  onSelect={() => onOpenCollection(pl)}
                />
              ))}
            </Shelf>
          )}

          {localStore.localLikedTracks.length > 0 && (
            <Shelf id="qm-local-liked" title="本机红心收藏">
              {localStore.localLikedTracks.map((t, idx) => (
                <Poster
                  key={t.id}
                  aspect="square"
                  image={t.coverUrl}
                  title={t.title}
                  subtitle={t.artist}
                  onSelect={() => void playAndOpen(localStore.localLikedTracks, idx, null)}
                />
              ))}
            </Shelf>
          )}

          {recentList.length > 0 && (
            <Shelf id="qm-recent-shelf" title="最近聆听">
              {recentList.map((t, idx) => (
                <Poster
                  key={t.id}
                  aspect="square"
                  image={t.coverUrl}
                  title={t.title}
                  subtitle={t.artist}
                  onSelect={() => void playAndOpen(recentList, idx, null)}
                />
              ))}
            </Shelf>
          )}

          {cloudPlaylists.length === 0 && localStore.localLikedTracks.length === 0 && recentList.length === 0 && (
            <div className="qm-empty-box t-callout t-secondary">
              <History size="1.4em" />
              <span>播放任意歌曲或点击喜欢后，你的专属音乐档案会沉淀在这里</span>
            </div>
          )}
        </div>
      )}
    </TVScrollView>
  );
};
