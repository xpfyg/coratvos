import React, { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { Volume1, Volume2, VolumeX } from "lucide-react";
import { NativeBridge } from "../bridge/nativeBridge";
import { spring } from "../motion/tokens";
import { useI18n } from "../i18n";
import "./volume-hud.css";

interface VolumeHudState {
  visible: boolean;
  volume: number;
  isMuted: boolean;
  passthrough: boolean;
}

const VOLUME_HUD_DISMISS_MS = 1500;

export const VolumeHUD: React.FC = () => {
  const { t } = useI18n();
  const [state, setState] = useState<VolumeHudState>({
    visible: false,
    volume: 50,
    isMuted: false,
    passthrough: false
  });
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    const clearTimer = () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };

    const off = NativeBridge.onRemoteCommand((cmd) => {
      const isVolumeHud = cmd.type === "volume_hud";
      const isAudioVolume =
        cmd.type === "audio" &&
        (cmd.action === "volume_up" || cmd.action === "volume_down" || cmd.action === "mute");
      if (!isVolumeHud && !isAudioVolume) return;

      const rawVol =
        typeof cmd.volume === "number" && Number.isFinite(cmd.volume)
          ? cmd.volume
          : typeof cmd.value === "number" && Number.isFinite(cmd.value)
            ? cmd.value
            : null;

      setState((prev) => {
        if (isVolumeHud) {
          const nextVol = rawVol !== null ? Math.max(0, Math.min(100, Math.round(rawVol))) : prev.volume;
          return {
            visible: true,
            volume: nextVol,
            isMuted: Boolean(cmd.isMuted),
            passthrough: Boolean(cmd.passthrough)
          };
        }

        if (cmd.action === "mute") {
          const nextMuted = typeof cmd.isMuted === "boolean" ? cmd.isMuted : !prev.isMuted;
          const nextVol = rawVol !== null ? Math.max(0, Math.min(100, Math.round(rawVol))) : prev.volume;
          return {
            visible: true,
            volume: nextVol,
            isMuted: nextMuted,
            passthrough: typeof cmd.passthrough === "boolean" ? cmd.passthrough : prev.passthrough
          };
        }

        const step = cmd.action === "volume_up" ? 6 : -6;
        const nextVol =
          rawVol !== null
            ? Math.max(0, Math.min(100, Math.round(rawVol)))
            : Math.max(0, Math.min(100, prev.volume + step));
        const nextMuted = typeof cmd.isMuted === "boolean" ? cmd.isMuted : false;
        return {
          visible: true,
          volume: nextVol,
          isMuted: nextMuted,
          passthrough: typeof cmd.passthrough === "boolean" ? cmd.passthrough : prev.passthrough
        };
      });

      clearTimer();
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        setState((prev) => ({ ...prev, visible: false }));
      }, VOLUME_HUD_DISMISS_MS);
    });

    return () => {
      off();
      clearTimer();
    };
  }, []);

  const displayPct = state.isMuted ? 0 : state.volume;
  const Icon = state.isMuted || state.volume === 0 ? VolumeX : state.volume < 50 ? Volume1 : Volume2;

  return (
    <div className="volume-hud-layer" aria-live="polite" aria-hidden={!state.visible}>
      <AnimatePresence>
        {state.visible && (
          <motion.div
            key="volume-hud-pill"
            data-testid="volume-hud"
            className={`volume-hud-pill glass-regular ${state.isMuted ? "is-muted" : ""}`}
            initial={{ opacity: 0, x: 24, scale: 0.94 }}
            animate={{ opacity: 1, x: 0, scale: 1 }}
            exit={{ opacity: 0, x: 18, scale: 0.96 }}
            transition={spring.sheet}
          >
            <span className="volume-hud-icon">
              <Icon size="1em" />
            </span>
            <div className="volume-hud-track">
              <div className="volume-hud-fill" style={{ height: `${displayPct}%` }} />
            </div>
            <span className="volume-hud-val t-footnote t-num">
              {state.isMuted ? t("cc.mutedShort") : `${state.volume}%`}
            </span>
            {state.passthrough && <span className="volume-hud-cec">CEC</span>}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
};
