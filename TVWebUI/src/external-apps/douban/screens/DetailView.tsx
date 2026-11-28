import React, { useEffect, useState } from "react";
import { motion } from "motion/react";
import {
  ArrowLeft,
  Bookmark,
  BookmarkCheck,
  Check,
  Film,
  HardDrive,
  MessageSquareQuote,
  Play,
  Sparkles,
  Star,
  ThumbsUp,
  Tv,
  User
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
  ease,
  useBack,
  useSystem
} from "@cora/sdk";
import { buildPlatformLinks, findNasMatch } from "../services/store";
import type {
  DoubanComment,
  DoubanSubjectCard,
  DoubanSubjectDetail,
  DoubanTrailer,
  NasMatchedItem,
  WatchStatus
} from "../types";
import { StillViewerOverlay, TrailerOverlay } from "./TrailerOverlay";

interface Props {
  detail: DoubanSubjectDetail | null;
  loading: boolean;
  errorText: string | null;
  watchStatus: WatchStatus | null;
  externalTrailer: DoubanTrailer | null;
  onCloseExternalTrailer: () => void;
  onToggleWatchStatus: (status: WatchStatus) => void;
  onOpenSubject: (item: Pick<DoubanSubjectCard, "id" | "kind">) => void;
  onBack: () => void;
}

