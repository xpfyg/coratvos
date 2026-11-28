import { useSyncExternalStore } from "react";
import { Speech } from "../ai/speech";
import { NativeBridge } from "../bridge/nativeBridge";

export interface AudioLyricWord {
  text: string;
  startTime: number;
  endTime: number;
}

export interface AudioLyricLine {
  startTime: number;
  endTime: number;
  text: string;
  translation?: string;
  words?: AudioLyricWord[];
}

export type AudioRepeatMode = "all" | "one" | "shuffle";

export interface AudioTrackItem {
  id: string;
  title: string;
  artist: string;
  album?: string;
  coverUrl?: string;
  durationSec?: number;
  streamUrl?: string;
  badge?: string;
  isPreview?: boolean;
  clipStartSec?: number;
  extra?: Record<string, unknown>;
}

export interface AudioStreamResolved {
  url: string;
  durationSec?: number;
  isPreview?: boolean;
  clipStartSec?: number;
  badge?: string;
}

export interface AudioProviderAdapter {
  appName: string;
  resolveStream?: (track: AudioTrackItem) => Promise<AudioStreamResolved | string>;
  resolveLyrics?: (track: AudioTrackItem) => Promise<AudioLyricLine[]>;
  onQueueNearEnd?: (currentTrack: AudioTrackItem, queue: AudioTrackItem[]) => Promise<AudioTrackItem[]>;
}

export interface AudioSessionSnapshot {
  ownerAppId: string | null;
  ownerAppName: string | null;
  currentTrack: AudioTrackItem | null;
  queue: AudioTrackItem[];
  currentIndex: number;
  isPlaying: boolean;
  isBuffering: boolean;
  isDucked: boolean;
  interruptedByVideo: boolean;
  currentTime: number;
  duration: number;
  volume: number;
  repeatMode: AudioRepeatMode;
  lyrics: AudioLyricLine[];
  lyricsLoading: boolean;
  error: string | null;
}

type Listener = () => void;
const REPEAT_CYCLE: AudioRepeatMode[] = ["all", "one", "shuffle"];
const DUCK_MULTIPLIER = 0.22;

class AudioSessionImpl {
  private providers = new Map<string, AudioProviderAdapter>();
  private listeners = new Set<Listener>();
  private audio: HTMLAudioElement | null = null;
  private duckRampTimer: ReturnType<typeof setInterval> | null = null;
  private loadSeq = 0;
  private consecutiveFailures = 0;
  private refillKey: string | null = null;
  private lastEmitTimeSec = 0;
  private hooksInstalled = false;

  private snap: AudioSessionSnapshot = {
    ownerAppId: null,
    ownerAppName: null,
    currentTrack: null,
    queue: [],
    currentIndex: -1,
    isPlaying: false,
    isBuffering: false,
    isDucked: false,
    interruptedByVideo: false,
    currentTime: 0,
    duration: 0,
    volume: 1,
    repeatMode: "all",
    lyrics: [],
    lyricsLoading: false,
    error: null
  };

  constructor() {
    this.installSystemHooks();
  }

  private installSystemHooks() {
    if (this.hooksInstalled) return;
    this.hooksInstalled = true;

    Speech.subscribe((speaking) => {
      this.setDucked(speaking);
    });

    NativeBridge.player.onOpen?.(() => {
      this.notifyExternalVideoStart();
    });

    if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
      document.addEventListener(
        "play",
        (e) => {
          if (typeof HTMLVideoElement !== "undefined" && e.target instanceof HTMLVideoElement) {
            this.notifyExternalVideoStart();
          }
        },
        true
      );
    }

