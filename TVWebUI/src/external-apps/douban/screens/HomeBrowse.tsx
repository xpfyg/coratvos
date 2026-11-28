import React, { useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { Bookmark, Check, Film, Flame, RefreshCw, Search, Star, Tv } from "lucide-react";
import { FocusGroup, Poster, PosterGrid, Shelf, TVButton, TVScrollView, TVTabs, ease } from "@cora/sdk";
import { MOVIE_TAGS, TV_TAGS } from "../services/doubanApi";
import type { BrowseSection, DoubanShelfRow, DoubanSubjectCard, SortMode, WatchStatus, WatchlistItem } from "../types";

interface Props {
  section: BrowseSection;
  shelves: DoubanShelfRow[];
  shelvesLoading: boolean;
  movieTag: string;
  tvTag: string;
  sortMode: SortMode;
  catalogItems: DoubanSubjectCard[];
  catalogLoading: boolean;
  top250Items: DoubanSubjectCard[];
  top250RangeStart: number;
  top250Loading: boolean;
  watchlist: WatchlistItem[];
  watchlistTab: WatchStatus;
  onChangeSection: (sec: BrowseSection) => void;
  onChangeMovieTag: (tag: string) => void;
  onChangeTvTag: (tag: string) => void;
  onChangeSort: (sort: SortMode) => void;
  onLoadMoreCatalog: () => void;
  onChangeTop250Range: (start: number) => void;
  onChangeWatchlistTab: (tab: WatchStatus) => void;
  onRefresh: () => void;
  onOpenSearch: () => void;
  onSelectSubject: (item: DoubanSubjectCard) => void;
  onFocusSubjectChange?: (item: DoubanSubjectCard | null) => void;
}

const NAV_TABS: Array<{ id: BrowseSection; label: string; icon: React.ReactNode }> = [
  { id: "featured", label: "精选", icon: <Flame size="1em" /> },
  { id: "movie", label: "选电影", icon: <Film size="1em" /> },
  { id: "tv", label: "选剧集", icon: <Tv size="1em" /> },
  { id: "top250", label: "Top 250", icon: <Star size="1em" /> },
  { id: "watchlist", label: "片单", icon: <Bookmark size="1em" /> }
];

const TOP250_RANGES = [
  { id: "0", label: "NO. 1–50", start: 0 },
  { id: "50", label: "NO. 51–100", start: 50 },
  { id: "100", label: "NO. 101–150", start: 100 },
  { id: "150", label: "NO. 151–200", start: 150 },
  { id: "200", label: "NO. 201–250", start: 200 }
];

const SORT_OPTIONS: Array<{ id: SortMode; label: string }> = [
  { id: "recommend", label: "热度" },
  { id: "rank", label: "高分" },
  { id: "time", label: "最新" }
];

export const HomeBrowse: React.FC<Props> = ({
  section,
  shelves,
  shelvesLoading,
  movieTag,
  tvTag,
  sortMode,
  catalogItems,
  catalogLoading,
  top250Items,
  top250RangeStart,
  top250Loading,
  watchlist,
  watchlistTab,
  onChangeSection,
  onChangeMovieTag,
  onChangeTvTag,
  onChangeSort,
  onLoadMoreCatalog,
  onChangeTop250Range,
  onChangeWatchlistTab,
  onRefresh,
  onOpenSearch,
  onSelectSubject,
  onFocusSubjectChange
}) => {
  const [spot, setSpot] = useState<DoubanSubjectCard | null>(null);
  const gridScrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (section === "featured" && !spot && shelves[0]?.items[0]) {
      const first = shelves[0].items[0];
      setSpot(first);
      onFocusSubjectChange?.(first);
    }
  }, [section, shelves, spot, onFocusSubjectChange]);

  useEffect(() => {
    gridScrollRef.current?.scrollTo({ top: 0 });
  }, [section, movieTag, tvTag, sortMode, top250RangeStart, watchlistTab]);

  const filteredWatchlist = useMemo(
    () =>
      watchlist
        .filter((item) => item.status === watchlistTab)
        .map(
          (w): DoubanSubjectCard => ({
            id: w.id,
            title: w.title,
            year: w.year,
            rating: w.rating,
            kind: w.kind,
            posterUrl: w.posterUrl,
            backdropUrl: w.backdropUrl,
            subtitle: w.subtitle,
            genres: w.genres,
            countries: []
          })
        ),
    [watchlist, watchlistTab]
  );

  const backdropSrc = spot?.backdropUrl || spot?.posterUrl || "";
  const isBackdropPosterOnly = !!spot && !spot.backdropUrl;

  const focusSubject = (item: DoubanSubjectCard) => {
    setSpot(item);
    onFocusSubjectChange?.(item);
  };

  const renderPoster = (item: DoubanSubjectCard, keyPrefix: string, autoFocus = false, showRankBadge = false) => {
    const badge = showRankBadge && item.rank
      ? `#${item.rank}${item.rating > 0 ? ` · ★ ${item.rating.toFixed(1)}` : ""}`
      : item.rating > 0
        ? `★ ${item.rating.toFixed(1)}`
        : item.episodesInfo || undefined;

    return (
      <Poster
        key={`${keyPrefix}-${item.id}`}
        autoFocus={autoFocus}
        aspect="poster"
        image={item.posterUrl}
        title={item.title}
        subtitle={
          [item.year, item.genres.slice(0, 2).join(" / ") || item.episodesInfo].filter(Boolean).join(" · ") ||
          item.subtitle
        }
        badge={badge}
        onFocus={() => focusSubject(item)}
        onSelect={() => onSelectSubject(item)}
      />
    );
  };

  return (
    <div className="db-root">
      <div className="db-backdrop-wrap">
        <AnimatePresence initial={false}>
          {backdropSrc && (
            <motion.img
              key={backdropSrc}
              src={backdropSrc}
              className={`db-backdrop ${isBackdropPosterOnly ? "is-poster" : ""}`}
              initial={{ opacity: 0, scale: 1.03 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.7, ease: ease.out }}
              alt=""
            />
          )}
        </AnimatePresence>
        <div className="db-ambient-glow" />
        <div className="db-scrim" />
      </div>

      <header className="db-header">
        <div className="db-brand">
          <span className="db-brand-mark">豆</span>
          <span className="t-headline">豆瓣电影</span>
        </div>

        <TVTabs id="douban-nav" items={NAV_TABS} value={section} onChange={onChangeSection} />

        <FocusGroup id="douban-tools" className="db-header-tools">
          <TVButton icon={<Search size="1em" />} aiLabel="搜索电影或剧集" onSelect={onOpenSearch}>
            搜索
          </TVButton>
          <TVButton icon={<RefreshCw size="1em" />} aiLabel="刷新豆瓣榜单" onSelect={onRefresh}>
            刷新
          </TVButton>
        </FocusGroup>
      </header>

      {section === "featured" && (
        <>
          <section className="db-spotlight">
            <AnimatePresence mode="wait" initial={false}>
              {spot && (
                <motion.div
                  key={spot.id}
                  className="db-spot-inner"
                  initial={{ opacity: 0, y: 12 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, transition: { duration: 0.14 } }}
                  transition={{ duration: 0.42, ease: ease.out }}
                >
                  <div className="db-meta-row t-caption">
                    {spot.honorTitle && (
                      <span className="db-honor-chip t-footnote">
                        {spot.rank ? `${spot.honorTitle} · No.${spot.rank}` : spot.honorTitle}
                      </span>
                    )}
                    {spot.rating > 0 && (
                      <span className="db-rating-pill">
                        <Star size="0.9em" fill="currentColor" strokeWidth={0} />
                        豆瓣 {spot.rating.toFixed(1)}
                      </span>
                    )}
                    {[spot.year, spot.countries.slice(0, 2).join(" "), spot.genres.slice(0, 3).join(" / "), spot.episodesInfo]
                      .filter(Boolean)
                      .map((meta) => (
                        <span key={meta}>{meta}</span>
                      ))}
                  </div>
                  <h1 className="db-spot-title t-title2 t-ellipsis">{spot.title}</h1>
                  {(spot.overview || spot.subtitle) && (
                    <p className="db-spot-overview t-callout t-clamp2">{spot.overview || spot.subtitle}</p>
                  )}
                </motion.div>
              )}
            </AnimatePresence>
          </section>

          {shelvesLoading && shelves.length === 0 ? (
            <div className="db-center-state">
              <div className="db-spinner" />
              <div className="t-headline">正在获取豆瓣口碑榜单…</div>
            </div>
          ) : (
            <TVScrollView maskTop className="db-shelves-scroll">
              {shelves.map((row, rowIdx) => (
                <Shelf key={row.id} id={`db-shelf-${row.id}`} title={row.title}>
                  {row.items.map((item, idx) =>
                    renderPoster(item, row.id, rowIdx === 0 && idx === 0, row.id === "movie_top250")
                  )}
                </Shelf>
              ))}
              <div className="db-rows-tail" />
            </TVScrollView>
          )}
        </>
      )}

      {(section === "movie" || section === "tv") && (
        <div className="db-catalog-wrap">
          <div className="db-filter-bar">
            <TVTabs
              id={`db-tags-${section}`}
              variant="glass"
              scroll="center"
              className="db-filter-tags"
              items={(section === "movie" ? MOVIE_TAGS : TV_TAGS).map((t) => ({ id: t, label: t }))}
              value={section === "movie" ? movieTag : tvTag}
              onChange={(tag) => (section === "movie" ? onChangeMovieTag(tag) : onChangeTvTag(tag))}
            />

            <TVTabs
              id="db-sort-group"
              variant="pill"
              items={SORT_OPTIONS}
              value={sortMode}
              onChange={onChangeSort}
            />
          </div>

          <TVScrollView ref={gridScrollRef} className="db-grid-scroll">
            {catalogLoading && catalogItems.length === 0 ? (
              <div className="db-inline-state">
                <div className="db-spinner" />
                <div className="t-callout t-secondary">正在加载分类影片…</div>
              </div>
            ) : catalogItems.length === 0 ? (
              <div className="db-inline-state">
                <div className="t-title3">暂无符合条件的条目</div>
                <TVButton autoFocus icon={<RefreshCw size="1em" />} aiLabel="重试加载" onSelect={onRefresh}>
                  重试加载
                </TVButton>
              </div>
            ) : (
              <>
                <PosterGrid id={`db-grid-${section}`} columns={6}>
                  {catalogItems.map((item, idx) => renderPoster(item, section, idx === 0))}
                </PosterGrid>
                <div className="db-grid-footer">
                  <FocusGroup id="db-load-more">
                    <TVButton
                      size="lg"
                      disabled={catalogLoading}
                      scroll="center"
                      aiLabel="加载更多影片"
                      onSelect={onLoadMoreCatalog}
                    >
                      {catalogLoading ? "加载中…" : "加载更多"}
                    </TVButton>
                  </FocusGroup>
                </div>
              </>
            )}
          </TVScrollView>
        </div>
      )}

      {section === "top250" && (
        <div className="db-catalog-wrap">
          <div className="db-filter-bar">
            <TVTabs
              id="db-top250-ranges"
              variant="glass"
              scroll="center"
              className="db-filter-tags"
              items={TOP250_RANGES.map((r) => ({ id: r.id, label: r.label }))}
              value={String(top250RangeStart)}
              onChange={(id) => onChangeTop250Range(Number(id))}
            />
          </div>

          <TVScrollView ref={gridScrollRef} className="db-grid-scroll">
            {top250Loading && top250Items.length === 0 ? (
              <div className="db-inline-state">
                <div className="db-spinner" />
                <div className="t-callout t-secondary">正在加载豆瓣电影 Top 250…</div>
              </div>
            ) : (
              <PosterGrid id="db-grid-top250" columns={6}>
                {top250Items.map((item, idx) => renderPoster(item, `top-${top250RangeStart}`, idx === 0, true))}
              </PosterGrid>
            )}
          </TVScrollView>
        </div>
      )}

      {section === "watchlist" && (
        <div className="db-catalog-wrap">
          <div className="db-filter-bar">
            <TVTabs
              id="db-watchlist-tabs"
              variant="glass"
              items={[
                {
                  id: "wish" as WatchStatus,
                  label: "想看",
                  icon: <Bookmark size="1em" />,
                  badge: watchlist.filter((w) => w.status === "wish").length
                },
                {
                  id: "watched" as WatchStatus,
                  label: "看过",
                  icon: <Check size="1em" />,
                  badge: watchlist.filter((w) => w.status === "watched").length
                }
              ]}
              value={watchlistTab}
              onChange={onChangeWatchlistTab}
            />
          </div>

          <TVScrollView ref={gridScrollRef} className="db-grid-scroll">
            {filteredWatchlist.length === 0 ? (
              <div className="db-inline-state">
                <div className="t-title3">{watchlistTab === "wish" ? "想看片单还是空的" : "还没有标记过看过的影片"}</div>
                <div className="t-callout t-secondary">在任意电影或剧集详情页按「想看」或「看过」即可加入当前家庭成员片单。</div>
                <FocusGroup id="db-watchlist-empty">
                  <TVButton
                    size="lg"
                    autoFocus
                    icon={<Flame size="1em" />}
                    aiLabel="去逛逛豆瓣热榜"
                    onSelect={() => onChangeSection("featured")}
                  >
                    去逛逛豆瓣热榜
                  </TVButton>
                </FocusGroup>
              </div>
            ) : (
              <PosterGrid id="db-grid-watchlist" columns={6}>
                {filteredWatchlist.map((item, idx) => renderPoster(item, `wl-${watchlistTab}`, idx === 0))}
              </PosterGrid>
            )}
          </TVScrollView>
        </div>
      )}
    </div>
  );
};