export const DetailView: React.FC<Props> = ({
  detail,
  loading,
  errorText,
  watchStatus,
  externalTrailer,
  onCloseExternalTrailer,
  onToggleWatchStatus,
  onOpenSubject,
  onBack
}) => {
  const { launch, setAiOpen, toast } = useSystem();
  const [nasMatch, setNasMatch] = useState<NasMatchedItem | null>(null);
  const [introOpen, setIntroOpen] = useState(false);
  const [activeComment, setActiveComment] = useState<DoubanComment | null>(null);
  const [trailerIdx, setTrailerIdx] = useState<number | null>(null);
  const [activeStill, setActiveStill] = useState<string | null>(null);

  useBack(() => {
    if (externalTrailer) {
      onCloseExternalTrailer();
      return true;
    }
    if (trailerIdx !== null) {
      setTrailerIdx(null);
      return true;
    }
    if (activeStill) {
      setActiveStill(null);
      return true;
    }
    return false;
  });

  useEffect(() => {
    setNasMatch(null);
    setIntroOpen(false);
    setActiveComment(null);
    setTrailerIdx(null);
    setActiveStill(null);
    if (!detail) return;
    let alive = true;
    void findNasMatch(detail.title, detail.originalTitle, detail.year).then((hit) => {
      if (alive) setNasMatch(hit);
    });
    return () => {
      alive = false;
    };
  }, [detail]);

  if (loading && !detail) {
    return (
      <div className="db-root">
        <div className="db-center-state">
          <div className="db-spinner" />
          <div className="t-headline">正在加载豆瓣电影档案…</div>
        </div>
      </div>
    );
  }

  if (!detail) {
    return (
      <div className="db-root">
        <div className="db-center-state">
          <div className="t-title3">暂时无法加载影片详情</div>
          <div className="t-callout t-secondary">{errorText || "请检查网络连接后重试"}</div>
          <FocusGroup id="db-detail-err">
            <TVButton size="lg" autoFocus icon={<ArrowLeft size="1em" />} aiLabel="返回上一页" onSelect={onBack}>
              返回
            </TVButton>
          </FocusGroup>
        </div>
      </div>
    );
  }

  const platformLinks = buildPlatformLinks(detail.title, detail.vendors);
  const fullStars = Math.round(detail.rating / 2);
  const metaParts = [
    detail.countries.join(" / "),
    detail.genres.join(" / "),
    detail.durations[0] || (detail.episodesCount > 0 ? `共 ${detail.episodesCount} 集` : ""),
    detail.pubdates[0] || detail.year
  ].filter(Boolean);

  const activeTrailerList = detail.trailers;

  return (
    <div className="db-root">
      <div className="db-backdrop-wrap">
        {(detail.backdropUrl || detail.posterUrl) && (
          <motion.img
            key={detail.backdropUrl || detail.posterUrl}
            src={detail.backdropUrl || detail.posterUrl}
            className={`db-backdrop ${detail.backdropUrl === detail.posterUrl ? "is-poster" : ""}`}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ duration: 0.6, ease: ease.out }}
            alt=""
          />
        )}
        <div className="db-scrim" />
      </div>

      <TVScrollView className="db-detail">
        <div className="db-detail-topbar">
          <FocusGroup id="db-detail-top-nav">
            <TVButton icon={<ArrowLeft size="1em" />} scroll="top" aiLabel="返回上一页" onSelect={onBack}>
              返回
            </TVButton>
          </FocusGroup>
        </div>

        <section className="db-detail-hero">
          <div className="db-detail-poster-wrap">
            {detail.posterUrl ? (
              <img src={detail.posterUrl} alt={detail.title} />
            ) : (
              <div className="tv-poster-fallback t-headline">{detail.title}</div>
            )}
          </div>

          <div className="db-detail-info">
            {detail.honorTitles.length > 0 && (
              <div className="db-detail-honors">
                {detail.honorTitles.slice(0, 3).map((h) => (
                  <span key={h} className="db-honor-chip t-footnote">
                    {h}
                  </span>
                ))}
              </div>
            )}

            <div className="db-detail-title-row">
              <h1 className="db-detail-title t-title2">{detail.title}</h1>
              {detail.year && <span className="db-detail-orig t-title3">({detail.year})</span>}
            </div>

            {detail.originalTitle && detail.originalTitle !== detail.title && (
              <div className="t-caption t-secondary">{detail.originalTitle}</div>
            )}

            <div className="db-score-card">
              <span className="db-score-num">{detail.rating > 0 ? detail.rating.toFixed(1) : "暂无"}</span>
              <div className="db-score-meta">
                <div className="db-stars-row">
                  {[0, 1, 2, 3, 4].map((idx) => (
                    <Star
                      key={idx}
                      size="0.9em"
                      fill={idx < fullStars ? "currentColor" : "none"}
                      opacity={idx < fullStars ? 1 : 0.3}
                    />
                  ))}
                  <span className="t-footnote t-secondary">豆瓣评分</span>
                </div>
                <span className="t-footnote t-tertiary">
                  {detail.ratingCount > 0
                    ? `${detail.ratingCount >= 10000 ? `${(detail.ratingCount / 10000).toFixed(1)}万` : detail.ratingCount} 人评价`
                    : "尚未开分"}
                </span>
              </div>
            </div>

            {metaParts.length > 0 && <div className="t-caption t-secondary">{metaParts.join(" · ")}</div>}

            {detail.intro && (
              <Focusable
                as="button"
                className="db-intro-btn"
                aiLabel="展开完整剧情简介"
                onSelect={() => setIntroOpen(true)}
              >
                <p className="t-callout t-clamp2" style={{ margin: 0 }}>
                  {detail.intro}
                </p>
              </Focusable>
            )}

            {detail.vendors.length > 0 && (
              <div className="db-vendor-strip t-footnote">
                <span>在线正版片源：</span>
                {detail.vendors.slice(0, 4).map((v) => (
                  <span key={v.id} className="db-vendor-tag">
                    {v.title}
                    {v.paymentDesc ? ` · ${v.paymentDesc}` : ""}
                  </span>
                ))}
              </div>
            )}

            <FocusGroup id="db-detail-actions" className="db-detail-actions">
              {nasMatch && (
                <TVButton
                  size="lg"
                  autoFocus
                  scroll="top"
                  className="db-btn-nas"
                  icon={<HardDrive size="1em" />}
                  aiLabel={`在 NAS 影院播放 ${nasMatch.title}`}
                  onSelect={() => {
                    toast(`正在打开 NAS 影院：${nasMatch.title}`);
                    launch("nas-cinema", { route: "play", params: { itemId: nasMatch.id } });
                  }}
                >
                  NAS 影院播放{nasMatch.resolutionBadge ? ` · ${nasMatch.resolutionBadge}` : ""}
                </TVButton>
              )}

              {activeTrailerList.length > 0 && (
                <TVButton
                  size="lg"
                  autoFocus={!nasMatch}
                  scroll="top"
                  icon={<Play size="1em" fill="currentColor" strokeWidth={0} />}
                  aiLabel="播放官方预告片"
                  onSelect={() => setTrailerIdx(0)}
                >
                  播放预告片
                </TVButton>
              )}

              <TVButton
                size="lg"
                autoFocus={!nasMatch && activeTrailerList.length === 0}
                scroll="top"
                active={watchStatus === "wish"}
                className={watchStatus === "wish" ? "db-btn-wish-active" : undefined}
                icon={watchStatus === "wish" ? <BookmarkCheck size="1em" /> : <Bookmark size="1em" />}
                aiLabel={watchStatus === "wish" ? "取消想看" : "加入想看片单"}
                onSelect={() => onToggleWatchStatus("wish")}
              >
                {watchStatus === "wish" ? "已想看" : "想看"}
              </TVButton>

              <TVButton
                size="lg"
                scroll="top"
                active={watchStatus === "watched"}
                icon={<Check size="1em" />}
                aiLabel={watchStatus === "watched" ? "取消看过" : "标记为看过"}
                onSelect={() => onToggleWatchStatus("watched")}
              >
                {watchStatus === "watched" ? "已看过" : "看过"}
              </TVButton>

              {platformLinks.slice(0, 3).map((link) => (
                <TVButton
                  key={link.appId}
                  scroll="top"
                  icon={<Tv size="1em" />}
                  aiLabel={link.label}
                  onSelect={() => {
                    toast(`正在联动 ${link.label}…`);
                    launch(link.appId, { route: "search", params: { query: detail.title, url: link.searchUrl } });
                  }}
                >
                  {link.label}
                </TVButton>
              ))}

              <TVButton
                scroll="top"
                icon={<Sparkles size="1em" />}
                aiLabel="让 Cora 解读这部影片的口碑和看点"
                onSelect={() => {
                  setAiOpen(true);
                  void NativeBridge.ai.sendMessage(
                    `结合豆瓣评分（${detail.rating > 0 ? detail.rating.toFixed(1) : "暂无"}分）和热评，用两三句话帮我点评一下《${detail.title}》值不值得看、最大看点是什么？`
                  );
                }}
              >
                Cora 影评解读
              </TVButton>
            </FocusGroup>
          </div>
        </section>

        <div className="db-detail-sections">
          {detail.cast.length > 0 && (
            <section className="db-section-block">
              <h2 className="db-section-heading">导演与演职员</h2>
              <FocusGroup id="db-detail-cast" className="db-h-scroll">
                {detail.cast.map((member) => (
                  <TVCard
                    key={`${member.id}-${member.name}`}
                    variant="surface"
                    padding="sm"
                    scroll="center"
                    className="db-cast-card"
                    aiLabel={`${member.name} ${member.role}`}
                    onSelect={() => toast(`${member.name} · ${member.role || "演职员"}`)}
                  >
                    <div className="db-cast-avatar">
                      {member.avatarUrl ? (
                        <img src={member.avatarUrl} alt={member.name} loading="lazy" />
                      ) : (
                        <User size="1.5em" />
                      )}
                    </div>
                    <div className="t-caption t-ellipsis" style={{ width: "100%" }}>
                      {member.name}
                    </div>
                    <div className="db-cast-role t-footnote t-ellipsis">{member.role || "演员"}</div>
                  </TVCard>
                ))}
              </FocusGroup>
            </section>
          )}

          {(activeTrailerList.length > 0 || detail.stills.length > 0) && (
            <section className="db-section-block">
              <h2 className="db-section-heading">预告与剧照</h2>
              <FocusGroup id="db-detail-media" className="db-h-scroll">
                {activeTrailerList.map((tr, idx) => (
                  <TVCard
                    key={`tr-${tr.id}`}
                    variant="media"
                    padding="none"
                    scroll="center"
                    className="db-media-card"
                    aiLabel={`播放预告片 ${tr.title}`}
                    onSelect={() => setTrailerIdx(idx)}
                  >
                    {tr.coverUrl ? (
                      <img src={tr.coverUrl} alt={tr.title} loading="lazy" />
                    ) : (
                      <div className="tv-poster-fallback t-caption">{tr.title}</div>
                    )}
                    <span className="db-media-badge t-footnote">
                      <Play size="0.9em" fill="currentColor" strokeWidth={0} />
                      {tr.title} {tr.runtime ? `· ${tr.runtime}` : ""}
                    </span>
                  </TVCard>
                ))}
                {detail.stills.map((url, idx) => (
                  <TVCard
                    key={`still-${idx}`}
                    variant="media"
                    padding="none"
                    scroll="center"
                    className="db-media-card"
                    aiLabel={`查看大图剧照 ${idx + 1}`}
                    onSelect={() => setActiveStill(url)}
                  >
                    <img src={url} alt={`${detail.title} 剧照 ${idx + 1}`} loading="lazy" />
                    <span className="db-media-badge t-footnote">
                      <Film size="0.9em" />
                      高清剧照
                    </span>
                  </TVCard>
                ))}
              </FocusGroup>
            </section>
          )}

          {detail.comments.length > 0 && (
            <section className="db-section-block">
              <h2 className="db-section-heading">豆瓣精选短评</h2>
              <FocusGroup id="db-detail-comments" className="db-h-scroll">
                {detail.comments.map((cmt) => (
                  <TVCard
                    key={cmt.id}
                    variant="surface"
                    padding="md"
                    scroll="center"
                    className="db-comment-card"
                    aiLabel={`查看 ${cmt.author} 的豆瓣短评`}
                    onSelect={() => setActiveComment(cmt)}
                  >
                    <div className="db-comment-head">
                      <div className="db-comment-author">
                        <div className="db-comment-avatar">
                          {cmt.avatarUrl && <img src={cmt.avatarUrl} alt={cmt.author} loading="lazy" />}
                        </div>
                        <span className="t-caption t-ellipsis">{cmt.author}</span>
                      </div>
                      {cmt.rating > 0 && (
                        <span className="db-rating-pill t-footnote">
                          <Star size="0.85em" fill="currentColor" strokeWidth={0} />
                          {cmt.rating} 星
                        </span>
                      )}
                    </div>
                    <p className="db-comment-body t-body">{cmt.content}</p>
                    <div className="db-comment-foot t-footnote">
                      <span>
                        {cmt.createTime}
                        {cmt.location ? ` · ${cmt.location}` : ""}
                      </span>
                      <span style={{ display: "inline-flex", alignItems: "center", gap: "0.35em" }}>
                        <ThumbsUp size="0.9em" />
                        {cmt.voteCount}
                      </span>
                    </div>
                  </TVCard>
                ))}
              </FocusGroup>
            </section>
          )}

          {detail.recommendations.length > 0 && (
            <Shelf id="db-detail-recs" title="喜欢这部作品的人也喜欢">
              {detail.recommendations.map((rec) => (
                <Poster
                  key={`rec-${rec.id}`}
                  aspect="poster"
                  image={rec.posterUrl}
                  title={rec.title}
                  subtitle={rec.year || rec.subtitle}
                  badge={rec.rating > 0 ? `★ ${rec.rating.toFixed(1)}` : undefined}
                  onSelect={() => onOpenSubject({ id: rec.id, kind: rec.kind })}
                />
              ))}
            </Shelf>
          )}
        </div>
      </TVScrollView>

      <Sheet
        id="db-intro-sheet"
        open={introOpen}
        onClose={() => setIntroOpen(false)}
        title={detail.title}
        subtitle={[detail.originalTitle, detail.aka.slice(0, 3).join(" / ")].filter(Boolean).join(" · ")}
      >
        <div className="db-sheet-copy">
          <div className="t-body">{detail.intro}</div>
          {detail.directors.length > 0 && (
            <div className="t-caption t-secondary">导演：{detail.directors.join(" / ")}</div>
          )}
          {detail.actors.length > 0 && (
            <div className="t-caption t-secondary">主演：{detail.actors.slice(0, 8).join(" / ")}</div>
          )}
        </div>
      </Sheet>

      <Sheet
        id="db-comment-sheet"
        open={!!activeComment}
        onClose={() => setActiveComment(null)}
        title={activeComment ? `${activeComment.author} 的豆瓣短评` : ""}
        subtitle={activeComment ? `${activeComment.createTime}${activeComment.location ? ` · ${activeComment.location}` : ""}` : ""}
      >
        {activeComment && (
          <div className="db-sheet-copy">
            <div className="t-body" style={{ display: "flex", gap: "0.6em", alignItems: "flex-start" }}>
              <MessageSquareQuote size="1.2em" style={{ flexShrink: 0, marginTop: "0.2em" }} />
              <span>{activeComment.content}</span>
            </div>
          </div>
        )}
      </Sheet>

      {(externalTrailer || (trailerIdx !== null && activeTrailerList[trailerIdx])) && (
        <TrailerOverlay
          title={detail.title}
          trailers={externalTrailer ? [externalTrailer] : activeTrailerList}
          initialIndex={externalTrailer ? 0 : (trailerIdx ?? 0)}
          onClose={() => {
            setTrailerIdx(null);
            onCloseExternalTrailer();
          }}
        />
      )}

      {activeStill && <StillViewerOverlay imageUrl={activeStill} title={detail.title} onClose={() => setActiveStill(null)} />}
    </div>
  );
};
