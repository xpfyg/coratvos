import React, { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  ArrowLeft,
  Captions,
  ChevronDown,
  FastForward,
  Gauge,
  Pause,
  Play,
  Rewind,
  RotateCcw,
  SkipForward,
  SlidersHorizontal,
  Volume2,
  X
} from "lucide-react";
import { useIsAppActive } from "../system/apps/AppHost";
import {
  isNativeHost,
  NativeBridge,
  type DrmMediaRequest,
  type NativeAudioFilterOptions,
  type NativeAudioTrack,
  type NativePlayerTick,
  type NativePlayerTrack,
  type OpenPlayerOptions
} from "../system/bridge/nativeBridge";
import { FocusEngine } from "../system/focus/FocusEngine";
import { FocusGroup, FocusScope, useFocusable } from "../system/focus/react";
import { InputRouter } from "../system/input/InputRouter";
import { useI18n } from "../system/i18n";
import { spring } from "../system/motion/tokens";
import { AudioSession } from "./audio";
import {
  ProgressBar,
  TVButton,
  TVCard,
  TVListRow,
  TVScrollView,
  TVSection,
  TVTabs,
  TVToggleRow,
  type TVTabItem
} from "./components";
import { acquireUnderlaySurface } from "./drm";
import { useBack, useRemoteCommand, useRemoteProfile } from "./hooks";
import {
  clampPlayerTime,
  computeNextEpisodeCountdown,
  createInitialPlayerState,
  formatPlayerTime,
  reduceHold2x,
  reducePlayerBack,
  reducePlayerLeftRight,
  reducePlayerSelect,
  reduceTempSubTick,
  type PlayerControllerState,
  type PlayerDrawerTabId
} from "./playerControllerState";

export interface PlaybackProgressOptions {
  mediaKey: string;
  intervalMs?: number;
  minPositionSec?: number;
  minDeltaSec?: number;
  onSave?: (currentSec: number, durationSec: number) => void;
}

export interface ProgressTrackerInstance {
  setMediaKey: (nextKey: string) => void;
  updateMetrics: (posSec: number, durSec: number) => void;
  flush: () => boolean;
}

/**
 * 纯状态节流器：按媒体 key 追踪播放位置，过滤微抖动并确保切换媒体时重置基线。
 */
export function createProgressTracker(opts: {
  mediaKey: string;
  minPositionSec?: number;
  minDeltaSec?: number;
  onSave: (pos: number, dur: number) => void;
}): ProgressTrackerInstance {
  let key = opts.mediaKey;
  let lastSavedSec = 0;
  let currentSec = 0;
  let durationSec = 0;
  const minPos = opts.minPositionSec ?? 1;
  const minDelta = opts.minDeltaSec ?? 2;

  return {
    setMediaKey(nextKey: string) {
      if (nextKey !== key) {
        key = nextKey;
        lastSavedSec = 0;
        currentSec = 0;
        durationSec = 0;
      }
    },
    updateMetrics(posSec: number, durSec: number) {
      if (Number.isFinite(posSec) && posSec >= 0) currentSec = posSec;
      if (Number.isFinite(durSec) && durSec >= 0) durationSec = durSec;
    },
    flush() {
      if (currentSec < minPos) return false;
      if (Math.abs(currentSec - lastSavedSec) < minDelta) return false;
      lastSavedSec = currentSec;
      opts.onSave(currentSec, durationSec);
      return true;
    }
  };
}

/**
 * 标准播放进度持久化 Hook：
 * 内部通过 Ref 隔离 `onSave` 回调，严禁把外部回调放进 `useEffect` 依赖，从根源杜绝状态写入导致的同步死循环。
 */
export function usePlaybackProgress(options: PlaybackProgressOptions): {
  reportMetrics: (currentSec: number, durationSec: number) => void;
  flushNow: () => void;
} {
  const onSaveRef = useRef(options.onSave);
  onSaveRef.current = options.onSave;

  const trackerRef = useRef<ProgressTrackerInstance | null>(null);
  if (!trackerRef.current) {
    trackerRef.current = createProgressTracker({
      mediaKey: options.mediaKey,
      minPositionSec: options.minPositionSec,
      minDeltaSec: options.minDeltaSec,
      onSave: (pos, dur) => onSaveRef.current?.(pos, dur)
    });
  }

  useEffect(() => {
    const tracker = trackerRef.current!;
    tracker.setMediaKey(options.mediaKey);
    const intervalMs = options.intervalMs ?? 5000;
    const timer = window.setInterval(() => {
      tracker.flush();
    }, intervalMs);
    return () => {
      window.clearInterval(timer);
      tracker.flush();
    };
  }, [options.mediaKey, options.intervalMs]);

  const reportMetrics = useCallback((currentSec: number, durationSec: number) => {
    trackerRef.current?.updateMetrics(currentSec, durationSec);
  }, []);

  const flushNow = useCallback(() => {
    trackerRef.current?.flush();
  }, []);

  return { reportMetrics, flushNow };
}

export interface TVVideoQualityOption {
  id: string;
  label: string;
}

export interface TVVideoPlayerProps {
  scopeId?: string;
  src?: string;
  /** 版权流媒体第一方 DRM 内核参数（传入时在原生宿主下自动切入纯黑底层官方解码画布，绝不跳转网页） */
  drmRequest?: DrmMediaRequest;
  mediaKey: string;
  title: string;
  subtitle?: string;
  badges?: React.ReactNode;
  topRightActions?: React.ReactNode;
  extraControls?: React.ReactNode;
  loading?: boolean;
  loadingText?: string;
  gateOverlay?: React.ReactNode;
  initialTimeSec?: number;
  durationHintSec?: number;
  seekStepSec?: number;
  rates?: readonly number[];
  qualities?: ReadonlyArray<TVVideoQualityOption>;
  activeQualityId?: string;
  onChangeQuality?: (id: string) => void;
  nextLabel?: string;
  onNext?: () => void;
  overlayOpen?: boolean;
  onSaveProgress?: (currentSec: number, durationSec: number) => void;
  onDurationLoaded?: (durationSec: number) => void;
  onPreviewStateChange?: (info: { isPreview: boolean; previewDurationSec: number }) => void;
  onEnded?: () => void;
  onError?: (message: string) => void;
  onExit: () => void;
  children?: React.ReactNode;
}

