import React, { useMemo, useState } from "react";
import {
  ArrowLeft,
  Check,
  Eye,
  EyeOff,
  Layers,
  Play,
  RotateCcw,
  Search,
  Sparkles
} from "lucide-react";
import {
  FocusGroup,
  Focusable,
  Sheet,
  TVButton,
  TVCard,
  TVScrollView,
  TVTextField
} from "@cora/sdk";
import { ArtworkImg } from "../components/ArtworkImg";
import { NasPoster } from "../components/NasPoster";
import { useNasI18n } from "../i18n";
import {
  createManualMatchOverride,
  extractMediaBadges,
  searchTMDBCandidates,
  type TMDBCandidate
} from "../services/tmdbScraper";
import {
  DEFAULT_NAS_SETTINGS,
  buildEpisodeKey,
  computeResumeSeconds,
  episodeLabel,
  formatFileSize,
  formatTime,
  isFileWatched
} from "../store";
import type {
  NASMediaItem,
  NASSettings,
  NASVideoFile,
  WatchHistory,
  WebDAVServerConfig
} from "../types";

interface MediaDetailProps {
  item: NASMediaItem;
  allItems?: NASMediaItem[];
  servers?: WebDAVServerConfig[];
  history?: WatchHistory;
  tmdbKey?: string;
  settings?: NASSettings;
  onPlayFile: (item: NASMediaItem, file: NASVideoFile, startSeconds?: number) => void;
  onToggleWatched: (item: NASMediaItem, watched: boolean) => void;
  onApplyManualMatch: (updatedItem: NASMediaItem) => void;
  onOpenSimilar: (item: NASMediaItem) => void;
  onBack: () => void;
}

