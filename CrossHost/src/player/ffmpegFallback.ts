import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
  NativeAudioFilterOptions,
  NativeAudioTrack,
  NativePlayerTickPayload,
  NativePlayerTrack,
  OpenPlayerOptions
} from "../types";

export interface FallbackDirective {
  action: "open" | "togglePlay" | "play" | "pause" | "seek" | "seekDelta" | "setRate" | "setHold2x" | "stop";
  url?: string;
  startSeconds?: number;
  time?: number;
  delta?: number;
  rate?: number;
  active?: boolean;
}

/**
 * 兜底视频引擎：当宿主环境尚未安装 `mpv` 时，通过 `ffmpeg` 零拷贝 fMP4-HLS
 * （macOS 保留 `dvh1` + `eac3` 杜比直通标签）或直接流式地址驱动前端 `<video>` 渲染。
 */
function safeDecodeURIComponent(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value.replace(/%[0-9A-Fa-f]{2}/g, (seq) => {
      try {
        return decodeURIComponent(seq);
      } catch {
        return seq;
      }
    });
  }
}

function resolveFfmpegInputPath(url: string): string {
  if (!url.startsWith("file://")) return url;
  return safeDecodeURIComponent(url.replace(/^file:\/\/localhost(?=\/)/i, "").replace(/^file:\/\//i, ""));
}

export class FfmpegFallbackEngine {
  private ffmpegPath: string | null;
  private ffprobePath: string | null;
  private proc: ChildProcess | null = null;
  private tempDir: string | null = null;
  private folderName = "";
  private currentURL = "";
  private currentAuthHeader: string | undefined;
  private currentTitle: string | null = null;
  private selectedAudioTrack = 0;
  private audioTracks: NativeAudioTrack[] = [];
  private subtitleTracks: NativePlayerTrack[] = [];
  private selectedSubtitleTrack: number | "no" = "no";
  private subDelay = 0;
  private audioFilter: NativeAudioFilterOptions = { nightMode: false, dialogueEnhance: false };
  private remuxBaseOffset = 0;
  private isUsingRemux = false;

  public isActive = false;
  public audioPassthrough = false;
  public localHTTPPort = 8765;
  public onTick?: (tick: NativePlayerTickPayload) => void;
  public onDirective?: (dir: FallbackDirective) => void;

  private lastState = {
    isPlaying: false,
    isBuffering: false,
    currentTime: 0,
    duration: 0,
    playbackRate: 1,
    isBoosting2x: false,
    error: null as string | null
  };

  constructor() {
    this.ffmpegPath = null;
    this.ffprobePath = null;
    this.refreshBinaries();
  }

  public refreshBinaries() {
    this.ffmpegPath = FfmpegFallbackEngine.locateBinary("ffmpeg");
    this.ffprobePath = FfmpegFallbackEngine.locateBinary("ffprobe");
  }

  public get available(): boolean {
    return !!this.ffmpegPath;
  }

  public static locateBinary(name: string): string | null {
    const candidates =
      process.platform === "win32"
        ? [
            `C:\\Program Files\\ffmpeg\\bin\\${name}.exe`,
            `C:\\ProgramData\\chocolatey\\bin\\${name}.exe`,
            path.join(os.homedir(), `scoop\\shims\\${name}.exe`),
            path.join(os.homedir(), `AppData\\Local\\Microsoft\\WinGet\\Links\\${name}.exe`)
          ]
        : [`/opt/homebrew/bin/${name}`, `/usr/local/bin/${name}`, `/usr/bin/${name}`];
    for (const c of candidates) {
      if (fs.existsSync(c)) return c;
    }
    const probe = process.platform === "win32" ? "where" : "which";
    const res = spawnSync(probe, [name], { encoding: "utf8", timeout: 1200 });
    const found = (res.stdout || "").split(/\r?\n/).map((s) => s.trim()).find(Boolean);
    return found && fs.existsSync(found) ? found : null;
  }

  public async open(
    url: string,
    authHeader?: string,
    startSeconds = 0,
    extra?: Partial<OpenPlayerOptions>
  ): Promise<void> {
    this.killRemux();
    this.isActive = true;
    this.currentURL = url;
    this.currentAuthHeader = authHeader || undefined;
    this.currentTitle = extra?.title?.trim() || null;
    this.selectedAudioTrack = 0;
    this.audioTracks = [];
    this.subtitleTracks = [];
    this.selectedSubtitleTrack = "no";
    this.subDelay =
      typeof extra?.subDelay === "number" && Number.isFinite(extra.subDelay)
        ? Number(extra.subDelay.toFixed(3))
        : 0;
    this.audioFilter = {
      nightMode: Boolean(extra?.audioFilter?.nightMode),
      dialogueEnhance: Boolean(extra?.audioFilter?.dialogueEnhance)
    };
    this.lastState = {
      isPlaying: false,
      isBuffering: true,
      currentTime: startSeconds,
      duration: 0,
      playbackRate: 1,
      isBoosting2x: false,
      error: null
    };
    this.emitTick();

    const cleanExt = path.extname(url.split("?")[0] || "").toLowerCase();
    const browserDirect = !authHeader && [".mp4", ".m4v", ".mov", ".webm"].includes(cleanExt);
    if (!this.ffmpegPath || (browserDirect && url.startsWith("http"))) {
      this.isUsingRemux = false;
      this.remuxBaseOffset = 0;
      this.onDirective?.({ action: "open", url, startSeconds });
      return;
    }

    const meta = this.probeMetadata(url, authHeader);
    this.lastState.duration = meta.duration;
    this.audioTracks = meta.audioTracks;
    this.emitTick();

    this.isUsingRemux = true;
    await this.launchRemux(url, authHeader, startSeconds, 0, meta);
  }

  public updateTelemetry(payload: {
    isActive: boolean;
    isPlaying: boolean;
    isBuffering: boolean;
    currentTime: number;
    duration: number;
    playbackRate: number;
    isBoosting2x: boolean;
    error?: string | null;
  }) {
    if (!this.isActive) return;
    this.lastState.isPlaying = payload.isPlaying;
    this.lastState.isBuffering = payload.isBuffering;
    this.lastState.currentTime = this.isUsingRemux
      ? this.remuxBaseOffset + payload.currentTime
      : payload.currentTime;
    if (!this.isUsingRemux && payload.duration > 0) {
      this.lastState.duration = payload.duration;
    }
    this.lastState.playbackRate = payload.playbackRate;
    this.lastState.isBoosting2x = payload.isBoosting2x;
    this.lastState.error = payload.error ?? null;
    this.emitTick();
  }

  public togglePlay() {
    this.onDirective?.({ action: "togglePlay" });
  }

  public setPaused(paused: boolean) {
    if (!this.isActive) return;
    this.lastState.isPlaying = !paused;
    this.onDirective?.({ action: paused ? "pause" : "play" });
    this.emitTick();
  }

  public seek(time: number) {
    if (!this.isUsingRemux) {
      this.onDirective?.({ action: "seek", time });
      return;
    }
    const localTarget = time - this.remuxBaseOffset;
    if (localTarget >= 0 && localTarget < 25) {
      this.onDirective?.({ action: "seek", time: localTarget });
      return;
    }
    const meta = this.probeMetadata(this.currentURL, this.currentAuthHeader);
    void this.launchRemux(this.currentURL, this.currentAuthHeader, time, this.selectedAudioTrack, meta);
  }

  public seekDelta(delta: number) {
    if (!this.isUsingRemux) {
      this.onDirective?.({ action: "seekDelta", delta });
      return;
    }
    this.seek(Math.max(0, this.lastState.currentTime + delta));
  }

  public setRate(rate: number) {
    this.onDirective?.({ action: "setRate", rate });
  }

  public setHold2x(active: boolean) {
    this.onDirective?.({ action: "setHold2x", active });
  }

  public selectAudioTrack(index: number) {
    this.selectedAudioTrack = index;
    if (this.isUsingRemux) {
      const meta = this.probeMetadata(this.currentURL, this.currentAuthHeader);
      void this.launchRemux(
        this.currentURL,
        this.currentAuthHeader,
        this.lastState.currentTime,
        index,
        meta
      );
    }
  }

  public stop() {
    this.isActive = false;
    this.onDirective?.({ action: "stop" });
    this.killRemux();
    this.emitTick();
  }

  public dispose() {
    this.stop();
  }

  private probeMetadata(url: string, authHeader?: string) {
    if (!this.ffprobePath) {
      return { duration: 0, videoCodec: "", dvProfile: null as number | null, extradataSize: 999, audioTracks: [] as NativeAudioTrack[] };
    }
    const args = ["-v", "quiet", "-print_format", "json", "-show_format", "-show_streams"];
    if (authHeader && url.startsWith("http")) {
      args.push("-headers", `Authorization: ${authHeader}\r\n`);
    }
    const inputPath = resolveFfmpegInputPath(url);
    args.push(inputPath);
    try {
      const res = spawnSync(this.ffprobePath, args, { encoding: "utf8", timeout: 8000 });
      const json = JSON.parse(res.stdout || "{}") as {
        format?: { duration?: string };
        streams?: Array<Record<string, unknown>>;
      };
      const dur = Number(json.format?.duration || "0") || 0;
      let vCodec = "";
      let dvProfile: number | null = null;
      let extraSize = 999;
      const tracks: NativeAudioTrack[] = [];
      let idx = 0;
      for (const st of json.streams || []) {
        const t = String(st.codec_type || "");
        const name = String(st.codec_name || "").toLowerCase();
        if (t === "video" && !vCodec) {
          vCodec = name;
          if (typeof st.extradata_size === "number") extraSize = st.extradata_size;
          const side = (st.side_data_list as Array<Record<string, unknown>> | undefined) || [];
          for (const sd of side) {
            if (typeof sd.dv_profile === "number") {
              dvProfile = sd.dv_profile;
              break;
            }
          }
        } else if (t === "audio") {
          const tags = (st.tags as Record<string, string> | undefined) || {};
          const lang = tags.language ? tags.language.toUpperCase() : "";
          const title = tags.title || "";
          const ch = typeof st.channels === "number" ? st.channels : 2;
          const label = [title || lang || `音轨 ${idx + 1}`, name.toUpperCase(), ch >= 6 ? "5.1" : `${ch}ch`].join(" · ");
          tracks.push({ id: idx, label, codec: name });
          idx += 1;
        }
      }
      return { duration: dur, videoCodec: vCodec, dvProfile, extradataSize: extraSize, audioTracks: tracks };
    } catch {
      return { duration: 0, videoCodec: "", dvProfile: null, extradataSize: 999, audioTracks: [] };
    }
  }

  private async launchRemux(
    url: string,
    authHeader: string | undefined,
    startSeconds: number,
    audioIndex: number,
    meta: { videoCodec: string; dvProfile: number | null; extradataSize: number; audioTracks: NativeAudioTrack[] }
  ) {
    this.killRemux();
    if (!this.ffmpegPath) return;

    this.folderName = `cora_av_${crypto.randomUUID()}`;
    const dir = path.join(os.tmpdir(), this.folderName);
    fs.mkdirSync(dir, { recursive: true });
    this.tempDir = dir;
    this.remuxBaseOffset = startSeconds;

    const playlistFile = path.join(dir, "stream.m3u8");
    const segPattern = path.join(dir, "seg_%05d.m4s");

    const args = ["-hide_banner", "-loglevel", "error"];
    if (url.startsWith("http")) {
      args.push("-reconnect", "1", "-reconnect_streamed", "1", "-reconnect_delay_max", "4");
    }
    if (startSeconds > 0.5) args.push("-ss", startSeconds.toFixed(2));
    if (authHeader && url.startsWith("http")) {
      args.push("-headers", `Authorization: ${authHeader}\r\n`);
    }
    const inputPath = resolveFfmpegInputPath(url);
    args.push("-i", inputPath, "-map", "0:v:0", "-map", `0:a:${audioIndex}?`, "-c:v", "copy");

    const isHevc = !meta.videoCodec || meta.videoCodec.includes("hevc") || meta.videoCodec.includes("265");
    if (isHevc) {
      if (meta.extradataSize > 0 && meta.extradataSize < 48) {
        args.push("-bsf:v", "hevc_mp4toannexb");
      }
      if (meta.dvProfile === 5 || meta.dvProfile === 8) {
        args.push("-tag:v", "dvh1", "-strict", "unofficial");
      } else {
        args.push("-tag:v", "hvc1", "-strict", "unofficial");
      }
    }

    const codec = meta.audioTracks[audioIndex]?.codec || "";
    const copyAudio =
      codec === "aac" ||
      (this.audioPassthrough && process.platform === "darwin" && (codec === "eac3" || codec === "ac3"));
    if (copyAudio) {
      args.push("-c:a", "copy");
    } else {
      args.push("-c:a", "aac", "-ac", "2", "-b:a", "256k");
    }

    args.push(
      "-sn",
      "-f",
      "hls",
      "-hls_time",
      "4",
      "-hls_list_size",
      "0",
      "-hls_playlist_type",
      "event",
      "-hls_segment_type",
      "fmp4",
      "-hls_fmp4_init_filename",
      "init.mp4",
      "-hls_segment_filename",
      segPattern,
      playlistFile
    );

    const proc = spawn(this.ffmpegPath, args, { stdio: ["ignore", "ignore", "pipe"] });
    this.proc = proc;
    let errText = "";
    proc.stderr?.on("data", (d) => {
      errText += d.toString("utf8");
    });

    const firstSeg = path.join(dir, "seg_00000.m4s");
    let ready = false;
    for (let i = 0; i < 120; i++) {
      if (this.tempDir !== dir) return;
      if (fs.existsSync(firstSeg) && fs.existsSync(playlistFile)) {
        const m3u8 = fs.readFileSync(playlistFile, "utf8");
        if (m3u8.includes("seg_00000.m4s")) {
          ready = true;
          break;
        }
      }
      if (proc.exitCode !== null) break;
      await new Promise((r) => setTimeout(r, 100));
    }

    if (this.tempDir !== dir) return;
    if (!ready) {
      this.lastState.isBuffering = false;
      this.lastState.error = errText.trim().slice(0, 140) || "流缓冲超时，建议安装 mpv 开启原生硬解";
      this.emitTick();
      return;
    }

    const hlsURL = `http://127.0.0.1:${this.localHTTPPort}/api/hls/${this.folderName}/stream.m3u8`;
    this.onDirective?.({ action: "open", url: hlsURL, startSeconds: 0 });
  }

  private killRemux() {
    if (this.proc && this.proc.exitCode === null) {
      try {
        this.proc.kill("SIGTERM");
      } catch {
        /* ignore */
      }
    }
    this.proc = null;
    if (this.tempDir && fs.existsSync(this.tempDir)) {
      try {
        fs.rmSync(this.tempDir, { recursive: true, force: true });
      } catch {
        /* ignore */
      }
    }
    this.tempDir = null;
  }

  public setSubtitleTrack(trackId: number | "no") {
    this.selectedSubtitleTrack = trackId === "no" ? "no" : Number(trackId);
    this.emitTick();
  }

  public setSubtitleDelay(seconds: number) {
    if (typeof seconds === "number" && Number.isFinite(seconds)) {
      this.subDelay = Number(seconds.toFixed(3));
      this.emitTick();
    }
  }

  public setAudioFilter(filter: NativeAudioFilterOptions) {
    this.audioFilter = {
      nightMode: Boolean(filter?.nightMode),
      dialogueEnhance: Boolean(filter?.dialogueEnhance)
    };
    this.emitTick();
  }

  public getStatus(): NativePlayerTickPayload {
    return this.buildTickPayload();
  }

  private buildTickPayload(): NativePlayerTickPayload {
    const audioEntries: NativePlayerTrack[] = this.audioTracks.map((a) => ({
      id: a.id,
      type: "audio",
      title: a.label,
      codec: a.codec,
      selected: a.id === this.selectedAudioTrack
    }));
    const subEntries: NativePlayerTrack[] = this.subtitleTracks.map((s) => ({
      ...s,
      selected: typeof this.selectedSubtitleTrack === "number" && s.id === this.selectedSubtitleTrack
    }));
    return {
      isActive: this.isActive,
      url: this.currentURL || undefined,
      isPlaying: this.lastState.isPlaying,
      paused: !this.lastState.isPlaying,
      isBuffering: this.lastState.isBuffering,
      buffering: this.lastState.isBuffering,
      currentTime: this.lastState.currentTime,
      position: this.lastState.currentTime,
      duration: this.lastState.duration,
      playbackRate: this.lastState.playbackRate,
      rate: this.lastState.playbackRate,
      isBoosting2x: this.lastState.isBoosting2x,
      title: this.currentTitle,
      audioTracks: this.audioTracks,
      selectedAudioTrack: this.selectedAudioTrack,
      tracks: [...audioEntries, ...subEntries],
      subtitleTracks: subEntries,
      selectedSubtitleTrack: this.selectedSubtitleTrack,
      subDelay: this.subDelay,
      audioFilter: { ...this.audioFilter },
      embeddedSubtitleText: null,
      error: this.lastState.error,
      engine: "fallback"
    };
  }

  private emitTick() {
    this.onTick?.(this.buildTickPayload());
  }
}
