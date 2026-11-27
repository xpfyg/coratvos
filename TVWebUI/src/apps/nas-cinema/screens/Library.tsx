import React, { useEffect, useMemo, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { FolderOpen, HardDrive, Plus, RefreshCw, Settings2 } from "lucide-react";
import { NativeBridge, Poster, Shelf, TVButton, ease, FocusGroup } from "@cora/sdk";
import { progressOf, resolveArtworkURL } from "../store";
import type { NASMediaItem } from "../types";

interface Props {
  items: NASMediaItem[];
  hasServers: boolean;
  isScanning: boolean;
  scanProgress: string;
  errorText: string | null;
  isKidsMode?: boolean;
  overlayOpen: boolean;
  onSelect: (it: NASMediaItem) => void;
  onRescan: () => void;
  onOpenSetup: () => void;
}

export const Library: React.FC<Props> = ({
  items,
  hasServers,
  isScanning,
  scanProgress,
  errorText,
  isKidsMode,
  onSelect,
  onRescan,
  onOpenSetup
}) => {
  const [spot, setSpot] = useState<NASMediaItem | null>(null);
  const [logoFailedUrl, setLogoFailedUrl] = useState<string | null>(null);

  const rows = useMemo(() => {
    const resume = items.filter((i) => {
      const p = progressOf(i) ?? 0;
      return p > 0.01 && p < 0.97;
    });
    const movies = items.filter((i) => i.kind === "movie");
    const series = items.filter((i) => i.kind === "tvSeries");
    const top = [...items].filter((i) => i.rating >= 7.5).sort((a, b) => b.rating - a.rating).slice(0, 20);
    return { resume, movies, series, top };
  }, [items]);

  useEffect(() => {
    if (!spot && items.length > 0) setSpot(rows.resume[0] || items[0]);
  }, [items, rows.resume, spot]);

  const backdrop = resolveArtworkURL(spot?.backdropURL || spot?.posterURL);
  const spotLogo = resolveArtworkURL(spot?.logoURL);

  if (!hasServers) return <Welcome onOpenSetup={onOpenSetup} />;

  if (items.length === 0) {
    return (
      <div className="nas-center">
        {isScanning ? (
          <>
            <div className="nas-spinner" />
            <div className="t-headline">{scanProgress || "正在扫描影视库…"}</div>
            <div className="t-caption t-secondary">首次刮削可能需要一两分钟</div>
          </>
        ) : (
          <>
            <div className="t-title3">没有找到视频</div>
            <div className="t-callout t-secondary nas-center-copy">
              {errorText || "当前目录下没有 .mp4 / .mkv / .mov 文件，检查一下存储地址？"}
            </div>
            <FocusGroup id="nas-empty" className="nas-center-actions">
              <TVButton size="lg" autoFocus icon={<Settings2 />} onSelect={onOpenSetup}>
                管理存储
              </TVButton>
              <TVButton size="lg" icon={<RefreshCw />} onSelect={onRescan}>
                重新扫描
              </TVButton>
            </FocusGroup>
          </>
        )}
      </div>
    );
  }

  const posterOf = (it: NASMediaItem, aspect: "poster" | "landscape" = "poster", autoFocus = false) => (
    <Poster
      key={`${aspect}-${it.id}`}
      autoFocus={autoFocus}
      aspect={aspect}
      image={resolveArtworkURL(aspect === "landscape" ? it.backdropURL || it.posterURL : it.posterURL)}
      title={it.title}
      subtitle={[it.year, it.kind === "tvSeries" ? `${it.files.length} 集` : it.resolutionBadge].filter(Boolean).join(" · ")}
      badge={aspect === "poster" && it.rating > 0 ? `★ ${it.rating.toFixed(1)}` : undefined}
      progress={progressOf(it)}
      onFocus={() => setSpot(it)}
      onSelect={() => onSelect(it)}
    />
  );

  return (
    <div className="nas-library">
      {/* 背景：焦点条目剧照 */}
      <div className="nas-backdrop-wrap">
        <AnimatePresence initial={false}>
          {backdrop && (
            <motion.img
              key={backdrop}
              src={backdrop}
              className={`nas-backdrop ${spot?.backdropURL ? "" : "is-poster"}`}
              initial={{ opacity: 0, scale: 1.04 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.7, ease: ease.out }}
              alt=""
            />
          )}
        </AnimatePresence>
        <div className="nas-scrim" />
      </div>

      {/* 顶部：标题 + 工具 */}
      <header className="nas-header">
        <div className="nas-brand">
          <span className="t-headline">NAS 影院</span>
          <span className="t-footnote t-tertiary">{items.length} 部</span>
          {isKidsMode && <span className="nas-kids-pill t-footnote">儿童模式</span>}
          {isScanning && (
            <span className="nas-scan-chip t-footnote">
              <span className="nas-spinner is-small" />
              {scanProgress}
            </span>
          )}
        </div>
        <FocusGroup id="nas-toolbar" className="nas-toolbar">
          <TVButton icon={<RefreshCw />} onSelect={onRescan}>
            刷新
          </TVButton>
          <TVButton icon={<Settings2 />} onSelect={onOpenSetup}>
            存储
          </TVButton>
        </FocusGroup>
      </header>

      {/* 焦点条目信息 */}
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
            >
              <div className="nas-meta t-caption">
                {spot.resolutionBadge && <span className="nas-chip">{spot.resolutionBadge}</span>}
                {spot.rating > 0 && <span className="nas-rating">★ {spot.rating.toFixed(1)}</span>}
                {[spot.year, spot.genres.slice(0, 3).join(" / "), spot.kind === "tvSeries" ? `共 ${spot.files.length} 集` : ""]
                  .filter(Boolean)
                  .map((s) => (
                    <span key={s}>{s}</span>
                  ))}
              </div>
              {spotLogo && logoFailedUrl !== spotLogo ? (
                <img
                  src={spotLogo}
                  alt={spot.title}
                  className="nas-spot-logo"
                  onError={() => setLogoFailedUrl(spotLogo)}
                />
              ) : (
                <h1 className="nas-spot-title t-title2">{spot.title}</h1>
              )}
              {spot.overview && <p className="nas-spot-overview t-callout t-clamp2">{spot.overview.replace(/^[\s\u3000]+/, "")}</p>}
            </motion.div>
          )}
        </AnimatePresence>
      </section>

      {/* 内容行 */}
      <main className="nas-rows">
        {rows.resume.length > 0 && (
          <Shelf id="nas-resume" title="继续观看">
            {rows.resume.map((it, i) => posterOf(it, "landscape", i === 0))}
          </Shelf>
        )}
        {rows.movies.length > 0 && (
          <Shelf id="nas-movies" title="电影">
            {rows.movies.map((it, i) => posterOf(it, "poster", rows.resume.length === 0 && i === 0))}
          </Shelf>
        )}
        {rows.series.length > 0 && (
          <Shelf id="nas-series" title="剧集">
            {rows.series.map((it, i) => posterOf(it, "poster", rows.resume.length === 0 && rows.movies.length === 0 && i === 0))}
          </Shelf>
        )}
        {rows.top.length > 3 && (
          <Shelf id="nas-top" title="高分佳作">
            {rows.top.map((it) => posterOf(it, "landscape"))}
          </Shelf>
        )}
        <div className="nas-rows-tail" />
      </main>
    </div>
  );
};

const Welcome: React.FC<{ onOpenSetup: () => void }> = ({ onOpenSetup }) => (
  <div className="nas-center nas-welcome">
    <motion.div
      className="nas-welcome-glyph"
      initial={{ scale: 0.8, opacity: 0 }}
      animate={{ scale: 1, opacity: 1 }}
      transition={{ type: "spring", stiffness: 200, damping: 18 }}
    >
      <HardDrive strokeWidth={1.4} />
    </motion.div>
    <div className="t-title2">连接你的影视库</div>
    <div className="t-callout t-secondary nas-center-copy">
      支持群晖、极空间、飞牛、绿联、AList 等 WebDAV 服务，也可以直接选择这台 Mac 上的文件夹。
    </div>
    <FocusGroup id="nas-welcome" className="nas-center-actions">
      <TVButton size="lg" autoFocus icon={<Plus />} onSelect={onOpenSetup}>
        添加 WebDAV
      </TVButton>
      <TVButton size="lg" icon={<FolderOpen />} onSelect={() => NativeBridge.pickLocalFolder()}>
        选择本机文件夹
      </TVButton>
    </FocusGroup>
    <div className="t-footnote t-tertiary">也可以在 iPhone 遥控器里输入 WebDAV 地址</div>
  </div>
);
