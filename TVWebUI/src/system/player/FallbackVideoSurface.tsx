import React, { useEffect, useRef, useState } from "react";
import { NativeBridge, type FallbackVideoDirective } from "../bridge/nativeBridge";

/**
 * 兜底视频渲染层：当宿主机器尚未安装 `mpv` 时，由 ffmpeg fMP4-HLS 或直接流
 * 通过本层在桌面下方渲染视频，并把进度回传给宿主与 NAS 播放器 HUD。
 */
export const FallbackVideoSurface: React.FC = () => {
  const [streamURL, setStreamURL] = useState<string | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const savedRateRef = useRef(1);
  const boostingRef = useRef(false);
  const startAtRef = useRef(0);

  useEffect(() => {
    return NativeBridge.onFallbackVideo((dir: FallbackVideoDirective) => {
      const v = videoRef.current;
      switch (dir.action) {
        case "open":
          startAtRef.current = dir.startSeconds ?? 0;
          boostingRef.current = false;
          savedRateRef.current = 1;
          setStreamURL(dir.url || null);
          break;
        case "stop":
          if (v) {
            v.pause();
            v.removeAttribute("src");
            v.load();
          }
          setStreamURL(null);
          break;
        case "togglePlay":
          if (!v) break;
          if (v.paused) void v.play().catch(() => {});
          else v.pause();
          break;
        case "play":
          if (v && v.paused) void v.play().catch(() => {});
          break;
        case "pause":
          if (v && !v.paused) v.pause();
          break;
        case "seek":
          if (v && typeof dir.time === "number") {
            v.currentTime = Math.max(0, dir.time);
          }
          break;
        case "seekDelta":
          if (v && typeof dir.delta === "number") {
            v.currentTime = Math.max(0, v.currentTime + dir.delta);
          }
          break;
        case "setRate":
          if (v && typeof dir.rate === "number") {
            savedRateRef.current = dir.rate;
            v.playbackRate = dir.rate;
          }
          break;
        case "setHold2x":
          if (!v) break;
          if (dir.active && !boostingRef.current) {
            savedRateRef.current = v.playbackRate || 1;
            boostingRef.current = true;
            v.playbackRate = 2;
          } else if (!dir.active && boostingRef.current) {
            boostingRef.current = false;
            v.playbackRate = savedRateRef.current || 1;
          }
          break;
      }
    });
  }, []);

  if (!streamURL) return null;

  const pushTelemetry = (v: HTMLVideoElement, err?: string | null) => {
    NativeBridge.reportFallbackTelemetry({
      isActive: true,
      isPlaying: !v.paused && !v.ended,
      isBuffering: v.readyState < 3 && !err,
      currentTime: Number.isFinite(v.currentTime) ? v.currentTime : 0,
      duration: Number.isFinite(v.duration) ? v.duration : 0,
      playbackRate: v.playbackRate || 1,
      isBoosting2x: boostingRef.current,
      error: err ?? null
    });
  };

  return (
    <div
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 0,
        background: "#000",
        pointerEvents: "none"
      }}
    >
      <video
        ref={videoRef}
        src={streamURL}
        autoPlay
        playsInline
        style={{ width: "100%", height: "100%", objectFit: "contain" }}
        onLoadedMetadata={(e) => {
          const v = e.currentTarget;
          if (startAtRef.current > 2 && Number.isFinite(v.duration) && startAtRef.current < v.duration - 5) {
            v.currentTime = startAtRef.current;
          }
          startAtRef.current = 0;
          pushTelemetry(v);
        }}
        onTimeUpdate={(e) => pushTelemetry(e.currentTarget)}
        onPlay={(e) => pushTelemetry(e.currentTarget)}
        onPause={(e) => pushTelemetry(e.currentTarget)}
        onWaiting={(e) => pushTelemetry(e.currentTarget)}
        onPlaying={(e) => pushTelemetry(e.currentTarget)}
        onError={(e) => {
          const v = e.currentTarget;
          pushTelemetry(v, v.error?.message || "视频流解码失败，建议安装 mpv 开启杜比硬解");
        }}
      />
    </div>
  );
};
