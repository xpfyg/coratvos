export type PlayerDrawerTabId = "info" | "episodes" | "subtitles" | "audio" | (string & {});

export interface PlayerControllerState {
  streamSrc: string;
  paused: boolean;
  currentTime: number;
  duration: number;
  playbackRate: number;
  savedRateBeforeHold: number;
  isBoosting2x: boolean;
  scrubTime: number | null;
  drawerOpen: boolean;
  activeDrawerTab: PlayerDrawerTabId;
  quickBarFocused: boolean;
  osdVisible: boolean;
  subtitlesOn: boolean;
  subDelay: number;
  tempSubRemainingSec: number;
  seekFlash: { delta: number; seq: number } | null;
  playPauseFlash: { icon: "play" | "pause"; seq: number } | null;
  nextEpisodeDismissed: boolean;
}

export function clampPlayerTime(timeSec: number, durationSec: number): number {
  if (!Number.isFinite(timeSec) || timeSec <= 0) return 0;
  if (Number.isFinite(durationSec) && durationSec > 0) {
    return Math.max(0, Math.min(durationSec, timeSec));
  }
  return Math.max(0, timeSec);
}

export function formatPlayerTime(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return "0:00";
  const total = Math.floor(sec);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) {
    return `${h}:${m < 10 ? "0" : ""}${m}:${s < 10 ? "0" : ""}${s}`;
  }
  return `${m}:${s < 10 ? "0" : ""}${s}`;
}

export function createInitialPlayerState(opts?: {
  startSeconds?: number;
  subtitlesOn?: boolean;
  streamSrc?: string;
  initialSubDelay?: number;
}): PlayerControllerState {
  const initSubDelay =
    typeof opts?.initialSubDelay === "number" && Number.isFinite(opts.initialSubDelay)
      ? Number(opts.initialSubDelay.toFixed(1))
      : 0;
  return {
    streamSrc: opts?.streamSrc ?? "",
    paused: false,
    currentTime: opts?.startSeconds && opts.startSeconds > 0 ? opts.startSeconds : 0,
    duration: 0,
    playbackRate: 1,
    savedRateBeforeHold: 1,
    isBoosting2x: false,
    scrubTime: null,
    drawerOpen: false,
    activeDrawerTab: "info",
    quickBarFocused: false,
    osdVisible: true,
    subtitlesOn: Boolean(opts?.subtitlesOn),
    subDelay: initSubDelay,
    tempSubRemainingSec: 0,
    seekFlash: null,
    playPauseFlash: null,
    nextEpisodeDismissed: false
  };
}

export function computeNextEpisodeCountdown(
  currentTime: number,
  duration: number,
  hasNextEpisode: boolean,
  dismissed: boolean,
  drawerOpen: boolean,
  scrubActive = false
): { visible: boolean; remainingSec: number } {
  if (!hasNextEpisode || dismissed || drawerOpen || scrubActive) {
    return { visible: false, remainingSec: 0 };
  }
  if (!Number.isFinite(duration) || duration <= 0 || !Number.isFinite(currentTime)) {
    return { visible: false, remainingSec: 0 };
  }
  const remaining = duration - currentTime;
  if (remaining > 0 && remaining <= 15) {
    return { visible: true, remainingSec: Math.max(1, Math.min(15, Math.ceil(remaining))) };
  }
  return { visible: false, remainingSec: 0 };
}

export function reducePlayerLeftRight(
  state: PlayerControllerState,
  dir: "left" | "right",
  stepSec = 15
): {
  state: PlayerControllerState;
  seekDelta?: number;
  activateTempSub?: boolean;
} {
  if (state.drawerOpen || state.quickBarFocused) {
    return { state };
  }

  const delta = dir === "left" ? -stepSec : stepSec;
  if (state.paused) {
    const base = state.scrubTime !== null ? state.scrubTime : state.currentTime;
    const nextScrub = clampPlayerTime(base + delta, state.duration);
    return {
      state: {
        ...state,
        scrubTime: nextScrub,
        osdVisible: true
      }
    };
  }

  const nextTime = clampPlayerTime(state.currentTime + delta, state.duration);
  const activateTempSub = dir === "left" && (!state.subtitlesOn || state.tempSubRemainingSec > 0);
  return {
    state: {
      ...state,
      currentTime: nextTime,
      osdVisible: true,
      seekFlash: { delta, seq: (state.seekFlash?.seq ?? 0) + 1 },
      tempSubRemainingSec: activateTempSub ? 15 : state.tempSubRemainingSec
    },
    seekDelta: delta,
    activateTempSub
  };
}

