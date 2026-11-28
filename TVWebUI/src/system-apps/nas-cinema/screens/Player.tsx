import React, { useCallback, useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { Pause, Play } from "lucide-react";
import {
  FocusGroup,
  FocusScope,
  NativeBridge,
  TVButton,
  ease,
  spring,
  useBack,
  useRemoteCommand,
  type NativePlayerTick
} from "@cora/sdk";
import { findSubtitleAtTime, type SubtitleCue } from "../services/subtitleParser";
import { episodeLabel, formatTime } from "../store";
import type { NASMediaItem, NASVideoFile } from "../types";

interface Props {
  media: NASMediaItem;
  file: NASVideoFile;
  tick: NativePlayerTick;
  cues: SubtitleCue[];
  subtitlesEnabled: boolean;
  backHandlerRef?: React.MutableRefObject<(() => boolean) | null>;
  onToggleSubtitles: () => void;
  onPlayFile: (f: NASVideoFile) => void;
  onExit: () => void;
}

const RATES = [1, 1.25, 1.5, 2];

/**
 * 透明播放器 HUD：叠在底层 AVPlayerLayer 之上。
 * 左右 ±15s，确认 播放/暂停，上 唤出信息，下 打开设置面板，返回 退出。
 */
export const Player: React.FC<Props> = ({
  media,
  file,
  tick,
  cues,
  subtitlesEnabled,
  backHandlerRef,
  onToggleSubtitles,
  onPlayFile,
  onExit
}) => {
  const [osd, setOsd] = useState(true);
  const [panel, setPanel] = useState(false);
  const [flash, setFlash] = useState<"play" | "pause" | null>(null);
  const [seekHint, setSeekHint] = useState<{ delta: number; key: number } | null>(null);
  const timer = useRef<number | null>(null);

  const reveal = useCallback((ms = 3600) => {
    setOsd(true);
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setOsd(false), ms);
  }, []);

  useEffect(() => {
    reveal(4200);
    return () => {
      if (timer.current) window.clearTimeout(timer.current);
    };
  }, [file.id, reveal]);

  // 暂停时常驻 OSD
  useEffect(() => {
    if (!tick.isPlaying && tick.isActive) setOsd(true);
    else if (tick.isPlaying) reveal(2600);
  }, [tick.isPlaying, tick.isActive, reveal]);

  const togglePlay = useCallback(() => {
    NativeBridge.player.togglePlay();
    setFlash(tick.isPlaying ? "pause" : "play");
    window.setTimeout(() => setFlash(null), 650);
    reveal();
  }, [tick.isPlaying, reveal]);

  const seek = useCallback(
    (delta: number) => {
      NativeBridge.player.seekDelta(delta);
      setSeekHint({ delta, key: Date.now() });
      reveal();
    },
    [reveal]
  );

  useRemoteCommand((cmd) => {
    if (cmd.type === "player") {
      if (cmd.action === "togglePlay") togglePlay();
      else if (cmd.action === "seekTo" && cmd.value !== undefined) {
        NativeBridge.player.seek(cmd.value);
        reveal();
      } else if (cmd.action === "seekDelta" && cmd.value !== undefined) seek(cmd.value);
      else if (cmd.action === "holdRateStart") NativeBridge.player.setHold2x(true);
      else if (cmd.action === "holdRateEnd") NativeBridge.player.setHold2x(false);
      return true;
    }
    if (cmd.type === "media") {
      if (cmd.action === "subtitle.toggle") onToggleSubtitles();
      else if (cmd.action === "drawer") setPanel((v) => !v);
      return true;
    }
    if (panel || cmd.type !== "nav") return false;
    switch (cmd.key) {
      case "left":
        seek(-15);
        return true;
      case "right":
        seek(15);
        return true;
      case "select":
        togglePlay();
        return true;
      case "up":
        reveal(4500);
        return true;
      case "down":
        NativeBridge.sound("focus");
        setPanel(true);
        return true;
    }
    return false;
  });

  useEffect(() => {
    if (!backHandlerRef) return;
    backHandlerRef.current = () => {
      if (panel) {
        setPanel(false);
        return true;
      }
      return false;
    };
    return () => {
      backHandlerRef.current = null;
    };
  }, [backHandlerRef, panel]);

  useBack(() => {
    if (panel) {
      setPanel(false);
      return;
    }
    onExit();
  }, !backHandlerRef);

  const subtitle = subtitlesEnabled
    ? findSubtitleAtTime(cues, tick.currentTime) || tick.embeddedSubtitleText || null
    : null;
  const pct = tick.duration > 0 ? Math.min(1, Math.max(0, tick.currentTime / tick.duration)) : 0;
  const idx = media.files.findIndex((f) => f.id === file.id);
  const epLabel = media.kind === "tvSeries" && media.files.length > 1 ? episodeLabel(file, idx) : null;
  const showChrome = osd || panel;

  return (
    <div
      className="nas-player"
      onMouseMove={() => reveal()}
      onClick={() => !panel && togglePlay()}
    >
      {/* 顶部信息 */}
      <AnimatePresence>
        {showChrome && (
          <motion.div
            className="player-top"
            initial={{ opacity: 0, y: -16 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -10 }}
            transition={{ duration: 0.35, ease: ease.out }}
          >
            <div className="t-caption t-secondary">
              {[epLabel, media.year, media.resolutionBadge, tick.audioOutputSummary].filter(Boolean).join("  ·  ")}
            </div>
            <div className="t-title3">{media.title}</div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* 2× 快进 */}
      <AnimatePresence>
        {tick.isBoosting2x && (
          <motion.div
            className="player-pill glass-regular t-callout"
            initial={{ opacity: 0, y: -20, scale: 0.9 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -12 }}
            transition={spring.sheet}
          >
            2× 快进中
          </motion.div>
        )}
      </AnimatePresence>

      {/* 播放 / 暂停 闪现 */}
      <AnimatePresence>
        {flash && (
          <motion.div
            key={flash}
            className="player-flash glass-thin"
            initial={{ opacity: 0, scale: 0.7 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 1.25 }}
            transition={{ duration: 0.3, ease: ease.out }}
          >
            {flash === "play" ? <Play fill="currentColor" strokeWidth={0} /> : <Pause fill="currentColor" strokeWidth={0} />}
          </motion.div>
        )}
      </AnimatePresence>

      {/* 快进提示 */}
      <AnimatePresence>
        {seekHint && (
          <motion.div
            key={seekHint.key}
            className={`player-seek t-headline ${seekHint.delta < 0 ? "is-back" : ""}`}
            initial={{ opacity: 0, x: seekHint.delta < 0 ? 20 : -20 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.25, ease: ease.out }}
            onAnimationComplete={() => window.setTimeout(() => setSeekHint((s) => (s?.key === seekHint.key ? null : s)), 450)}
          >
            {seekHint.delta > 0 ? `+${seekHint.delta}s` : `${seekHint.delta}s`}
          </motion.div>
        )}
      </AnimatePresence>

      {tick.isBuffering && tick.isActive && <div className="player-buffering nas-spinner" />}

      {tick.error && <div className="player-error glass-thick t-callout">{tick.error}</div>}

      {/* 字幕 */}
      {subtitle && (
        <motion.div
          className="player-subtitle"
          animate={{ y: showChrome ? (panel ? -360 : -150) * (window.innerWidth / 1920) : 0 }}
          transition={spring.move}
        >
          {subtitle}
        </motion.div>
      )}

      {/* 进度条 */}
      <AnimatePresence>
        {osd && !panel && (
          <motion.div
            className="player-bottom"
            initial={{ opacity: 0, y: 24 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 16 }}
            transition={{ duration: 0.35, ease: ease.out }}
            onClick={(e) => e.stopPropagation()}
          >
            <div
              className="player-track"
              onClick={(e) => {
                if (tick.duration <= 0) return;
                const r = e.currentTarget.getBoundingClientRect();
                NativeBridge.player.seek(((e.clientX - r.left) / r.width) * tick.duration);
              }}
            >
              <div className="player-track-fill" style={{ width: `${pct * 100}%` }} />
              <div className="player-track-knob" style={{ left: `${pct * 100}%` }} />
            </div>
            <div className="player-times t-caption t-num">
              <span>{formatTime(tick.currentTime)}</span>
              <span className="t-tertiary player-hint">向下轻扫：字幕、音轨与倍速</span>
              <span>-{formatTime(Math.max(0, tick.duration - tick.currentTime))}</span>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* 设置面板 */}
      <AnimatePresence>
        {panel && (
          <motion.div
            className="player-panel glass-thick"
            initial={{ y: "100%" }}
            animate={{ y: 0 }}
            exit={{ y: "100%" }}
            transition={spring.sheet}
            onClick={(e) => e.stopPropagation()}
          >
            <FocusScope id="player-panel">
              <PanelRow title="字幕">
                <TVButton active={subtitlesEnabled} autoFocus onSelect={() => !subtitlesEnabled && onToggleSubtitles()}>
                  开启
                </TVButton>
                <TVButton active={!subtitlesEnabled} onSelect={() => subtitlesEnabled && onToggleSubtitles()}>
                  关闭
                </TVButton>
              </PanelRow>
              {tick.audioTracks.length > 0 && (
                <PanelRow title="音轨">
                  {tick.audioTracks.map((t) => (
                    <TVButton key={t.id} active={tick.selectedAudioTrack === t.id} onSelect={() => NativeBridge.player.selectAudio(t.id)}>
                      {t.label}
                    </TVButton>
                  ))}
                </PanelRow>
              )}
              <PanelRow title="倍速">
                {RATES.map((r) => (
                  <TVButton key={r} active={Math.abs(tick.playbackRate - r) < 0.05} onSelect={() => NativeBridge.player.setRate(r)}>
                    {r}×
                  </TVButton>
                ))}
                <TVButton onSelect={() => NativeBridge.player.seek(0)}>从头播放</TVButton>
              </PanelRow>
              {tick.engine && (
                <PanelRow title="渲染">
                  <TVButton active onSelect={() => {}}>
                    {[
                      tick.engine === "mpv" ? "HDR 影院引擎" : "兼容引擎",
                      tick.audioOutputSummary
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </TVButton>
                </PanelRow>
              )}
              {media.files.length > 1 && (
                <PanelRow title="选集" scroll>
                  {media.files.map((f, i) => (
                    <TVButton key={f.id} active={f.id === file.id} onSelect={() => onPlayFile(f)}>
                      {episodeLabel(f, i)}
                    </TVButton>
                  ))}
                </PanelRow>
              )}
            </FocusScope>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
};

const PanelRow: React.FC<{ title: string; children: React.ReactNode; scroll?: boolean }> = ({ title, children, scroll }) => (
  <div className="panel-row">
    <div className="panel-row-title t-footnote t-secondary">{title}</div>
    <FocusGroup id={`panel-${title}`} className={`panel-row-items ${scroll ? "is-scroll" : ""}`}>
      {children}
    </FocusGroup>
  </div>
);
