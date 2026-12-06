import type {
  NativeAudioFilterOptions,
  NativePlayerTickPayload,
  NativeSubtitleOption,
  OpenPlayerOptions
} from "../types";
import { FfmpegFallbackEngine, type FallbackDirective } from "./ffmpegFallback";
import { MpvEngine, normalizeOpenPlayerOptions, type WindowBounds } from "./mpvEngine";

export function parseNativePlayerOpenOptions(msg: Record<string, unknown> | null | undefined): OpenPlayerOptions | null {
  if (!msg || typeof msg !== "object" || Array.isArray(msg)) return null;
  const url = typeof msg.url === "string" ? msg.url : String(msg.url || "");
  if (!url) return null;
  return {
    url,
    audioUrl: typeof msg.audioUrl === "string" && msg.audioUrl.trim() ? msg.audioUrl.trim() : undefined,
    authHeader: typeof msg.authHeader === "string" && msg.authHeader.trim() ? msg.authHeader.trim() : undefined,
    headers:
      msg.headers && typeof msg.headers === "object" && !Array.isArray(msg.headers)
        ? (msg.headers as Record<string, string>)
        : undefined,
    startSeconds: Number(msg.startSeconds || 0),
    title: typeof msg.title === "string" && msg.title.trim() ? msg.title.trim() : undefined,
    subtitles: Array.isArray(msg.subtitles) ? (msg.subtitles as NativeSubtitleOption[]) : undefined,
    subDelay:
      typeof msg.subDelay === "number" && Number.isFinite(msg.subDelay)
        ? msg.subDelay
        : undefined,
    audioFilter:
      msg.audioFilter && typeof msg.audioFilter === "object"
        ? (msg.audioFilter as NativeAudioFilterOptions)
        : undefined
  };
}

export class PlayerCoordinator {
  public readonly mpv: MpvEngine;
  public readonly fallback = new FfmpegFallbackEngine();

  public onTick?: (tick: NativePlayerTickPayload) => void;
  public onFallbackDirective?: (dir: FallbackDirective) => void;
  public onWindowModeChange?: (mpvPlaying: boolean) => void;
  public onVideoFormatDetected?: (info: { fps: number; isHdr: boolean }) => void;
  public onPlaybackStopped?: () => void;

  private activeEngine: "mpv" | "fallback" | null = null;

  constructor(projectRoot?: string) {
    this.mpv = new MpvEngine(projectRoot);
    this.mpv.onTick = (t) => this.onTick?.(t);
    this.mpv.onWindowStateNeeded = (playing) => this.onWindowModeChange?.(playing);
    this.mpv.onVideoFormatDetected = (info) => this.onVideoFormatDetected?.(info);
    this.fallback.onTick = (t) => this.onTick?.(t);
    this.fallback.onDirective = (d) => this.onFallbackDirective?.(d);
  }

  public get isPassthroughBitstreamActive(): boolean {
    return this.activeEngine === "mpv" && this.mpv.isActive && this.mpv.audioPassthrough;
  }

  public get isActive(): boolean {
    return this.mpv.isActive || this.fallback.isActive;
  }

  public setLocalHTTPPort(port: number) {
    this.fallback.localHTTPPort = port;
  }

  public refreshBinaries() {
    this.mpv.refreshBinaries();
    this.fallback.refreshBinaries();
  }

  public async open(
    urlOrOptions: string | OpenPlayerOptions,
    authHeaderOrBounds?: string | WindowBounds,
    startSeconds = 0,
    bounds?: WindowBounds
  ) {
    this.stop();
    const { options, bounds: resolvedBounds } = normalizeOpenPlayerOptions(
      urlOrOptions,
      authHeaderOrBounds,
      startSeconds,
      bounds
    );
    if (this.mpv.available) {
      this.activeEngine = "mpv";
      await this.mpv.open(options, resolvedBounds);
    } else {
      this.activeEngine = "fallback";
      await this.fallback.open(options.url, options.authHeader, options.startSeconds ?? 0, options);
    }
  }