export const MediaDetail: React.FC<MediaDetailProps> = ({
  item,
  allItems = [],
  servers = [],
  history = {},
  tmdbKey = "",
  settings = DEFAULT_NAS_SETTINGS,
  onPlayFile,
  onToggleWatched,
  onApplyManualMatch,
  onOpenSimilar,
  onBack
}) => {
  const { ta } = useNasI18n();
  const [logoDead, setLogoDead] = useState(false);
  const [versionOpen, setVersionOpen] = useState(false);
  const [matchOpen, setMatchOpen] = useState(false);
  const [selectedFileId, setSelectedFileId] = useState<string | null>(null);

  const seasons = useMemo(() => {
    if (item.kind !== "tvSeries") return [];
    const set = new Set<number>();
    for (const f of item.files) {
      set.add(f.seasonNumber ?? 1);
    }
    return Array.from(set).sort((a, b) => a - b);
  }, [item]);

  const activeFile = useMemo(() => {
    if (selectedFileId) {
      const explicit = item.files.find((f) => f.id === selectedFileId);
      if (explicit) return explicit;
    }
    if (item.lastPlayedFileID) {
      const last = item.files.find((f) => f.id === item.lastPlayedFileID);
      if (last) return last;
    }
    return item.files[0];
  }, [item, selectedFileId]);

  const [selectedSeason, setSelectedSeason] = useState<number>(() =>
    activeFile?.seasonNumber ?? seasons[0] ?? 1
  );

  const seasonEpisodes = useMemo(() => {
    if (item.kind !== "tvSeries") return [];
    return item.files.filter((f) => (f.seasonNumber ?? 1) === selectedSeason);
  }, [item.kind, item.files, selectedSeason]);

  const activeHist = activeFile ? history?.[activeFile.id] : undefined;
  const histResumeSec = activeFile ? computeResumeSeconds(activeFile.id, history) : 0;
  const canUseItemProgress =
    !activeHist &&
    !item.watched &&
    Boolean(item.watchProgressSeconds && item.watchProgressSeconds > 5) &&
    (item.kind !== "tvSeries" || !item.lastPlayedFileID || activeFile?.id === item.lastPlayedFileID);
  const resumeSec = histResumeSec > 0 ? histResumeSec : canUseItemProgress ? item.watchProgressSeconds || 0 : 0;
  const totalDurSec = activeHist?.dur || (canUseItemProgress ? item.watchDurationSeconds || 0 : 0);
  const remainingSec =
    resumeSec > 5 && totalDurSec > resumeSec
      ? totalDurSec - resumeSec
      : 0;

  const isAllWatched = useMemo(
    () => item.files.length > 0 && item.files.every((f) => isFileWatched(f.id, history)),
    [item.files, history]
  );

  const badges = useMemo(() => {
    const fileBadges = activeFile ? extractMediaBadges(activeFile.fileName) : [];
    return Array.from(new Set([...(item.badges || []), ...fileBadges]));
  }, [activeFile, item.badges]);

  const similarItems = useMemo(() => {
    const candidates = allItems.filter((it) => it.id !== item.id && it.kind !== "other");
    if (item.similarTmdbIDs && item.similarTmdbIDs.length > 0) {
      const idSet = new Set(item.similarTmdbIDs);
      const direct = candidates.filter((c) => c.tmdbID && idSet.has(c.tmdbID));
      if (direct.length > 0) return direct.slice(0, 12);
    }
    if (item.genres.length > 0) {
      const gSet = new Set(item.genres);
      return candidates
        .filter((c) => c.genres.some((g) => gSet.has(g)))
        .sort((a, b) => b.rating - a.rating)
        .slice(0, 12);
    }
    return [];
  }, [allItems, item]);

  const sourceLabel =
    item.metadataSource === "hybrid"
      ? ta("detail.sourceHybrid", "NFO + TMDB")
      : item.metadataSource === "nfo"
        ? ta("detail.sourceNfo", "本地 NFO")
        : item.metadataSource === "tmdb"
          ? ta("detail.sourceTmdb", "TMDB")
          : ta("detail.sourceFilename", "文件名识别");

  const backdropSrc = item.backdropURL || item.posterURL;
  const fallbackBackdrop = item.fallbackBackdropURL || item.fallbackPosterURL;
  const serverId = activeFile?.serverID || item.files[0]?.serverID;

  return (
    <div className="nas-detail">
      {/* 全幅剧照背景 */}
      <div className="nas-backdrop-wrap">
        {backdropSrc && (
          <ArtworkImg
            src={backdropSrc}
            fallbackSrc={fallbackBackdrop}
            servers={servers}
            serverId={serverId}
            className={`nas-backdrop ${item.backdropURL ? "" : "is-poster"}`}
          />
        )}
        <div className="nas-detail-scrim" />
      </div>

      <TVScrollView className="nas-detail-scroll">
        <div className="nas-detail-top-bar">
          <FocusGroup id="detail-back">
            <TVButton variant="glass" icon={<ArrowLeft size="1em" />} onSelect={onBack}>
              返回
            </TVButton>
          </FocusGroup>
        </div>

        {/* 主视觉信息区 */}
        <section className="nas-detail-hero">
          {item.logoURL && !logoDead ? (
            <ArtworkImg
              src={item.logoURL}
              fallbackSrc={item.fallbackLogoURL}
              servers={servers}
              serverId={serverId}
              alt={item.title}
              className="nas-detail-logo"
              onFinalError={() => setLogoDead(true)}
            />
          ) : (
            <h1 className="nas-detail-title t-title1">{item.title}</h1>
          )}

          {item.originalTitle && item.originalTitle !== item.title && (
            <div className="t-callout t-secondary">{item.originalTitle}</div>
          )}

          <div className="nas-meta t-caption">
            {badges.map((b) => (
              <span key={b} className="nas-chip">
                {b}
              </span>
            ))}
            {item.rating > 0 && <span className="nas-rating">★ {item.rating.toFixed(1)}</span>}
            {item.year && <span>{item.year}</span>}
            {item.runtimeMin ? <span>{ta("detail.runtimeMin", "{min} 分钟", { min: item.runtimeMin })}</span> : null}
            {item.genres.length > 0 && <span>{item.genres.slice(0, 4).join(" / ")}</span>}
            <span className="nas-source-pill">{sourceLabel}</span>
          </div>

          {item.overview && (
            <p className="nas-detail-overview t-body">{item.overview.replace(/^[\s\u3000]+/, "")}</p>
          )}

          {/* 主操作栏 */}
          <FocusGroup id="detail-actions" className="nas-detail-actions">
            {activeFile && (
              <TVButton
                variant="solid"
                size="lg"
                autoFocus
                icon={<Play size="1em" fill="currentColor" />}
                onSelect={() => onPlayFile(item, activeFile, resumeSec)}
              >
                {resumeSec > 5
                  ? remainingSec > 0
                    ? `${ta("detail.resume", "继续播放")} · ${ta("detail.remaining", "剩余 {time}", { time: formatTime(remainingSec) })}`
                    : ta("detail.resume", "继续播放")
                  : item.kind === "tvSeries"
                    ? `${ta("detail.play", "播放")} ${episodeLabel(activeFile, 0)}`
                    : ta("detail.play", "播放")}
              </TVButton>
            )}

            {activeFile && resumeSec > 5 && (
              <TVButton
                variant="glass"
                size="lg"
                icon={<RotateCcw size="1em" />}
                onSelect={() => onPlayFile(item, activeFile, 0)}
              >
                {ta("detail.restart", "从头播放")}
              </TVButton>
            )}

            <TVButton
              variant="glass"
              size="lg"
              icon={isAllWatched ? <EyeOff size="1em" /> : <Eye size="1em" />}
              onSelect={() => onToggleWatched(item, !isAllWatched)}
            >
              {isAllWatched ? ta("detail.markUnwatched", "标记未看") : ta("detail.markWatched", "标记已看")}
            </TVButton>

            {item.kind !== "tvSeries" && item.files.length > 1 && (
              <TVButton
                id="nas-detail-version-btn"
                variant="glass"
                size="lg"
                icon={<Layers size="1em" />}
                onSelect={() => setVersionOpen(true)}
              >
                {ta("detail.switchVersion", "切换版本")} ({item.files.length})
              </TVButton>
            )}

            <TVButton
              variant="glass"
              size="lg"
              icon={<Sparkles size="1em" />}
              onSelect={() => setMatchOpen(true)}
            >
              {ta("detail.fixMatch", "修正匹配")}
            </TVButton>
          </FocusGroup>
        </section>

        {/* 剧集分季与 16:9 单集剧照卡片 */}
        {item.kind === "tvSeries" && item.files.length > 0 && (
          <section className="nas-detail-section">
            <div className="nas-detail-section-head">
              <h2 className="t-headline">{ta("detail.seasons", "分季剧集")}</h2>
              {seasons.length > 1 && (
                <FocusGroup id="detail-seasons" className="nas-season-pills">
                  {seasons.map((sNum) => (
                    <TVButton
                      key={sNum}
                      active={selectedSeason === sNum}
                      onSelect={() => setSelectedSeason(sNum)}
                    >
                      {ta("detail.seasonN", "第 {n} 季", { n: sNum })}
                    </TVButton>
                  ))}
                </FocusGroup>
              )}
            </div>

            <FocusGroup id="detail-episodes" className="nas-ep-rail">
              {seasonEpisodes.map((epFile, idx) => {
                const epKey = buildEpisodeKey(epFile.seasonNumber ?? selectedSeason, epFile.episodeNumber ?? idx + 1);
                const epMeta = item.episodesMeta?.[epKey];
                const epLabel = episodeLabel(epFile, idx);
                const h = history[epFile.id];
                const watched = isFileWatched(epFile.id, history);
                const pct = h && h.dur > 0 ? Math.min(1, h.pos / h.dur) : 0;
                const stillSrc = epMeta?.stillURL || epFile.stillURL || epFile.localThumbURL || item.backdropURL || item.posterURL;
                const stillFallback = item.fallbackBackdropURL || item.fallbackPosterURL;

                return (
                  <TVCard
                    key={epFile.id}
                    variant="media"
                    padding="none"
                    className="nas-ep-card"
                    aiLabel={`${epLabel} ${epMeta?.title || epFile.episodeTitle || epFile.fileName}`}
                    onSelect={() => {
                      setSelectedFileId(epFile.id);
                      onPlayFile(item, epFile, computeResumeSeconds(epFile.id, history));
                    }}
                  >
                    <div className="nas-ep-thumb">
                      {stillSrc ? (
                        <ArtworkImg
                          src={stillSrc}
                          fallbackSrc={stillFallback}
                          servers={servers}
                          serverId={epFile.serverID}
                          alt={epMeta?.title || epFile.episodeTitle || epLabel}
                        />
                      ) : (
                        <div className="nas-ep-thumb-fallback t-caption">{epLabel}</div>
                      )}
                      <span className="nas-ep-badge t-footnote">{epLabel}</span>
                      {watched && (
                        <span className="nas-ep-watched t-footnote">
                          <Check size="0.9em" />
                          {ta("detail.watched", "已观看")}
                        </span>
                      )}
                      {pct > 0.01 && !watched && (
                        <div className="nas-ep-progress">
                          <div style={{ width: `${pct * 100}%` }} />
                        </div>
                      )}
                    </div>
                    <div className="nas-ep-body">
                      <div className="t-callout t-ellipsis">
                        {epMeta?.title || epFile.episodeTitle || epFile.fileName}
                      </div>
                      <div className="t-footnote t-secondary t-clamp2">
                        {epMeta?.overview || epFile.episodeOverview || epFile.fileName}
                      </div>
                    </div>
                  </TVCard>
                );
              })}
            </FocusGroup>
          </section>
        )}

        {/* 演职员圆形头像轨 */}
        {item.cast && item.cast.length > 0 && (
          <section className="nas-detail-section">
            <h2 className="t-headline">{ta("detail.cast", "演职员")}</h2>
            <FocusGroup id="detail-cast" className="nas-cast-rail">
              {item.cast.map((member, idx) => (
                <Focusable
                  as="button"
                  key={`${member.name}-${idx}`}
                  aiRole="card"
                  className="nas-cast-card"
                  aiLabel={member.name}
                  onSelect={() => {}}
                >
                  <div className="nas-cast-avatar">
                    {member.profileURL ? (
                      <ArtworkImg src={member.profileURL} alt={member.name} />
                    ) : (
                      <span className="t-headline">{member.name.slice(0, 1)}</span>
                    )}
                  </div>
                  <div className="t-caption t-ellipsis nas-cast-name">{member.name}</div>
                  {member.role && (
                    <div className="t-footnote t-tertiary t-ellipsis nas-cast-role">{member.role}</div>
                  )}
                </Focusable>
              ))}
            </FocusGroup>
          </section>
        )}

        {/* 同类型 / 相关推荐 */}
        {similarItems.length > 0 && (
          <section className="nas-detail-section">
            <h2 className="t-headline">{ta("detail.similar", "相关推荐")}</h2>
            <FocusGroup id="detail-similar" className="tv-shelf-row">
              {similarItems.map((sim) => (
                <NasPoster
                  key={sim.id}
                  aspect="poster"
                  image={sim.posterURL}
                  fallbackImage={sim.fallbackPosterURL}
                  servers={servers}
                  serverId={sim.files[0]?.serverID}
                  title={sim.title}
                  subtitle={sim.year}
                  badge={sim.rating > 0 ? `★ ${sim.rating.toFixed(1)}` : undefined}
                  onSelect={() => onOpenSimilar(sim)}
                />
              ))}
            </FocusGroup>
          </section>
        )}
        <div className="nas-rows-tail" />
      </TVScrollView>

      {/* 多版本选择 Sheet */}
      <Sheet
        id="nas-version-picker"
        open={versionOpen}
        onClose={() => setVersionOpen(false)}
        title={ta("detail.versionTitle", "选择播放版本")}
        subtitle={ta("detail.versionSub", "共 {count} 个可用文件", { count: item.files.length })}
      >
        <FocusGroup id="nas-version-list" className="nas-version-list">
          {item.files.map((f, idx) => {
            const fBadges = extractMediaBadges(f.fileName);
            const sizeStr = formatFileSize(f.sizeBytes);
            return (
              <TVCard
                key={f.id}
                variant="surface"
                padding="md"
                autoFocus={idx === 0}
                active={activeFile?.id === f.id}
                aiLabel={f.fileName}
                onSelect={() => {
                  setSelectedFileId(f.id);
                  setVersionOpen(false);
                  onPlayFile(item, f, computeResumeSeconds(f.id, history));
                }}
              >
                <div className="nas-version-row">
                  <div className="nas-version-info">
                    <div className="t-callout t-ellipsis">{f.fileName}</div>
                    <div className="t-footnote t-secondary">
                      {[...fBadges, sizeStr, f.parentFolder].filter(Boolean).join(" · ")}
                    </div>
                  </div>
                  <Play size="1em" />
                </div>
              </TVCard>
            );
          })}
        </FocusGroup>
      </Sheet>

      {/* 手动修正 TMDB 匹配 Sheet */}
      <ManualMatchSheet
        open={matchOpen}
        item={item}
        tmdbKey={tmdbKey}
        settings={settings}
        onClose={() => setMatchOpen(false)}
        onApply={(updated) => {
          onApplyManualMatch(updated);
          setMatchOpen(false);
        }}
      />
    </div>
  );
};