    if (typeof navigator !== "undefined" && "mediaSession" in navigator && navigator.mediaSession) {
      const ms = navigator.mediaSession;
      const safeSet = (action: MediaSessionAction, handler: MediaSessionActionHandler) => {
        try {
          ms.setActionHandler(action, handler);
        } catch {
          /* unsupported action */
        }
      };
      safeSet("play", () => void this.play());
      safeSet("pause", () => this.pause());
      safeSet("previoustrack", () => void this.prev());
      safeSet("nexttrack", () => void this.next());
      safeSet("seekto", (details) => {
        if (typeof details.seekTime === "number") this.seek(details.seekTime);
      });
    }
  }

  private ensureAudio(): HTMLAudioElement | null {
    if (this.audio) return this.audio;
    if (typeof Audio === "undefined") return null;
    const el = new Audio();
    el.preload = "auto";
    el.crossOrigin = "anonymous";
    el.volume = this.getEffectiveVolume();

    el.addEventListener("playing", () => {
      this.consecutiveFailures = 0;
      this.update({ isPlaying: true, isBuffering: false, error: null, interruptedByVideo: false });
      this.syncMediaSession();
    });
    el.addEventListener("pause", () => {
      if (!el.ended) {
        this.update({ isPlaying: false, isBuffering: false });
        this.syncMediaSession();
      }
    });
    el.addEventListener("waiting", () => {
      if (this.snap.currentTrack) {
        this.update({ isBuffering: true });
      }
    });
    el.addEventListener("canplay", () => {
      if (this.snap.isBuffering) {
        this.update({ isBuffering: false });
      }
    });
    el.addEventListener("loadedmetadata", () => {
      const dur = Number.isFinite(el.duration) && el.duration > 0 ? el.duration : this.snap.duration;
      this.update({ duration: dur });
    });
    el.addEventListener("timeupdate", () => {
      const t = Number.isFinite(el.currentTime) ? el.currentTime : 0;
      const dur = Number.isFinite(el.duration) && el.duration > 0 ? el.duration : this.snap.duration;
      if (Math.abs(t - this.lastEmitTimeSec) >= 0.45 || dur !== this.snap.duration) {
        this.lastEmitTimeSec = t;
        this.update({ currentTime: t, duration: dur });
      } else {
        this.snap = { ...this.snap, currentTime: t };
      }
    });
    el.addEventListener("ended", () => {
      void this.handleTrackEnded();
    });
    el.addEventListener("error", () => {
      if (!this.snap.currentTrack || !el.src) return;
      void this.handlePlaybackFailure("音频流加载失败");
    });

    this.audio = el;
    return el;
  }

  private update(patch: Partial<AudioSessionSnapshot>) {
    this.snap = { ...this.snap, ...patch };
    for (const fn of this.listeners) fn();
  }

  subscribe = (fn: Listener): (() => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };

  getSnapshot = (): AudioSessionSnapshot => this.snap;

  /** 读取平滑精确的实时播放秒数（供歌词滚动高频轮询，无额外订阅重渲染） */
  getLiveTime(): number {
    if (this.audio && Number.isFinite(this.audio.currentTime) && this.audio.src) {
      return this.audio.currentTime;
    }
    return this.snap.currentTime;
  }

  getEffectiveVolume(snap: AudioSessionSnapshot = this.snap): number {
    const raw = Math.max(0, Math.min(1, snap.volume));
    return snap.isDucked ? raw * DUCK_MULTIPLIER : raw;
  }

  private applyAudioVolumeImmediate(target: number) {
    if (this.duckRampTimer) {
      clearInterval(this.duckRampTimer);
      this.duckRampTimer = null;
    }
    if (!this.audio) return;
    this.audio.volume = Math.max(0, Math.min(1, target));
  }

  private rampAudioVolume(target: number) {
    if (!this.audio) return;
    if (this.duckRampTimer) {
      clearInterval(this.duckRampTimer);
      this.duckRampTimer = null;
    }
    const clampedTarget = Math.max(0, Math.min(1, target));
    const start = this.audio.volume;
    if (Math.abs(start - clampedTarget) < 0.02) {
      this.audio.volume = clampedTarget;
      return;
    }
    const steps = 8;
    let step = 0;
    this.duckRampTimer = setInterval(() => {
      step += 1;
      if (!this.audio || step >= steps) {
        if (this.audio) this.audio.volume = clampedTarget;
        if (this.duckRampTimer) {
          clearInterval(this.duckRampTimer);
          this.duckRampTimer = null;
        }
        return;
      }
      const ratio = step / steps;
      this.audio.volume = Math.max(0, Math.min(1, start + (clampedTarget - start) * ratio));
    }, 22);
  }

  private syncMediaSession() {
    if (typeof navigator === "undefined" || !("mediaSession" in navigator) || !navigator.mediaSession) return;
    const ms = navigator.mediaSession;
    const t = this.snap.currentTrack;
    if (!t) {
      ms.metadata = null;
      ms.playbackState = "none";
      return;
    }
    if (typeof MediaMetadata !== "undefined") {
      ms.metadata = new MediaMetadata({
        title: t.title,
        artist: t.artist,
        album: t.album || this.snap.ownerAppName || "CoraOS 音乐",
        artwork: t.coverUrl ? [{ src: t.coverUrl, sizes: "512x512" }] : []
      });
    }
    ms.playbackState = this.snap.isPlaying ? "playing" : "paused";
  }

  registerProvider(appId: string, adapter: AudioProviderAdapter): () => void {
    this.providers.set(appId, adapter);
    return () => {
      if (this.providers.get(appId) === adapter) {
        this.providers.delete(appId);
      }
    };
  }

  async playQueue(opts: {
    appId: string;
    appName?: string;
    tracks: AudioTrackItem[];
    startIndex?: number;
    repeatMode?: AudioRepeatMode;
  }): Promise<void> {
    if (!opts.tracks.length) return;
    const safeIdx = Math.max(0, Math.min(opts.tracks.length - 1, opts.startIndex ?? 0));
    const provider = this.providers.get(opts.appId);
    this.consecutiveFailures = 0;
    this.refillKey = null;
    this.update({
      ownerAppId: opts.appId,
      ownerAppName: opts.appName || provider?.appName || opts.appId,
      queue: [...opts.tracks],
      currentIndex: safeIdx,
      repeatMode: opts.repeatMode ?? this.snap.repeatMode,
      interruptedByVideo: false,
      error: null
    });
    await this.loadAndPlayIndex(safeIdx);
  }

  appendQueue(tracks: AudioTrackItem[]): void {
    if (!tracks.length) return;
    const seen = new Set(this.snap.queue.map((t) => t.id));
    const fresh = tracks.filter((t) => t.id && !seen.has(t.id));
    if (!fresh.length) return;
    this.update({ queue: [...this.snap.queue, ...fresh] });
  }

  async playIndex(index: number): Promise<void> {
    if (index < 0 || index >= this.snap.queue.length) return;
    this.consecutiveFailures = 0;
    await this.loadAndPlayIndex(index);
  }

  private async loadAndPlayIndex(index: number): Promise<void> {
    const queue = this.snap.queue;
    const track = queue[index];
    if (!track) return;

    const mySeq = ++this.loadSeq;
    const ownerAppId = this.snap.ownerAppId;
    const provider = ownerAppId ? this.providers.get(ownerAppId) : undefined;

    if (this.audio) {
      this.audio.pause();
    }
    this.lastEmitTimeSec = 0;

    this.update({
      currentIndex: index,
      currentTrack: track,
      currentTime: 0,
      duration: track.durationSec || 0,
      isBuffering: true,
      isPlaying: false,
      interruptedByVideo: false,
      lyrics: [],
      lyricsLoading: Boolean(provider?.resolveLyrics),
      error: null
    });
    this.syncMediaSession();

    // 异步拉取歌词，不阻塞音轨首帧起播
    if (provider?.resolveLyrics) {
      void provider
        .resolveLyrics(track)
        .then((lines) => {
          if (this.loadSeq !== mySeq) return;
          this.update({ lyrics: Array.isArray(lines) ? lines : [], lyricsLoading: false });
        })
        .catch(() => {
          if (this.loadSeq !== mySeq) return;
          this.update({ lyrics: [], lyricsLoading: false });
        });
    }

    // 队列即将播完时，后台触发无缝补充推荐
    if (provider?.onQueueNearEnd && queue.length - index <= 2) {
      const key = `${ownerAppId}:${track.id}:${queue.length}`;
      if (this.refillKey !== key) {
        this.refillKey = key;
        void provider
          .onQueueNearEnd(track, queue)
          .then((more) => {
            if (Array.isArray(more) && more.length > 0) this.appendQueue(more);
          })
          .catch(() => {
            /* ignore queue refill failure */
          });
      }
    }

    try {
      let url = track.streamUrl || "";
      let resolvedMeta: Partial<AudioTrackItem> = {};
      let resolvedDuration = track.durationSec || 0;

      if (!url && provider?.resolveStream) {
        const res = await provider.resolveStream(track);
        if (this.loadSeq !== mySeq) return;
        if (typeof res === "string") {
          url = res;
        } else {
          url = res.url;
          if (typeof res.durationSec === "number" && res.durationSec > 0) resolvedDuration = res.durationSec;
          if (typeof res.isPreview === "boolean") resolvedMeta.isPreview = res.isPreview;
          if (typeof res.clipStartSec === "number") resolvedMeta.clipStartSec = res.clipStartSec;
          if (res.badge !== undefined) resolvedMeta.badge = res.badge;
        }
      }

      if (!url) {
        throw new Error("未获取到可播放的音频地址");
      }

      const updatedTrack: AudioTrackItem = { ...track, streamUrl: url, ...resolvedMeta };
      const nextQueue = [...this.snap.queue];
      nextQueue[index] = updatedTrack;
      this.update({
        queue: nextQueue,
        currentTrack: updatedTrack,
        duration: resolvedDuration || this.snap.duration
      });

      const el = this.ensureAudio();
      if (!el) {
        // 无 DOM 环境（如 vitest Node 单测）：保持内存状态同步推进
        this.consecutiveFailures = 0;
        this.update({ isPlaying: true, isBuffering: false, error: null });
        return;
      }

      el.src = url;
      el.currentTime = 0;
      el.volume = this.getEffectiveVolume();
      await el.play();
      if (this.loadSeq !== mySeq) return;
      this.consecutiveFailures = 0;
      this.update({ isPlaying: true, isBuffering: false, error: null });
      this.syncMediaSession();
    } catch (err) {
      if (this.loadSeq !== mySeq) return;
      const msg = err instanceof Error ? err.message : "音频播放失败";
      await this.handlePlaybackFailure(msg);
    }
  }

  private async handlePlaybackFailure(message: string) {
    this.consecutiveFailures += 1;
    const canAutoSkip = this.snap.queue.length > 1 && this.consecutiveFailures <= 2;
    this.update({
      isPlaying: false,
      isBuffering: false,
      error: canAutoSkip ? `${message}，已自动跳过` : message
    });
    this.syncMediaSession();
    if (canAutoSkip) {
      await this.next(true);
    }
  }

  private async handleTrackEnded() {
    if (!this.snap.currentTrack || this.snap.queue.length === 0) return;
    if (this.snap.repeatMode === "one") {
      await this.loadAndPlayIndex(this.snap.currentIndex);
      return;
    }
    await this.next(true);
  }

  async play(): Promise<void> {
    if (!this.snap.currentTrack) return;
    if (this.audio && this.audio.src) {
      try {
        await this.audio.play();
      } catch (err) {
        this.update({ error: err instanceof Error ? err.message : "无法恢复播放", isPlaying: false });
        return;
      }
    }
    this.update({ isPlaying: true, interruptedByVideo: false, error: null });
    this.syncMediaSession();
  }

  pause(): void {
    if (this.audio && !this.audio.paused) {
      this.audio.pause();
    }
    if (this.snap.isPlaying || this.snap.isBuffering) {
      this.update({ isPlaying: false, isBuffering: false });
      this.syncMediaSession();
    }
  }

  async togglePlay(): Promise<void> {
    if (!this.snap.currentTrack) return;
    if (this.snap.isPlaying) this.pause();
    else await this.play();
  }

  async next(autoTriggered = false): Promise<void> {
    const q = this.snap.queue;
    if (q.length === 0) return;
    if (!autoTriggered) this.consecutiveFailures = 0;

    let nextIdx = this.snap.currentIndex + 1;
    if (this.snap.repeatMode === "shuffle" && q.length > 1) {
      let pick = this.snap.currentIndex;
      while (pick === this.snap.currentIndex) {
        pick = Math.floor(Math.random() * q.length);
      }
      nextIdx = pick;
    } else if (nextIdx >= q.length) {
      nextIdx = 0;
    }
    await this.loadAndPlayIndex(nextIdx);
  }

  async prev(): Promise<void> {
    const q = this.snap.queue;
    if (q.length === 0) return;
    if (this.getLiveTime() > 4) {
      this.seek(0);
      return;
    }
    this.consecutiveFailures = 0;
    const prevIdx = (this.snap.currentIndex - 1 + q.length) % q.length;
    await this.loadAndPlayIndex(prevIdx);
  }

  seek(timeSec: number): void {
    if (!this.snap.currentTrack) return;
    const maxDur = this.snap.duration > 0 ? this.snap.duration : Number.MAX_SAFE_INTEGER;
    const clamped = Math.max(0, Math.min(maxDur, timeSec));
    if (this.audio && this.audio.src) {
      try {
        this.audio.currentTime = clamped;
      } catch {
        /* ignore if metadata not ready */
      }
    }
    this.lastEmitTimeSec = clamped;
    this.update({ currentTime: clamped });
  }

  seekDelta(deltaSec: number): void {
    this.seek(this.getLiveTime() + deltaSec);
  }

  setRepeatMode(mode: AudioRepeatMode): void {
    this.update({ repeatMode: mode });
  }

  cycleRepeatMode(): AudioRepeatMode {
    const idx = REPEAT_CYCLE.indexOf(this.snap.repeatMode);
    const next = REPEAT_CYCLE[(idx + 1) % REPEAT_CYCLE.length];
    this.update({ repeatMode: next });
    return next;
  }

  setVolume(vol: number): void {
    const clamped = Math.max(0, Math.min(1, vol));
    this.snap = { ...this.snap, volume: clamped };
    this.applyAudioVolumeImmediate(this.getEffectiveVolume());
    for (const fn of this.listeners) fn();
  }

  /** AVAudioSession 闪避：Cora 语音播报期间平滑压低背景音乐音量，结束后恢复 */
  setDucked(ducked: boolean): void {
    if (this.snap.isDucked === ducked) return;
    this.update({ isDucked: ducked });
    this.rampAudioVolume(this.getEffectiveVolume());
  }

  /** AVAudioSession 抢占：视频播放器启动时自动暂停后台音乐 */
  notifyExternalVideoStart(): void {
    if (!this.snap.currentTrack) return;
    if (this.snap.isPlaying) {
      this.pause();
      this.update({ interruptedByVideo: true });
    }
  }

  stop(): void {
    this.loadSeq += 1;
    this.consecutiveFailures = 0;
    this.refillKey = null;
    if (this.duckRampTimer) {
      clearInterval(this.duckRampTimer);
      this.duckRampTimer = null;
    }
    if (this.audio) {
      this.audio.pause();
      this.audio.removeAttribute("src");
      try {
        this.audio.load();
      } catch {
        /* ignore */
      }
    }
    this.lastEmitTimeSec = 0;
    this.update({
      ownerAppId: null,
      ownerAppName: null,
      currentTrack: null,
      queue: [],
      currentIndex: -1,
      isPlaying: false,
      isBuffering: false,
      interruptedByVideo: false,
      currentTime: 0,
      duration: 0,
      lyrics: [],
      lyricsLoading: false,
      error: null
    });
    this.syncMediaSession();
  }
}

export const AudioSession = new AudioSessionImpl();

export function useAudioSession(): AudioSessionSnapshot {
  return useSyncExternalStore(AudioSession.subscribe, AudioSession.getSnapshot, AudioSession.getSnapshot);
}