  public syncBounds(bounds: WindowBounds) {
    if (this.activeEngine === "mpv") this.mpv.syncBounds(bounds);
  }

  public togglePlay() {
    if (this.activeEngine === "mpv") this.mpv.togglePlay();
    else if (this.activeEngine === "fallback") this.fallback.togglePlay();
  }

  public setPaused(paused: boolean) {
    if (this.activeEngine === "mpv") this.mpv.setPaused(paused);
    else if (this.activeEngine === "fallback") this.fallback.setPaused(paused);
  }

  public seek(time: number) {
    if (this.activeEngine === "mpv") this.mpv.seek(time);
    else if (this.activeEngine === "fallback") this.fallback.seek(time);
  }

  public seekDelta(delta: number) {
    if (this.activeEngine === "mpv") this.mpv.seekDelta(delta);
    else if (this.activeEngine === "fallback") this.fallback.seekDelta(delta);
  }

  public setRate(rate: number) {
    if (this.activeEngine === "mpv") this.mpv.setRate(rate);
    else if (this.activeEngine === "fallback") this.fallback.setRate(rate);
  }

  public setHold2x(active: boolean) {
    if (this.activeEngine === "mpv") this.mpv.setHold2x(active);
    else if (this.activeEngine === "fallback") this.fallback.setHold2x(active);
  }

  public selectAudioTrack(index: number) {
    if (this.activeEngine === "mpv") this.mpv.selectAudioTrack(index);
    else if (this.activeEngine === "fallback") this.fallback.selectAudioTrack(index);
  }

  public async addSubtitle(sub: NativeSubtitleOption): Promise<boolean> {
    if (this.activeEngine === "mpv") return this.mpv.addSubtitle(sub);
    return false;
  }

  public setSubtitleTrack(trackId: number | "no") {
    if (this.activeEngine === "mpv") this.mpv.setSubtitleTrack(trackId);
    else if (this.activeEngine === "fallback") this.fallback.setSubtitleTrack(trackId);
  }

  public setSubtitleDelay(seconds: number) {
    if (this.activeEngine === "mpv") this.mpv.setSubtitleDelay(seconds);
    else if (this.activeEngine === "fallback") this.fallback.setSubtitleDelay(seconds);
  }

  public setAudioFilter(filter: NativeAudioFilterOptions) {
    if (this.activeEngine === "mpv") this.mpv.setAudioFilter(filter);
    else if (this.activeEngine === "fallback") this.fallback.setAudioFilter(filter);
  }

  public getStatus(): NativePlayerTickPayload {
    if (this.activeEngine === "fallback") return this.fallback.getStatus();
    return this.mpv.getStatus();
  }

  public setAudioPassthrough(enabled: boolean) {
    this.mpv.setAudioPassthrough(enabled);
    this.fallback.audioPassthrough = enabled;
  }

  public setAudioDevice(deviceId: string) {
    this.mpv.setAudioDevice(deviceId);
  }

  public setPlaybackPrefs(prefs: {
    audioDelayMs?: number;
    preferredAudioLang?: "zh" | "en" | "orig";
    preferredSubLang?: "zh" | "en" | "off";
  }) {
    this.mpv.setPlaybackPrefs(prefs);
  }

  public async captureMpvFrame(outPath: string, includeSubtitles = true): Promise<boolean> {
    if (this.activeEngine === "mpv" && this.mpv.isActive) {
      return this.mpv.captureFrame(outPath, includeSubtitles);
    }
    return false;
  }

  public stop() {
    const wasActive = this.isActive;
    if (this.mpv.isActive) this.mpv.stop();
    if (this.fallback.isActive) this.fallback.stop();
    this.activeEngine = null;
    if (wasActive) this.onPlaybackStopped?.();
  }

  public dispose() {
    this.mpv.dispose();
    this.fallback.dispose();
  }
}