export function reducePlayerSelect(state: PlayerControllerState): {
  state: PlayerControllerState;
  commitSeekTo?: number;
  togglePlay?: boolean;
} {
  if (state.drawerOpen || state.quickBarFocused) {
    return { state };
  }

  if (state.paused && state.scrubTime !== null) {
    const target = state.scrubTime;
    return {
      state: {
        ...state,
        currentTime: target,
        scrubTime: null,
        osdVisible: true
      },
      commitSeekTo: target
    };
  }

  const nextPaused = !state.paused;
  return {
    state: {
      ...state,
      paused: nextPaused,
      scrubTime: nextPaused ? state.scrubTime : null,
      osdVisible: true,
      playPauseFlash: {
        icon: nextPaused ? "pause" : "play",
        seq: (state.playPauseFlash?.seq ?? 0) + 1
      }
    },
    togglePlay: true
  };
}

export function reducePlayerBack(state: PlayerControllerState): {
  state: PlayerControllerState;
  exitPlayer: boolean;
} {
  if (state.drawerOpen) {
    return {
      state: { ...state, drawerOpen: false },
      exitPlayer: false
    };
  }
  if (state.quickBarFocused) {
    return {
      state: { ...state, quickBarFocused: false },
      exitPlayer: false
    };
  }
  if (state.scrubTime !== null) {
    return {
      state: { ...state, scrubTime: null },
      exitPlayer: false
    };
  }
  return { state, exitPlayer: true };
}

export function reduceHold2x(
  state: PlayerControllerState,
  active: boolean
): { state: PlayerControllerState; nextRate?: number } {
  if (active && !state.isBoosting2x) {
    return {
      state: {
        ...state,
        savedRateBeforeHold: state.playbackRate,
        isBoosting2x: true,
        playbackRate: 2
      },
      nextRate: 2
    };
  }
  if (!active && state.isBoosting2x) {
    const restored = state.savedRateBeforeHold || 1;
    return {
      state: {
        ...state,
        isBoosting2x: false,
        playbackRate: restored
      },
      nextRate: restored
    };
  }
  return { state };
}

export function reduceTempSubTick(state: PlayerControllerState): {
  state: PlayerControllerState;
  expired: boolean;
} {
  if (state.tempSubRemainingSec <= 0) {
    return { state, expired: false };
  }
  const next = state.tempSubRemainingSec - 1;
  if (next <= 0) {
    return {
      state: { ...state, tempSubRemainingSec: 0 },
      expired: true
    };
  }
  return {
    state: { ...state, tempSubRemainingSec: next },
    expired: false
  };
}

export function countVisibleGlassLayers(opts: {
  drawerOpen: boolean;
  isBoosting2x: boolean;
  quickActionsCount: number;
  osdVisible: boolean;
  scrubActive: boolean;
  tempSubActive: boolean;
  nextEpisodeVisible: boolean;
  playPauseFlashVisible: boolean;
  seekFlashVisible: boolean;
}): number {
  if (opts.drawerOpen) {
    // Only the drawer itself uses .glass-thick when drawer is open (all floating pills are hidden)
    return 1;
  }
  let count = 0;
  // Count each real backdrop-filter (.glass-*) element individually:
  // 1) .tv-pvc-top-right.glass-thin (mounted whenever HUD is mounted, even while fading)
  // 2) .tv-pvc-status-pill.glass-regular (when 2x boost or temporary 15s subtitles active)
  // 3) .tv-pvc-next-capsule.glass-regular (when next episode countdown visible and not scrubbing)
  // Note: .tv-pvc-scrub-bubble, .tv-pvc-flash, and .tv-pvc-seek-flash use opaque Cinema Noir surfaces (no backdrop-filter).
  if (opts.osdVisible || opts.quickActionsCount >= 0) count += 1;
  if (opts.isBoosting2x || opts.tempSubActive) count += 1;
  if (opts.nextEpisodeVisible && !opts.scrubActive) count += 1;
  return count;
}
