import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronLeft,
  Disc3,
  Heart,
  ListMusic,
  Pause,
  Play,
  Repeat,
  Repeat1,
  Shuffle,
  SkipBack,
  SkipForward,
  User
} from "lucide-react";
import {
  AudioSession,
  FocusGroup,
  ProgressBar,
  Sheet,
  TVButton,
  TVCard,
  TVListRow,
  TVScrollView,
  TVSection,
  useAppStore,
  useAudioSession,
  useAudioTime,
  useSystem
} from "@cora/sdk";
import { qishuiStore, toggleLikeQishuiTrack } from "../services/playerBridge";

interface Props {
  cloudLoggedIn: boolean;
  onOpenArtist: (artistId: string, artistName: string) => void;
  onBack: () => void;
}

function formatSec(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return "0:00";
  const s = Math.floor(sec);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

export const NowPlayingStage: React.FC<Props> = ({ cloudLoggedIn, onOpenArtist, onBack }) => {
  const { toast } = useSystem();
  const audio = useAudioSession();
  const liveTime = useAudioTime(true);
  const track = audio.currentTrack;
  const [liked] = useAppStore(qishuiStore, (s) =>
    Boolean(track && s.localLikedTracks.some((t) => t.id === track.id))
  );
  const [queueOpen, setQueueOpen] = useState(false);

  const lyricsBoxRef = useRef<HTMLDivElement | null>(null);
  const lineRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const [userScrollingLyrics, setUserScrollingLyrics] = useState(false);

  const activeLineIdx = useMemo(() => {
    const lines = audio.lyrics;
    if (!lines.length) return -1;
    let hit = -1;
    for (let i = 0; i < lines.length; i++) {
      if (liveTime + 0.12 >= lines[i].startTime) hit = i;
      else break;
    }
    return hit >= 0 ? hit : 0;
  }, [audio.lyrics, liveTime]);

  useEffect(() => {
    if (userScrollingLyrics || activeLineIdx < 0) return;
    const container = lyricsBoxRef.current;
    const el = lineRefs.current[activeLineIdx];
    if (!container || !el) return;
    const targetTop = Math.max(0, el.offsetTop - container.clientHeight * 0.42 + el.clientHeight / 2);
    if (typeof container.scrollTo === "function") {
      container.scrollTo({ top: targetTop, behavior: "smooth" });
    } else {
      container.scrollTop = targetTop;
    }
  }, [activeLineIdx, userScrollingLyrics, track?.id]);

  const pct = audio.duration > 0 ? Math.min(1, Math.max(0, liveTime / audio.duration)) : 0;
  const artistId = track?.extra?.artistId ? String(track.extra.artistId) : undefined;

  const repeatIcon =
    audio.repeatMode === "one" ? (
      <Repeat1 size="1.05em" />
    ) : audio.repeatMode === "shuffle" ? (
      <Shuffle size="1.05em" />
    ) : (
      <Repeat size="1.05em" />
    );

  const handleToggleLike = async () => {
    if (!track) return;
    const res = await toggleLikeQishuiTrack(
      {
        id: track.id,
        title: track.title,
        artist: track.artist,
        album: track.album,
        coverUrl: track.coverUrl,
        durationSec: track.durationSec,
        artistId
      },
      cloudLoggedIn
    );
    toast(res.liked ? "已加入喜欢列表" : "已取消喜欢");
  };

  if (!track) {
    return (
      <div className="qm-np-root">
        <div className="qm-np-empty">
          <Disc3 size="2.4em" />
          <div className="t-title2">当前暂无播放曲目</div>
          <div className="t-callout t-secondary">返回首页选择个性电台或任意歌曲即可开启大屏沉浸音乐舞台</div>
          <FocusGroup id="qm-np-empty-actions">
            <TVButton autoFocus icon={<ChevronLeft size="1em" />} aiLabel="返回汽水音乐首页" onSelect={onBack}>
              返回浏览
            </TVButton>
          </FocusGroup>
        </div>
      </div>
    );
  }

  return (
    <div className="qm-np-root">
      {/* Apple Music 流体渐变专辑背景 */}
      <div className="qm-np-ambient" aria-hidden>
        {track.coverUrl && (
          <>
            <img src={track.coverUrl} alt="" className="qm-np-bg-blob a" />
            <img src={track.coverUrl} alt="" className="qm-np-bg-blob b" />
          </>
        )}
        <div className="qm-np-scrim" />
      </div>

      {/* 顶部返回与来源指示 */}
      <div className="qm-np-topbar">
        <FocusGroup id="qm-np-top" className="qm-np-top-actions">
          <TVButton
            variant="plain"
            icon={<ChevronLeft size="1em" />}
            aiLabel="返回上一页（音乐在后台继续播放）"
            onSelect={onBack}
          >
            返回
          </TVButton>
        </FocusGroup>
        <div className="qm-np-source-pill t-footnote">
          <Disc3 size="0.95em" />
          <span>{audio.ownerAppName || "汽水音乐"}</span>
          {track.badge && <span className="qm-np-badge">{track.badge}</span>}
        </div>
      </div>

      {/* 主舞台：左封面信息 + 右滚动逐字歌词 */}
      <div className="qm-np-stage">
        <div className="qm-np-left">
          <div className={`qm-np-art-frame ${audio.isPlaying ? "is-playing" : "is-paused"}`}>
            {track.coverUrl ? (
              <img src={track.coverUrl} alt={track.title} />
            ) : (
              <div className="qm-np-art-fallback">
                <Disc3 size="3.5em" />
              </div>
            )}
          </div>

          <div className="qm-np-meta">
            <h1 className="qm-np-title">{track.title}</h1>
            <div className="qm-np-artist-row">
              {artistId ? (
                <TVButton
                  variant="plain"
                  icon={<User size="0.95em" />}
                  aiLabel={`查看歌手 ${track.artist}`}
                  onSelect={() => onOpenArtist(artistId, track.artist)}
                >
                  {track.artist}
                </TVButton>
              ) : (
                <span className="qm-np-artist-text">{track.artist}</span>
              )}
              {track.album && <span className="qm-np-album-text"> · {track.album}</span>}
            </div>
            {audio.error && <div className="qm-np-error t-footnote">{audio.error}</div>}
          </div>
        </div>

        {/* 右侧：Apple Music 动态逐字歌词墙 */}
        <div
          ref={lyricsBoxRef}
          className="qm-lyrics-scroll"
          data-tv-scroll="none"
          onMouseEnter={() => setUserScrollingLyrics(true)}
          onMouseLeave={() => setUserScrollingLyrics(false)}
        >
          {audio.lyricsLoading ? (
            <div className="qm-lyrics-placeholder t-headline">正在加载时间轴歌词…</div>
          ) : audio.lyrics.length === 0 ? (
            <div className="qm-lyrics-placeholder t-headline">纯音乐 · 请静享旋律</div>
          ) : (
            <FocusGroup id="qm-lyrics-lines" className="qm-lyrics-list">
              <div className="qm-lyrics-spacer" />
              {audio.lyrics.map((line, idx) => {
                const isActive = idx === activeLineIdx;
                const dist = Math.abs(idx - activeLineIdx);
                const dimCls = isActive
                  ? "is-active"
                  : dist === 1
                    ? "is-near"
                    : dist === 2
                      ? "is-mid"
                      : "is-far";

                return (
                  <TVCard
                    key={`${idx}-${line.startTime}`}
                    variant="surface"
                    padding="none"
                    scroll="nearest"
                    className={`qm-lyric-line ${dimCls}`}
                    aiLabel={`跳转歌词：${line.text}`}
                    onFocus={() => setUserScrollingLyrics(true)}
                    onSelect={() => {
                      setUserScrollingLyrics(false);
                      AudioSession.seek(line.startTime);
                    }}
                  >
                    <span
                      ref={(el) => {
                        lineRefs.current[idx] = el?.closest("button") as HTMLButtonElement | null;
                      }}
                      className="qm-lyric-main"
                    >
                      {isActive && line.words && line.words.length > 0
                        ? line.words.map((w, wi) => {
                            const lit = liveTime + 0.06 >= w.startTime;
                            return (
                              <span key={wi} className={lit ? "qm-word is-lit" : "qm-word"}>
                                {w.text}
                              </span>
                            );
                          })
                        : line.text}
                    </span>
                    {line.translation && <span className="qm-lyric-trans">{line.translation}</span>}
                  </TVCard>
                );
              })}
              <div className="qm-lyrics-spacer" />
            </FocusGroup>
          )}
        </div>
      </div>

      {/* 底部播控条 */}
      <div className="qm-np-dock">
        <div className="qm-np-progress-row">
          <span className="qm-np-time t-num">{formatSec(liveTime)}</span>
          <ProgressBar value={pct} />
          <span className="qm-np-time t-num">{formatSec(audio.duration)}</span>
        </div>

        <FocusGroup id="qm-np-controls" className="qm-np-controls">
          <TVButton
            variant={liked ? "solid" : "glass"}
            icon={<Heart size="1.05em" fill={liked ? "currentColor" : "none"} />}
            aiLabel={liked ? "取消红心喜欢" : "加入红心喜欢"}
            onSelect={() => void handleToggleLike()}
          >
            {liked ? "已喜欢" : "喜欢"}
          </TVButton>

          <div className="qm-np-transport">
            <TVButton icon={<SkipBack size="1.15em" />} aiLabel="上一首" onSelect={() => void AudioSession.prev()} />
            <TVButton
              autoFocus
              size="lg"
              variant="solid"
              icon={audio.isPlaying ? <Pause size="1.25em" /> : <Play size="1.25em" fill="currentColor" />}
              aiLabel={audio.isPlaying ? "暂停播放" : "继续播放"}
              onSelect={() => void AudioSession.togglePlay()}
            >
              {audio.isPlaying ? "暂停" : audio.isBuffering ? "缓冲中" : "播放"}
            </TVButton>
            <TVButton icon={<SkipForward size="1.15em" />} aiLabel="下一首" onSelect={() => void AudioSession.next()} />
          </div>

          <div className="qm-np-right-btns">
            <TVButton
              icon={repeatIcon}
              aiLabel={`切换循环模式，当前 ${audio.repeatMode}`}
              onSelect={() => {
                const m = AudioSession.cycleRepeatMode();
                toast(m === "one" ? "单曲循环" : m === "shuffle" ? "随机播放" : "列表循环");
              }}
            >
              {audio.repeatMode === "one" ? "单曲" : audio.repeatMode === "shuffle" ? "随机" : "循环"}
            </TVButton>
            <TVButton
              icon={<ListMusic size="1.05em" />}
              aiLabel="打开待播清单"
              onSelect={() => setQueueOpen(true)}
            >
              待播 ({audio.queue.length})
            </TVButton>
          </div>
        </FocusGroup>
      </div>

      {/* 待播清单 Sheet */}
      <Sheet
        id="qm-up-next"
        open={queueOpen}
        onClose={() => setQueueOpen(false)}
        size="tall"
        title="待播清单"
        subtitle={`共 ${audio.queue.length} 首歌曲`}
      >
        <TVScrollView className="qm-queue-scroll">
          <FocusGroup id="qm-queue-list">
            <TVSection>
              {audio.queue.map((item, idx) => (
                <TVListRow
                  key={`${item.id}-${idx}`}
                  autoFocus={idx === audio.currentIndex}
                  title={`${idx + 1}. ${item.title}`}
                  subtitle={`${item.artist}${item.album ? ` · ${item.album}` : ""}`}
                  value={formatSec(item.durationSec || 0)}
                  checked={idx === audio.currentIndex}
                  aiLabel={`播放待播第 ${idx + 1} 首：${item.title}`}
                  onSelect={() => {
                    setQueueOpen(false);
                    void AudioSession.playIndex(idx);
                  }}
                />
              ))}
            </TVSection>
          </FocusGroup>
        </TVScrollView>
      </Sheet>
    </div>
  );
};
