import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { TVPlayerViewController } from "../../sdk/video";
import type { SystemPhase } from "../apps/AppManager";
import { isNativeHost, NativeBridge } from "../bridge/nativeBridge";
import { InputRouter } from "../input/InputRouter";
import { useI18n } from "../i18n";
import "./casting-overlay.css";

export interface CastSessionState {
  sessionId: string;
  url: string;
  title: string;
  subtitle: string;
  posterUrl?: string;
  headers?: Record<string, string>;
  startSeconds: number;
}

export interface CastingPlayerOverlayProps {
  phase: SystemPhase;
  stopSignal?: number;
  onCastStart?: () => void;
  onCastActiveChange?: (active: boolean) => void;
}

export const CastingPlayerOverlay: React.FC<CastingPlayerOverlayProps> = ({
  phase,
  stopSignal = 0,
  onCastStart,
  onCastActiveChange
}) => {
  const { t } = useI18n();
  const [castSession, setCastSession] = useState<CastSessionState | null>(null);
  const castSessionRef = useRef<CastSessionState | null>(null);
  castSessionRef.current = castSession;
  const phaseRef = useRef(phase);
  phaseRef.current = phase;
  const containerRef = useRef<HTMLDivElement>(null);
  const isPausedRef = useRef(false);
  const lastReportAtRef = useRef(0);

  const readBrowserPausedState = useCallback((): boolean => {
    const videoEl = containerRef.current?.querySelector("video") as HTMLVideoElement | null;
    if (videoEl && typeof videoEl.paused === "boolean") {
      return videoEl.paused;
    }
    return isPausedRef.current;
  }, []);

  useEffect(() => {
    if (typeof document !== "undefined") {
      if (castSession) {
        document.documentElement.dataset.coraCastingActive = "1";
      } else {
        delete document.documentElement.dataset.coraCastingActive;
      }
    }
    onCastActiveChange?.(Boolean(castSession));
    return () => {
      if (castSession) onCastActiveChange?.(false);
    };
  }, [castSession, onCastActiveChange]);

  useEffect(() => {
    return () => {
      if (typeof document !== "undefined") {
        delete document.documentElement.dataset.coraCastingActive;
      }
    };
  }, []);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || isNativeHost()) return;
    const onPlay = () => {
      isPausedRef.current = false;
    };
    const onPause = () => {
      isPausedRef.current = true;
    };
    el.addEventListener("play", onPlay, true);
    el.addEventListener("pause", onPause, true);
    return () => {
      el.removeEventListener("play", onPlay, true);
      el.removeEventListener("pause", onPause, true);
    };
  }, [castSession?.sessionId]);

  useEffect(() => {
    return NativeBridge.onPlayerTick((tick) => {
      if (castSessionRef.current && tick.isActive) {
        isPausedRef.current = Boolean(tick.paused ?? !tick.isPlaying);
      }
    });
  }, []);

  const restoreLauncherRemoteIfHome = useCallback(() => {
    if (phaseRef.current === "home") {
      NativeBridge.syncRemoteState({
        scene: "launcher",
        activeAppName: "CoraOS",
        activeGameId: null,
        player: {}
      });
    }
  }, []);

  const closeSession = useCallback(
    (reason: "user_back" | "ended" | "remote_stop" | "app_launch") => {
      const cur = castSessionRef.current;
      if (!cur) return;
      castSessionRef.current = null;
      if (typeof document !== "undefined") {
        delete document.documentElement.dataset.coraCastingActive;
      }
      setCastSession(null);
      if (reason !== "remote_stop") {
        void NativeBridge.casting.reportDlnaState({
          sessionId: cur.sessionId,
          state: "STOPPED",
          reason: reason === "ended" ? "ended" : "user_back"
        });
      }
      if (reason !== "app_launch") {
        restoreLauncherRemoteIfHome();
      }
    },
    [restoreLauncherRemoteIfHome]
  );

  const prevStopSignalRef = useRef(stopSignal);
  useLayoutEffect(() => {
    if (stopSignal === prevStopSignalRef.current) return;
    prevStopSignalRef.current = stopSignal;
    if (castSessionRef.current) {
      closeSession("app_launch");
    }
  }, [stopSignal, closeSession]);

  useEffect(() => {
    return NativeBridge.onRemoteCommand((cmd) => {
      if (cmd?.type !== "cast") return;
      if (cmd.action === "open" && cmd.url) {
        if (typeof document !== "undefined") {
          document.documentElement.dataset.coraCastingActive = "1";
        }
        onCastStart?.();
        lastReportAtRef.current = 0;
        isPausedRef.current = false;
        setCastSession({
          sessionId: cmd.sessionId || `dlna_${Date.now()}`,
          url: cmd.url,
          title: cmd.title || t("casting.defaultTitle"),
          subtitle: cmd.stringValue || cmd.subtitle || t("casting.dlnaBadge"),
          posterUrl: cmd.posterUrl,
          headers: cmd.headers,
          startSeconds: typeof cmd.startSeconds === "number" ? cmd.startSeconds : 0
        });
        return;
      }
      const cur = castSessionRef.current;
      if (!cur) return;
      if (cmd.sessionId && cmd.sessionId !== cur.sessionId) return;

      if (cmd.action === "stop") {
        closeSession("remote_stop");
        return;
      }
      // In native Electron mode CrossHost drives mpvEngine directly via setPaused/seek
      // and broadcasts onPlayerTick; in non-native/browser mode inspect the real <video>.paused state.
      if (!isNativeHost()) {
        const currentlyPaused = readBrowserPausedState();
        isPausedRef.current = currentlyPaused;
        if (cmd.action === "play" && currentlyPaused) {
          isPausedRef.current = false;
          InputRouter.dispatch({ type: "player", action: "togglePlay" });
        } else if (cmd.action === "pause" && !currentlyPaused) {
          isPausedRef.current = true;
          InputRouter.dispatch({ type: "player", action: "togglePlay" });
        } else if (cmd.action === "seek" && typeof cmd.position === "number") {
          InputRouter.dispatch({ type: "player", action: "seekTo", value: cmd.position });
        }
      }
    });
  }, [closeSession, onCastStart, readBrowserPausedState, t]);

  if (!castSession) return null;

  return (
    <div ref={containerRef} className="cora-casting-overlay" data-cast-session={castSession.sessionId}>
      <TVPlayerViewController
        key={castSession.sessionId}
        src={castSession.url}
        headers={castSession.headers}
        preferNativeMpv={true}
        title={castSession.title}
        subtitle={castSession.subtitle}
        metadataBadges={["DLNA"]}
        posterUrl={castSession.posterUrl}
        startSeconds={castSession.startSeconds}
        onTimeUpdate={(pos, dur) => {
          const now = Date.now();
          if (now - lastReportAtRef.current < 1000) return;
          lastReportAtRef.current = now;
          const paused = !isNativeHost() ? readBrowserPausedState() : isPausedRef.current;
          void NativeBridge.casting.reportDlnaState({
            sessionId: castSession.sessionId,
            state: paused ? "PAUSED_PLAYBACK" : "PLAYING",
            position: pos,
            duration: dur
          });
        }}
        onEnded={() => closeSession("ended")}
        onBack={() => closeSession("user_back")}
      />
    </div>
  );
};
