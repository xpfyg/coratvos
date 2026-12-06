import React, { useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { FolderOpen, HardDrive, Plus, RefreshCw, Settings } from "lucide-react";
import {
  FocusGroup,
  NativeBridge,
  PosterGrid,
  Shelf,
  TVButton,
  TVScrollView,
  ease,
  useI18n
} from "@cora/sdk";
import { ArtworkImg } from "../components/ArtworkImg";
import { NasPoster } from "../components/NasPoster";
import { useNasI18n } from "../i18n";
import { progressOf, sortMediaItems } from "../store";
import type { NASMediaItem, NASSettings, NasTabId, WebDAVServerConfig } from "../types";

interface LibraryProps {
  activeTab: Extract<NasTabId, "home" | "movies" | "series">;
  items: NASMediaItem[];
  servers: WebDAVServerConfig[];
  settings: NASSettings;
  hasServers: boolean;
  isScanning: boolean;
  scanProgress: string;
  errorText: string | null;
  scrollTopSignal: number;
  onScrollTopChange: (scrollTop: number) => void;
  onPlayResume: (it: NASMediaItem) => void;
  onOpenDetail: (it: NASMediaItem) => void;
  onRescan: () => void;
  onOpenAddWebdav: () => void;
  onOpenSettings: () => void;
}

export const Library: React.FC<LibraryProps> = ({
  activeTab,
  items,
  servers,
  settings,
  hasServers,
  isScanning,
  scanProgress,
  errorText,
  scrollTopSignal,
  onScrollTopChange,
  onPlayResume,
  onOpenDetail,
  onRescan,
  onOpenAddWebdav,
  onOpenSettings
}) => {
  const { t } = useI18n();
  const { ta } = useNasI18n();
  const [spot, setSpot] = useState<NASMediaItem | null>(null);
  const [logoDeadId, setLogoDeadId] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (scrollTopSignal > 0 && scrollRef.current) {
      scrollRef.current.scrollTo({ top: 0, behavior: "smooth" });
    }
  }, [scrollTopSignal]);

  useEffect(() => {
    onScrollTopChange(0);
    if (scrollRef.current) {
      scrollRef.current.scrollTop = 0;
    }
  }, [activeTab, onScrollTopChange]);

  const rows = useMemo(() => {
    const resume = items.filter((i) => {
      const p = progressOf(i) ?? 0;
      return !i.watched && p > 0.01 && p < 0.96;
    });
    const recent = [...items]
      .filter((i) => i.kind !== "other")
      .sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0))
      .slice(0, 18);
    const movies = sortMediaItems(
      items.filter((i) => i.kind === "movie"),
      settings.sortBy,
      settings.sortOrder
    );
    const series = sortMediaItems(
      items.filter((i) => i.kind === "tvSeries"),
      settings.sortBy,
      settings.sortOrder
    );
    const top = [...items]
      .filter((i) => i.kind !== "other" && i.rating >= 7.5)
      .sort((a, b) => b.rating - a.rating)
      .slice(0, 20);
    const other = sortMediaItems(
      items.filter((i) => i.kind === "other"),
      settings.sortBy,
      settings.sortOrder
    );
    return { resume, recent, movies, series, top, other };
  }, [items, settings.sortBy, settings.sortOrder]);

  useEffect(() => {
    if (items.length === 0) {
      setSpot(null);
      return;
    }
    if (!spot || !items.some((i) => i.id === spot.id)) {
      setSpot(rows.resume[0] || items[0]);
    }
  }, [items, rows.resume, spot]);

  if (!hasServers) {
    return (
      <Welcome
        onOpenAddWebdav={onOpenAddWebdav}
        onOpenSettings={onOpenSettings}
      />
    );
  }

  if (items.length === 0) {
    return (
      <div className="nas-center">
        {isScanning ? (
          <>
            <div className="nas-spinner" />
            <div className="t-headline">{scanProgress || t("nas.scanning")}</div>
            <div className="t-caption t-secondary">{t("nas.scanningTip")}</div>
          </>
        ) : (
          <>
            <div className="t-title3">{t("nas.emptyTitle")}</div>
            <div className="t-callout t-secondary nas-center-copy">
              {errorText || t("nas.emptyHint")}
            </div>
            <FocusGroup id="nas-empty" className="nas-center-actions">
              <TVButton size="lg" autoFocus icon={<Settings size="1em" />} onSelect={onOpenSettings}>
                {t("nas.manageStorage")}
              </TVButton>
              <TVButton size="lg" icon={<RefreshCw size="1em" />} onSelect={onRescan}>
                {t("nas.rescan")}
              </TVButton>
            </FocusGroup>
          </>
        )}
      </div>
    );
  }

  // ---------- 电影 / 剧集 网格页 ----------
  if (activeTab === "movies" || activeTab === "series") {
    const gridItems = activeTab === "movies" ? rows.movies : rows.series;
    const heading = activeTab === "movies" ? ta("nav.movies", "电影") : ta("nav.series", "剧集");
    return (
      <div className="nas-library">
        <TVScrollView
          ref={scrollRef}
          maskTop
          className="nas-page-scroll"
          onScroll={(e) => onScrollTopChange(e.currentTarget.scrollTop)}
        >
          <div className="nas-grid-head">
            <h1 className="t-title2">{heading}</h1>
            <span className="t-callout t-secondary">{gridItems.length}</span>
          </div>
          {gridItems.length === 0 ? (
            <div className="nas-empty-sub">
              <div className="t-headline">{ta("home.emptyFilter", "当前分类暂无内容")}</div>
              <div className="t-caption t-secondary">{ta("home.emptyFilterSub")}</div>
            </div>
          ) : (
            <PosterGrid id={`nas-grid-${activeTab}`} columns={6} className="nas-grid-pad">
              {gridItems.map((it, idx) => (
                <NasPoster
                  key={it.id}
                  autoFocus={idx === 0}
                  aspect="poster"
                  image={it.posterURL}
                  fallbackImage={it.fallbackPosterURL}
                  servers={servers}
                  serverId={it.files[0]?.serverID}
                  title={it.title}
                  subtitle={[
                    it.year,
                    it.kind === "tvSeries"
                      ? `${it.files.length}${t("nas.episodesSuffix")}`
                      : it.resolutionBadge
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                  badge={it.rating > 0 ? `★ ${it.rating.toFixed(1)}` : undefined}
                  progress={progressOf(it)}
                  onSelect={() => onOpenDetail(it)}
                />
              ))}
            </PosterGrid>
          )}
          <div className="nas-rows-tail" />
        </TVScrollView>
      </div>
    );
  }

  // ---------- 主页（Spotlight + 多行横向货架） ----------
  const backdropSrc = spot?.backdropURL || spot?.posterURL;
  const fallbackBackdrop = spot?.fallbackBackdropURL || spot?.fallbackPosterURL;
  const spotServerId = spot?.files[0]?.serverID;
  const showLogo = Boolean(spot?.logoURL && logoDeadId !== spot.id);

  const renderPoster = (
    it: NASMediaItem,
    opts: { aspect: "poster" | "landscape"; autoFocus?: boolean; isResume?: boolean }
  ) => (
    <NasPoster
      key={`${opts.isResume ? "resume" : opts.aspect}-${it.id}`}
      autoFocus={opts.autoFocus}
      aspect={opts.aspect}
      image={opts.aspect === "landscape" ? it.backdropURL || it.posterURL : it.posterURL}
      fallbackImage={
        opts.aspect === "landscape"
          ? it.fallbackBackdropURL || it.fallbackPosterURL
          : it.fallbackPosterURL
      }
      servers={servers}
      serverId={it.files[0]?.serverID}
      title={it.title}
      subtitle={[
        it.year,
        it.kind === "tvSeries" ? `${it.files.length}${t("nas.episodesSuffix")}` : it.resolutionBadge
      ]
        .filter(Boolean)
        .join(" · ")}
      badge={
        opts.aspect === "poster" && it.rating > 0
          ? `★ ${it.rating.toFixed(1)}`
          : opts.isResume
            ? ta("shelf.resumeHint", "点击续播 · 长按进详情")
            : undefined
      }
      progress={progressOf(it)}
      onFocus={() => setSpot(it)}
      onSelect={() => (opts.isResume ? onPlayResume(it) : onOpenDetail(it))}
      onLongPress={opts.isResume ? () => onOpenDetail(it) : undefined}
    />
  );

  return (
    <div className="nas-library">
      <div className="nas-backdrop-wrap">
        <AnimatePresence initial={false}>
          {backdropSrc && (
            <motion.div
              key={`${spot?.id}-${backdropSrc}`}
              className={`nas-backdrop-motion`}
              initial={{ opacity: 0, scale: 1.04 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.7, ease: ease.out }}
            >
              <ArtworkImg
                src={backdropSrc}
                fallbackSrc={fallbackBackdrop}
                servers={servers}
                serverId={spotServerId}
                className={`nas-backdrop ${spot?.backdropURL ? "" : "is-poster"}`}
              />
            </motion.div>
          )}
        </AnimatePresence>
        <div className="nas-scrim" />
      </div>

      {/* 焦点条目剧照 Spotlight */}
      <section className="nas-spotlight">
        <AnimatePresence mode="wait" initial={false}>
          {spot && (
            <motion.div
              key={spot.id}
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, transition: { duration: 0.14 } }}
              transition={{ duration: 0.45, ease: ease.out }}
              className="nas-spot-inner"
              onClick={() => {
                if (rows.resume.some((r) => r.id === spot.id)) {
                  onPlayResume(spot);
                } else {
                  onOpenDetail(spot);
                }
              }}
            >
              <div className="nas-meta t-caption">
                {(spot.badges?.length ? spot.badges.slice(0, 3) : [spot.resolutionBadge])
                  .filter(Boolean)
                  .map((b) => (
                    <span key={b} className="nas-chip">
                      {b}
                    </span>
                  ))}
                {spot.rating > 0 && <span className="nas-rating">★ {spot.rating.toFixed(1)}</span>}
                {[
                  spot.year,
                  spot.genres.slice(0, 3).join(" / "),
                  spot.kind === "tvSeries" ? `${spot.files.length}${t("nas.episodesSuffix")}` : ""
                ]
                  .filter(Boolean)
                  .map((s) => (
                    <span key={s}>{s}</span>
                  ))}
              </div>
              {showLogo ? (
                <ArtworkImg
                  src={spot.logoURL}
                  fallbackSrc={spot.fallbackLogoURL}
                  servers={servers}
                  serverId={spotServerId}
                  alt={spot.title}
                  className="nas-spot-logo"
                  onFinalError={() => setLogoDeadId(spot.id)}
                />
              ) : (
                <h1 className="nas-spot-title t-title2">{spot.title}</h1>
              )}
              {spot.overview && (
                <p className="nas-spot-overview t-callout t-clamp2">
                  {spot.overview.replace(/^[\s\u3000]+/, "")}
                </p>
              )}
            </motion.div>
          )}
        </AnimatePresence>
      </section>

      {/* 内容行 */}
      <TVScrollView
        ref={scrollRef}
        maskTop
        className="nas-rows"
        onScroll={(e) => onScrollTopChange(e.currentTarget.scrollTop)}
      >
        {rows.resume.length > 0 && (
          <Shelf id="nas-resume" title={ta("shelf.resume", t("nas.rowResume"))}>
            {rows.resume.map((it, i) =>
              renderPoster(it, { aspect: "landscape", autoFocus: i === 0, isResume: true })
            )}
          </Shelf>
        )}
        {rows.recent.length > 0 && (
          <Shelf id="nas-recent" title={ta("shelf.recent", "最近添加")}>
            {rows.recent.map((it, i) =>
              renderPoster(it, { aspect: "poster", autoFocus: rows.resume.length === 0 && i === 0 })
            )}
          </Shelf>
        )}
        {rows.movies.length > 0 && (
          <Shelf id="nas-movies" title={ta("shelf.movies", t("nas.rowMovies"))}>
            {rows.movies.map((it, i) =>
              renderPoster(it, {
                aspect: "poster",
                autoFocus: rows.resume.length === 0 && rows.recent.length === 0 && i === 0
              })
            )}
          </Shelf>
        )}
        {rows.series.length > 0 && (
          <Shelf id="nas-series" title={ta("shelf.series", t("nas.rowSeries"))}>
            {rows.series.map((it, i) =>
              renderPoster(it, {
                aspect: "poster",
                autoFocus:
                  rows.resume.length === 0 &&
                  rows.recent.length === 0 &&
                  rows.movies.length === 0 &&
                  i === 0
              })
            )}
          </Shelf>
        )}
        {rows.top.length > 3 && (
          <Shelf id="nas-top" title={ta("shelf.top", t("nas.rowTop"))}>
            {rows.top.map((it) => renderPoster(it, { aspect: "landscape" }))}
          </Shelf>
        )}
        {rows.other.length > 0 && (
          <Shelf id="nas-other" title={ta("shelf.other", "其他")}>
            {rows.other.map((it, i) =>
              renderPoster(it, {
                aspect: "landscape",
                autoFocus:
                  rows.resume.length === 0 &&
                  rows.recent.length === 0 &&
                  rows.movies.length === 0 &&
                  rows.series.length === 0 &&
                  i === 0
              })
            )}
          </Shelf>
        )}
        <div className="nas-rows-tail" />
      </TVScrollView>
    </div>
  );
};

