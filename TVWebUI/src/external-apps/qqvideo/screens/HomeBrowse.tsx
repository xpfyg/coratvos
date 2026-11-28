import React, { useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { Bookmark, Compass, Crown, Film, Flame, RefreshCw, Search, Sparkles, Trash2, Tv } from "lucide-react";
import {
  FocusGroup,
  Poster,
  PosterGrid,
  Shelf,
  TVButton,
  TVScrollView,
  TVTabs,
  ease,
  type DrmAuthStatus
} from "@cora/sdk";
import { QQ_CHANNEL_TAGS } from "../services/qqvideoApi";
import type { QQChannelFeed, QQChannelKey, QQHistoryItem, QQMediaCard, QQWatchItem } from "../types";

interface Props {
  channel: QQChannelKey;
  activeTag: string;
  feed: QQChannelFeed;
  feedLoading: boolean;
  tagItems: QQMediaCard[];
  tagLoading: boolean;
  watchlist: QQWatchItem[];
  history: QQHistoryItem[];
  mineTab: "watchlist" | "history";
  vipAuth: DrmAuthStatus;
  isInWatchlistFn: (cid: string) => boolean;
  onSelectChannel: (ch: QQChannelKey) => void;
  onSelectTag: (tag: string) => void;
  onSelectMineTab: (tab: "watchlist" | "history") => void;
  onOpenVipLogin: () => void;
  onLogoutVip: () => void;
  onOpenSearch: () => void;
  onRefresh: () => void;
  onOpenDetail: (card: QQMediaCard) => void;
  onResumeHistory: (item: QQHistoryItem) => void;
  onClearHistory: () => void;
}

type TopNavId = "choice" | "tv" | "movie" | "variety" | "explore" | "mine";

const TOP_NAV_ITEMS: Array<{ id: TopNavId; label: string; icon: React.ReactNode }> = [
  { id: "choice", label: "精选", icon: <Flame size="1em" /> },
  { id: "tv", label: "剧集", icon: <Tv size="1em" /> },
  { id: "movie", label: "电影", icon: <Film size="1em" /> },
  { id: "variety", label: "综艺", icon: <Sparkles size="1em" /> },
  { id: "explore", label: "动漫纪实", icon: <Compass size="1em" /> },
  { id: "mine", label: "片单", icon: <Bookmark size="1em" /> }
];

const EXPLORE_SUBCHANNELS: Array<{ id: "anime" | "doco" | "child"; label: string }> = [
  { id: "anime", label: "动漫" },
  { id: "doco", label: "纪录片" },
  { id: "child", label: "少儿" }
];

const VIEW_MODE_TABS: Array<{ id: "grid" | "shelves"; label: string }> = [
  { id: "grid", label: "海报墙" },
  { id: "shelves", label: "专题榜" }
];

const QQBrandPrism: React.FC = () => (
  <svg className="qv-brand-prism" viewBox="0 0 64 64" aria-hidden>
    <path d="M16 14c0-5 5-8 9-5l22 13c4 2 4 8 0 11L25 46c-4 3-9 0-9-5z" fill="#1684FC" opacity="0.95" />
    <path d="M10 24c0-5 5-8 9-5l22 13c4 2 4 8 0 11L19 56c-4 3-9 0-9-5z" fill="#20D574" opacity="0.9" />
    <path d="M22 20c0-4 5-7 9-5l20 12c4 2 4 8 0 10L31 49c-4 2-9-1-9-5z" fill="#FF8519" opacity="0.92" />
    <path d="M26 25c0-3 3-4 5-3l12 7c3 2 3 5 0 7l-12 7c-2 1-5 0-5-3z" fill="#FFFFFF" />
  </svg>
);

function mapChannelToTopNav(ch: QQChannelKey): TopNavId {
  if (ch === "anime" || ch === "doco" || ch === "child") return "explore";
  return ch;
}

export const HomeBrowse: React.FC<Props> = ({
  channel,
  activeTag,
  feed,
  feedLoading,
  tagItems,
  tagLoading,
  watchlist,
  history,
  mineTab,
  vipAuth,
  onSelectChannel,
  onSelectTag,
  onSelectMineTab,
  onOpenVipLogin,
  onLogoutVip,
  onOpenSearch,
  onRefresh,
  onOpenDetail,
  onResumeHistory,
  onClearHistory
}) => {
  const [spot, setSpot] = useState<QQMediaCard | null>(null);
  const [catalogView, setCatalogView] = useState<"grid" | "shelves">("grid");
  const gridScrollRef = useRef<HTMLDivElement>(null);

  const activeTopNav = mapChannelToTopNav(channel);
  const tags = QQ_CHANNEL_TAGS[channel] || ["全部"];

  useEffect(() => {
    const first = feed.heroes[0] || feed.shelves[0]?.items[0] || null;
    if (first && (!spot || channel === "choice")) {
      setSpot((prev) => prev || first);
    }
  }, [channel, feed, spot]);

  useEffect(() => {
    const first = feed.heroes[0] || feed.shelves[0]?.items[0] || null;
    if (first) setSpot(first);
  }, [channel]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    gridScrollRef.current?.scrollTo({ top: 0 });
  }, [channel, activeTag, catalogView, mineTab]);

  const dedupedCatalogItems = useMemo(() => {
    const seen = new Set<string>();
    const list: QQMediaCard[] = [];
    for (const h of feed.heroes) {
      if (!seen.has(h.cid)) {
        seen.add(h.cid);
        list.push(h);
      }
    }
    for (const shelf of feed.shelves) {
      for (const item of shelf.items) {
        if (!seen.has(item.cid)) {
          seen.add(item.cid);
          list.push(item);
        }
      }
    }
    return list;
  }, [feed]);

  const activeGridList = activeTag === "全部" ? dedupedCatalogItems : tagItems;
  const isExploreGroup = channel === "anime" || channel === "doco" || channel === "child";

  const backdropCard = spot || feed.heroes[0] || feed.shelves[0]?.items[0] || null;
  const backdropSrc = backdropCard?.backdropUrl || backdropCard?.posterUrl || "";
  const isBackdropPosterOnly = Boolean(backdropCard && !backdropCard.backdropUrl);

  const renderPoster = (
    item: QQMediaCard,
    keyPrefix: string,
    autoFocus = false,
    aspect: "poster" | "landscape" = "poster"
  ) => (
    <Poster
      key={`${keyPrefix}-${item.cid}`}
      autoFocus={autoFocus}
      aspect={aspect}
      image={aspect === "landscape" ? item.backdropUrl || item.posterUrl : item.posterUrl || item.backdropUrl}
      title={item.title}
      subtitle={[item.year, item.tags.slice(0, 2).join(" / ") || item.episodeText].filter(Boolean).join(" · ") || item.subtitle}
      badge={item.badge || item.episodeText}
      onFocus={() => setSpot(item)}
      onSelect={() => onOpenDetail(item)}
    />
  );

  return (
    <div className="qv-root">
      <div className="qv-backdrop-wrap">
        <AnimatePresence initial={false}>
          {backdropSrc && (
            <motion.img
              key={backdropSrc}
              src={backdropSrc}
              className={`qv-backdrop ${isBackdropPosterOnly ? "is-poster" : ""}`}
              initial={{ opacity: 0, scale: 1.03 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.7, ease: ease.out }}
              alt=""
            />
          )}
        </AnimatePresence>
        <div className="qv-ambient-glow" />
        <div className="qv-scrim" />
      </div>

      <header className="qv-header" data-tv-scroll="none">
        <div className="qv-brand">
          <span className="qv-brand-mark">
            <QQBrandPrism />
          </span>
          <span className="t-headline">腾讯视频</span>
        </div>

        <TVTabs<TopNavId>
          id="qv-channel-tabs"
          items={TOP_NAV_ITEMS}
          value={activeTopNav}
          onChange={(id) => {
            if (id === "explore") {
              onSelectChannel(isExploreGroup ? channel : "anime");
            } else {
              onSelectChannel(id);
            }
          }}
        />

        <FocusGroup id="qv-top-actions" className="qv-header-tools">
          <TVButton
            icon={<Crown size="1em" />}
            className="qv-btn-vip"
            aiLabel={vipAuth.loggedIn ? "管理腾讯视频 VIP 登录账号" : "微信或 QQ 扫码登录腾讯 VIP"}
            scroll="none"
            onSelect={onOpenVipLogin}
          >
            {vipAuth.loggedIn ? "VIP 已登录" : "VIP 登录"}
          </TVButton>
          <TVButton
            icon={<Search size="1em" />}
            aiLabel="打开腾讯视频全库搜索"
            scroll="none"
            onSelect={onOpenSearch}
          >
            搜索
          </TVButton>
          <TVButton
            icon={<RefreshCw size="1em" />}
            aiLabel="刷新当前频道推荐"
            scroll="none"
            onSelect={onRefresh}
          >
            刷新
          </TVButton>
        </FocusGroup>
      </header>

      {channel === "choice" && (
        <>
          <section className="qv-spotlight">
            <AnimatePresence mode="wait" initial={false}>
              {spot && (
                <motion.div
                  key={spot.cid}
                  className="qv-spot-inner"
                  initial={{ opacity: 0, y: 12 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, transition: { duration: 0.14 } }}
                  transition={{ duration: 0.42, ease: ease.out }}
                >
                  <div className="qv-meta-row t-caption">
                    <span className="qv-chip is-aurora t-footnote">{spot.badge || "极光热播"}</span>
                    {spot.episodeText && <span className="qv-chip is-emerald t-footnote">{spot.episodeText}</span>}
                    {[spot.typeName, spot.year, spot.area, spot.tags.slice(0, 3).join(" / ")]
                      .filter(Boolean)
                      .map((meta) => (
                        <span key={meta}>{meta}</span>
                      ))}
                  </div>
                  <h1 className="qv-spot-title t-title2 t-ellipsis">{spot.title}</h1>
                  {(spot.subtitle || spot.synopsis) && (
                    <p className="qv-spot-overview t-callout t-clamp2">{spot.subtitle || spot.synopsis}</p>
                  )}
                </motion.div>
              )}
            </AnimatePresence>
          </section>

          {feedLoading && feed.heroes.length === 0 && feed.shelves.length === 0 ? (
            <div className="qv-center-state">
              <div className="qv-spinner" />
              <div className="t-headline">正在获取腾讯视频热播榜单…</div>
            </div>
          ) : feed.shelves.length === 0 && feed.heroes.length === 0 ? (
            <div className="qv-center-state">
              <div className="t-title3">当前频道暂未加载到片单</div>
              <FocusGroup id="qv-choice-empty">
                <TVButton size="lg" autoFocus icon={<RefreshCw size="1em" />} aiLabel="重试加载" onSelect={onRefresh}>
                  重试加载
                </TVButton>
              </FocusGroup>
            </div>
          ) : (
            <TVScrollView maskTop className="qv-shelves-scroll">
              {feed.heroes.length > 0 && (
                <Shelf id="qv-shelf-heroes" title="极光重磅首推">
                  {feed.heroes.map((hero, idx) => renderPoster(hero, "hero", idx === 0, "landscape"))}
                </Shelf>
              )}
              {feed.shelves.map((shelf, sIdx) => (
                <Shelf key={shelf.id} id={`qv-shelf-${shelf.id}-${sIdx}`} title={shelf.title}>
                  {shelf.items.map((item, itemIdx) =>
                    renderPoster(item, shelf.id, feed.heroes.length === 0 && sIdx === 0 && itemIdx === 0, shelf.aspect)
                  )}
                </Shelf>
              ))}
              <div className="qv-rows-tail" />
            </TVScrollView>
          )}
        </>
      )}

      {channel !== "choice" && channel !== "mine" && (
        <div className="qv-catalog-wrap">
          <div className="qv-filter-bar">
            {tags.length > 1 ? (
              <TVTabs
                id={`qv-tags-${channel}`}
                variant="glass"
                scroll="center"
                className="qv-filter-tags"
                items={tags.map((t) => ({ id: t, label: t }))}
                value={activeTag}
                onChange={onSelectTag}
              />
            ) : (
              <div className="qv-filter-tags" />
            )}

            {isExploreGroup ? (
              <TVTabs<"anime" | "doco" | "child">
                id="qv-explore-sub"
                variant="pill"
                items={EXPLORE_SUBCHANNELS}
                value={channel}
                onChange={onSelectChannel}
              />
            ) : (
              activeTag === "全部" && (
                <TVTabs<"grid" | "shelves">
                  id="qv-view-mode"
                  variant="pill"
                  items={VIEW_MODE_TABS}
                  value={catalogView}
                  onChange={setCatalogView}
                />
              )
            )}
          </div>

          {activeTag === "全部" && !isExploreGroup && catalogView === "shelves" ? (
            <TVScrollView className="qv-shelves-subscroll">
              {feedLoading && feed.shelves.length === 0 ? (
                <div className="qv-inline-state">
                  <div className="qv-spinner" />
                  <div className="t-callout t-secondary">正在加载频道专题…</div>
                </div>
              ) : (
                feed.shelves.map((shelf, sIdx) => (
                  <Shelf key={shelf.id} id={`qv-sub-shelf-${shelf.id}-${sIdx}`} title={shelf.title}>
                    {shelf.items.map((item, itemIdx) =>
                      renderPoster(item, `${channel}-${shelf.id}`, sIdx === 0 && itemIdx === 0, shelf.aspect)
                    )}
                  </Shelf>
                ))
              )}
            </TVScrollView>
          ) : (
            <TVScrollView ref={gridScrollRef} className="qv-grid-scroll">
              {(activeTag === "全部" ? feedLoading : tagLoading) && activeGridList.length === 0 ? (
                <div className="qv-inline-state">
                  <div className="qv-spinner" />
                  <div className="t-callout t-secondary">
                    {activeTag === "全部" ? "正在连接腾讯视频片库…" : `正在筛选「${activeTag}」片单…`}
                  </div>
                </div>
              ) : activeGridList.length === 0 ? (
                <div className="qv-inline-state">
                  <div className="t-title3">暂未找到相关片源</div>
                  <FocusGroup id="qv-cat-empty">
                    <TVButton autoFocus icon={<RefreshCw size="1em" />} aiLabel="重试加载" onSelect={onRefresh}>
                      重试加载
                    </TVButton>
                  </FocusGroup>
                </div>
              ) : (
                <PosterGrid id={`qv-grid-${channel}-${activeTag}`} columns={6}>
                  {activeGridList.map((item, idx) => renderPoster(item, `${channel}-${activeTag}`, idx === 0))}
                </PosterGrid>
              )}
            </TVScrollView>
          )}
        </div>
      )}

      {channel === "mine" && (
        <div className="qv-catalog-wrap">
          <div className="qv-filter-bar">
            <TVTabs<"watchlist" | "history">
              id="qv-mine-tabs"
              variant="glass"
              items={[
                { id: "watchlist", label: "在追片单", icon: <Bookmark size="1em" />, badge: watchlist.length },
                { id: "history", label: "观看历史", icon: <Tv size="1em" />, badge: history.length }
              ]}
              value={mineTab}
              onChange={onSelectMineTab}
            />

            <FocusGroup id="qv-mine-actions" className="qv-filter-actions">
              <TVButton
                icon={<Crown size="1em" />}
                className="qv-btn-vip"
                aiLabel={vipAuth.loggedIn ? "切换腾讯视频 VIP 登录账号" : "微信或 QQ 扫码登录腾讯视频 VIP"}
                onSelect={onOpenVipLogin}
              >
                {vipAuth.loggedIn ? "扫码切换 VIP" : "扫码登录 VIP"}
              </TVButton>
              {vipAuth.loggedIn && (
                <TVButton aiLabel="退出当前腾讯视频 VIP 登录态" onSelect={onLogoutVip}>
                  退出 VIP
                </TVButton>
              )}
              {mineTab === "history" && history.length > 0 && (
                <TVButton icon={<Trash2 size="1em" />} aiLabel="清空腾讯视频观看历史" onSelect={onClearHistory}>
                  清空历史
                </TVButton>
              )}
            </FocusGroup>
          </div>

          <TVScrollView ref={gridScrollRef} className="qv-grid-scroll">
            {mineTab === "watchlist" ? (
              watchlist.length === 0 ? (
                <div className="qv-inline-state">
                  <div className="t-title3">在追片单还是空的</div>
                  <div className="t-callout t-secondary">浏览任意影片详情并点击「追剧」，即可在此同步管理。</div>
                  <FocusGroup id="qv-mine-empty-wl">
                    <TVButton
                      size="lg"
                      autoFocus
                      icon={<Flame size="1em" />}
                      aiLabel="去逛逛极光热播"
                      onSelect={() => onSelectChannel("choice")}
                    >
                      去逛逛极光热播
                    </TVButton>
                  </FocusGroup>
                </div>
              ) : (
                <PosterGrid id="qv-mine-watchlist" columns={6}>
                  {watchlist.map((item, idx) =>
                    renderPoster(
                      {
                        cid: item.cid,
                        title: item.title,
                        subtitle: item.subtitle,
                        posterUrl: item.posterUrl,
                        backdropUrl: item.backdropUrl,
                        badge: item.badge,
                        episodeText: item.episodeText,
                        typeName: item.typeName,
                        tags: []
                      },
                      "wl",
                      idx === 0
                    )
                  )}
                </PosterGrid>
              )
            ) : history.length === 0 ? (
              <div className="qv-inline-state">
                <div className="t-title3">暂无观看历史</div>
                <div className="t-callout t-secondary">开始播放影片后，系统会自动记录您的播放剧集与续播进度。</div>
                <FocusGroup id="qv-mine-empty-hist">
                  <TVButton
                    size="lg"
                    autoFocus
                    icon={<Flame size="1em" />}
                    aiLabel="去逛逛极光热播"
                    onSelect={() => onSelectChannel("choice")}
                  >
                    去逛逛极光热播
                  </TVButton>
                </FocusGroup>
              </div>
            ) : (
              <PosterGrid id="qv-mine-history" columns={6}>
                {history.map((item, idx) => (
                  <Poster
                    key={`${item.cid}-${item.vid}`}
                    autoFocus={idx === 0}
                    image={item.posterUrl || item.backdropUrl}
                    title={item.title}
                    subtitle={item.episodeTitle}
                    progress={item.durationSec > 0 ? Math.min(1, item.progressSec / item.durationSec) : undefined}
                    aspect="poster"
                    onFocus={() =>
                      setSpot({
                        cid: item.cid,
                        vid: item.vid,
                        title: item.title,
                        subtitle: item.episodeTitle,
                        posterUrl: item.posterUrl,
                        backdropUrl: item.backdropUrl,
                        tags: []
                      })
                    }
                    onSelect={() => onResumeHistory(item)}
                  />
                ))}
              </PosterGrid>
            )}
          </TVScrollView>
        </div>
      )}
    </div>
  );
};