const ManualMatchSheet: React.FC<{
  open: boolean;
  item: NASMediaItem;
  tmdbKey: string;
  settings: NASSettings;
  onClose: () => void;
  onApply: (updated: NASMediaItem) => void;
}> = ({ open, item, tmdbKey, settings, onClose, onApply }) => {
  const { ta } = useNasI18n();
  const [query, setQuery] = useState(item.title);
  const [loading, setLoading] = useState(false);
  const [candidates, setCandidates] = useState<TMDBCandidate[]>([]);
  const [searched, setSearched] = useState(false);

  const runSearch = async (qStr: string) => {
    const trimmed = qStr.trim();
    if (!trimmed) return;
    setLoading(true);
    setSearched(true);
    try {
      const list = await searchTMDBCandidates(trimmed, {
        tmdbKey,
        tmdbBaseURL: settings.tmdbBaseURL,
        metadataLanguage: settings.metadataLanguage
      });
      setCandidates(list);
    } finally {
      setLoading(false);
    }
  };

  return (
    <Sheet
      id="nas-manual-match"
      open={open}
      onClose={onClose}
      size="tall"
      title={ta("detail.matchTitle", "手动匹配影片")}
      subtitle={ta("detail.matchSub", "输入片名搜索 TMDB，选中后覆盖当前海报与元数据")}
    >
      {open && (
        <div className="nas-setup">
          <FocusGroup id="nas-match-search-bar" className="nas-match-bar">
            <TVTextField
              value={query}
              onChange={setQuery}
              onSubmit={(v) => void runSearch(v)}
              placeholder={ta("detail.matchPlaceholder", "输入中文或英文片名…")}
              wide
              autoFocus
            />
            <TVButton
              variant="solid"
              icon={<Search size="1em" />}
              onSelect={() => void runSearch(query)}
            >
              {ta("detail.matchSearch", "搜索匹配")}
            </TVButton>
          </FocusGroup>

          {loading ? (
            <div className="nas-folder-state">
              <div className="nas-spinner is-small" />
              <span className="t-caption t-secondary">正在检索 TMDB…</span>
            </div>
          ) : candidates.length === 0 ? (
            searched ? (
              <div className="nas-folder-state">
                <span className="t-caption t-tertiary">
                  {ta("detail.matchEmpty", "未找到匹配的影视条目，请尝试更换关键词")}
                </span>
              </div>
            ) : null
          ) : (
            <FocusGroup id="nas-match-results" className="nas-match-list">
              {candidates.map((cand) => (
                <TVCard
                  key={`${cand.kind}-${cand.tmdbID}`}
                  variant="surface"
                  padding="sm"
                  aiLabel={`${cand.title} (${cand.year})`}
                  onSelect={async () => {
                    setLoading(true);
                    try {
                      const updated = await createManualMatchOverride(cand, item, {
                        tmdbKey,
                        tmdbBaseURL: settings.tmdbBaseURL,
                        metadataLanguage: settings.metadataLanguage
                      });
                      onApply(updated);
                    } finally {
                      setLoading(false);
                    }
                  }}
                >
                  <div className="nas-match-card">
                    {cand.posterURL && (
                      <ArtworkImg src={cand.posterURL} className="nas-match-poster" alt={cand.title} />
                    )}
                    <div className="nas-match-info">
                      <div className="t-callout">
                        {cand.title} {cand.year ? `(${cand.year})` : ""}
                      </div>
                      <div className="t-footnote t-secondary">
                        {cand.kind === "tvSeries" ? "剧集" : "电影"}
                        {cand.originalTitle ? ` · ${cand.originalTitle}` : ""}
                        {cand.rating > 0 ? ` · ★ ${cand.rating.toFixed(1)}` : ""}
                      </div>
                      {cand.overview && (
                        <div className="t-footnote t-tertiary t-clamp2">{cand.overview}</div>
                      )}
                    </div>
                  </div>
                </TVCard>
              ))}
            </FocusGroup>
          )}
        </div>
      )}
    </Sheet>
  );
};
