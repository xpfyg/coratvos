import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, FastForward, Gauge, Pause, Play, Rewind, SkipForward } from "lucide-react";
import { useIsAppActive } from "../system/apps/AppHost";
import { isNativeHost, NativeBridge, type DrmMediaRequest } from "../system/bridge/nativeBridge";
import { FocusGroup, FocusScope } from "../system/focus/react";
import { AudioSession } from "./audio";
import { ProgressBar, TVButton } from "./components";
import { acquireUnderlaySurface } from "./drm";
import { useBack, useRemoteCommand, useRemoteProfile } from "./hooks";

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
  const useDrmMode = Boolean(drmRequest && isNativeHost());

  const videoRef = useRef<HTMLVideoElement>(null);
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
    if (overlayOpen) return false;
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
    if (v.paused) {
      void v.play().catch(() => {});
      setPaused(false);
    } else {
      v.pause();
      setPaused(true);
    }
    revealOsd();
  }, [useDrmMode, revealOsd]);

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
    if (cmd.type === "nav" && !overlayOpen && !gateOverlay && !loading && !internalError) {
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
    <FocusScope id={scopeId}>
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
            autoPlay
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
            onPlay={() => setPaused(false)}
            onPause={() => {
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
