import React, { useEffect, useRef, useState } from "react";
import { motion } from "motion/react";
import { useAudioSession } from "../audio/AudioSession";
import type { DynamicWallpaperStyle } from "../bridge/types";
import { ease } from "../motion/tokens";
import { inferWallpaperKindFromUrl, useSystemPrefs } from "../prefs/systemPrefs";

interface Props {
  dimmed: boolean;
  paused: boolean;
}

const PRESET_LAYERS: Record<Exclude<DynamicWallpaperStyle, "off" | "custom">, string[]> = {
  "aurora-flow": ["#0A84FF", "#30D158", "#5E5CE6"],
  "cyber-prism": ["#00F5D4", "#7B2CBF", "#FF2A85"],
  "deep-ocean": ["#0077B6", "#00B4D8", "#03045E"],
  "molten-gold": ["#FF9F0A", "#FF375F", "#BF5AF2"]
};

export const HomeWallpaper: React.FC<Props> = ({ dimmed, paused }) => {
  const [prefs] = useSystemPrefs();
  const audio = useAudioSession();
  const videoRef = useRef<HTMLVideoElement>(null);
  const [fallbackToImage, setFallbackToImage] = useState(false);
  const [nativeVideoPlaying, setNativeVideoPlaying] = useState(() =>
    typeof document !== "undefined" ? document.documentElement.classList.contains("native-video-playing") : false
  );
  const [docHidden, setDocHidden] = useState(() =>
    typeof document !== "undefined" ? document.visibilityState === "hidden" : false
  );

  const style: DynamicWallpaperStyle = prefs.wallpaperStyle || "off";
  const customUrl = (prefs.customWallpaperUrl || "").trim();

  useEffect(() => {
    setFallbackToImage(false);
  }, [customUrl]);

  useEffect(() => {
    if (typeof document === "undefined") return;
    const syncClass = () => {
      setNativeVideoPlaying(document.documentElement.classList.contains("native-video-playing"));
    };
    const syncVisibility = () => {
      setDocHidden(document.visibilityState === "hidden");
    };
    syncClass();
    syncVisibility();

    const observer = new MutationObserver(syncClass);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    document.addEventListener("visibilitychange", syncVisibility);
    return () => {
      observer.disconnect();
      document.removeEventListener("visibilitychange", syncVisibility);
    };
  }, []);

  const hasCustomUrl = style === "custom" && Boolean(customUrl);
  const effectiveKind = hasCustomUrl ? prefs.customWallpaperKind || inferWallpaperKindFromUrl(customUrl) : "image";
  const showCustomVideo = hasCustomUrl && effectiveKind === "video" && !fallbackToImage;
  const shouldPauseMedia = paused || Boolean(prefs.reduceMotion) || docHidden || nativeVideoPlaying;
  const effectiveMuted = !prefs.wallpaperSound || shouldPauseMedia || (audio.isPlaying && Boolean(audio.currentTrack));

  useEffect(() => {
    const el = videoRef.current;
    if (!el || !showCustomVideo) return;
    el.muted = effectiveMuted;
    el.volume = effectiveMuted ? 0 : 0.35;
    if (shouldPauseMedia) {
      el.pause();
    } else {
      void el.play().catch(() => {
        /* autoplay fallback: ensure muted playback if unmuted autoplay was blocked */
        if (!el.muted) {
          el.muted = true;
          void el.play().catch(() => {});
        }
      });
    }
  }, [showCustomVideo, shouldPauseMedia, effectiveMuted, customUrl]);

  if (style === "off") return null;

  const activePreset: Exclude<DynamicWallpaperStyle, "off" | "custom"> =
    style === "custom" ? "aurora-flow" : style;
  const presetColors = PRESET_LAYERS[activePreset];

  return (
    <motion.div
      className={`home-wallpaper ${shouldPauseMedia ? "is-paused" : ""} ${hasCustomUrl ? "is-custom" : `is-preset-${activePreset}`}`}
      animate={{
        opacity: dimmed ? 0.78 : 1,
        filter: dimmed ? "blur(16px) brightness(0.74)" : "blur(0px) brightness(1)"
      }}
      transition={{ duration: 0.45, ease: ease.out }}
      aria-hidden
    >
      {hasCustomUrl ? (
        showCustomVideo ? (
          <video
            key={customUrl}
            ref={videoRef}
            className="home-wallpaper-video"
            src={customUrl}
            autoPlay
            loop
            playsInline
            muted={effectiveMuted}
            onError={() => setFallbackToImage(true)}
          />
        ) : (
          <img
            key={`img-${customUrl}`}
            className="home-wallpaper-img kenburns"
            src={customUrl}
            alt=""
          />
        )
      ) : (
        <div className={`home-wallpaper-preset is-preset-${activePreset}`}>
          <div className="home-wallpaper-mesh" />
          <span
            className="wallpaper-orb o0"
            style={{ background: `radial-gradient(circle, ${presetColors[0]} 0%, transparent 68%)` }}
          />
          <span
            className="wallpaper-orb o1"
            style={{ background: `radial-gradient(circle, ${presetColors[1]} 0%, transparent 68%)` }}
          />
          <span
            className="wallpaper-orb o2"
            style={{ background: `radial-gradient(circle, ${presetColors[2]} 0%, transparent 68%)` }}
          />
          <div className="home-wallpaper-caustics" />
        </div>
      )}
      <div className="home-wallpaper-vignette" />
    </motion.div>
  );
};
