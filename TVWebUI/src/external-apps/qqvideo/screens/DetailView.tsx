import React, { useEffect, useState } from "react";
import { motion } from "motion/react";
import {
  ArrowLeft,
  Bookmark,
  BookmarkCheck,
  Crown,
  Film,
  Play,
  ShieldCheck,
  Sparkles,
  Tv
} from "lucide-react";
import {
  Focusable,
  FocusGroup,
  NativeBridge,
  Poster,
  Shelf,
  Sheet,
  TVButton,
  TVCard,
  TVScrollView,
  TVTabs,
  ease,
  useBack,
  useSystem,
  type DrmAuthStatus
} from "@cora/sdk";
import type { QQCoverDetail, QQEpisodeItem, QQHistoryItem, QQMediaCard } from "../types";

interface Props {
  detail: QQCoverDetail | null;
  loading: boolean;
  episodes: QQEpisodeItem[];
  activeTabIndex: number;
  episodesLoading: boolean;
  inWatchlist: boolean;
  historyItem: QQHistoryItem | null;
  vipAuth: DrmAuthStatus;
  onOpenVipLogin: () => void;
  onSelectEpisodeTab: (idx: number) => void;
  onPlayEpisode: (ep: QQEpisodeItem, list: QQEpisodeItem[]) => void;
  onToggleWatchlist: () => void;
  onOpenCover: (card: QQMediaCard) => void;
  onSearchActor: (actorName: string) => void;
  onBack: () => void;
}

function fmtDuration(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return "";
  const mins = Math.round(sec / 60);
  if (mins >= 60) {
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    return `${h}小时${m > 0 ? `${m}分` : ""}`;
  }
  return `${Math.max(1, mins)}分钟`;
}