function fmtVideoTime(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return "0:00";
  const s = Math.floor(sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  if (h > 0) {
    return `${h}:${m < 10 ? "0" : ""}${m}:${rem < 10 ? "0" : ""}${rem}`;
  }
  return `${m}:${rem < 10 ? "0" : ""}${rem}`;
}

/**
 * 标准 Apple tvOS AVPlayerViewController 级视频播放组件：
 * 统一封装 `<video>` 渲染、音频焦点互斥、`useRemoteProfile` 遥测同步、OSD 自动隐退、
 * `±seekStep` 遥控器拦截、断点续播及安全的进度节流回写。
 */
export const TVVideoPlayer: React.FC<TVVideoPlayerProps> = ({
  scopeId = "tv-video-player",
  src,
  drmRequest,
  mediaKey,
  title,
  subtitle,
  badges,
  topRightActions,
  extraControls,
  loading = false,
  loadingText,
  gateOverlay,
  initialTimeSec = 0,
  durationHintSec = 0,
  seekStepSec = 15,
  rates = [1, 1.25, 1.5, 2],
  qualities,
  activeQualityId,
  onChangeQuality,
  nextLabel = "下一集",
  onNext,
  overlayOpen = false,
  onSaveProgress,
  onDurationLoaded,
  onPreviewStateChange,
  onEnded,
  onError,
  onExit,
  children
}) => {
  const appActive = useIsAppActive();
  const appActiveRef = useRef(appActive);
  appActiveRef.current = appActive;
  const useDrmMode = Boolean(drmRequest && isNativeHost());

  const videoRef = useRef<HTMLVideoElement>(null);
  const userPausedRef = useRef(false);
  const suspendedByInactiveRef = useRef(false);
  const osdTimerRef = useRef<number | null>(null);
  const restoredKeyRef = useRef<string>("");
  const lastUiTimeRef = useRef<number>(0);
  const resumeSecRef = useRef<number>(initialTimeSec);
  const drmEndedRef = useRef(false);
  const drmDurationNotifiedRef = useRef(false);
  const drmPreviewNotifiedRef = useRef<string>("");
  const callbacksRef = useRef({ onDurationLoaded, onPreviewStateChange, onEnded, onError });
  callbacksRef.current = { onDurationLoaded, onPreviewStateChange, onEnded, onError };

  const [paused, setPaused] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [rateIdx, setRateIdx] = useState(0);
  const [osdVisible, setOsdVisible] = useState(true);
  const [internalError, setInternalError] = useState<string | null>(null);
  const [drmBuffering, setDrmBuffering] = useState(false);
  const [drmSurfaceReady, setDrmSurfaceReady] = useState(false);
  const [drmDynamicQualities, setDrmDynamicQualities] = useState<TVVideoQualityOption[]>([]);
  const [drmActiveQuality, setDrmActiveQuality] = useState<string>("");

  const revealOsd = useCallback((ms = 4200) => {
    setOsdVisible(true);
    if (osdTimerRef.current) window.clearTimeout(osdTimerRef.current);
    osdTimerRef.current = window.setTimeout(() => setOsdVisible(false), ms);
  }, []);

  useEffect(() => {
    AudioSession.pause();
    return () => {
      if (osdTimerRef.current) window.clearTimeout(osdTimerRef.current);
    };
  }, []);

  useEffect(() => {
    setInternalError(null);
    setPaused(false);
    userPausedRef.current = false;
    suspendedByInactiveRef.current = false;
    setCurrentTime(0);
    setDuration(0);
    lastUiTimeRef.current = 0;
    resumeSecRef.current = initialTimeSec;
    restoredKeyRef.current = "";
    drmEndedRef.current = false;
    drmDurationNotifiedRef.current = false;
    drmPreviewNotifiedRef.current = "";
    setDrmSurfaceReady(false);
    setDrmBuffering(useDrmMode);
    setDrmDynamicQualities([]);
    setDrmActiveQuality(drmRequest?.quality || "");
    revealOsd(4600);
  }, [mediaKey, src, useDrmMode, drmRequest?.provider, drmRequest?.mediaId, initialTimeSec, revealOsd]);

  const { reportMetrics, flushNow } = usePlaybackProgress({
    mediaKey,
    onSave: onSaveProgress
  });

  // DRM 底层第一方解码内核生命周期管理（后台保活切出自动停止，回到前台自动从断点续播）
  const drmProvider = drmRequest?.provider || "";
  const drmMediaId = drmRequest?.mediaId || "";
  const drmCollectionId = drmRequest?.collectionId || "";
  const drmQuality = drmRequest?.quality || "fhd";

  useEffect(() => {
    if (!useDrmMode || !drmProvider || !drmMediaId || !appActive || loading || Boolean(gateOverlay)) {
      if (useDrmMode) {
        NativeBridge.drm.stop();
        setDrmSurfaceReady(false);
      }
      return;
    }

    const unsub = NativeBridge.drm.onTick((tick) => {
      if (!tick.isActive || tick.provider !== drmProvider || tick.mediaId !== drmMediaId) return;

      if (tick.error) {
        setInternalError(tick.error);
        setDrmBuffering(false);
        callbacksRef.current.onError?.(tick.error);
        return;
      }

      setDrmBuffering(tick.isBuffering && !tick.isPlaying && tick.currentTime <= 0);
      setPaused(!tick.isPlaying);

      if (tick.isPlaying || tick.currentTime > 0 || tick.duration > 0 || !tick.isBuffering) {
        setDrmSurfaceReady(true);
      }

      const realDur = tick.duration > 0 ? tick.duration : durationHintSec;
      if (tick.duration > 0) {
        setDuration(tick.duration);
        if (!drmDurationNotifiedRef.current) {
          drmDurationNotifiedRef.current = true;
          callbacksRef.current.onDurationLoaded?.(tick.duration);
        }
      }

      if (tick.qualities.length > 0) {
        setDrmDynamicQualities(tick.qualities.map((q) => ({ id: q.id, label: q.label })));
      }
      if (tick.activeQuality) {
        setDrmActiveQuality(tick.activeQuality);
      }

      const previewKey = `${tick.isPreview ? 1 : 0}:${Math.round(tick.previewDurationSec)}`;
      if (previewKey !== drmPreviewNotifiedRef.current) {
        drmPreviewNotifiedRef.current = previewKey;
        callbacksRef.current.onPreviewStateChange?.({
          isPreview: tick.isPreview,
          previewDurationSec: tick.previewDurationSec
        });
      }

      resumeSecRef.current = tick.currentTime;
      reportMetrics(tick.currentTime, realDur);
      if (Math.abs(tick.currentTime - lastUiTimeRef.current) >= 0.25) {
        lastUiTimeRef.current = tick.currentTime;
        setCurrentTime(tick.currentTime);
      }

      if (tick.ended && !drmEndedRef.current) {
        drmEndedRef.current = true;
        flushNow();
        callbacksRef.current.onEnded?.();
      }
    });

    NativeBridge.drm.open({
      provider: drmProvider,
      mediaId: drmMediaId,
      collectionId: drmCollectionId || undefined,
      quality: drmQuality,
      startSeconds: resumeSecRef.current
    });

    return () => {
      unsub();
      flushNow();
      NativeBridge.drm.stop();
      setDrmSurfaceReady(false);
    };
  }, [
    useDrmMode,
    drmProvider,
    drmMediaId,
    drmCollectionId,
    drmQuality,
    appActive,
    loading,
    gateOverlay,
    durationHintSec,
    reportMetrics,
    flushNow
  ]);

  useEffect(() => {
    if (useDrmMode || !src) return;
    const v = videoRef.current;
    if (!appActive) {
      if (v) {
        const isVideoPaused = typeof v.paused === "boolean" ? v.paused : paused;
        if (!userPausedRef.current && !v.ended && (!isVideoPaused || !paused)) {
          suspendedByInactiveRef.current = true;
        }
        v.pause?.();
      }
      setPaused(true);
      return;
    }
    if (suspendedByInactiveRef.current && !userPausedRef.current) {
      suspendedByInactiveRef.current = false;
      void v?.play?.()?.catch?.(() => {});
      setPaused(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [useDrmMode, appActive, mediaKey, src]);

  const underlayVisible = useDrmMode && appActive && !loading && !gateOverlay && !internalError && drmSurfaceReady;
  useEffect(() => {
    if (!underlayVisible) return;
    return acquireUnderlaySurface();
  }, [underlayVisible]);

  useEffect(() => {
    if (paused || overlayOpen) {
      setOsdVisible(true);
      if (osdTimerRef.current) window.clearTimeout(osdTimerRef.current);
    } else {
      revealOsd(3200);
    }
  }, [paused, overlayOpen, revealOsd]);

  const effectiveDuration = duration || durationHintSec;
  useRemoteProfile({
    scene: "nas.play",
    activeAppName: title,
    player: {
      title: subtitle || title,
      duration: Math.round(effectiveDuration),
      currentTime: Math.floor(currentTime / 5) * 5,
      paused
    }
  });

  useBack(() => {
    if (overlayOpen || InputRouter.isModalOverlayActive()) return false;
    flushNow();
    onExit();
    return true;
  }, !overlayOpen);

  const mergedQualities = useMemo(() => {
    if (qualities && qualities.length > 0) return qualities;
    return drmDynamicQualities;
  }, [qualities, drmDynamicQualities]);

  const resolvedActiveQualityId = activeQualityId || drmActiveQuality || drmRequest?.quality;

  const togglePlay = useCallback(() => {
    if (useDrmMode) {
      NativeBridge.drm.togglePlay();
      setPaused((p) => !p);
      revealOsd();
      return;
    }
    const v = videoRef.current;
    if (!v) return;
    const isPaused = typeof v.paused === "boolean" ? v.paused : paused;
    if (isPaused) {
      userPausedRef.current = false;
      suspendedByInactiveRef.current = false;
      void v.play?.()?.catch?.(() => {});
      setPaused(false);
    } else {
      userPausedRef.current = true;
      suspendedByInactiveRef.current = false;
      v.pause?.();
      setPaused(true);
    }
    revealOsd();
  }, [useDrmMode, paused, revealOsd]);

  const seekBy = useCallback(
    (delta: number) => {
      if (useDrmMode) {
        NativeBridge.drm.seekDelta(delta);
        const maxDur = effectiveDuration > 0 ? effectiveDuration : 86400;
        const next = Math.max(0, Math.min(maxDur, currentTime + delta));
        setCurrentTime(next);
        lastUiTimeRef.current = next;
        resumeSecRef.current = next;
        reportMetrics(next, effectiveDuration);
        revealOsd();
        return;
      }
      const v = videoRef.current;
      if (!v || !Number.isFinite(v.duration)) return;
      const next = Math.max(0, Math.min(v.duration, v.currentTime + delta));
      v.currentTime = next;
      setCurrentTime(next);
      lastUiTimeRef.current = next;
      reportMetrics(next, v.duration || durationHintSec);
      revealOsd();
    },
    [useDrmMode, effectiveDuration, currentTime, durationHintSec, reportMetrics, revealOsd]
  );

  const cycleRate = useCallback(() => {
    if (rates.length === 0) return;
    const nextIdx = (rateIdx + 1) % rates.length;
    setRateIdx(nextIdx);
    if (useDrmMode) {
      NativeBridge.drm.setRate(rates[nextIdx]);
    } else if (videoRef.current) {
      videoRef.current.playbackRate = rates[nextIdx];
    }
    revealOsd();
  }, [rateIdx, rates, useDrmMode, revealOsd]);

  const cycleQuality = useCallback(() => {
    if (!mergedQualities || mergedQualities.length === 0) return;
    const curIdx = mergedQualities.findIndex((q) => q.id === resolvedActiveQualityId);
    const next = mergedQualities[(Math.max(0, curIdx) + 1) % mergedQualities.length];
    if (next) {
      if (useDrmMode) NativeBridge.drm.setQuality(next.id);
      onChangeQuality?.(next.id);
    }
    revealOsd();
  }, [mergedQualities, resolvedActiveQualityId, useDrmMode, onChangeQuality, revealOsd]);

  useRemoteCommand((cmd) => {
    if (InputRouter.isModalOverlayActive()) return false;
    if (cmd.type === "player") {
      if (cmd.action === "togglePlay") {
        togglePlay();
        return true;
      }
      if (cmd.action === "seekDelta" && typeof cmd.value === "number") {
        seekBy(cmd.value);
        return true;
      }
      if (cmd.action === "seekTo" && typeof cmd.value === "number") {
        if (useDrmMode) {
          NativeBridge.drm.seek(cmd.value);
          setCurrentTime(cmd.value);
          revealOsd();
          return true;
        }
        if (videoRef.current) {
          videoRef.current.currentTime = cmd.value;
          setCurrentTime(cmd.value);
          revealOsd();
          return true;
        }
      }
      if (cmd.action === "next" && onNext) {
        flushNow();
        onNext();
        return true;
      }
    }
    if (cmd.type === "nav" && !overlayOpen && !gateOverlay && !loading && !internalError && !InputRouter.isModalOverlayActive()) {
      if (cmd.key === "left") {
        seekBy(-seekStepSec);
        return true;
      }
      if (cmd.key === "right") {
        seekBy(seekStepSec);
        return true;
      }
      if (cmd.key === "up" || cmd.key === "down") {
        revealOsd(5000);
        return false;
      }
    }
    return false;
  });

  const activeQualityLabel = mergedQualities.find((q) => q.id === resolvedActiveQualityId)?.label;
  const progress = effectiveDuration > 0 ? currentTime / effectiveDuration : 0;
  const hasPlayableSource = useDrmMode || Boolean(src);
  const showSpinner = loading || (useDrmMode && !gateOverlay && !internalError && drmBuffering && !drmSurfaceReady);

  return (
    <FocusScope id={scopeId} active={appActive}>
      <div
        className={`tv-video-stage ${underlayVisible ? "is-underlay-ready" : ""}`}
        data-tv-scroll="none"
        onMouseMove={() => revealOsd()}
      >
        {showSpinner && (
          <div className="tv-video-center">
            <div className="tv-video-spinner" />
            <div className="t-title3">{loadingText || `正在启动官方高清内核 · ${title}…`}</div>
          </div>
        )}

        {!loading && gateOverlay}

        {!loading && !gateOverlay && !useDrmMode && src && (
          <video
            ref={videoRef}
            key={`${mediaKey}-${src}`}
            src={src}
            className="tv-video-el"
            autoPlay={appActive}
            playsInline
            onLoadedMetadata={() => {
              const v = videoRef.current;
              if (!v) return;
              const realDur = Number.isFinite(v.duration) && v.duration > 0 ? v.duration : durationHintSec;
              setDuration(realDur);
              onDurationLoaded?.(realDur);
              if (rates[rateIdx]) v.playbackRate = rates[rateIdx];
              if (
                restoredKeyRef.current !== mediaKey &&
                initialTimeSec > 5 &&
                realDur > 0 &&
                initialTimeSec < realDur - 10
              ) {
                restoredKeyRef.current = mediaKey;
                v.currentTime = initialTimeSec;
                setCurrentTime(initialTimeSec);
                lastUiTimeRef.current = initialTimeSec;
              }
            }}
            onTimeUpdate={() => {
              const v = videoRef.current;
              if (!v) return;
              const t = Number.isFinite(v.currentTime) ? v.currentTime : 0;
              const dur = Number.isFinite(v.duration) && v.duration > 0 ? v.duration : durationHintSec;
              reportMetrics(t, dur);
              if (Math.abs(t - lastUiTimeRef.current) >= 0.25) {
                lastUiTimeRef.current = t;
                setCurrentTime(t);
              }
            }}
            onPlay={() => {
              userPausedRef.current = false;
              suspendedByInactiveRef.current = false;
              setPaused(false);
            }}
            onPause={() => {
              if (appActiveRef.current && !suspendedByInactiveRef.current) {
                userPausedRef.current = true;
              }
              setPaused(true);
              flushNow();
            }}
            onEnded={() => {
              flushNow();
              onEnded?.();
            }}
            onError={() => {
              const msg = "视频流暂时无法加载，请重试或按返回键退出";
              setInternalError(msg);
              onError?.(msg);
            }}
          />
        )}

        {!loading && !gateOverlay && (internalError || !hasPlayableSource) && (
          <div className="tv-video-center">
            <div className="t-title3">{internalError || "暂无可用视频播放地址"}</div>
            <FocusGroup id={`${scopeId}-err-actions`}>
              <TVButton autoFocus icon={<ArrowLeft size="1em" />} aiLabel="退出播放" onSelect={onExit}>
                返回上一页
              </TVButton>
            </FocusGroup>
          </div>
        )}

        {!loading && !gateOverlay && !internalError && hasPlayableSource && osdVisible && (
          <div className="tv-video-hud">
            <div className="tv-video-top">
              <div className="tv-video-meta">
                <div className="t-title2">{title}</div>
                {subtitle && <div className="t-callout t-secondary">{subtitle}</div>}
                {badges && <div className="tv-video-badges">{badges}</div>}
              </div>

              <FocusGroup id={`${scopeId}-top-actions`} className="tv-video-top-actions">
                {topRightActions}
                <TVButton
                  icon={<ArrowLeft size="1em" />}
                  aiLabel="退出视频播放"
                  onSelect={() => {
                    flushNow();
                    onExit();
                  }}
                >
                  退出播放
                </TVButton>
              </FocusGroup>
            </div>

            <div className="tv-video-bottom">
              <div className="tv-video-time">
                <span className="t-num">{fmtVideoTime(currentTime)}</span>
                <span className="t-num">{fmtVideoTime(effectiveDuration)}</span>
              </div>
              <ProgressBar value={progress} />

              <FocusGroup id={`${scopeId}-controls`} className="tv-video-controls">
                <TVButton
                  autoFocus
                  icon={paused ? <Play size="1em" fill="currentColor" strokeWidth={0} /> : <Pause size="1em" />}
                  aiLabel={paused ? "继续播放" : "暂停播放"}
                  onSelect={togglePlay}
                >
                  {paused ? "播放" : "暂停"}
                </TVButton>
                <TVButton
                  icon={<Rewind size="1em" />}
                  aiLabel={`快退 ${seekStepSec} 秒`}
                  onSelect={() => seekBy(-seekStepSec)}
                >
                  -{seekStepSec}s
                </TVButton>
                <TVButton
                  icon={<FastForward size="1em" />}
                  aiLabel={`快进 ${seekStepSec} 秒`}
                  onSelect={() => seekBy(seekStepSec)}
                >
                  +{seekStepSec}s
                </TVButton>
                {onNext && (
                  <TVButton
                    icon={<SkipForward size="1em" />}
                    aiLabel={nextLabel}
                    onSelect={() => {
                      flushNow();
                      onNext();
                    }}
                  >
                    {nextLabel}
                  </TVButton>
                )}
                {rates.length > 1 && (
                  <TVButton icon={<Gauge size="1em" />} aiLabel="切换播放倍速" onSelect={cycleRate}>
                    {rates[rateIdx]}x
                  </TVButton>
                )}
                {mergedQualities.length > 1 && (useDrmMode || onChangeQuality) && (
                  <TVButton aiLabel="切换视频清晰度" onSelect={cycleQuality}>
                    {activeQualityLabel || "清晰度"}
                  </TVButton>
                )}
                {extraControls}
              </FocusGroup>
            </div>
          </div>
        )}

        {children}
      </div>
    </FocusScope>
  );
};

// ---------------- TVPlayerViewController (tvOS 18 系统标准播放控制器) ----------------

export interface TVPlayerQuickAction {
  id: string;
  label: string;
  icon?: React.ReactNode;
  active?: boolean;
  onSelect: () => void;
}

export interface TVPlayerExtraTab {
  id: string;
  label: string;
  render: (ctx: { closeDrawer: () => void; isPaused: boolean; currentTime: number }) => React.ReactNode;
}

export interface TVPlayerEpisodeItem {
  id: string;
  title: string;
  subtitle?: string;
  duration?: number;
  thumbnailUrl?: string;
  active?: boolean;
  progressSeconds?: number;
  onSelect: () => void;
}

export interface TVPlayerSubtitleOption {
  id: string;
  label: string;
  lang?: string;
  selected?: boolean;
  onSelect: () => void;
}

export interface TVPlayerViewControllerProps {
  src: string;
  audioSrc?: string;
  headers?: Record<string, string>;
  authHeader?: string;
  preferNativeMpv?: boolean;
  title: string;
  subtitle?: string;
  description?: string;
  metadataBadges?: string[];
  posterUrl?: string;
  startSeconds?: number;
  initialSubDelay?: number;
  episodes?: TVPlayerEpisodeItem[];
  nextEpisode?: { title: string; subtitle?: string; onPlayNext: () => void };
  subtitles?: TVPlayerSubtitleOption[];
  subtitlePanelExtra?: React.ReactNode;
  onTimeUpdate?: (currentTime: number, duration: number) => void;
  onEnded?: () => void;
  onBack: () => void;
  overlaySlot?: React.ReactNode;
  quickActions?: TVPlayerQuickAction[];
  extraTabs?: TVPlayerExtraTab[];
}

const PLAYBACK_RATES = [0.5, 1, 1.25, 1.5, 2] as const;

const QuickCapsuleButton: React.FC<{
  label: string;
  icon?: React.ReactNode;
  active?: boolean;
  autoFocus?: boolean;
  disabled?: boolean;
  iconOnly?: boolean;
  onSelect: () => void;
}> = ({ label, icon, active, autoFocus, disabled = false, iconOnly = true, onSelect }) => {
  const { id, ref, focused, focusSelf } = useFocusable<HTMLButtonElement>({
    autoFocus,
    disabled,
    aiLabel: label,
    aiRole: "button",
    onSelect
  });
  useEffect(() => {
    if (!disabled && autoFocus) {
      FocusEngine.update(id, { disabled: false, autoFocus: true });
      focusSelf();
    }
  }, [disabled, autoFocus, id, focusSelf]);
  useEffect(() => {
    if (disabled && FocusEngine.getFocused() === id) {
      FocusEngine.setFocus(null, { silent: true });
    }
  }, [disabled, id]);
  return (
    <button
      ref={ref}
      type="button"
      title={label}
      aria-label={label}
      className={`focusable tv-pvc-capsule ${iconOnly ? "is-icon-only" : ""} ${active ? "is-active" : ""} ${!disabled && focused ? "is-focused" : ""}`}
      onMouseMove={() => !disabled && !focused && focusSelf()}
      onClick={() => {
        if (!disabled) focusSelf();
        onSelect();
      }}
    >
      {icon || <span>{label}</span>}
    </button>
  );
};

export const TVPlayerViewController: React.FC<TVPlayerViewControllerProps> = ({
  src,
  audioSrc,
  headers,
  authHeader,
  preferNativeMpv = true,
  title,
  subtitle,
  description,
  metadataBadges,
  posterUrl,
  startSeconds = 0,
  initialSubDelay = 0,
  episodes,
  nextEpisode,
  subtitles,
  subtitlePanelExtra,
  onTimeUpdate,
  onEnded,
  onBack,
  overlaySlot,
  quickActions,
  extraTabs
}) => {
  const { t } = useI18n();
  const appActive = useIsAppActive();
  const appActiveRef = useRef(appActive);
  appActiveRef.current = appActive;
  const useNativeMpv = preferNativeMpv !== false && isNativeHost();
  const scopeId = "tv-pvc";

  const videoRef = useRef<HTMLVideoElement>(null);
  const audioRef = useRef<HTMLAudioElement>(null);
  const nativeOpenedRef = useRef(false);
  const userPausedRef = useRef(false);
  const suspendedByInactiveRef = useRef(false);
  const osdTimerRef = useRef<number | null>(null);
  const flashTimerRef = useRef<number | null>(null);
  const seekFlashTimerRef = useRef<number | null>(null);
  const restoredSrcRef = useRef<string>("");
  const endedNotifiedRef = useRef<string>("");
  const nextAutoTriggeredRef = useRef<string>("");
  const prevStreamSrcRef = useRef<string>(src);
  const awaitingFreshStreamTickRef = useRef<boolean>(false);
  const holding2xRef = useRef(false);
  const tempSubAutoEnabledRef = useRef(false);
  const tempSubTrackIdRef = useRef<number | null>(null);
  const pendingTempSubOffIdRef = useRef<number | null>(null);
  const userPickedSubRef = useRef(false);
  const lastReportedTimeRef = useRef<number>(-1);
  const callbacksRef = useRef({ onTimeUpdate, onEnded, onBack, nextEpisode });
  callbacksRef.current = { onTimeUpdate, onEnded, onBack, nextEpisode };

  const propSelectedSubId = useMemo(() => {
    const found = subtitles?.find((s) => s.selected);
    return found ? String(found.id) : null;
  }, [subtitles]);
  const prevPropSelectedIdRef = useRef<string | null>(propSelectedSubId);
  const [subOverrideOff, setSubOverrideOff] = useState(false);

  const normalizedInitialSubDelay =
    typeof initialSubDelay === "number" && Number.isFinite(initialSubDelay)
      ? Number(initialSubDelay.toFixed(1))
      : 0;
  const initialSubDelayRef = useRef(normalizedInitialSubDelay);
  initialSubDelayRef.current = normalizedInitialSubDelay;
  const pendingInitialSubDelayRef = useRef<number | null>(
    normalizedInitialSubDelay !== 0 ? normalizedInitialSubDelay : null
  );

  const initialSubOn = Boolean(propSelectedSubId);
  const [ctrl, setCtrl] = useState<PlayerControllerState>(() =>
    createInitialPlayerState({
      startSeconds,
      subtitlesOn: initialSubOn,
      streamSrc: src,
      initialSubDelay: normalizedInitialSubDelay
    })
  );
  const ctrlRef = useRef(ctrl);
  ctrlRef.current = ctrl;

  const [nativeBuffering, setNativeBuffering] = useState(useNativeMpv);
  const [nativeSurfaceReady, setNativeSurfaceReady] = useState(false);
  const [nativeAudioTracks, setNativeAudioTracks] = useState<NativeAudioTrack[]>([]);
  const [selectedAudioTrack, setSelectedAudioTrack] = useState(0);
  const [nativeSubTracks, setNativeSubTracks] = useState<NativePlayerTrack[]>([]);
  const [selectedSubTrack, setSelectedSubTrack] = useState<number | "no">("no");
  const [subDelay, setSubDelay] = useState(normalizedInitialSubDelay);
  const [audioFilter, setAudioFilter] = useState<NativeAudioFilterOptions>({
    nightMode: false,
    dialogueEnhance: false
  });
  const [embeddedSubText, setEmbeddedSubText] = useState<string | null>(null);
  const [audioOutputSummary, setAudioOutputSummary] = useState<string | null>(null);
  const [videoDynamicRange, setVideoDynamicRange] = useState<"dolbyvision" | "hdr10" | "hlg" | "sdr" | null>(null);
  const [videoColorSummary, setVideoColorSummary] = useState<string | null>(null);
  const [internalError, setInternalError] = useState<string | null>(null);

  const effectiveBadges = useMemo(() => {
    const base = metadataBadges ?? [];
    if (!useNativeMpv || !videoDynamicRange || videoDynamicRange === "sdr") {
      return base;
    }
    const liveBadge =
      videoDynamicRange === "dolbyvision"
        ? "Dolby Vision"
        : videoDynamicRange === "hdr10"
          ? "HDR10"
          : "HLG";
    const filtered = base.filter(
      (b) => !/^((dolby\s*vision)|dv|dovi|hdr10\+?|hdr|hlg)$/i.test(b.trim())
    );
    return [liveBadge, ...filtered];
  }, [metadataBadges, useNativeMpv, videoDynamicRange]);

  const scheduleOsdHide = useCallback((ms = 3600) => {
    if (typeof window === "undefined") return;
    if (osdTimerRef.current) window.clearTimeout(osdTimerRef.current);
    osdTimerRef.current = window.setTimeout(() => {
      setCtrl((prev) => {
        if (prev.paused || prev.drawerOpen || prev.quickBarFocused) return prev;
        return { ...prev, osdVisible: false };
      });
    }, ms);
  }, []);

  const revealOsd = useCallback(
    (ms = 3600) => {
      setCtrl((prev) => (prev.osdVisible ? prev : { ...prev, osdVisible: true }));
      scheduleOsdHide(ms);
    },
    [scheduleOsdHide]
  );

  useEffect(() => {
    AudioSession.pause();
    return () => {
      if (typeof window !== "undefined") {
        if (osdTimerRef.current) window.clearTimeout(osdTimerRef.current);
        if (flashTimerRef.current) window.clearTimeout(flashTimerRef.current);
        if (seekFlashTimerRef.current) window.clearTimeout(seekFlashTimerRef.current);
      }
    };
  }, []);

  // Reset controller state when media source changes
  useEffect(() => {
    setInternalError(null);
    setVideoDynamicRange(null);
    setVideoColorSummary(null);
    setNativeSurfaceReady(false);
    setNativeBuffering(useNativeMpv);
    setNativeAudioTracks([]);
    setSelectedAudioTrack(0);
    setNativeSubTracks([]);
    setSelectedSubTrack("no");
    setSubDelay(initialSubDelayRef.current);
    pendingInitialSubDelayRef.current = initialSubDelayRef.current !== 0 ? initialSubDelayRef.current : null;
    setAudioFilter({ nightMode: false, dialogueEnhance: false });
    setEmbeddedSubText(null);
    setAudioOutputSummary(null);
    restoredSrcRef.current = "";
    endedNotifiedRef.current = "";
    nextAutoTriggeredRef.current = "";
    const prevSrc = prevStreamSrcRef.current;
    prevStreamSrcRef.current = src;
    if (prevSrc && prevSrc !== src) {
      awaitingFreshStreamTickRef.current = true;
    } else if (!src) {
      awaitingFreshStreamTickRef.current = false;
    }
    holding2xRef.current = false;
    userPausedRef.current = false;
    suspendedByInactiveRef.current = false;
    tempSubAutoEnabledRef.current = false;
    tempSubTrackIdRef.current = null;
    pendingTempSubOffIdRef.current = null;
    userPickedSubRef.current = false;
    setSubOverrideOff(false);
    prevPropSelectedIdRef.current = propSelectedSubId;
    lastReportedTimeRef.current = -1;
    setCtrl(
      createInitialPlayerState({
        startSeconds,
        subtitlesOn: Boolean(propSelectedSubId),
        streamSrc: src,
        initialSubDelay: initialSubDelayRef.current
      })
    );
    scheduleOsdHide(4000);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [src, startSeconds, useNativeMpv]);

  useEffect(() => {
    const prev = prevPropSelectedIdRef.current;
    prevPropSelectedIdRef.current = propSelectedSubId;
    if (propSelectedSubId !== null && propSelectedSubId !== prev) {
      setSubOverrideOff(false);
      tempSubAutoEnabledRef.current = false;
      tempSubTrackIdRef.current = null;
      pendingTempSubOffIdRef.current = null;
      userPickedSubRef.current = true;
      setCtrl((c) => ({ ...c, subtitlesOn: true, tempSubRemainingSec: 0 }));
    }
  }, [propSelectedSubId]);

  const hasActiveSubtitle = useMemo(() => {
    if (subOverrideOff) return false;
    if (propSelectedSubId !== null) return true;
    if (
      typeof selectedSubTrack === "number" &&
      selectedSubTrack > 0 &&
      ctrl.tempSubRemainingSec <= 0 &&
      !tempSubAutoEnabledRef.current &&
      pendingTempSubOffIdRef.current !== selectedSubTrack
    ) {
      return true;
    }
    return false;
  }, [subOverrideOff, propSelectedSubId, selectedSubTrack, ctrl.tempSubRemainingSec]);

  useEffect(() => {
    setCtrl((prev) => (prev.subtitlesOn === hasActiveSubtitle ? prev : { ...prev, subtitlesOn: hasActiveSubtitle }));
  }, [hasActiveSubtitle]);

  // Native mpv backend lifecycle
  const serializedHeaders = useMemo(() => (headers ? JSON.stringify(headers) : ""), [headers]);
  const titleRef = useRef(title);
  titleRef.current = title;
  useEffect(() => {
    if (!useNativeMpv || !src || !appActive) {
      if (useNativeMpv) {
        if (nativeOpenedRef.current) {
          nativeOpenedRef.current = false;
          NativeBridge.player.stop();
        }
        setNativeSurfaceReady(false);
      }
      return;
    }

    const curCtrl = ctrlRef.current;
    const resumeStart =
      curCtrl.streamSrc === src && curCtrl.currentTime > 1 ? curCtrl.currentTime : startSeconds;

    const unsub = NativeBridge.onPlayerTick((tick: NativePlayerTick) => {
      if (!tick.isActive) return;

      const tickUrl = typeof tick.url === "string" && tick.url.length > 0 ? tick.url : undefined;
      if (tickUrl && tickUrl !== src) {
        return;
      }

      if (tick.error) {
        setInternalError(tick.error);
        setNativeBuffering(false);
        return;
      }

      const pos = typeof tick.position === "number" ? tick.position : tick.currentTime;
      const rate = typeof tick.rate === "number" ? tick.rate : tick.playbackRate;
      const buffering = typeof tick.buffering === "boolean" ? tick.buffering : tick.isBuffering;
      const pausedState = typeof tick.paused === "boolean" ? tick.paused : !tick.isPlaying;
      const hasActiveNextEpisode =
        Boolean(callbacksRef.current.nextEpisode) && !ctrlRef.current.nextEpisodeDismissed;

      if (tickUrl === src) {
        awaitingFreshStreamTickRef.current = false;
      } else if (awaitingFreshStreamTickRef.current) {
        const eofGuard = tick.duration > 0 ? Math.min(2, Math.max(0.5, tick.duration * 0.15)) : 0;
        const isNearEof = tick.duration > 0 && pos >= tick.duration - eofGuard;
        const matchesResumeStart =
          resumeStart > 0 && tick.duration > 0 && Math.abs(pos - resumeStart) <= 2 && pos < tick.duration - 0.5;
        if (isNearEof && !matchesResumeStart && (hasActiveNextEpisode || !pausedState)) {
          return;
        }
        awaitingFreshStreamTickRef.current = false;
      }

      setNativeBuffering(Boolean(buffering && pausedState && pos <= 0));
      if (tick.isPlaying || pos > 0 || tick.duration > 0 || !buffering) {
        setNativeSurfaceReady(true);
      }

      if (Array.isArray(tick.audioTracks)) setNativeAudioTracks(tick.audioTracks);
      if (typeof tick.selectedAudioTrack === "number") setSelectedAudioTrack(tick.selectedAudioTrack);
      if (Array.isArray(tick.subtitleTracks)) {
        setNativeSubTracks(tick.subtitleTracks);
      } else if (Array.isArray(tick.tracks)) {
        setNativeSubTracks(tick.tracks.filter((tr) => tr.type === "sub"));
      }
      if (tick.selectedSubtitleTrack !== undefined) {
        if (tick.selectedSubtitleTrack === "no") {
          pendingTempSubOffIdRef.current = null;
          setSelectedSubTrack("no");
        } else if (
          pendingTempSubOffIdRef.current !== null &&
          tick.selectedSubtitleTrack === pendingTempSubOffIdRef.current
        ) {
          // Ignore stale in-flight pollState() tick matching the just-expired temp-sub track
          setSelectedSubTrack("no");
        } else {
          pendingTempSubOffIdRef.current = null;
          setSelectedSubTrack(tick.selectedSubtitleTrack);
          if (
            typeof tick.selectedSubtitleTrack === "number" &&
            tick.selectedSubtitleTrack > 0 &&
            tempSubAutoEnabledRef.current &&
            tempSubTrackIdRef.current !== null &&
            tick.selectedSubtitleTrack !== tempSubTrackIdRef.current
          ) {
            tempSubAutoEnabledRef.current = false;
            tempSubTrackIdRef.current = null;
            setSubOverrideOff(false);
            setCtrl((prev) => (prev.tempSubRemainingSec > 0 ? { ...prev, tempSubRemainingSec: 0 } : prev));
          }
        }
      }
      if (typeof tick.subDelay === "number") {
        const nextDelay = tick.subDelay;
        const pendingInit = pendingInitialSubDelayRef.current;
        if (pendingInit !== null) {
          if (Math.abs(nextDelay - pendingInit) < 0.05) {
            pendingInitialSubDelayRef.current = null;
            setSubDelay(nextDelay);
            setCtrl((prev) => (prev.subDelay === nextDelay ? prev : { ...prev, subDelay: nextDelay }));
          }
        } else {
          setSubDelay(nextDelay);
          setCtrl((prev) => (prev.subDelay === nextDelay ? prev : { ...prev, subDelay: nextDelay }));
        }
      }
      if (tick.audioFilter) setAudioFilter(tick.audioFilter);
      setEmbeddedSubText(tick.embeddedSubtitleText ?? null);
      setAudioOutputSummary(tick.audioOutputSummary ?? null);
      setVideoDynamicRange(tick.videoDynamicRange ?? null);
      setVideoColorSummary(tick.videoColorSummary ?? null);

      setCtrl((prev) => ({
        ...prev,
        paused: pausedState,
        currentTime: pos,
        duration: tick.duration > 0 ? tick.duration : prev.duration,
        playbackRate: rate > 0 ? rate : prev.playbackRate,
        isBoosting2x: tick.isBoosting2x
      }));

      if (Math.abs(pos - lastReportedTimeRef.current) >= 0.25) {
        lastReportedTimeRef.current = pos;
        callbacksRef.current.onTimeUpdate?.(pos, tick.duration);
      }

      const endKey = `${src}:${startSeconds}`;
      if (
        ctrlRef.current.streamSrc === src &&
        !hasActiveNextEpisode &&
        tick.duration > 0 &&
        pos >= tick.duration - 0.45 &&
        pausedState &&
        endedNotifiedRef.current !== endKey
      ) {
        endedNotifiedRef.current = endKey;
        callbacksRef.current.onEnded?.();
      }
    });

    const parsedHeaders = serializedHeaders ? (JSON.parse(serializedHeaders) as Record<string, string>) : undefined;
    const initDelay = initialSubDelayRef.current;
    const openOpts: OpenPlayerOptions = {
      url: src,
      audioUrl: audioSrc,
      authHeader,
      headers: parsedHeaders,
      startSeconds: resumeStart,
      title: titleRef.current,
      ...(initDelay !== 0 ? { subDelay: initDelay } : {})
    };
    nativeOpenedRef.current = true;
    NativeBridge.player.open(openOpts);
    if (initDelay !== 0) {
      pendingInitialSubDelayRef.current = initDelay;
      NativeBridge.player.setSubtitleDelay(initDelay);
    }

    return () => {
      unsub();
      holding2xRef.current = false;
      if (nativeOpenedRef.current) {
        nativeOpenedRef.current = false;
        NativeBridge.player.stop();
      }
      setNativeSurfaceReady(false);
    };
  }, [useNativeMpv, src, audioSrc, authHeader, serializedHeaders, startSeconds, appActive]);

  // HTML5 <video> lifecycle suspension & resume across appActive toggles
  useEffect(() => {
    if (useNativeMpv || !src) return;
    const v = videoRef.current;
    const a = audioRef.current;
    if (!appActive) {
      if (v) {
        const isVideoPaused = typeof v.paused === "boolean" ? v.paused : ctrlRef.current.paused;
        if (!userPausedRef.current && !v.ended && (!isVideoPaused || !ctrlRef.current.paused)) {
          suspendedByInactiveRef.current = true;
        }
        v.pause?.();
      }
      a?.pause?.();
      setCtrl((prev) => (prev.paused ? prev : { ...prev, paused: true }));
      return;
    }

    if (suspendedByInactiveRef.current && !userPausedRef.current) {
      suspendedByInactiveRef.current = false;
      void v?.play?.()?.catch?.(() => {});
      void a?.play?.()?.catch?.(() => {});
      setCtrl((prev) => (prev.paused ? { ...prev, paused: false } : prev));
    }
  }, [useNativeMpv, appActive, src]);

  const underlayVisible = useNativeMpv && appActive && Boolean(src) && !internalError;
  useEffect(() => {
    if (!underlayVisible) return;
    return acquireUnderlaySurface();
  }, [underlayVisible]);

  // Keep OSD visible while paused or drawer open or quickBar focused
  useEffect(() => {
    if (ctrl.paused || ctrl.drawerOpen || ctrl.quickBarFocused) {
      setCtrl((prev) => (prev.osdVisible ? prev : { ...prev, osdVisible: true }));
      if (typeof window !== "undefined" && osdTimerRef.current) {
        window.clearTimeout(osdTimerRef.current);
      }
    } else {
      scheduleOsdHide(3600);
    }
  }, [ctrl.paused, ctrl.drawerOpen, ctrl.quickBarFocused, scheduleOsdHide]);

  // Clear FocusEngine selection when returning to direct playback controls
  useEffect(() => {
    if (!ctrl.drawerOpen && !ctrl.quickBarFocused && !internalError && Boolean(src)) {
      if (FocusEngine.topScope === scopeId && FocusEngine.getFocused() !== null) {
        FocusEngine.setFocus(null, { silent: true });
      }
    }
  }, [ctrl.drawerOpen, ctrl.quickBarFocused, internalError, src]);

  // Temporary 15s subtitle countdown after -15s rewind when subtitles were off
  useEffect(() => {
    if (ctrl.tempSubRemainingSec <= 0 || typeof window === "undefined") return;
    const timer = window.setInterval(() => {
      setCtrl((prev) => reduceTempSubTick(prev).state);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [ctrl.tempSubRemainingSec > 0]);

  useEffect(() => {
    if (ctrl.tempSubRemainingSec === 0 && tempSubAutoEnabledRef.current) {
      const expiredTrackId = tempSubTrackIdRef.current;
      tempSubAutoEnabledRef.current = false;
      tempSubTrackIdRef.current = null;
      pendingTempSubOffIdRef.current = useNativeMpv && expiredTrackId !== null ? expiredTrackId : null;
      setSelectedSubTrack("no");
      if (useNativeMpv) {
        NativeBridge.player.setSubtitleTrack("no");
      } else if (videoRef.current?.textTracks) {
        for (let i = 0; i < videoRef.current.textTracks.length; i++) {
          videoRef.current.textTracks[i].mode = "disabled";
        }
      }
    }
  }, [ctrl.tempSubRemainingSec, useNativeMpv]);

  const applyHold2x = useCallback(
    (active: boolean) => {
      holding2xRef.current = active;
      setCtrl((prev) => {
        const res = reduceHold2x(prev, active);
        if (useNativeMpv) {
          NativeBridge.player.setHold2x(active);
        } else if (res.nextRate !== undefined && videoRef.current) {
          videoRef.current.playbackRate = res.nextRate;
          if (audioRef.current) audioRef.current.playbackRate = res.nextRate;
        }
        return res.state;
      });
    },
    [useNativeMpv]
  );

  const modalOverlayActive = useSyncExternalStore(
    InputRouter.subscribeModalOverlay,
    InputRouter.isModalOverlayActive,
    () => false
  );

  // Release 2x hold if a system/modal overlay opens on top of the player or layer becomes inactive
  useEffect(() => {
    if ((!appActive || modalOverlayActive) && holding2xRef.current) {
      applyHold2x(false);
    }
  }, [appActive, modalOverlayActive, applyHold2x]);

  // Keyboard & window blur safety release for 2x hold
  useEffect(() => {
    if (!appActive || typeof window === "undefined") return;
    const onKeyUp = (e: KeyboardEvent) => {
      if (!holding2xRef.current) return;
      if (e.key === "Enter" || e.key === " " || e.key === "ArrowRight") {
        applyHold2x(false);
      }
    };
    const onBlur = () => {
      if (holding2xRef.current) applyHold2x(false);
    };
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
    };
  }, [appActive, applyHold2x]);

  const performSeekTo = useCallback(
    (targetTime: number) => {
      const clamped = clampPlayerTime(targetTime, ctrlRef.current.duration);
      if (useNativeMpv) {
        NativeBridge.player.seek(clamped);
      } else if (videoRef.current) {
        videoRef.current.currentTime = clamped;
        if (audioRef.current) audioRef.current.currentTime = clamped;
      }
      setCtrl((prev) => ({ ...prev, currentTime: clamped, scrubTime: null }));
      callbacksRef.current.onTimeUpdate?.(clamped, ctrlRef.current.duration);
      revealOsd();
    },
    [useNativeMpv, revealOsd]
  );

  const performSeekDelta = useCallback(
    (delta: number) => {
      if (useNativeMpv) {
        NativeBridge.player.seekDelta(delta);
      } else if (videoRef.current) {
        const dur = Number.isFinite(videoRef.current.duration) ? videoRef.current.duration : ctrlRef.current.duration;
        const next = clampPlayerTime(videoRef.current.currentTime + delta, dur);
        videoRef.current.currentTime = next;
        if (audioRef.current) audioRef.current.currentTime = next;
      }
    },
    [useNativeMpv]
  );

  const performTogglePlay = useCallback(() => {
    if (useNativeMpv) {
      NativeBridge.player.togglePlay();
      return;
    }
    const v = videoRef.current;
    if (!v) return;
    const isPaused = typeof v.paused === "boolean" ? v.paused : ctrlRef.current.paused;
    if (isPaused) {
      userPausedRef.current = false;
      suspendedByInactiveRef.current = false;
      void v.play?.()?.catch?.(() => {});
      void audioRef.current?.play?.()?.catch?.(() => {});
    } else {
      userPausedRef.current = true;
      suspendedByInactiveRef.current = false;
      v.pause?.();
      audioRef.current?.pause?.();
    }
  }, [useNativeMpv]);

  const applyRate = useCallback(
    (rate: number) => {
      setCtrl((prev) => ({ ...prev, playbackRate: rate, savedRateBeforeHold: rate, isBoosting2x: false }));
      if (useNativeMpv) {
        NativeBridge.player.setRate(rate);
      } else if (videoRef.current) {
        videoRef.current.playbackRate = rate;
        if (audioRef.current) audioRef.current.playbackRate = rate;
      }
    },
    [useNativeMpv]
  );

  const triggerPlayPauseFlash = useCallback((seq: number) => {
    if (typeof window === "undefined") return;
    if (flashTimerRef.current) window.clearTimeout(flashTimerRef.current);
    flashTimerRef.current = window.setTimeout(() => {
      setCtrl((prev) => (prev.playPauseFlash?.seq === seq ? { ...prev, playPauseFlash: null } : prev));
    }, 550);
  }, []);

  const triggerSeekFlash = useCallback((seq: number) => {
    if (typeof window === "undefined") return;
    if (seekFlashTimerRef.current) window.clearTimeout(seekFlashTimerRef.current);
    seekFlashTimerRef.current = window.setTimeout(() => {
      setCtrl((prev) => (prev.seekFlash?.seq === seq ? { ...prev, seekFlash: null } : prev));
    }, 750);
  }, []);

  const handleLeftRight = useCallback(
    (dir: "left" | "right") => {
      const current = ctrlRef.current;
      const res = reducePlayerLeftRight(current, dir, 15);
      ctrlRef.current = res.state;
      setCtrl(res.state);
      if (res.seekDelta !== undefined) {
        performSeekDelta(res.seekDelta);
        if (res.state.seekFlash) triggerSeekFlash(res.state.seekFlash.seq);
      }
      if (res.activateTempSub) {
        const fallbackSubId = nativeSubTracks[0]?.id ?? (subtitles && subtitles.length > 0 ? 1 : undefined);
        if (useNativeMpv && fallbackSubId !== undefined) {
          pendingTempSubOffIdRef.current = null;
          tempSubAutoEnabledRef.current = true;
          tempSubTrackIdRef.current = fallbackSubId;
          NativeBridge.player.setSubtitleTrack(fallbackSubId);
        } else if (!useNativeMpv && videoRef.current?.textTracks && videoRef.current.textTracks.length > 0) {
          pendingTempSubOffIdRef.current = null;
          tempSubAutoEnabledRef.current = true;
          tempSubTrackIdRef.current = 1;
          videoRef.current.textTracks[0].mode = "showing";
        }
      }
      scheduleOsdHide(3600);
    },
    [performSeekDelta, triggerSeekFlash, useNativeMpv, nativeSubTracks, subtitles, scheduleOsdHide]
  );

  const handleSelect = useCallback(() => {
    const res = reducePlayerSelect(ctrlRef.current);
    setCtrl(res.state);
    if (res.commitSeekTo !== undefined) {
      performSeekTo(res.commitSeekTo);
      return;
    }
    if (res.togglePlay) {
      performTogglePlay();
      if (res.state.playPauseFlash) triggerPlayPauseFlash(res.state.playPauseFlash.seq);
      scheduleOsdHide(3600);
    }
  }, [performSeekTo, performTogglePlay, triggerPlayPauseFlash, scheduleOsdHide]);

  // Remote profile sync
  useRemoteProfile({
    scene: "nas.play",
    activeAppName: title,
    player: {
      title: subtitle || title,
      duration: Math.round(ctrl.duration),
      currentTime: Math.floor(ctrl.currentTime / 5) * 5,
      paused: ctrl.paused,
      subtitlesEnabled: hasActiveSubtitle || ctrl.tempSubRemainingSec > 0
    }
  });

  // Back priority: modal overlay -> drawer -> quickBar -> cancel scrub -> exit player
  useBack(() => {
    if (InputRouter.isModalOverlayActive()) return false;
    const res = reducePlayerBack(ctrlRef.current);
    setCtrl(res.state);
    if (!res.exitPlayer) return true;
    callbacksRef.current.onTimeUpdate?.(ctrlRef.current.currentTime, ctrlRef.current.duration);
    if (useNativeMpv) {
      nativeOpenedRef.current = false;
      NativeBridge.player.stop();
    }
    callbacksRef.current.onBack();
    return true;
  }, appActive);

  // Remote & D-pad command handler
  useRemoteCommand((cmd) => {
    if (InputRouter.isModalOverlayActive()) return false;
    const cur = ctrlRef.current;
    if (cmd.type === "player") {
      if (cmd.action === "togglePlay") {
        const res = reducePlayerSelect({ ...cur, scrubTime: null, drawerOpen: false, quickBarFocused: false });
        setCtrl((prev) => ({
          ...prev,
          paused: res.state.paused,
          playPauseFlash: res.state.playPauseFlash,
          osdVisible: true
        }));
        performTogglePlay();
        if (res.state.playPauseFlash) triggerPlayPauseFlash(res.state.playPauseFlash.seq);
        return true;
      }
      if (cmd.action === "seekTo" && typeof cmd.value === "number") {
        performSeekTo(cmd.value);
        return true;
      }
      if (cmd.action === "seekDelta" && typeof cmd.value === "number") {
        performSeekDelta(cmd.value);
        revealOsd();
        return true;
      }
      if (cmd.action === "holdRateStart") {
        applyHold2x(true);
        return true;
      }
      if (cmd.action === "holdRateEnd") {
        applyHold2x(false);
        return true;
      }
      if (cmd.action === "next" && callbacksRef.current.nextEpisode) {
        callbacksRef.current.nextEpisode.onPlayNext();
        return true;
      }
    }

    if (cmd.type === "media" && cmd.action === "drawer") {
      setCtrl((prev) => ({
        ...prev,
        drawerOpen: !prev.drawerOpen,
        quickBarFocused: false,
        osdVisible: true
      }));
      return true;
    }

    if (cmd.type === "nav" && !internalError && !InputRouter.isModalOverlayActive()) {
      if (cur.drawerOpen) {
        return false;
      }
      if (cur.quickBarFocused) {
        if (cmd.key === "down") {
          if (FocusEngine.move("down")) {
            return true;
          }
          setCtrl((prev) => ({ ...prev, quickBarFocused: false }));
          return true;
        }
        return false;
      }
      if (cmd.key === "left" || cmd.key === "right") {
        handleLeftRight(cmd.key);
        return true;
      }
      if (cmd.key === "select") {
        handleSelect();
        return true;
      }
      if (cmd.key === "longpress") {
        if (!cur.paused) applyHold2x(true);
        return true;
      }
      if (cmd.key === "longpress_end") {
        applyHold2x(false);
        return true;
      }
      if (cmd.key === "down") {
        setCtrl((prev) => ({ ...prev, drawerOpen: true, quickBarFocused: false, osdVisible: true }));
        return true;
      }
      if (cmd.key === "up") {
        setCtrl((prev) => ({ ...prev, quickBarFocused: true, osdVisible: true }));
        return true;
      }
    }
    return false;
  }, appActive);

  // Next episode countdown <= 15s (hidden while drawer open or scrub cursor active)
  const nextEpisodeCountdown = useMemo(
    () =>
      ctrl.streamSrc === src
        ? computeNextEpisodeCountdown(
            ctrl.currentTime,
            ctrl.duration,
            Boolean(nextEpisode),
            ctrl.nextEpisodeDismissed,
            ctrl.drawerOpen,
            ctrl.scrubTime !== null
          )
        : { visible: false, remainingSec: 0 },
    [ctrl.streamSrc, src, ctrl.currentTime, ctrl.duration, nextEpisode, ctrl.nextEpisodeDismissed, ctrl.drawerOpen, ctrl.scrubTime]
  );

  // Auto-play next episode when reaching end if not dismissed
  useEffect(() => {
    if (ctrl.streamSrc !== src) return;
    if (!nextEpisode || ctrl.nextEpisodeDismissed || ctrl.duration <= 0) return;
    if (ctrl.currentTime >= ctrl.duration - 0.35 && nextAutoTriggeredRef.current !== `${src}:${nextEpisode.title}`) {
      nextAutoTriggeredRef.current = `${src}:${nextEpisode.title}`;
      endedNotifiedRef.current = `${src}:${startSeconds}`;
      nextEpisode.onPlayNext();
    }
  }, [ctrl.streamSrc, ctrl.currentTime, ctrl.duration, ctrl.nextEpisodeDismissed, nextEpisode, src, startSeconds]);

  const closeDrawer = useCallback(() => {
    setCtrl((prev) => ({ ...prev, drawerOpen: false }));
  }, []);

  const drawerTabItems = useMemo<TVTabItem<PlayerDrawerTabId>[]>(() => {
    const base: TVTabItem<PlayerDrawerTabId>[] = [
      { id: "info", label: t("player.tab.info") },
      { id: "episodes", label: t("player.tab.episodes"), badge: episodes?.length },
      { id: "subtitles", label: t("player.tab.subtitles") },
      { id: "audio", label: t("player.tab.audio") }
    ];
    if (extraTabs?.length) {
      for (const tab of extraTabs) {
        base.push({ id: tab.id, label: tab.label });
      }
    }
    return base;
  }, [t, episodes?.length, extraTabs]);

  const mergedSubtitleItems = useMemo(() => {
    const propSubs = subtitles || [];
    const propIds = new Set(propSubs.map((s) => String(s.id)));
    const extraNative = nativeSubTracks.filter((nt) => !propIds.has(String(nt.id)));
    return { propSubs, extraNative };
  }, [subtitles, nativeSubTracks]);

  const progressRatio = ctrl.duration > 0 ? Math.max(0, Math.min(1, ctrl.currentTime / ctrl.duration)) : 0;
  const scrubRatio =
    ctrl.scrubTime !== null && ctrl.duration > 0
      ? Math.max(0, Math.min(1, ctrl.scrubTime / ctrl.duration))
      : null;
  const scrubBubbleLeft =
    scrubRatio !== null ? `${Math.max(8, Math.min(92, scrubRatio * 100)).toFixed(2)}%` : "50%";

  const showSpinner = useNativeMpv && !internalError && nativeBuffering && !nativeSurfaceReady;
  const hasPlayableSource = Boolean(src);

  return (
    <div
      className={`tv-pvc-stage ${underlayVisible ? "is-underlay-ready" : ""}`}
      data-tv-scroll="none"
      onMouseMove={() => revealOsd()}
    >
      <FocusScope id={scopeId} active={appActive}>
        {posterUrl && !nativeSurfaceReady && useNativeMpv && (
          <img src={posterUrl} alt="" className="tv-pvc-poster-backdrop" draggable={false} />
        )}

        {!useNativeMpv && src && (
          <>
            <video
              ref={videoRef}
              key={src}
              src={src}
              className="tv-pvc-video"
              autoPlay={appActive}
              playsInline
              onLoadedMetadata={() => {
                const v = videoRef.current;
                if (!v) return;
                const realDur = Number.isFinite(v.duration) && v.duration > 0 ? v.duration : 0;
                setCtrl((prev) => ({ ...prev, duration: realDur }));
                if (
                  restoredSrcRef.current !== src &&
                  startSeconds > 1 &&
                  (realDur === 0 || startSeconds < realDur - 5)
                ) {
                  restoredSrcRef.current = src;
                  v.currentTime = startSeconds;
                  if (audioRef.current) audioRef.current.currentTime = startSeconds;
                  setCtrl((prev) => ({ ...prev, currentTime: startSeconds }));
                }
              }}
              onTimeUpdate={() => {
                const v = videoRef.current;
                if (!v) return;
                const pos = Number.isFinite(v.currentTime) ? v.currentTime : 0;
                const dur = Number.isFinite(v.duration) && v.duration > 0 ? v.duration : 0;
                if (audioRef.current && Math.abs(audioRef.current.currentTime - pos) > 0.35) {
                  audioRef.current.currentTime = pos;
                }
                setCtrl((prev) => ({
                  ...prev,
                  currentTime: pos,
                  duration: dur > 0 ? dur : prev.duration
                }));
                if (Math.abs(pos - lastReportedTimeRef.current) >= 0.25) {
                  lastReportedTimeRef.current = pos;
                  callbacksRef.current.onTimeUpdate?.(pos, dur);
                }
              }}
              onPlay={() => {
                userPausedRef.current = false;
                suspendedByInactiveRef.current = false;
                setCtrl((prev) => ({ ...prev, paused: false }));
                void audioRef.current?.play?.()?.catch?.(() => {});
              }}
              onPause={() => {
                if (appActiveRef.current && !suspendedByInactiveRef.current) {
                  userPausedRef.current = true;
                }
                setCtrl((prev) => ({ ...prev, paused: true }));
                audioRef.current?.pause?.();
              }}
              onSeeked={() => {
                if (videoRef.current && audioRef.current) {
                  audioRef.current.currentTime = videoRef.current.currentTime;
                }
              }}
              onRateChange={() => {
                if (videoRef.current && audioRef.current) {
                  audioRef.current.playbackRate = videoRef.current.playbackRate;
                }
              }}
              onEnded={() => {
                const nextEp = callbacksRef.current.nextEpisode;
                if (nextEp && !ctrlRef.current.nextEpisodeDismissed) {
                  const nextKey = `${src}:${nextEp.title}`;
                  if (nextAutoTriggeredRef.current !== nextKey) {
                    nextAutoTriggeredRef.current = nextKey;
                    endedNotifiedRef.current = `${src}:${startSeconds}`;
                    nextEp.onPlayNext();
                  }
                  return;
                }
                const key = `${src}:${startSeconds}`;
                if (endedNotifiedRef.current !== key) {
                  endedNotifiedRef.current = key;
                  callbacksRef.current.onEnded?.();
                }
              }}
              onError={() => setInternalError(t("player.errorFallback"))}
            />
            {audioSrc && <audio ref={audioRef} src={audioSrc} preload="auto" />}
          </>
        )}

        {overlaySlot && <div className="tv-pvc-overlay-slot">{overlaySlot}</div>}

        {embeddedSubText && <div className="tv-pvc-subtitle-bar">{embeddedSubText}</div>}

        {showSpinner && (
          <div className="tv-pvc-center">
            <div className="tv-video-spinner" />
            <div className="t-title3">{t("player.loading")}</div>
          </div>
        )}

        {(internalError || !hasPlayableSource) && (
          <div className="tv-pvc-center">
            <div className="t-title3">{internalError || t("player.noSource")}</div>
            <FocusGroup id={`${scopeId}-err`}>
              <TVButton autoFocus icon={<ArrowLeft size="1em" />} onSelect={onBack}>
                {t("player.back")}
              </TVButton>
            </FocusGroup>
          </div>
        )}

        {/* Top-center status pill (2x boost or temporary 15s subtitles) — hidden while drawer open */}
        {!ctrl.drawerOpen && (ctrl.isBoosting2x || ctrl.tempSubRemainingSec > 0) && (
          <div className="tv-pvc-status-pill glass-regular">
            {ctrl.isBoosting2x ? (
              <>
                <FastForward size="1em" />
                <span>{t("player.boost2x")}</span>
              </>
            ) : (
              <>
                <Captions size="1em" />
                <span>{t("player.tempSubOn", { sec: ctrl.tempSubRemainingSec })}</span>
              </>
            )}
          </div>
        )}

        {/* Play / Pause micro-flash */}
        {!ctrl.drawerOpen && ctrl.playPauseFlash && (
          <div className="tv-pvc-flash">
            {ctrl.playPauseFlash.icon === "play" ? (
              <Play size="2.2em" fill="currentColor" strokeWidth={0} />
            ) : (
              <Pause size="2.2em" />
            )}
          </div>
        )}

        {/* ±15s seek flash */}
        {!ctrl.drawerOpen && ctrl.seekFlash && (
          <div className={`tv-pvc-seek-flash ${ctrl.seekFlash.delta < 0 ? "is-left" : "is-right"}`}>
            {ctrl.seekFlash.delta < 0 ? <Rewind size="1.1em" /> : <FastForward size="1.1em" />}
            <span>{ctrl.seekFlash.delta > 0 ? `+${ctrl.seekFlash.delta}s` : `${ctrl.seekFlash.delta}s`}</span>
          </div>
        )}

        {/* Next Episode <= 15s capsule */}
        {nextEpisode && nextEpisodeCountdown.visible && !internalError && (
          <div className="tv-pvc-next-capsule glass-regular">
            <div className="tv-pvc-next-info">
              <div className="t-footnote t-secondary">{t("player.nextEpisodeLabel")}</div>
              <div className="t-headline t-ellipsis">{nextEpisode.title}</div>
              {nextEpisode.subtitle && <div className="t-footnote t-secondary t-ellipsis">{nextEpisode.subtitle}</div>}
              <div className="t-footnote t-num">
                {t("player.nextEpisodeCountdown", { sec: nextEpisodeCountdown.remainingSec })}
              </div>
            </div>
            <FocusGroup id={`${scopeId}-next`} className="tv-pvc-next-actions">
              <TVButton
                size="md"
                variant="solid"
                disabled={!ctrl.quickBarFocused}
                icon={<SkipForward size="1em" />}
                onSelect={() => {
                  nextAutoTriggeredRef.current = `${src}:${nextEpisode.title}`;
                  endedNotifiedRef.current = `${src}:${startSeconds}`;
                  setCtrl((prev) => ({ ...prev, quickBarFocused: false }));
                  nextEpisode.onPlayNext();
                }}
              >
                {t("player.playNow")}
              </TVButton>
              <TVButton
                size="md"
                variant="plain"
                disabled={!ctrl.quickBarFocused}
                icon={<X size="1em" />}
                onSelect={() =>
                  setCtrl((prev) => ({ ...prev, nextEpisodeDismissed: true, quickBarFocused: false }))
                }
              >
                {t("player.cancel")}
              </TVButton>
            </FocusGroup>
          </div>
        )}

        {/* Main OSD (hidden when drawer is open to enforce <= 3 simultaneous backdrop-filter layers) */}
        {!internalError && hasPlayableSource && !ctrl.drawerOpen && (
          <div className={`tv-pvc-hud ${ctrl.osdVisible ? "" : "is-hidden"}`}>
            <div className="tv-pvc-top">
              <div className="tv-pvc-meta">
                <div className="t-title2 t-ellipsis">{title}</div>
                {subtitle && <div className="t-callout t-secondary t-ellipsis">{subtitle}</div>}
                {effectiveBadges.length > 0 && (
                  <div className="tv-pvc-badges">
                    {effectiveBadges.map((badge, idx) => (
                      <span key={`${badge}-${idx}`} className="tv-pvc-badge">
                        {badge}
                      </span>
                    ))}
                  </div>
                )}
              </div>

              <FocusGroup id={`${scopeId}-quick`} className="tv-pvc-top-right glass-thin">
                {quickActions?.map((qa, idx) => (
                  <QuickCapsuleButton
                    key={qa.id}
                    label={qa.label}
                    icon={qa.icon}
                    active={qa.active}
                    autoFocus={ctrl.quickBarFocused && idx === 0}
                    disabled={!ctrl.quickBarFocused}
                    iconOnly={Boolean(qa.icon)}
                    onSelect={qa.onSelect}
                  />
                ))}
                <QuickCapsuleButton
                  label={t("player.moreOptions")}
                  icon={<SlidersHorizontal size="1.15em" />}
                  autoFocus={ctrl.quickBarFocused && (!quickActions || quickActions.length === 0)}
                  disabled={!ctrl.quickBarFocused}
                  onSelect={() =>
                    setCtrl((prev) => ({ ...prev, drawerOpen: true, quickBarFocused: false, osdVisible: true }))
                  }
                />
                <QuickCapsuleButton
                  label={t("player.exit")}
                  icon={<ArrowLeft size="1.15em" />}
                  disabled={!ctrl.quickBarFocused}
                  onSelect={() => {
                    callbacksRef.current.onTimeUpdate?.(ctrlRef.current.currentTime, ctrlRef.current.duration);
                    if (useNativeMpv) {
                      nativeOpenedRef.current = false;
                      NativeBridge.player.stop();
                    }
                    callbacksRef.current.onBack();
                  }}
                />
              </FocusGroup>
            </div>

            <div className="tv-pvc-bottom">
              <div className="tv-pvc-timeline-wrap">
                {ctrl.paused && ctrl.scrubTime !== null && (
                  <div className="tv-pvc-scrub-bubble" style={{ left: scrubBubbleLeft }}>
                    <span className="tv-pvc-scrub-time t-num">{formatPlayerTime(ctrl.scrubTime)}</span>
                    <span className="tv-pvc-scrub-hint">{t("player.scrubHint")}</span>
                  </div>
                )}

                <div className="tv-pvc-track">
                  <div className="tv-pvc-track-fill" style={{ width: `${(progressRatio * 100).toFixed(2)}%` }} />
                  {scrubRatio !== null && (
                    <div className="tv-pvc-track-preview" style={{ width: `${(scrubRatio * 100).toFixed(2)}%` }} />
                  )}
                  <div
                    className="tv-pvc-track-knob"
                    style={{ left: `${((scrubRatio ?? progressRatio) * 100).toFixed(2)}%` }}
                  />
                </div>
              </div>

              <div className="tv-pvc-time-row">
                <span className="t-num">
                  {formatPlayerTime(ctrl.scrubTime ?? ctrl.currentTime)} / {formatPlayerTime(ctrl.duration)}
                </span>
                <span className="t-num">
                  {ctrl.playbackRate !== 1 ? `${ctrl.playbackRate}×` : ""}
                </span>
              </div>
            </div>
          </div>
        )}
      </FocusScope>

      {/* Bottom 4-Tab Cinema Noir Glass Drawer */}
      <FocusScope id={`${scopeId}-drawer`} active={appActive && ctrl.drawerOpen}>
        <AnimatePresence>
          {ctrl.drawerOpen && (
            <motion.div
              className="tv-pvc-drawer glass-thick"
                initial={{ y: "100%", opacity: 0.6 }}
                animate={{ y: 0, opacity: 1 }}
                exit={{ y: "100%", opacity: 0.6 }}
                transition={spring.sheet}
              >
                <div className="tv-pvc-drawer-head">
                  <TVTabs
                    id={`${scopeId}-drawer-tabs`}
                    items={drawerTabItems}
                    value={ctrl.activeDrawerTab}
                    onChange={(tab) => setCtrl((prev) => ({ ...prev, activeDrawerTab: tab }))}
                  />
                  <TVButton
                    icon={<ChevronDown size="1em" />}
                    variant="plain"
                    aiLabel={t("player.back")}
                    onSelect={closeDrawer}
                  >
                    {t("player.back")}
                  </TVButton>
                </div>

                <TVScrollView className="tv-pvc-drawer-body">
                  {ctrl.activeDrawerTab === "info" && (
                    <div className="tv-pvc-info-grid">
                      {posterUrl && (
                        <img src={posterUrl} alt={title} className="tv-pvc-info-poster" draggable={false} />
                      )}
                      <div className="tv-pvc-info-content">
                        <div className="t-title3">{title}</div>
                        {subtitle && <div className="t-callout t-secondary">{subtitle}</div>}
                        {effectiveBadges.length > 0 && (
                          <div className="tv-pvc-badges">
                            {effectiveBadges.map((b, i) => (
                              <span key={`${b}-${i}`} className="tv-pvc-badge">
                                {b}
                              </span>
                            ))}
                          </div>
                        )}
                        {videoColorSummary && (
                          <div className="t-footnote t-secondary">色彩管线: {videoColorSummary}</div>
                        )}
                        {description && <div className="t-body t-secondary">{description}</div>}

                        <div className="t-footnote t-secondary">{t("player.speed")}</div>
                        <FocusGroup id={`${scopeId}-rates`} className="tv-pvc-pill-row">
                          {PLAYBACK_RATES.map((rate) => (
                            <TVButton
                              key={rate}
                              active={Math.abs(ctrl.playbackRate - rate) < 0.01}
                              onSelect={() => applyRate(rate)}
                            >
                              {rate}×
                            </TVButton>
                          ))}
                          <TVButton
                            icon={<RotateCcw size="1em" />}
                            onSelect={() => {
                              performSeekTo(0);
                              closeDrawer();
                            }}
                          >
                            {t("player.restart")}
                          </TVButton>
                          <TVButton
                            icon={<ArrowLeft size="1em" />}
                            onSelect={() => {
                              callbacksRef.current.onTimeUpdate?.(ctrlRef.current.currentTime, ctrlRef.current.duration);
                              if (useNativeMpv) {
                                nativeOpenedRef.current = false;
                                NativeBridge.player.stop();
                              }
                              callbacksRef.current.onBack();
                            }}
                          >
                            {t("player.exit")}
                          </TVButton>
                        </FocusGroup>
                      </div>
                    </div>
                  )}

                  {ctrl.activeDrawerTab === "episodes" && (
                    <div className="tv-pvc-drawer-stack">
                      {episodes && episodes.length > 0 ? (
                        <FocusGroup id={`${scopeId}-episodes`} className="tv-pvc-episodes-grid">
                          {episodes.map((ep) => {
                            const epPct =
                              ep.duration && ep.duration > 0 && ep.progressSeconds
                                ? Math.max(0, Math.min(100, (ep.progressSeconds / ep.duration) * 100))
                                : 0;
                            return (
                              <TVCard
                                key={ep.id}
                                aiLabel={ep.title}
                                active={ep.active}
                                autoFocus={ep.active}
                                className="tv-pvc-ep-card"
                                onSelect={() => {
                                  ep.onSelect();
                                  closeDrawer();
                                }}
                              >
                                {ep.thumbnailUrl && (
                                  <div className="tv-pvc-ep-thumb">
                                    <img src={ep.thumbnailUrl} alt={ep.title} loading="lazy" draggable={false} />
                                    {epPct > 1 && (
                                      <div className="tv-pvc-ep-progress">
                                        <div style={{ width: `${epPct}%` }} />
                                      </div>
                                    )}
                                  </div>
                                )}
                                <div className="t-callout t-ellipsis">{ep.title}</div>
                                {ep.subtitle && (
                                  <div className="t-footnote t-secondary t-ellipsis">{ep.subtitle}</div>
                                )}
                              </TVCard>
                            );
                          })}
                        </FocusGroup>
                      ) : (
                        <div className="t-body t-secondary">{t("player.noEpisodes")}</div>
                      )}
                    </div>
                  )}

                  {ctrl.activeDrawerTab === "subtitles" && (
                    <div className="tv-pvc-drawer-stack">
                      <FocusGroup id={`${scopeId}-subs`}>
                        <TVSection>
                          <TVListRow
                            title={t("player.subtitlesOff")}
                            checked={!hasActiveSubtitle}
                            onSelect={() => {
                              setSubOverrideOff(true);
                              setSelectedSubTrack("no");
                              userPickedSubRef.current = true;
                              tempSubAutoEnabledRef.current = false;
                              tempSubTrackIdRef.current = null;
                              pendingTempSubOffIdRef.current = null;
                              setCtrl((prev) => ({ ...prev, subtitlesOn: false, tempSubRemainingSec: 0 }));
                              if (useNativeMpv) {
                                NativeBridge.player.setSubtitleTrack("no");
                              } else if (videoRef.current?.textTracks) {
                                for (let i = 0; i < videoRef.current.textTracks.length; i++) {
                                  videoRef.current.textTracks[i].mode = "disabled";
                                }
                              }
                            }}
                          />
                          {mergedSubtitleItems.propSubs.map((sub) => (
                            <TVListRow
                              key={sub.id}
                              title={sub.label}
                              value={sub.lang?.toUpperCase()}
                              checked={!subOverrideOff && Boolean(sub.selected)}
                              onSelect={() => {
                                setSubOverrideOff(false);
                                userPickedSubRef.current = true;
                                tempSubAutoEnabledRef.current = false;
                                tempSubTrackIdRef.current = null;
                                pendingTempSubOffIdRef.current = null;
                                setCtrl((prev) => ({ ...prev, subtitlesOn: true, tempSubRemainingSec: 0 }));
                                sub.onSelect();
                              }}
                            />
                          ))}
                          {mergedSubtitleItems.extraNative.map((track) => (
                            <TVListRow
                              key={`native-sub-${track.id}`}
                              title={track.title || track.lang || `Subtitle ${track.id}`}
                              value={track.lang?.toUpperCase()}
                              checked={!subOverrideOff && selectedSubTrack === track.id && ctrl.tempSubRemainingSec <= 0}
                              onSelect={() => {
                                setSubOverrideOff(false);
                                setSelectedSubTrack(track.id);
                                userPickedSubRef.current = true;
                                tempSubAutoEnabledRef.current = false;
                                tempSubTrackIdRef.current = null;
                                pendingTempSubOffIdRef.current = null;
                                setCtrl((prev) => ({ ...prev, subtitlesOn: true, tempSubRemainingSec: 0 }));
                                NativeBridge.player.setSubtitleTrack(track.id);
                              }}
                            />
                          ))}
                        </TVSection>
                      </FocusGroup>

                      <div className="tv-pvc-delay-row">
                        <span className="t-body">
                          {t("player.subtitleDelay")}:{" "}
                          <span className="t-num">
                            {subDelay >= 0 ? `+${subDelay.toFixed(1)}s` : `${subDelay.toFixed(1)}s`}
                          </span>
                        </span>
                        <FocusGroup id={`${scopeId}-sub-delay`} className="tv-pvc-pill-row">
                          <TVButton
                            onSelect={() => {
                              const next = Number((subDelay - 0.5).toFixed(1));
                              pendingInitialSubDelayRef.current = null;
                              setSubDelay(next);
                              setCtrl((prev) => ({ ...prev, subDelay: next }));
                              if (useNativeMpv) NativeBridge.player.setSubtitleDelay(next);
                            }}
                          >
                            -0.5s
                          </TVButton>
                          <TVButton
                            onSelect={() => {
                              pendingInitialSubDelayRef.current = null;
                              setSubDelay(0);
                              setCtrl((prev) => ({ ...prev, subDelay: 0 }));
                              if (useNativeMpv) NativeBridge.player.setSubtitleDelay(0);
                            }}
                          >
                            0s
                          </TVButton>
                          <TVButton
                            onSelect={() => {
                              const next = Number((subDelay + 0.5).toFixed(1));
                              pendingInitialSubDelayRef.current = null;
                              setSubDelay(next);
                              setCtrl((prev) => ({ ...prev, subDelay: next }));
                              if (useNativeMpv) NativeBridge.player.setSubtitleDelay(next);
                            }}
                          >
                            +0.5s
                          </TVButton>
                        </FocusGroup>
                      </div>

                      {subtitlePanelExtra}
                    </div>
                  )}

                  {ctrl.activeDrawerTab === "audio" && (
                    <div className="tv-pvc-drawer-stack">
                      <FocusGroup id={`${scopeId}-audio`}>
                        <TVSection
                          title={t("player.audioTracks")}
                          footer={audioOutputSummary ? `${t("player.audioOutput")}: ${audioOutputSummary}` : undefined}
                        >
                          {nativeAudioTracks.length > 0 ? (
                            nativeAudioTracks.map((track) => (
                              <TVListRow
                                key={track.id}
                                icon={<Volume2 size="1em" />}
                                title={track.label}
                                value={track.codec?.toUpperCase()}
                                checked={selectedAudioTrack === track.id}
                                onSelect={() => {
                                  setSelectedAudioTrack(track.id);
                                  if (useNativeMpv) NativeBridge.player.selectAudio(track.id);
                                }}
                              />
                            ))
                          ) : (
                            <TVListRow
                              icon={<Volume2 size="1em" />}
                              title={t("player.audioTrackDefault")}
                              checked
                              onSelect={() => {}}
                            />
                          )}
                        </TVSection>

                        <TVSection>
                          <TVToggleRow
                            title={t("player.nightMode")}
                            subtitle={t("player.nightModeSub")}
                            checked={Boolean(audioFilter.nightMode)}
                            onToggle={() => {
                              const next = { ...audioFilter, nightMode: !audioFilter.nightMode };
                              setAudioFilter(next);
                              if (useNativeMpv) NativeBridge.player.setAudioFilter(next);
                            }}
                          />
                          <TVToggleRow
                            title={t("player.dialogueEnhance")}
                            subtitle={t("player.dialogueEnhanceSub")}
                            checked={Boolean(audioFilter.dialogueEnhance)}
                            onToggle={() => {
                              const next = { ...audioFilter, dialogueEnhance: !audioFilter.dialogueEnhance };
                              setAudioFilter(next);
                              if (useNativeMpv) NativeBridge.player.setAudioFilter(next);
                            }}
                          />
                        </TVSection>
                      </FocusGroup>
                    </div>
                  )}

                  {extraTabs?.map((tab) =>
                    ctrl.activeDrawerTab === tab.id ? (
                      <div key={tab.id} className="tv-pvc-drawer-stack">
                        {tab.render({
                          closeDrawer,
                          isPaused: ctrl.paused,
                          currentTime: ctrl.currentTime
                        })}
                      </div>
                    ) : null
                  )}
                </TVScrollView>
              </motion.div>
            )}
          </AnimatePresence>
        </FocusScope>
      </div>
  );
};