const Welcome: React.FC<{ onOpenAddWebdav: () => void; onOpenSettings: () => void }> = ({
  onOpenAddWebdav,
  onOpenSettings
}) => {
  const { t } = useI18n();
  const { ta } = useNasI18n();
  return (
    <div className="nas-center nas-welcome">
      <motion.div
        className="nas-welcome-glyph"
        initial={{ scale: 0.8, opacity: 0 }}
        animate={{ scale: 1, opacity: 1 }}
        transition={{ type: "spring", stiffness: 200, damping: 18 }}
      >
        <HardDrive strokeWidth={1.4} />
      </motion.div>
      <div className="t-title2">{t("nas.welcomeTitle")}</div>
      <div className="t-callout t-secondary nas-center-copy">{t("nas.welcomeSub")}</div>
      <FocusGroup id="nas-welcome" className="nas-center-actions">
        <TVButton variant="solid" size="lg" autoFocus icon={<Plus size="1em" />} onSelect={onOpenAddWebdav}>
          {ta("home.addWebdav", t("nas.addStorage"))}
        </TVButton>
        <TVButton
          size="lg"
          icon={<FolderOpen size="1em" />}
          onSelect={() => NativeBridge.pickLocalFolder()}
        >
          {ta("home.addLocal", "本机目录")}
        </TVButton>
        <TVButton size="lg" icon={<Settings size="1em" />} onSelect={onOpenSettings}>
          {ta("nav.settings", "设置")}
        </TVButton>
      </FocusGroup>
    </div>
  );
};