export const DetailView: React.FC<Props> = ({
  detail,
  loading,
  episodes,
  activeTabIndex,
  episodesLoading,
  inWatchlist,
  historyItem,
  vipAuth,
  onOpenVipLogin,
  onSelectEpisodeTab,
  onPlayEpisode,
  onToggleWatchlist,
  onOpenCover,
  onSearchActor,
  onBack
}) => {
  const { launch, setAiOpen } = useSystem();
  const [introOpen, setIntroOpen] = useState(false);

  useBack(() => {
    if (introOpen) {
      setIntroOpen(false);
      return true;
    }
    return false;
  });

  useEffect(() => {
    setIntroOpen(false);
  }, [detail?.cid]);

  if (loading && !detail) {
    return (
      <div className="qv-root">
        <div className="qv-center-state">
          <div className="qv-spinner" />
          <div className="t-headline">正在加载腾讯视频详情与选集…</div>
        </div>
      </div>
    );
  }

  if (!detail) {
    return (
      <div className="qv-root">
        <div className="qv-center-state">
          <div className="t-title3">暂时无法加载影片详情</div>
          <FocusGroup id="qv-detail-err">
            <TVButton size="lg" autoFocus icon={<ArrowLeft size="1em" />} aiLabel="返回上一页" onSelect={onBack}>
              返回
            </TVButton>
          </FocusGroup>
        </div>
      </div>
    );
  }

  const activeEpList = episodes.length > 0 ? episodes : detail.episodes;
  const resumeEp = historyItem
    ? activeEpList.find((e) => e.vid === historyItem.vid) || {
        vid: historyItem.vid,
        cid: detail.cid,
        title: historyItem.episodeTitle,
        playTitle: `${detail.title} ${historyItem.episodeTitle}`,
        subtitle: "",
        durationSec: historyItem.durationSec,
        imageUrl: detail.backdropUrl,
        isTrailer: false
      }
    : activeEpList[0] || detail.trailers[0];

  const backdropSrc = detail.backdropUrl || detail.posterUrl;
  const isBackdropPosterOnly = backdropSrc === detail.posterUrl;
  const isCompactEpisodes = activeEpList.every((e) => (e.title || "").length <= 6);
  const metaLine = [detail.typeName, detail.genres.join(" / "), detail.actors.slice(0, 4).join(" / ")]
    .filter(Boolean)
    .join(" · ");

  return (
    <div className="qv-root">
      <div className="qv-backdrop-wrap">
        {backdropSrc && (
          <motion.img
            key={backdropSrc}
            src={backdropSrc}
            className={`qv-backdrop ${isBackdropPosterOnly ? "is-poster" : ""}`}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ duration: 0.6, ease: ease.out }}
            alt=""
          />
        )}
        <div className="qv-ambient-glow" />
        <div className="qv-scrim" />
      </div>

      <TVScrollView className="qv-detail">
        <div className="qv-detail-topbar">
          <FocusGroup id="qv-detail-back-bar">
            <TVButton icon={<ArrowLeft size="1em" />} scroll="top" aiLabel="返回腾讯视频首页" onSelect={onBack}>
              返回
            </TVButton>
          </FocusGroup>

          <span className={`qv-chip t-footnote ${vipAuth.loggedIn ? "is-vip" : "is-aurora"}`}>
            <Crown size="0.9em" />
            {vipAuth.loggedIn ? "VIP 会员已授权" : "腾讯第一方原生内核"}
          </span>
        </div>

        <section className="qv-detail-hero">
          <div className="qv-detail-poster-wrap">
            {detail.posterUrl || detail.backdropUrl ? (
              <img src={detail.posterUrl || detail.backdropUrl} alt={detail.title} />
            ) : (
              <div className="tv-poster-fallback t-headline">{detail.title}</div>
            )}
          </div>

          <div className="qv-detail-info">
            <div className="qv-detail-chips">
              <span className="qv-chip is-aurora t-footnote">{detail.typeName}</span>
              {detail.updateText && <span className="qv-chip is-emerald t-footnote">{detail.updateText}</span>}
              {detail.freeCount > 0 && <span className="qv-chip is-vip t-footnote">前 {detail.freeCount} 集免费看</span>}
            </div>

            <div className="qv-detail-title-row">
              <h1 className="qv-detail-title t-title2">{detail.title}</h1>
              {detail.year && <span className="qv-detail-year t-title3">({detail.year})</span>}
            </div>

            {detail.subtitle && <div className="t-caption t-secondary">{detail.subtitle}</div>}

            <div className="qv-status-card">
              <ShieldCheck size="1.3em" style={{ color: vipAuth.loggedIn ? "#fbd996" : "#84c5ff" }} />
              <div className="qv-status-meta">
                <div className="t-callout" style={{ fontWeight: "var(--fw-semibold)" }}>
                  {vipAuth.loggedIn ? "VIP 会员正片已解锁 · 蓝光 1080P" : "极光原生 DRM 解码引擎"}
                </div>
                <div className="t-footnote t-secondary">
                  {activeEpList.length > 0 ? `共 ${activeEpList.length} 个正片分集` : "点击播放直连官方解码画布"}
                  {vipAuth.loggedIn ? " · 支持无缝续播与倍速控制" : " · 试看后可原地微信/QQ 扫码解锁整集"}
                </div>
              </div>
            </div>

            {metaLine && <div className="t-caption t-secondary">{metaLine}</div>}

            {detail.synopsis && (
              <Focusable
                as="button"
                className="qv-intro-btn"
                aiLabel="展开完整剧情简介"
                onSelect={() => setIntroOpen(true)}
              >
                <p className="t-callout t-clamp2" style={{ margin: 0 }}>
                  {detail.synopsis}
                </p>
              </Focusable>
            )}

            <FocusGroup id="qv-detail-actions" className="qv-detail-actions">
              {resumeEp && (
                <TVButton
                  size="lg"
                  autoFocus
                  scroll="top"
                  className="qv-btn-primary"
                  icon={<Play size="1em" fill="currentColor" strokeWidth={0} />}
                  aiLabel={historyItem ? `继续播放 ${historyItem.episodeTitle}` : `立即播放 ${detail.title}`}
                  onSelect={() => onPlayEpisode(resumeEp, activeEpList.length > 0 ? activeEpList : [resumeEp])}
                >
                  {historyItem ? `继续看 · ${historyItem.episodeTitle}` : "立即播放"}
                </TVButton>
              )}

              <TVButton
                size="lg"
                autoFocus={!resumeEp}
                scroll="top"
                active={inWatchlist}
                className={inWatchlist ? "qv-btn-watch-active" : undefined}
                icon={inWatchlist ? <BookmarkCheck size="1em" /> : <Bookmark size="1em" />}
                aiLabel={inWatchlist ? `取消追剧 ${detail.title}` : `加入在追片单 ${detail.title}`}
                onSelect={onToggleWatchlist}
              >
                {inWatchlist ? "已在追" : "追剧"}
              </TVButton>

              <TVButton
                size="lg"
                scroll="top"
                className="qv-btn-vip"
                icon={<Crown size="1em" />}
                aiLabel={vipAuth.loggedIn ? "管理或切换腾讯 VIP 登录账号" : "微信或 QQ 扫码登录腾讯视频 VIP"}
                onSelect={onOpenVipLogin}
              >
                {vipAuth.loggedIn ? "VIP 已授权" : "扫码登录 VIP"}
              </TVButton>

              <TVButton
                scroll="top"
                icon={<Film size="1em" />}
                aiLabel={`查看《${detail.title}》豆瓣评分与口碑短评`}
                onSelect={() => launch("douban", { route: "search", params: { query: detail.title } })}
              >
                豆瓣口碑
              </TVButton>

              <TVButton
                scroll="top"
                icon={<Sparkles size="1em" />}
                aiLabel={`让 Cora AI 介绍《${detail.title}》看点`}
                onSelect={() => {
                  setAiOpen(true);
                  void NativeBridge.ai.sendMessage(
                    `我在腾讯视频浏览《${detail.title}》（${detail.genres.join("/")}，${detail.actors.slice(0, 4).join("、")}主演），用两三句话帮我总结看点，值不值得追？`
                  );
                }}
              >
                Cora 导览
              </TVButton>
            </FocusGroup>
          </div>
        </section>

        <div className="qv-detail-sections">
          {(activeEpList.length > 0 || detail.episodeTabs.length > 0) && (
            <section className="qv-section-block">
              <div className="qv-section-head">
                <h2 className="qv-section-heading">剧集选集</h2>
                <span className="t-footnote t-secondary">{detail.updateText}</span>
              </div>

              {detail.episodeTabs.length > 1 && (
                <div className="qv-ep-tabs-wrap">
                  <TVTabs
                    id="qv-ep-tabs"
                    variant="glass"
                    scroll="center"
                    items={detail.episodeTabs.map((t, idx) => ({ id: String(idx), label: `${t.label} 集` }))}
                    value={String(activeTabIndex)}
                    onChange={(id) => onSelectEpisodeTab(Number(id))}
                  />
                </div>
              )}

              {episodesLoading ? (
                <div className="qv-inline-state">
                  <div className="qv-spinner" />
                </div>
              ) : (
                <FocusGroup id="qv-ep-grid" className={`qv-ep-grid ${isCompactEpisodes ? "" : "is-wide"}`}>
                  {activeEpList.map((ep, idx) => {
                    const isCurrent = historyItem?.vid === ep.vid;
                    return (
                      <TVCard
                        key={ep.vid}
                        variant="surface"
                        padding="sm"
                        active={isCurrent}
                        className="qv-ep-card"
                        aiLabel={`播放 ${ep.playTitle}`}
                        onSelect={() => onPlayEpisode(ep, activeEpList)}
                      >
                        <div className="qv-ep-card-head">
                          <span className="qv-ep-num">{ep.title || `第 ${idx + 1} 集`}</span>
                          {ep.badge ? (
                            <span className="qv-chip is-vip t-footnote">{ep.badge}</span>
                          ) : ep.durationSec > 0 ? (
                            <span className="qv-ep-sub" style={{ width: "auto" }}>
                              {fmtDuration(ep.durationSec)}
                            </span>
                          ) : null}
                        </div>
                        <div className="qv-ep-sub">{ep.subtitle || ep.playTitle}</div>
                      </TVCard>
                    );
                  })}
                </FocusGroup>
              )}
            </section>
          )}

          {detail.trailers.length > 0 && (
            <section className="qv-section-block">
              <h2 className="qv-section-heading" style={{ padding: "0 var(--safe-x)" }}>
                精彩花絮与预告
              </h2>
              <FocusGroup id="qv-detail-trailers" className="qv-h-scroll">
                {detail.trailers.map((tr) => (
                  <TVCard
                    key={tr.vid}
                    variant="media"
                    padding="none"
                    scroll="center"
                    className="qv-media-card"
                    aiLabel={`播放预告花絮 ${tr.playTitle}`}
                    onSelect={() => onPlayEpisode(tr, detail.trailers)}
                  >
                    {tr.imageUrl || detail.backdropUrl ? (
                      <img src={tr.imageUrl || detail.backdropUrl} alt={tr.playTitle} loading="lazy" />
                    ) : (
                      <div className="tv-poster-fallback t-caption">{tr.playTitle}</div>
                    )}
                    <span className="qv-media-badge t-footnote">
                      <Play size="0.9em" fill="currentColor" strokeWidth={0} />
                      {tr.playTitle}
                    </span>
                  </TVCard>
                ))}
              </FocusGroup>
            </section>
          )}

          {detail.actors.length > 0 && (
            <section className="qv-section-block">
              <h2 className="qv-section-heading" style={{ padding: "0 var(--safe-x)" }}>
                主创与演职员
              </h2>
              <FocusGroup id="qv-detail-actors" className="qv-h-scroll">
                {detail.actors.map((actor) => (
                  <TVCard
                    key={actor}
                    variant="surface"
                    padding="sm"
                    scroll="center"
                    className="qv-cast-card"
                    aiLabel={`搜索主演 ${actor} 的作品`}
                    onSelect={() => onSearchActor(actor)}
                  >
                    <div className="qv-cast-avatar">{actor.slice(0, 1)}</div>
                    <div className="t-caption t-ellipsis" style={{ width: "100%" }}>
                      {actor}
                    </div>
                    <div className="qv-cast-role t-footnote t-ellipsis">点击搜作品</div>
                  </TVCard>
                ))}
              </FocusGroup>
            </section>
          )}

          {detail.related.length > 0 && (
            <Shelf id="qv-detail-related" title="猜你喜欢">
              {detail.related.map((card) => (
                <Poster
                  key={card.cid}
                  aspect="poster"
                  image={card.posterUrl || card.backdropUrl}
                  title={card.title}
                  subtitle={card.episodeText || card.subtitle}
                  badge={card.badge}
                  onSelect={() => onOpenCover(card)}
                />
              ))}
            </Shelf>
          )}
        </div>
      </TVScrollView>

      <Sheet
        id="qqvideo-intro"
        open={introOpen}
        onClose={() => setIntroOpen(false)}
        title={detail.title}
        subtitle={[detail.year, detail.typeName, detail.genres.join(" / ")].filter(Boolean).join(" · ")}
      >
        <div className="qv-sheet-copy">
          <div className="t-body">{detail.synopsis}</div>
          {detail.actors.length > 0 && (
            <div className="t-caption t-secondary" style={{ display: "flex", alignItems: "center", gap: "var(--s-1)" }}>
              <Tv size="1em" />
              主演：{detail.actors.join(" / ")}
            </div>
          )}
        </div>
      </Sheet>
    </div>
  );
};
