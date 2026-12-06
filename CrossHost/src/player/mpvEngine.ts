import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import type {
  AudioDeviceInfo,
  NativeAudioFilterOptions,
  NativeAudioTrack,
  NativePlayerTickPayload,
  NativePlayerTrack,
  NativeSubtitleOption,
  OpenPlayerOptions
} from "../types";
import { detectMemoryProfile, detectVirtualMachine } from "../system/runtimeEnv";

export interface WindowBounds {
  x: number;
  y: number;
  width: number;
  height: number;
  scaleFactor?: number;
  screenIndex?: number;
  relX?: number;
  relY?: number;
}

export interface BuildMpvPlaybackArgsInput {
  options: OpenPlayerOptions;
  socketPath: string;
  platform?: NodeJS.Platform;
  isVM?: boolean;
  isLinuxTvos?: boolean;
  demuxerMaxMiB?: number;
  demuxerBackMiB?: number;
  alang?: string;
  slang?: string;
  aoChain?: string;
  audioDevice?: string;
  audioDelayMs?: number;
  exclusive?: "yes" | "no";
  channels?: string;
  spdif?: string;
  playbackRate?: number;
  paused?: boolean;
  bounds?: WindowBounds;
  proxyUrl?: string;
  audioFilter?: NativeAudioFilterOptions;
  hdrPassthrough?: boolean;
  deferInitialSeekForRpuSeed?: boolean;
}

export type VideoDynamicRange = "dolbyvision" | "hdr10" | "hlg" | "sdr";

export function resolveVideoColorTelemetry(
  rawVideoParams: unknown,
  hdrPassthrough = false
): { dynamicRange: VideoDynamicRange | null; summary: string | null } {
  if (!rawVideoParams || typeof rawVideoParams !== "object") {
    return { dynamicRange: null, summary: null };
  }
  const vp = rawVideoParams as Record<string, unknown>;
  const cm = typeof vp.colormatrix === "string" ? vp.colormatrix.trim().toLowerCase() : "";
  const gamma = typeof vp.gamma === "string" ? vp.gamma.trim().toLowerCase() : "";
  const primaries = typeof vp.primaries === "string" ? vp.primaries.trim().toLowerCase() : "";
  const w = typeof vp.w === "number" && Number.isFinite(vp.w) ? vp.w : 0;

  if (cm === "dolbyvision") {
    return {
      dynamicRange: "dolbyvision",
      summary: hdrPassthrough ? "Dolby Vision · HDR 直通" : "Dolby Vision · 动态映射"
    };
  }
  if (gamma === "pq") {
    return {
      dynamicRange: "hdr10",
      summary: hdrPassthrough ? "HDR10 · 直通" : "HDR10 · 动态映射"
    };
  }
  if (gamma === "hlg") {
    return {
      dynamicRange: "hlg",
      summary: hdrPassthrough ? "HLG · 直通" : "HLG · 动态映射"
    };
  }
  if (cm || primaries || w > 0) {
    return {
      dynamicRange: "sdr",
      summary: "SDR · BT.709"
    };
  }
  return { dynamicRange: null, summary: null };
}

export function resolveBundledMpvLibraryPath(
  mpvBinaryPath: string | null,
  opts?: {
    platform?: NodeJS.Platform;
    arch?: string;
    resourcesPath?: string;
    envDir?: string;
    existingLdLibraryPath?: string;
    probeRunner?: (binary: string, ldLibraryPath: string) => boolean;
  }
): string | null {
  const platform = opts?.platform ?? process.platform;
  if (platform !== "linux" || !mpvBinaryPath) return null;
  const arch = opts?.arch ?? process.arch;
  const resourcesPath =
    opts?.resourcesPath ?? (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath ?? "";
  const envDir = (opts?.envDir ?? process.env.CORA_MPV_LIB_DIR ?? "").trim();

  const candidates = [
    envDir,
    resourcesPath ? path.join(resourcesPath, "mpv-lib", `linux-${arch}`) : "",
    `/data/coraos-app/opt/CoraOS/resources/mpv-lib/linux-${arch}`,
    `/opt/CoraOS/resources/mpv-lib/linux-${arch}`,
    path.resolve(__dirname, "../../resources/mpv-lib", `linux-${arch}`)
  ].filter(Boolean);

  const seen = new Set<string>();
  const existingLd = opts?.existingLdLibraryPath ?? process.env.LD_LIBRARY_PATH ?? "";

  for (const dir of candidates) {
    if (seen.has(dir)) continue;
    seen.add(dir);
    try {
      if (!fs.existsSync(path.join(dir, "libavcodec.so.61"))) continue;
    } catch {
      continue;
    }
    const mergedLd = existingLd ? `${dir}:${existingLd}` : dir;
    const probeOk = opts?.probeRunner
      ? opts.probeRunner(mpvBinaryPath, mergedLd)
      : (() => {
          try {
            const res = spawnSync(mpvBinaryPath, ["--version"], {
              env: { ...process.env, LD_LIBRARY_PATH: mergedLd },
              encoding: "utf8",
              timeout: 2500
            });
            return res.status === 0;
          } catch {
            return false;
          }
        })();
    if (probeOk) {
      return dir;
    }
  }
  return null;
}

const SPDIF_PASSTHROUGH_CODECS = "ac3,eac3,dts,dts-hd,truehd";
const STUCK_CLOCK_FALLBACK_MS = 2000;
const STUCK_CLOCK_MIN_ADVANCE_SEC = 0.05;

export function resolveEffectiveAudioOutput(input: {
  platform?: NodeJS.Platform;
  audioPassthrough: boolean;
  audioDevice?: string;
  macHdmiHbrPatched?: boolean;
}): { exclusive: "yes" | "no"; spdif: string; channels: string } {
  if (!input.audioPassthrough) {
    return { exclusive: "no", spdif: "", channels: "auto-safe" };
  }
  const platform = input.platform ?? process.platform;
  const audioDevice = (input.audioDevice || "auto").trim();
  if (platform === "darwin") {
    // 标准版 macOS CoreAudio 不支持 E-AC-3 / TrueHD / DTS-HD 源码直通；
    // 在内置扬声器或普通显示器上强传 `--audio-spdif` 会导致 `ao/coreaudio_exclusive` 报错并卡死 `gpu-next` 首帧。
    // 仅当检测到定制 HBR 补丁二进制且显式选定外接设备时才启用源码直通，其余情况走 CoreAudio 无损多声道 LPCM。
    if (input.macHdmiHbrPatched && audioDevice && audioDevice !== "auto") {
      return { exclusive: "yes", spdif: SPDIF_PASSTHROUGH_CODECS, channels: "auto" };
    }
    return { exclusive: "no", spdif: "", channels: "auto-safe" };
  }
  if (platform === "linux") {
    // Linux 下当 audioDevice 为 auto / pipewire/* / pulse/*（非显式 ALSA 数字直通端点 alsa/hdmi:* 或 alsa/iec958:*）时，
    // 不得强开 exclusive="yes" 或 SPDIF，否则会与共享 PipeWire 立体声 sink 冲突导致音频时钟停滞、首帧卡死。
    if (!/^alsa\/(hdmi|iec958):/i.test(audioDevice)) {
      return { exclusive: "no", spdif: "", channels: "auto-safe" };
    }
    return { exclusive: "yes", spdif: SPDIF_PASSTHROUGH_CODECS, channels: "auto" };
  }
  return { exclusive: "yes", spdif: SPDIF_PASSTHROUGH_CODECS, channels: "auto" };
}

function sanitizeHeaderString(raw: string): string {
  return raw.replace(/[\r\n]+/g, "").trim();
}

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

function isLanOrLocalUrlHelper(rawUrl: string): boolean {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    if (!host) return true;
    if (host === "localhost" || host === "127.0.0.1" || host === "::1" || host.endsWith(".local")) return true;
    if (host.startsWith("192.168.") || host.startsWith("10.")) return true;
    const m = host.match(/^172\.(\d+)\./);
    if (m) {
      const oct = Number(m[1]);
      if (oct >= 16 && oct <= 31) return true;
    }
    return false;
  } catch {
    return true;
  }
}

export function embedBasicAuthInUrl(
  rawUrl: string,
  authHeader?: string
): { url: string; extraAuthHeader?: string } {
  if (!authHeader) return { url: rawUrl };
  const trimmed = sanitizeHeaderString(authHeader);
  if (!trimmed) return { url: rawUrl };
  if (!/^Basic\s+/i.test(trimmed) || !/^https?:\/\//i.test(rawUrl)) {
    return { url: rawUrl, extraAuthHeader: trimmed };
  }
  try {
    const parsed = new URL(rawUrl);
    if (parsed.username || parsed.password) {
      return { url: rawUrl };
    }
    const decoded = Buffer.from(trimmed.replace(/^Basic\s+/i, "").trim(), "base64").toString("utf8");
    const colonIdx = decoded.indexOf(":");
    const user = colonIdx >= 0 ? decoded.slice(0, colonIdx) : decoded;
    const pass = colonIdx >= 0 ? decoded.slice(colonIdx + 1) : "";
    parsed.username = user;
    parsed.password = pass;
    return { url: parsed.toString() };
  } catch {
    return { url: rawUrl, extraAuthHeader: trimmed };
  }
}

export function normalizeOpenPlayerOptions(
  urlOrOptions: string | OpenPlayerOptions,
  authHeaderOrBounds?: string | WindowBounds,
  startSeconds = 0,
  bounds?: WindowBounds
): { options: OpenPlayerOptions; bounds?: WindowBounds } {
  if (typeof urlOrOptions === "string") {
    const authHeader = typeof authHeaderOrBounds === "string" ? authHeaderOrBounds : undefined;
    return {
      options: {
        url: urlOrOptions,
        authHeader: authHeader || undefined,
        startSeconds: Number.isFinite(startSeconds) ? startSeconds : 0
      },
      bounds
    };
  }
  const resolvedBounds =
    authHeaderOrBounds && typeof authHeaderOrBounds === "object" ? authHeaderOrBounds : bounds;
  return {
    options: {
      ...urlOrOptions,
      startSeconds:
        typeof urlOrOptions.startSeconds === "number" && Number.isFinite(urlOrOptions.startSeconds)
          ? urlOrOptions.startSeconds
          : 0
    },
    bounds: resolvedBounds
  };
}

export function buildAudioFilterSpec(filter?: NativeAudioFilterOptions): string {
  const night = Boolean(filter?.nightMode);
  const dialogue = Boolean(filter?.dialogueEnhance);
  const nodes: string[] = [];
  if (dialogue) {
    nodes.push(
      "highpass=f=120",
      "equalizer=f=1800:t=o:w=1.5:g=4",
      "acompressor=threshold=-20dB:ratio=3:attack=5:release=150:makeup=3dB"
    );
  }
  if (night) {
    nodes.push("dynaudnorm=f=150:g=15");
  }
  return nodes.length > 0 ? `lavfi=[${nodes.join(",")}]` : "";
}

export function buildHeaderArgs(
  rawUrl: string,
  authHeader?: string,
  headers?: Record<string, string>
): { resolvedUrl: string; args: string[]; effectiveAuthHeader?: string } {
  const headerMap = new Map<string, { name: string; value: string }>();
  if (headers && typeof headers === "object") {
    for (const [rawKey, rawVal] of Object.entries(headers)) {
      if (typeof rawVal !== "string") continue;
      const key = sanitizeHeaderString(rawKey);
      const value = sanitizeHeaderString(rawVal);
      if (!key || !value) continue;
      headerMap.set(key.toLowerCase(), { name: key, value });
    }
  }

  const effectiveAuthHeader =
    headerMap.get("authorization")?.value || (authHeader ? sanitizeHeaderString(authHeader) : "") || undefined;
  const resolvedMedia = embedBasicAuthInUrl(rawUrl, effectiveAuthHeader);
  const args: string[] = [];

  const ua = headerMap.get("user-agent");
  if (ua) {
    args.push(`--user-agent=${ua.value}`);
  }
  const ref = headerMap.get("referer") || headerMap.get("referrer");
  if (ref) {
    args.push(`--referrer=${ref.value}`);
  }
  if (resolvedMedia.extraAuthHeader) {
    args.push(`--http-header-fields-append=Authorization: ${resolvedMedia.extraAuthHeader}`);
  }
  for (const [lower, entry] of headerMap.entries()) {
    if (lower === "user-agent" || lower === "referer" || lower === "referrer" || lower === "authorization") {
      continue;
    }
    args.push(`--http-header-fields-append=${entry.name}: ${entry.value}`);
  }

  return {
    resolvedUrl: resolvedMedia.url,
    args,
    effectiveAuthHeader
  };
}

function formatSignedInt(n: number): string {
  const r = Math.round(n);
  return r >= 0 ? `+${r}` : `${r}`;
}

function buildGeometryArgForPlatform(bounds: WindowBounds, platform: NodeJS.Platform): string {
  if (platform === "darwin") {
    const scale = bounds.scaleFactor && bounds.scaleFactor > 0 ? bounds.scaleFactor : 1;
    const w = Math.max(320, Math.round(bounds.width * scale));
    const h = Math.max(200, Math.round(bounds.height * scale));
    const rx = Math.round((bounds.relX ?? bounds.x) * scale);
    const ry = Math.round((bounds.relY ?? bounds.y) * scale);
    return `${w}x${h}${formatSignedInt(rx)}${formatSignedInt(ry)}`;
  }
  const w = Math.max(320, Math.round(bounds.width));
  const h = Math.max(200, Math.round(bounds.height));
  return `${w}x${h}${formatSignedInt(bounds.x)}${formatSignedInt(bounds.y)}`;
}

export function buildMpvPlaybackArgs(input: BuildMpvPlaybackArgsInput): {
  args: string[];
  proxyEnvUrl?: string;
  resolvedUrl: string;
  effectiveAuthHeader?: string;
} {
  const platform = input.platform ?? process.platform;
  const isVM = Boolean(input.isVM);
  const isLinux = platform === "linux";
  const isLinuxTvos = Boolean(input.isLinuxTvos);
  const demuxerMaxMiB = input.demuxerMaxMiB ?? 150;
  const demuxerBackMiB = input.demuxerBackMiB ?? 50;
  const audioDelayMs = input.audioDelayMs ?? 0;
  const audioDevice = input.audioDevice || "auto";
  const exclusive = input.exclusive ?? "no";
  const channels = input.channels ?? "auto-safe";
  const spdif = input.spdif ?? "";
  const playbackRate = input.playbackRate ?? 1;
  const startSeconds = input.options.startSeconds ?? 0;

  const hdrPassthrough = input.hdrPassthrough ?? process.env.CORA_HDR_PASSTHROUGH === "1";

  const headerResult = buildHeaderArgs(input.options.url, input.options.authHeader, input.options.headers);
  const args: string[] = [
    "--no-config",
    "--keep-open=yes",
    "--force-window=immediate",
    "--no-border",
    ...(isLinuxTvos ? [] : ["--ontop"]),
    ...(isLinux ? ["--wayland-app-id=coraos-mpv", "--title=CoraOS-MPV-Underlay"] : []),
    ...(isLinuxTvos && (!input.bounds || input.bounds.width >= 1200) ? ["--fs=no", "--window-maximized=yes"] : []),
    "--no-osc",
    "--no-osd-bar",
    "--no-input-default-bindings",
    "--input-vo-keyboard=no",
    "--input-cursor=no",
    "--cursor-autohide=always",
    isVM ? "--hwdec=no" : isLinux ? "--hwdec=vaapi" : "--hwdec=auto-safe",
    isVM ? "--vo=gpu" : "--vo=gpu-next",
    ...(isVM
      ? ["--gpu-api=opengl"]
      : [
          "--tone-mapping=spline",
          "--hdr-compute-peak=yes",
          "--gamut-mapping-mode=perceptual",
          "--hdr-contrast-recovery=0.30",
          ...(isLinux
            ? [
                "--gpu-api=opengl",
                "--gpu-context=wayland",
                "--wayland-internal-vsync=no",
                "--wayland-present=no",
                hdrPassthrough ? "--target-colorspace-hint=yes" : "--target-colorspace-hint=no"
              ]
            : ["--target-colorspace-hint=yes"])
        ]),
    "--sub-auto=fuzzy",
    "--audio-samplerate=0",
    "--volume=100",
    `--audio-delay=${(audioDelayMs / 1000).toFixed(3)}`,
    `--audio-device=${audioDevice}`,
    `--audio-exclusive=${isVM ? "no" : exclusive}`,
    `--audio-channels=${isVM ? "auto-safe" : channels}`,
    "--cache=yes",
    `--demuxer-max-bytes=${demuxerMaxMiB}MiB`,
    `--demuxer-max-back-bytes=${demuxerBackMiB}MiB`,
    "--demuxer-readahead-secs=20",
    "--stream-buffer-size=4MiB",
    "--network-timeout=20",
    `--input-ipc-server=${input.socketPath}`
  ];

  if (platform === "darwin") {
    args.push("--macos-app-activation-policy=accessory", "--macos-geometry-calculation=whole");
    if (input.bounds && typeof input.bounds.screenIndex === "number" && input.bounds.screenIndex >= 0) {
      args.push(`--screen=${input.bounds.screenIndex}`, `--fs-screen=${input.bounds.screenIndex}`);
    }
  }
  if (input.alang) args.push(`--alang=${input.alang}`);
  if (input.slang) args.push(`--slang=${input.slang}`);
  if (input.aoChain) {
    args.push(`--ao=${input.aoChain}`);
  }
  if (!isVM && spdif) {
    args.push(`--audio-spdif=${spdif}`);
  }
  args.push(...headerResult.args);

  if (input.options.audioUrl?.trim()) {
    const resolvedAudio = embedBasicAuthInUrl(input.options.audioUrl.trim(), headerResult.effectiveAuthHeader);
    args.push(`--audio-file=${resolvedAudio.url}`);
  }

  const effectiveFilter = input.audioFilter ?? input.options.audioFilter;
  const afSpec = buildAudioFilterSpec(effectiveFilter);
  if (afSpec && (isVM || !spdif)) {
    args.push(`--af=${afSpec}`);
  }

  const deferStartForRpuSeed = Boolean(input.deferInitialSeekForRpuSeed) && startSeconds > 1;
  if (startSeconds > 1 && !deferStartForRpuSeed) {
    args.push(`--start=${Math.floor(startSeconds)}`);
  }
  if (playbackRate !== 1) {
    args.push(`--speed=${playbackRate}`);
  }
  if (input.paused || deferStartForRpuSeed) {
    args.push("--pause=yes");
  }
  if (deferStartForRpuSeed) {
    args.push("--mute=yes");
  }
  if (input.bounds) {
    args.push(`--geometry=${buildGeometryArgForPlatform(input.bounds, platform)}`);
  }

  let proxyEnvUrl: string | undefined;
  const trimmedProxy = (input.proxyUrl || "").trim();
  if (trimmedProxy) {
    proxyEnvUrl = trimmedProxy;
    if (!isLanOrLocalUrlHelper(input.options.url) && /^https?:\/\//i.test(trimmedProxy)) {
      args.push(`--http-proxy=${trimmedProxy}`);
    }
  }

  args.push(headerResult.resolvedUrl);
  return {
    args,
    proxyEnvUrl,
    resolvedUrl: headerResult.resolvedUrl,
    effectiveAuthHeader: headerResult.effectiveAuthHeader
  };
}

/**
 * 跨平台 `mpv` JSON-IPC 硬解与源码直通播放器：
 *  - 视频：`--vo=gpu-next` + `--hwdec=auto-safe` + `--target-colorspace-hint=yes`
 *          支持杜比视界 Profile 5 / 7 / 8 `ICtCp` 与 RPU 动态元数据映射输出 HDR10（零偏色）
 *  - 音频：
 *      - Windows：`--ao=wasapi` + `--audio-exclusive=yes` 满血直通 TrueHD Atmos / DTS-HD MA / DTS:X / E-AC-3
 *      - Linux：`--ao=alsa,pipewire,pulse` + `--audio-exclusive=yes` 支持 HDMI / eARC 原生源码直通
 *      - macOS：`--ao=coreaudio` + `--audio-exclusive=yes` 开启 Hog Mode 硬件独占（自动跳转 `coreaudio_exclusive`
 *               直通 AC-3 / DTS，未支持源码的次世代音轨自动无损输出 5.1 / 7.1 多声道 LPCM；若放入合入 `cc+3`/`mtc+`
 *               补丁的定制 `mpv` 二进制则自动解锁 TrueHD Atmos 源码直通）
 */
export class MpvEngine {
  private projectRoot?: string;
  private binaryPath: string | null;
  private versionText: string | null = null;
  public isCustomBinary: boolean = false;
  public macHdmiHbrPatched: boolean = false;

  private proc: ChildProcess | null = null;
  private socketPath: string;
  private ipcClient: net.Socket | null = null;
  private pollTimer: NodeJS.Timeout | null = null;
  private reqId = 1;
  private pending = new Map<number, (data: unknown) => void>();
  private pendingFull = new Map<number, (res: { data?: unknown; error?: string }) => void>();
  private readBuffer = "";

  private cachedDevices: { ts: number; list: Array<{ id: string; name: string; driver: string; isHdmi: boolean }> } | null =
    null;

  public isActive = false;
  public audioPassthrough = false;
  public audioDevice = "auto";
  public audioDelayMs = 0;
  public proxyUrl = "";
  public preferredAudioLang: "zh" | "en" | "orig" = "zh";
  public preferredSubLang: "zh" | "en" | "off" = "zh";
  public onTick?: (tick: NativePlayerTickPayload) => void;
  public onWindowStateNeeded?: (playing: boolean) => void;
  public onVideoFormatDetected?: (info: { fps: number; isHdr: boolean }) => void;

  private isPlaying = false;
  private eofReached = false;
  private formatNotifiedForFile = false;
  private currentUrl = "";
  private currentAuthHeader: string | undefined;
  private currentOpenOptions: OpenPlayerOptions | null = null;
  private currentTitle: string | null = null;
  private lastBounds: WindowBounds | undefined;
  private resizeTimer: NodeJS.Timeout | null = null;
  private isBuffering = false;
  private currentTime = 0;
  private duration = 0;
  private playbackRate = 1;
  private isBoosting2x = false;
  private savedRateBeforeHold = 1;
  private audioTracks: NativeAudioTrack[] = [];
  private selectedAudioTrack = 0;
  private subtitleTracks: NativePlayerTrack[] = [];
  private allTracks: NativePlayerTrack[] = [];
  private selectedSubtitleTrack: number | "no" = "no";
  private subtitleSelectionExplicit = false;
  private pendingAddedSubtitleIndex: number | null = null;
  private subDelay = 0;
  private audioFilter: NativeAudioFilterOptions = { nightMode: false, dialogueEnhance: false };
  private addedSubtitles: NativeSubtitleOption[] = [];
  private tempSubtitleFiles: string[] = [];
  private embeddedSubtitleText: string | null = null;
  private errorText: string | null = null;
  private audioOutputMode: "passthrough" | "exclusive-pcm" | "pcm" | null = null;
  private audioOutputSummary: string | null = null;
  private videoDynamicRange: VideoDynamicRange | null = null;
  private videoColorSummary: string | null = null;
  private bundledMpvLibDir: string | null = null;
  private bundledMpvLibResolved = false;
  private pipewireSuspendedByUs = false;
  private playbackSessionSeq = 0;
  private desiredPaused: boolean | null = null;
  private hasPolledState = false;
  private spawnedPaused = false;
  private activeAudioExclusive: "yes" | "no" = "no";
  private activeAudioSpdif = "";
  private stuckClockStartMs: number | null = null;
  private stuckClockBasePos = 0;
  private stuckClockFallbackTriggered = false;

  public static normalizeOpenPlayerOptions = normalizeOpenPlayerOptions;
  public static buildAudioFilterSpec = buildAudioFilterSpec;
  public static buildHeaderArgs = buildHeaderArgs;
  public static buildMpvPlaybackArgs = buildMpvPlaybackArgs;
  public static resolveEffectiveAudioOutput = resolveEffectiveAudioOutput;
  public static resolveVideoColorTelemetry = resolveVideoColorTelemetry;
  public static resolveBundledMpvLibraryPath = resolveBundledMpvLibraryPath;

  constructor(projectRoot?: string) {
    this.projectRoot = projectRoot;
    this.binaryPath = null;
    this.socketPath =
      process.platform === "win32"
        ? `\\\\.\\pipe\\coraos-mpv-${process.pid}`
        : path.join(os.tmpdir(), `coraos-mpv-${process.pid}.sock`);
    this.refreshBinaries();
  }

  public refreshBinaries() {
    const located = MpvEngine.locateBinary(this.projectRoot);
    this.binaryPath = located.path;
    this.isCustomBinary = located.isCustom;
    this.cachedDevices = null;
    this.versionText = null;
    this.macHdmiHbrPatched = false;

    if (this.binaryPath) {
      try {
        const res = spawnSync(this.binaryPath, ["--version"], { encoding: "utf8", timeout: 2000 });
        const firstLine = (res.stdout || "").split(/\r?\n/)[0]?.trim();
        this.versionText = firstLine || "mpv";
      } catch {
        this.versionText = "mpv";
      }

      if (process.platform === "darwin") {
        this.macHdmiHbrPatched = MpvEngine.detectMacHbrPatch(this.binaryPath);
      }
    }
  }

  public get available(): boolean {
    return !!this.binaryPath;
  }

  public get version(): string | null {
    return this.versionText;
  }

  public get passthroughCapabilitySummary(): string {
    if (!this.binaryPath) {
      return "未安装 mpv（当前使用兼容转封装引擎，安装 mpv 后解锁硬件独占源码直通）";
    }
    if (process.platform === "win32") {
      return "WASAPI 硬件独占已就绪 · 支持 TrueHD Atmos / DTS-HD MA / DTS:X / E-AC-3 全格式源码直通";
    }
    if (process.platform === "linux") {
      return "ALSA / PipeWire 硬件独占已就绪 · 支持 TrueHD Atmos / DTS-HD MA / DTS:X / E-AC-3 全格式源码直通";
    }
    if (process.platform === "darwin") {
      if (this.macHdmiHbrPatched) {
        return "CoreAudio HBR 定制引擎已激活 · 支持 Dolby TrueHD Atmos / E-AC-3 Atmos / AC-3 / DTS 源码直通";
      }
      return "CoreAudio Hog Mode 独占已就绪 · 原生直通 AC-3 / DTS 源码，TrueHD / DTS-HD 自动无损输出 5.1/7.1 LPCM";
    }
    return "HDMI 源码直通已就绪";
  }

  public static locateBinary(projectRoot?: string): { path: string | null; isCustom: boolean } {
    const exeName = process.platform === "win32" ? "mpv.exe" : "mpv";
    const platformArch = `${process.platform}-${process.arch}`;

    const customCandidates: string[] = [];
    if (process.env.CORA_MPV_PATH || process.env.MACTV_MPV_PATH) {
      customCandidates.push((process.env.CORA_MPV_PATH || process.env.MACTV_MPV_PATH)!);
    }
    if (projectRoot) {
      customCandidates.push(
        path.join(projectRoot, "CrossHost", "bin", platformArch, exeName),
        path.join(projectRoot, "CrossHost", "bin", exeName),
        path.join(projectRoot, "bin", platformArch, exeName)
      );
    }
    for (const c of customCandidates) {
      if (c && fs.existsSync(c)) return { path: c, isCustom: true };
    }

    const systemCandidates =
      process.platform === "win32"
        ? [
            "C:\\Program Files\\mpv\\mpv.exe",
            "C:\\ProgramData\\chocolatey\\bin\\mpv.exe",
            path.join(os.homedir(), "scoop\\shims\\mpv.exe"),
            path.join(os.homedir(), "AppData\\Local\\Microsoft\\WinGet\\Links\\mpv.exe")
          ]
        : ["/opt/homebrew/bin/mpv", "/usr/local/bin/mpv", "/usr/bin/mpv"];

    for (const c of systemCandidates) {
      if (fs.existsSync(c)) return { path: c, isCustom: false };
    }

    if (process.platform === "win32") {
      const wingetRoot = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"), "Microsoft", "WinGet", "Packages");
      if (fs.existsSync(wingetRoot)) {
        try {
          for (const dir of fs.readdirSync(wingetRoot)) {
            if (!dir.toLowerCase().includes("mpv")) continue;
            const direct = path.join(wingetRoot, dir, "mpv.exe");
            if (fs.existsSync(direct)) return { path: direct, isCustom: false };
          }
        } catch {
          /* ignore */
        }
      }
    }

    const probeCmd = process.platform === "win32" ? "where" : "which";
    const res = spawnSync(probeCmd, ["mpv"], { encoding: "utf8", timeout: 1200 });
    const found = (res.stdout || "").split(/\r?\n/).map((s) => s.trim()).find(Boolean);
    return { path: found && fs.existsSync(found) ? found : null, isCustom: false };
  }

  private static detectMacHbrPatch(binPath: string): boolean {
    try {
      const buf = fs.readFileSync(binPath);
      return buf.includes(Buffer.from("mtc+")) || buf.includes(Buffer.from("cc+3"));
    } catch {
      return false;
    }
  }

  /**
   * 通过 `mpv --audio-device=help` 跨平台统一枚举物理音频输出端点（CoreAudio / WASAPI / ALSA / PipeWire）
   */
  public listAudioDevices(forceRefresh = false): AudioDeviceInfo[] {
    const baseAuto: AudioDeviceInfo = {
      id: "auto",
      name: "跟随系统默认输出 (自动)",
      active: !this.audioDevice || this.audioDevice === "auto"
    };
    if (!this.binaryPath) return [baseAuto];

    const now = Date.now();
    if (forceRefresh || !this.cachedDevices || now - this.cachedDevices.ts > 5000) {
      try {
        const res = spawnSync(this.binaryPath, ["--audio-device=help"], {
          encoding: "utf8",
          timeout: 3000
        });
        const raw = `${res.stdout || ""}\n${res.stderr || ""}`;
        const parsed: Array<{ id: string; name: string; driver: string; isHdmi: boolean }> = [];
        const seen = new Set<string>();

        for (const line of raw.split(/\r?\n/)) {
          const m = line.match(/^\s*'([^']+)'\s*\((.+)\)\s*$/);
          if (!m) continue;
          const id = m[1].trim();
          const desc = m[2].trim();
          if (!id || id === "auto" || seen.has(id)) continue;

          const slashIdx = id.indexOf("/");
          const driver = slashIdx > 0 ? id.slice(0, slashIdx).toLowerCase() : "";

          // macOS: `avfoundation` 不支持 SPDIF 源码直通，仅保留 `coreaudio` 物理端点避免列表重复
          if (process.platform === "darwin" && driver !== "coreaudio") continue;
          // Windows: 优先保留 `wasapi` 硬件端点
          if (process.platform === "win32" && driver && driver !== "wasapi") continue;
          // Linux: 过滤无意义的 null/oss/jack 虚拟占位端点
          if (process.platform === "linux") {
            if (!["alsa", "pipewire", "pulse"].includes(driver)) continue;
            if (id.startsWith("alsa/") && !/^alsa\/(hdmi|iec958):/i.test(id)) continue;
          }

          seen.add(id);
          const isHdmi = /hdmi|earc|arc|displayport|dp\b|avr|denon|marantz|yamaha|onkyo|sony|samsung|lg\b|dell|benq|asus/i.test(
            `${id} ${desc}`
          );

          let displayName = desc;
          if (process.platform === "linux" && driver === "alsa" && /^alsa\/hdmi:/i.test(id)) {
            displayName = `[ALSA 独占 HDMI 直通] ${desc}`;
          } else if (process.platform === "linux" && driver === "pipewire") {
            displayName = `[PipeWire] ${desc}`;
          }

          parsed.push({ id, name: displayName, driver, isHdmi });
        }

        this.cachedDevices = { ts: now, list: parsed };
      } catch {
        this.cachedDevices = { ts: now, list: [] };
      }
    }

    return [
      baseAuto,
      ...(this.cachedDevices?.list || []).map((d) => ({
        id: d.id,
        name: d.name,
        driver: d.driver,
        isHdmi: d.isHdmi,
        active: this.audioDevice === d.id
      }))
    ];
  }

  private resolveAoChain(): string {
    if (process.platform === "win32") {
      return "wasapi";
    }
    if (process.platform === "darwin") {
      // `coreaudio` 兼顾 `coreaudio/*` 设备选择、Hog Mode 独占多声道 LPCM，并在匹配 SPDIF 时自动跳转 `coreaudio_exclusive`
      return "coreaudio";
    }
    if (process.platform === "linux") {
      if (this.audioDevice.startsWith("alsa/")) {
        return "alsa,pipewire,pulse";
      }
      return "pipewire,pulse,alsa";
    }
    return "";
  }

  private static formatSigned(n: number): string {
    const r = Math.round(n);
    return r >= 0 ? `+${r}` : `${r}`;
  }

  private static buildGeometryArg(bounds: WindowBounds): string {
    if (process.platform === "darwin") {
      // macOS `mpv` 会将 `--geometry` 数值除以屏幕 `backingScaleFactor`；
      // 配合 `--macos-geometry-calculation=whole` 与 `--screen=<idx>` 传入物理像素坐标即可实现 1:1 像素级重合。
      const scale = bounds.scaleFactor && bounds.scaleFactor > 0 ? bounds.scaleFactor : 1;
      const w = Math.max(320, Math.round(bounds.width * scale));
      const h = Math.max(200, Math.round(bounds.height * scale));
      const rx = Math.round((bounds.relX ?? bounds.x) * scale);
      const ry = Math.round((bounds.relY ?? bounds.y) * scale);
      return `${w}x${h}${MpvEngine.formatSigned(rx)}${MpvEngine.formatSigned(ry)}`;
    }
    const w = Math.max(320, Math.round(bounds.width));
    const h = Math.max(200, Math.round(bounds.height));
    return `${w}x${h}${MpvEngine.formatSigned(bounds.x)}${MpvEngine.formatSigned(bounds.y)}`;
  }

  public async open(
    urlOrOptions: string | OpenPlayerOptions,
    authHeaderOrBounds?: string | WindowBounds,
    startSeconds = 0,
    bounds?: WindowBounds
  ): Promise<void> {
    const sessionSeq = ++this.playbackSessionSeq;
    if (!this.binaryPath) return;

    const normalized = normalizeOpenPlayerOptions(urlOrOptions, authHeaderOrBounds, startSeconds, bounds);
    const opts = normalized.options;
    const resolvedBounds = normalized.bounds;

    // 每次播放启动全新洁净的 `mpv` 实例，彻底根除 macOS 复用窗口导致的离屏残留窗口泄漏与坐标偏移
    this.killProcessOnly();
    this.cleanupTempSubtitles();

    this.currentOpenOptions = {
      ...opts,
      headers: opts.headers ? { ...opts.headers } : undefined,
      subtitles: opts.subtitles ? opts.subtitles.map((s) => ({ ...s })) : undefined,
      audioFilter: opts.audioFilter ? { ...opts.audioFilter } : undefined
    };
    this.currentUrl = opts.url;
    this.currentAuthHeader = opts.authHeader;
    this.currentTitle = opts.title?.trim() || null;
    this.lastBounds = resolvedBounds;
    this.isActive = true;
    this.isBuffering = true;
    this.isPlaying = false;
    this.desiredPaused = null;
    this.hasPolledState = false;
    this.spawnedPaused = false;
    this.eofReached = false;
    this.formatNotifiedForFile = false;
    const startSec = opts.startSeconds ?? 0;
    this.currentTime = startSec > 1 ? startSec : 0;
    this.duration = 0;
    this.playbackRate = 1;
    this.isBoosting2x = false;
    this.audioTracks = [];
    this.selectedAudioTrack = 0;
    this.subtitleTracks = [];
    this.allTracks = [];
    this.addedSubtitles = (opts.subtitles || []).map((s) => ({ ...s }));
    this.selectedSubtitleTrack = this.addedSubtitles.length > 0 ? 1 : "no";
    this.subtitleSelectionExplicit = this.addedSubtitles.length > 0;
    this.pendingAddedSubtitleIndex = this.addedSubtitles.length > 0 ? 0 : null;
    this.subDelay =
      typeof opts.subDelay === "number" && Number.isFinite(opts.subDelay)
        ? Number(opts.subDelay.toFixed(3))
        : 0;
    this.audioFilter = {
      nightMode: Boolean(opts.audioFilter?.nightMode),
      dialogueEnhance: Boolean(opts.audioFilter?.dialogueEnhance)
    };
    this.embeddedSubtitleText = null;
    this.errorText = null;
    this.audioOutputMode = null;
    this.audioOutputSummary = null;
    this.videoDynamicRange = null;
    this.videoColorSummary = null;
    this.emitTick();
    this.onWindowStateNeeded?.(true);

    await this.spawnForPlayback(this.currentOpenOptions, resolvedBounds, false, sessionSeq);
  }

  private resolveEffectiveAudioOutput(): { exclusive: "yes" | "no"; spdif: string; channels: string } {
    return resolveEffectiveAudioOutput({
      platform: process.platform,
      audioPassthrough: this.audioPassthrough,
      audioDevice: this.audioDevice,
      macHdmiHbrPatched: this.macHdmiHbrPatched
    });
  }

  private async applyAudioPropertiesIPC(reloadAo: boolean) {
    if (!this.ipcClient || this.ipcClient.destroyed) return;
    const eff = this.resolveEffectiveAudioOutput();
    this.activeAudioExclusive = this.isActive ? eff.exclusive : "no";
    this.activeAudioSpdif = eff.spdif;
    this.stuckClockStartMs = null;
    this.stuckClockBasePos = this.currentTime;
    this.stuckClockFallbackTriggered = false;
    await this.sendIPC(["set_property", "audio-device", this.audioDevice || "auto"]);
    await this.sendIPC(["set_property", "audio-exclusive", this.isActive ? eff.exclusive : "no"]);
    await this.sendIPC(["set_property", "audio-spdif", eff.spdif]);
    await this.sendIPC(["set_property", "audio-channels", eff.channels]);
    if (eff.spdif) {
      // 源码直通 / Bit-Perfect 模式下必须保持 100% 原始数字增益，防止软件衰减破坏 IEC61937 帧
      await this.sendIPC(["set_property", "volume", 100]);
      await this.sendIPC(["set_property", "mute", false]);
    }
    await this.applyPlaybackPrefsIPC();
    if (reloadAo && this.isActive) {
      await this.sendIPC(["ao-reload"]);
    }
  }

  private resolveLangLists(): { alang: string; slang: string } {
    const alang =
      this.preferredAudioLang === "zh"
        ? "chi,zho,zh,cmn,yue,eng"
        : this.preferredAudioLang === "en"
          ? "eng,en,chi,zho"
          : "";
    const slang =
      this.preferredSubLang === "zh"
        ? "chi,zho,zh,chs,cht,sc,tc,eng"
        : this.preferredSubLang === "en"
          ? "eng,en,chi,zho"
          : "";
    return { alang, slang };
  }

  private async applyPlaybackPrefsIPC() {
    if (!this.ipcClient || this.ipcClient.destroyed) return;
    const { alang, slang } = this.resolveLangLists();
    await this.sendIPC(["set_property", "audio-delay", Number((this.audioDelayMs / 1000).toFixed(3))]);
    if (alang) await this.sendIPC(["set_property", "alang", alang]);
    if (slang) await this.sendIPC(["set_property", "slang", slang]);
  }

  public setPlaybackPrefs(prefs: {
    audioDelayMs?: number;
    preferredAudioLang?: "zh" | "en" | "orig";
    preferredSubLang?: "zh" | "en" | "off";
  }) {
    if (typeof prefs.audioDelayMs === "number" && Number.isFinite(prefs.audioDelayMs)) {
      this.audioDelayMs = Math.max(-200, Math.min(300, Math.round(prefs.audioDelayMs)));
    }
    if (prefs.preferredAudioLang) this.preferredAudioLang = prefs.preferredAudioLang;
    if (prefs.preferredSubLang) this.preferredSubLang = prefs.preferredSubLang;
    if (this.proc && this.ipcClient) {
      void this.applyPlaybackPrefsIPC();
    }
  }

  public syncBounds(bounds: WindowBounds) {
    const prev = this.lastBounds;
    this.lastBounds = bounds;
    if (!this.isActive || !this.ipcClient) return;

    const changed =
      !prev ||
      Math.abs(prev.x - bounds.x) > 4 ||
      Math.abs(prev.y - bounds.y) > 4 ||
      Math.abs(prev.width - bounds.width) > 4 ||
      Math.abs(prev.height - bounds.height) > 4 ||
      prev.screenIndex !== bounds.screenIndex ||
      prev.scaleFactor !== bounds.scaleFactor;
    if (!changed) return;

    if (process.platform === "darwin") {
      // macOS `mpv` 运行期修改 `geometry` 会以中心点缩放导致 X 轴偏移，防抖重建即可保持 1:1 贴合且自动续播
      if (this.resizeTimer) clearTimeout(this.resizeTimer);
      this.resizeTimer = setTimeout(() => {
        if (!this.isActive || !this.currentUrl) return;
        const resumeAt = this.currentTime;
        const baseOpts: OpenPlayerOptions = this.currentOpenOptions
          ? {
              ...this.currentOpenOptions,
              startSeconds: resumeAt,
              subtitles: this.addedSubtitles.map((s) => ({ ...s })),
              audioFilter: { ...this.audioFilter }
            }
          : {
              url: this.currentUrl,
              authHeader: this.currentAuthHeader,
              startSeconds: resumeAt,
              subtitles: this.addedSubtitles.map((s) => ({ ...s })),
              audioFilter: { ...this.audioFilter }
            };
        const wasPaused =
          this.desiredPaused !== null
            ? this.desiredPaused
            : this.hasPolledState
              ? !this.isPlaying
              : this.spawnedPaused;
        this.killProcessOnly();
        this.desiredPaused = wasPaused;
        this.hasPolledState = false;
        this.spawnedPaused = wasPaused;
        void this.spawnForPlayback(baseOpts, this.lastBounds, true);
      }, 160);
      return;
    }

    void this.sendIPC(["set_property", "geometry", MpvEngine.buildGeometryArg(bounds)]);
  }

  public togglePlay() {
    if (!this.isActive) return;
    if (this.eofReached || (this.duration > 0 && this.currentTime >= this.duration - 0.4 && !this.isPlaying)) {
      this.eofReached = false;
      this.desiredPaused = false;
      const sessionSeq = this.playbackSessionSeq;
      void (async () => {
        await this.sendIPC(["seek", 0, "absolute"]);
        if (!this.isActive || this.playbackSessionSeq !== sessionSeq) return;
        await this.sendIPC(["set_property", "pause", false]);
      })();
      return;
    }
    const currentPaused =
      this.desiredPaused !== null
        ? this.desiredPaused
        : this.hasPolledState
          ? !this.isPlaying
          : this.spawnedPaused;
    const nextPaused = !currentPaused;
    this.desiredPaused = nextPaused;
    if (nextPaused) {
      this.isPlaying = false;
    }
    void this.sendIPC(["set_property", "pause", nextPaused]);
  }

  public setPaused(paused: boolean) {
    if (!this.isActive) return;
    this.desiredPaused = paused;
    if (paused) {
      this.isPlaying = false;
    }
    if (!paused && (this.eofReached || (this.duration > 0 && this.currentTime >= this.duration - 0.4 && !this.isPlaying))) {
      this.eofReached = false;
      const sessionSeq = this.playbackSessionSeq;
      void (async () => {
        await this.sendIPC(["seek", 0, "absolute"]);
        if (!this.isActive || this.playbackSessionSeq !== sessionSeq) return;
        await this.sendIPC(["set_property", "pause", false]);
      })();
      return;
    }
    void this.sendIPC(["set_property", "pause", paused]);
  }

  public seek(time: number) {
    if (!this.isActive || !Number.isFinite(time)) return;
    void this.sendIPC(["seek", Math.max(0, time), "absolute"]);
  }

  public seekDelta(delta: number) {
    if (!this.isActive || !Number.isFinite(delta)) return;
    void this.sendIPC(["seek", delta, "relative"]);
  }

  public setRate(rate: number) {
    if (!Number.isFinite(rate) || rate <= 0) return;
    this.playbackRate = rate;
    if (this.isActive) void this.sendIPC(["set_property", "speed", rate]);
    this.emitTick();
  }

  public setHold2x(active: boolean) {
    if (active && !this.isBoosting2x) {
      this.savedRateBeforeHold = this.playbackRate;
      this.isBoosting2x = true;
      this.playbackRate = 2.0;
      void this.sendIPC(["set_property", "speed", 2.0]);
    } else if (!active && this.isBoosting2x) {
      this.isBoosting2x = false;
      this.playbackRate = this.savedRateBeforeHold;
      void this.sendIPC(["set_property", "speed", this.savedRateBeforeHold]);
    }
    this.emitTick();
  }

  public selectAudioTrack(id: number) {
    this.selectedAudioTrack = id;
    if (this.isActive) void this.sendIPC(["set_property", "aid", id]);
    this.emitTick();
  }

  private isSubtitleSessionValid(expectedSessionSeq?: number): boolean {
    if (expectedSessionSeq === undefined) return true;
    return this.isActive && this.playbackSessionSeq === expectedSessionSeq;
  }

  private async resolveSubtitleTarget(
    sub: NativeSubtitleOption,
    expectedSessionSeq?: number
  ): Promise<string | null> {
    if (!this.isSubtitleSessionValid(expectedSessionSeq)) {
      return null;
    }
    if (sub.path && sub.path.trim()) {
      return sub.path.trim();
    }
    const rawUrl = sub.url?.trim() || "";
    if (!rawUrl) return null;
    if (/^file:\/\//i.test(rawUrl)) {
      const stripped = rawUrl.replace(/^file:\/\/localhost(?=\/)/i, "").replace(/^file:\/\//i, "");
      const decoded = safeDecodeURIComponent(stripped);
      if (decoded !== stripped && !fs.existsSync(decoded) && fs.existsSync(stripped)) {
        return stripped;
      }
      return decoded;
    }
    const hasCustomHeaders =
      sub.headers &&
      typeof sub.headers === "object" &&
      Object.values(sub.headers).some((v) => typeof v === "string" && sanitizeHeaderString(v).length > 0);
    if (/^https?:\/\//i.test(rawUrl) && hasCustomHeaders && typeof fetch === "function") {
      try {
        const cleanHeaders: Record<string, string> = {};
        for (const [k, v] of Object.entries(sub.headers || {})) {
          if (typeof v !== "string") continue;
          const ck = sanitizeHeaderString(k);
          const cv = sanitizeHeaderString(v);
          if (ck && cv) cleanHeaders[ck] = cv;
        }
        const resp = await fetch(rawUrl, { headers: cleanHeaders, signal: AbortSignal.timeout(10000) });
        if (!this.isSubtitleSessionValid(expectedSessionSeq)) {
          return null;
        }
        if (resp.ok) {
          const buf = Buffer.from(await resp.arrayBuffer());
          if (!this.isSubtitleSessionValid(expectedSessionSeq)) {
            return null;
          }
          const urlExt = path.extname(rawUrl.split("?")[0] || "").toLowerCase();
          const ext = [".srt", ".ass", ".ssa", ".vtt", ".sub", ".lrc"].includes(urlExt) ? urlExt : ".srt";
          const tmpPath = path.join(
            os.tmpdir(),
            `coraos-sub-${process.pid}-${Date.now()}-${crypto.randomUUID().slice(0, 6)}${ext}`
          );
          fs.writeFileSync(tmpPath, buf);
          if (!this.isSubtitleSessionValid(expectedSessionSeq)) {
            try {
              if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
            } catch {
              /* ignore */
            }
            return null;
          }
          this.tempSubtitleFiles.push(tmpPath);
          sub.path = tmpPath;
          return tmpPath;
        }
      } catch {
        /* fallback to direct URL */
      }
      if (!this.isSubtitleSessionValid(expectedSessionSeq)) {
        return null;
      }
    }
    return rawUrl;
  }

  private cleanupTempSubtitles() {
    for (const file of this.tempSubtitleFiles) {
      try {
        if (fs.existsSync(file)) fs.unlinkSync(file);
      } catch {
        /* ignore */
      }
    }
    this.tempSubtitleFiles = [];
  }

  private cleanupTempSubtitlesSince(startIndex: number, expectedSessionSeq: number) {
    if (this.playbackSessionSeq !== expectedSessionSeq) return;
    if (this.tempSubtitleFiles.length <= startIndex) return;
    const removed = this.tempSubtitleFiles.splice(startIndex);
    for (const file of removed) {
      try {
        if (fs.existsSync(file)) fs.unlinkSync(file);
      } catch {
        /* ignore */
      }
    }
  }

  public async addSubtitle(sub: NativeSubtitleOption): Promise<boolean> {
    if (!sub || (!sub.url && !sub.path)) return false;
    if (!this.isActive) return false;
    const sessionSeq = this.playbackSessionSeq;
    const tempFilesBefore = this.tempSubtitleFiles.length;
    const copy: NativeSubtitleOption = {
      ...sub,
      headers: sub.headers ? { ...sub.headers } : undefined
    };
    const target = await this.resolveSubtitleTarget(copy, sessionSeq);
    if (!target) {
      this.cleanupTempSubtitlesSince(tempFilesBefore, sessionSeq);
      return false;
    }
    if (!this.isActive || this.playbackSessionSeq !== sessionSeq) {
      this.cleanupTempSubtitlesSince(tempFilesBefore, sessionSeq);
      return false;
    }

    if (!this.ipcClient || this.ipcClient.destroyed) {
      this.addedSubtitles.push(copy);
      const addedIdx = this.addedSubtitles.length - 1;
      this.subtitleSelectionExplicit = true;
      this.pendingAddedSubtitleIndex = addedIdx;
      this.selectedSubtitleTrack = addedIdx + 1;
      this.emitTick();
      return true;
    }

    const res = await this.sendIPCCommand(
      ["sub-add", target, "select", copy.title || "", copy.lang || ""],
      2500
    );
    if (!this.isActive || this.playbackSessionSeq !== sessionSeq) {
      this.cleanupTempSubtitlesSince(tempFilesBefore, sessionSeq);
      return false;
    }
    if (res.ok) {
      this.addedSubtitles.push(copy);
      this.subtitleSelectionExplicit = true;
      this.pendingAddedSubtitleIndex = null;
      await this.pollState();
      return true;
    }
    this.cleanupTempSubtitlesSince(tempFilesBefore, sessionSeq);
    return false;
  }

  public setSubtitleTrack(trackId: number | "no") {
    if (trackId !== "no") {
      const num = Number(trackId);
      if (!Number.isFinite(num)) return;
      this.selectedSubtitleTrack = num;
    } else {
      this.selectedSubtitleTrack = "no";
    }
    this.pendingAddedSubtitleIndex = null;
    this.subtitleSelectionExplicit = true;
    if (this.isActive) {
      void this.sendIPC(["set_property", "sid", this.selectedSubtitleTrack]);
    }
    this.emitTick();
  }

  public setSubtitleDelay(seconds: number) {
    if (typeof seconds === "number" && Number.isFinite(seconds)) {
      this.subDelay = Number(seconds.toFixed(3));
      if (this.isActive) {
        void this.sendIPC(["set_property", "sub-delay", this.subDelay]);
      }
      this.emitTick();
    }
  }

  public setAudioFilter(filter: NativeAudioFilterOptions) {
    this.audioFilter = {
      nightMode: Boolean(filter?.nightMode),
      dialogueEnhance: Boolean(filter?.dialogueEnhance)
    };
    const eff = this.resolveEffectiveAudioOutput();
    const af = buildAudioFilterSpec(this.audioFilter);
    if (this.isActive && this.ipcClient && !eff.spdif && this.audioOutputMode !== "passthrough") {
      void this.sendIPC(["set_property", "af", af]);
    }
    this.emitTick();
  }

  public getStatus(): NativePlayerTickPayload {
    return this.buildTickPayload();
  }

  public setAudioPassthrough(enabled: boolean) {
    this.audioPassthrough = enabled;
    if (this.proc && this.ipcClient) {
      void this.applyAudioPropertiesIPC(true);
    }
  }

  public setProxyUrl(url: string) {
    this.proxyUrl = (url || "").trim();
  }

  private static isLanOrLocalUrl(rawUrl: string): boolean {
    try {
      const host = new URL(rawUrl).hostname.toLowerCase();
      if (!host) return true;
      if (host === "localhost" || host === "127.0.0.1" || host === "::1" || host.endsWith(".local")) return true;
      if (host.startsWith("192.168.") || host.startsWith("10.")) return true;
      const m = host.match(/^172\.(\d+)\./);
      if (m) {
        const oct = Number(m[1]);
        if (oct >= 16 && oct <= 31) return true;
      }
      return false;
    } catch {
      return true;
    }
  }

  public setAudioDevice(deviceId: string) {
    this.audioDevice = deviceId || "auto";
    if (this.proc && this.ipcClient) {
      // Linux 若切换至 `alsa/hdmi:*` 与 `pipewire/*` 之间且处于空闲态，重启进程以更新 `--ao` 优先级链
      if (!this.isActive && process.platform === "linux") {
        this.dispose();
        return;
      }
      void this.applyAudioPropertiesIPC(true);
    }
  }

  private setPipeWireSinkSuspended(suspend: boolean) {
    if (process.platform !== "linux") return;
    if (suspend && this.pipewireSuspendedByUs) return;
    if (!suspend && !this.pipewireSuspendedByUs) return;
    try {
      const res = spawnSync("pactl", ["suspend-sink", "@DEFAULT_SINK@", suspend ? "1" : "0"], {
        encoding: "utf8",
        timeout: 800
      });
      if (res.status === 0) {
        this.pipewireSuspendedByUs = suspend;
      } else if (!suspend) {
        this.pipewireSuspendedByUs = false;
      }
    } catch {
      if (!suspend) this.pipewireSuspendedByUs = false;
    }
  }

  private killProcessOnly() {
    if (this.resizeTimer) {
      clearTimeout(this.resizeTimer);
      this.resizeTimer = null;
    }
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    this.pending.clear();
    this.pendingFull.clear();
    this.ipcClient?.destroy();
    this.ipcClient = null;
    if (this.proc && !this.proc.killed) {
      try {
        this.proc.kill("SIGTERM");
      } catch {
        /* ignore */
      }
    }
    this.proc = null;
    if (process.platform !== "win32" && fs.existsSync(this.socketPath)) {
      try {
        fs.unlinkSync(this.socketPath);
      } catch {
        /* ignore */
      }
    }
    this.setPipeWireSinkSuspended(false);
  }

  public stop() {
    this.playbackSessionSeq++;
    this.isActive = false;
    this.isPlaying = false;
    this.desiredPaused = null;
    this.hasPolledState = false;
    this.spawnedPaused = false;
    this.eofReached = false;
    this.isBuffering = false;
    this.formatNotifiedForFile = false;
    this.currentUrl = "";
    this.currentAuthHeader = undefined;
    this.currentOpenOptions = null;
    this.currentTitle = null;
    this.addedSubtitles = [];
    this.subtitleTracks = [];
    this.allTracks = [];
    this.selectedSubtitleTrack = "no";
    this.subtitleSelectionExplicit = false;
    this.pendingAddedSubtitleIndex = null;
    this.subDelay = 0;
    this.audioOutputMode = null;
    this.audioOutputSummary = null;
    this.videoDynamicRange = null;
    this.videoColorSummary = null;
    this.activeAudioExclusive = "no";
    this.activeAudioSpdif = "";
    this.stuckClockStartMs = null;
    this.stuckClockBasePos = 0;
    this.stuckClockFallbackTriggered = false;
    this.onWindowStateNeeded?.(false);
    this.killProcessOnly();
    this.cleanupTempSubtitles();
    this.emitTick();
  }

  public dispose() {
    this.stop();
  }

  private static embedBasicAuthInUrl(rawUrl: string, authHeader?: string): { url: string; extraAuthHeader?: string } {
    return embedBasicAuthInUrl(rawUrl, authHeader);
  }

  private async spawnForPlayback(
    options: OpenPlayerOptions,
    bounds?: WindowBounds,
    isRespawn = false,
    sessionSeq = this.playbackSessionSeq
  ): Promise<void> {
    if (!this.isActive || this.playbackSessionSeq !== sessionSeq) return;
    if (process.platform !== "win32" && fs.existsSync(this.socketPath)) {
      try {
        fs.unlinkSync(this.socketPath);
      } catch {
        /* ignore */
      }
    }

    const isVM = detectVirtualMachine().isVM;
    const memProfile = detectMemoryProfile();
    const demuxerMaxMiB = isVM ? Math.min(64, memProfile.mpvDemuxerMaxMiB) : memProfile.mpvDemuxerMaxMiB;
    const demuxerBackMiB = isVM ? Math.min(16, memProfile.mpvDemuxerBackMiB) : memProfile.mpvDemuxerBackMiB;
    const aoChain = this.resolveAoChain();
    const effAudio = this.resolveEffectiveAudioOutput();
    const { alang, slang } = this.resolveLangLists();
    const isLinuxTvos =
      process.platform === "linux" && (process.env.CORA_TVOS === "1" || process.argv.includes("--tvos"));
    if (!isVM && process.platform === "linux" && effAudio.exclusive === "yes" && (aoChain || "").startsWith("alsa")) {
      // Suspend PipeWire default sink immediately so ALSA exclusive HDMI bitstream passthrough never hits EBUSY
      this.setPipeWireSinkSuspended(true);
    }

    const shouldPauseAtSpawn =
      this.desiredPaused === true || (isRespawn && this.hasPolledState && !this.isPlaying);
    this.spawnedPaused = shouldPauseAtSpawn;
    this.activeAudioExclusive = isVM ? "no" : effAudio.exclusive;
    this.activeAudioSpdif = isVM ? "" : effAudio.spdif;
    this.stuckClockStartMs = null;
    this.stuckClockBasePos = this.currentTime;
    this.stuckClockFallbackTriggered = false;
    const spawnAfSpec = isVM || !effAudio.spdif ? buildAudioFilterSpec(this.audioFilter) : "";
    const spawnRate = this.playbackRate;
    const spawnSubDelay = this.subDelay;
    const startSec = options.startSeconds ?? 0;
    const deferInitialSeekForRpuSeed = !isVM && startSec > 1 && !options.audioUrl?.trim();

    const built = buildMpvPlaybackArgs({
      options,
      socketPath: this.socketPath,
      platform: process.platform,
      isVM,
      isLinuxTvos,
      demuxerMaxMiB,
      demuxerBackMiB,
      alang,
      slang,
      aoChain,
      audioDevice: this.audioDevice,
      audioDelayMs: this.audioDelayMs,
      exclusive: effAudio.exclusive,
      channels: effAudio.channels,
      spdif: effAudio.spdif,
      playbackRate: this.playbackRate,
      paused: shouldPauseAtSpawn,
      bounds,
      proxyUrl: this.proxyUrl,
      audioFilter: this.audioFilter,
      deferInitialSeekForRpuSeed
    });

    const spawnEnv: NodeJS.ProcessEnv = { ...process.env };
    if (!this.bundledMpvLibResolved) {
      this.bundledMpvLibResolved = true;
      this.bundledMpvLibDir = resolveBundledMpvLibraryPath(this.binaryPath);
    }
    if (this.bundledMpvLibDir) {
      spawnEnv.LD_LIBRARY_PATH = spawnEnv.LD_LIBRARY_PATH
        ? `${this.bundledMpvLibDir}:${spawnEnv.LD_LIBRARY_PATH}`
        : this.bundledMpvLibDir;
    }
    if (built.proxyEnvUrl) {
      const noProxy = "127.0.0.1,localhost,.local,192.168.0.0/16,10.0.0.0/8,172.16.0.0/12";
      spawnEnv.HTTP_PROXY = built.proxyEnvUrl;
      spawnEnv.HTTPS_PROXY = built.proxyEnvUrl;
      spawnEnv.ALL_PROXY = built.proxyEnvUrl;
      spawnEnv.NO_PROXY = noProxy;
      spawnEnv.http_proxy = built.proxyEnvUrl;
      spawnEnv.https_proxy = built.proxyEnvUrl;
      spawnEnv.no_proxy = noProxy;
    }

    const proc = spawn(this.binaryPath!, built.args, { stdio: ["ignore", "ignore", "pipe"], env: spawnEnv });
    this.proc = proc;
    let aoFallbackTriggered = false;
    proc.stderr?.on("data", (chunk: Buffer) => {
      const msg = chunk.toString("utf8");
      if (
        !aoFallbackTriggered &&
        (msg.includes("No usable substream") ||
          msg.includes("Failed to initialize audio driver") ||
          msg.includes("Stream in error state") ||
          msg.includes("Error during playback") ||
          msg.includes("no target node available") ||
          msg.includes("Device or resource busy"))
      ) {
        aoFallbackTriggered = true;
        this.stuckClockFallbackTriggered = true;
        void this.downgradeAudioOutputIPC(proc, sessionSeq);
      }
    });
    proc.on("exit", () => {
      if (this.proc !== proc) return;
      this.proc = null;
      this.ipcClient?.destroy();
      this.ipcClient = null;
      if (this.isActive) {
        this.isActive = false;
        this.onWindowStateNeeded?.(false);
        this.emitTick();
      }
    });

    await this.connectIPC(proc, sessionSeq);

    const isSessionAlive = () =>
      this.isActive &&
      this.proc === proc &&
      Boolean(this.ipcClient && !this.ipcClient.destroyed) &&
      this.playbackSessionSeq === sessionSeq;

    if (isSessionAlive()) {
      if (deferInitialSeekForRpuSeed) {
        // Pre-decode Frame 0 at t=0 (paused & muted) so libavcodec populates stream-wide
        // DOVI s->vdr[0] & s->dm before seeking to the resume offset.
        const seedDeadline = Date.now() + 1500;
        while (Date.now() < seedDeadline) {
          if (!isSessionAlive()) return;
          const seedVp = await this.sendIPC(["get_property", "video-params"], 400);
          if (!isSessionAlive()) return;
          if (seedVp && typeof seedVp === "object" && typeof (seedVp as Record<string, unknown>).w === "number" && Number((seedVp as Record<string, unknown>).w) > 0) {
            break;
          }
          await new Promise((r) => setTimeout(r, 35));
        }
        if (!isSessionAlive()) return;
        await this.sendIPCCommand(["seek", startSec, "absolute"], 1500);
        if (!isSessionAlive()) return;
        const seekDeadline = Date.now() + 450;
        while (Date.now() < seekDeadline) {
          if (!isSessionAlive()) return;
          const [isSeeking, curPos] = await Promise.all([
            this.sendIPC(["get_property", "seeking"], 250),
            this.sendIPC(["get_property", "time-pos"], 250)
          ]);
          if (!isSessionAlive()) return;
          if (isSeeking === false && typeof curPos === "number" && curPos >= Math.max(0.5, startSec - 15)) {
            break;
          }
          await new Promise((r) => setTimeout(r, 35));
        }
        if (!isSessionAlive()) return;
        await this.sendIPC(["set_property", "mute", false]);
        if (!isSessionAlive()) return;
        if (!shouldPauseAtSpawn && this.desiredPaused !== true) {
          await this.sendIPC(["set_property", "pause", false]);
          if (!isSessionAlive()) return;
          this.spawnedPaused = false;
        }
      }

      const pendingSubIdx = this.pendingAddedSubtitleIndex;
      this.pendingAddedSubtitleIndex = null;
      let pendingSubSelected = false;
      let anySubAdded = false;
      const queuedSubs = [...this.addedSubtitles];
      for (let idx = 0; idx < queuedSubs.length; idx++) {
        if (!isSessionAlive()) return;
        const sub = queuedSubs[idx];
        const target = await this.resolveSubtitleTarget(sub, sessionSeq);
        if (!isSessionAlive()) return;
        if (!target) continue;
        const isPendingSelect = pendingSubIdx !== null && idx === pendingSubIdx;
        const mode = isPendingSelect
          ? "select"
          : this.selectedSubtitleTrack === "no"
            ? "auto"
            : typeof this.selectedSubtitleTrack === "number" && this.selectedSubtitleTrack === idx + 1
              ? "select"
              : idx === 0 && pendingSubIdx === null
                ? "select"
                : "auto";
        let subAddRes: { ok: boolean; data?: unknown; error?: string } = { ok: false, error: "not_attempted" };
        for (let attempt = 0; attempt < 20; attempt++) {
          if (!isSessionAlive()) return;
          subAddRes = await this.sendIPCCommand(["sub-add", target, mode, sub.title || "", sub.lang || ""], 2500);
          if (!isSessionAlive()) return;
          if (subAddRes.ok) break;
          if (
            subAddRes.error !== "error running command" &&
            subAddRes.error !== "property unavailable"
          ) {
            break;
          }
          if (attempt < 19) {
            await new Promise((r) => setTimeout(r, 100));
          }
        }
        if (subAddRes.ok) {
          anySubAdded = true;
          if (isPendingSelect) {
            pendingSubSelected = true;
          }
        }
      }
      if (queuedSubs.length > 0 && !anySubAdded && (pendingSubIdx !== null || !isRespawn)) {
        this.selectedSubtitleTrack = "no";
      }
      if (this.selectedAudioTrack > 0) {
        if (!isSessionAlive()) return;
        await this.sendIPC(["set_property", "aid", this.selectedAudioTrack]);
      }
      if (!isSessionAlive()) return;
      if (pendingSubSelected) {
        // `sub-add ... "select"` already activated the newly added external track in mpv;
        // `pollState()` below syncs the exact mpv `sid` (even when embedded tracks shift external track IDs).
      } else if (this.selectedSubtitleTrack === "no" && (this.addedSubtitles.length > 0 || this.subtitleSelectionExplicit || isRespawn)) {
        await this.sendIPC(["set_property", "sid", "no"]);
      } else if (typeof this.selectedSubtitleTrack === "number" && this.selectedSubtitleTrack > 0) {
        await this.sendIPC(["set_property", "sid", this.selectedSubtitleTrack]);
      }
      if (!isSessionAlive()) return;
      if (this.subDelay !== 0 || this.subDelay !== spawnSubDelay) {
        await this.sendIPC(["set_property", "sub-delay", this.subDelay]);
      }
      if (!isSessionAlive()) return;
      const effPost = this.resolveEffectiveAudioOutput();
      const currentAfSpec =
        (isVM || !effPost.spdif) && this.audioOutputMode !== "passthrough"
          ? buildAudioFilterSpec(this.audioFilter)
          : "";
      if (currentAfSpec && (currentAfSpec !== spawnAfSpec || this.audioFilter.nightMode || this.audioFilter.dialogueEnhance)) {
        await this.sendIPC(["set_property", "af", currentAfSpec]);
      } else if (!currentAfSpec && currentAfSpec !== spawnAfSpec && this.audioOutputMode !== "passthrough") {
        await this.sendIPC(["set_property", "af", ""]);
      }
      if (!isSessionAlive()) return;
      if (this.playbackRate !== 1 || this.playbackRate !== spawnRate) {
        await this.sendIPC(["set_property", "speed", this.playbackRate]);
      }
      if (!isSessionAlive()) return;
      const postIpcPause =
        this.desiredPaused !== null
          ? this.desiredPaused
          : isRespawn && this.hasPolledState && !this.isPlaying
            ? true
            : null;
      if (postIpcPause !== null) {
        await this.sendIPC(["set_property", "pause", postIpcPause]);
        if (!isSessionAlive()) return;
        this.spawnedPaused = postIpcPause;
        if (this.desiredPaused === postIpcPause) {
          this.desiredPaused = null;
        }
      }
      if (!isSessionAlive()) return;
      await this.pollState();
    }

    if (this.isActive && this.proc === proc && this.playbackSessionSeq === sessionSeq) {
      this.startPolling();
    }
  }

  private async connectIPC(expectedProc?: ChildProcess, expectedSessionSeq?: number): Promise<void> {
    for (let attempt = 0; attempt < 75; attempt++) {
      if (
        !this.isActive ||
        (expectedProc !== undefined && this.proc !== expectedProc) ||
        (expectedSessionSeq !== undefined && this.playbackSessionSeq !== expectedSessionSeq)
      ) {
        return;
      }
      try {
        const sock = await new Promise<net.Socket>((resolve, reject) => {
          const s = net.createConnection(this.socketPath, () => resolve(s));
          s.once("error", reject);
        });
        if (
          !this.isActive ||
          (expectedProc !== undefined && this.proc !== expectedProc) ||
          (expectedSessionSeq !== undefined && this.playbackSessionSeq !== expectedSessionSeq)
        ) {
          sock.destroy();
          return;
        }
        this.ipcClient = sock;
        this.readBuffer = "";
        sock.on("data", (chunk) => this.handleIPCData(chunk.toString("utf8")));
        sock.on("error", () => {});
        return;
      } catch {
        if (
          !this.isActive ||
          (expectedProc !== undefined && this.proc !== expectedProc) ||
          (expectedSessionSeq !== undefined && this.playbackSessionSeq !== expectedSessionSeq)
        ) {
          return;
        }
        await new Promise((r) => setTimeout(r, 80));
      }
    }
  }

  private handleIPCData(text: string) {
    this.readBuffer += text;
    let idx = this.readBuffer.indexOf("\n");
    while (idx >= 0) {
      const line = this.readBuffer.slice(0, idx).trim();
      this.readBuffer = this.readBuffer.slice(idx + 1);
      if (line) {
        try {
          const msg = JSON.parse(line) as { request_id?: number; data?: unknown; error?: string };
          if (typeof msg.request_id === "number") {
            const fullCb = this.pendingFull.get(msg.request_id);
            if (fullCb) {
              this.pendingFull.delete(msg.request_id);
              fullCb({ data: msg.data, error: msg.error });
            }
            const cb = this.pending.get(msg.request_id);
            if (cb) {
              this.pending.delete(msg.request_id);
              cb(msg.data);
            }
          }
        } catch {
          /* ignore malformed line */
        }
      }
      idx = this.readBuffer.indexOf("\n");
    }
  }

  public get currentSubtitleText(): string | null {
    return this.embeddedSubtitleText;
  }

  /** 通过 mpv IPC 抓取当前硬解视频帧（含字幕）到指定文件路径 */
  public async captureFrame(outPath: string, includeSubtitles = true): Promise<boolean> {
    if (!this.isActive || !this.ipcClient || this.ipcClient.destroyed) {
      return false;
    }
    await this.sendIPC(["screenshot-to-file", outPath, includeSubtitles ? "subtitles" : "video"], 3000);
    if (!fs.existsSync(outPath) && includeSubtitles) {
      await this.sendIPC(["screenshot-to-file", outPath, "video"], 3000);
    }
    try {
      return fs.existsSync(outPath) && fs.statSync(outPath).size > 0;
    } catch {
      return false;
    }
  }

  private sendIPCCommand(
    command: unknown[],
    timeoutMs = 600
  ): Promise<{ ok: boolean; data?: unknown; error?: string }> {
    return new Promise((resolve) => {
      if (!this.ipcClient || this.ipcClient.destroyed) {
        resolve({ ok: false, error: "ipc_disconnected" });
        return;
      }
      const id = this.reqId++;
      this.pendingFull.set(id, (res) => {
        resolve({
          ok: res.error === "success" || res.error === undefined,
          data: res.data,
          error: res.error
        });
      });
      try {
        this.ipcClient.write(JSON.stringify({ command, request_id: id }) + "\n");
      } catch {
        this.pendingFull.delete(id);
        resolve({ ok: false, error: "ipc_write_failed" });
        return;
      }
      setTimeout(() => {
        if (this.pendingFull.has(id)) {
          this.pendingFull.delete(id);
          resolve({ ok: false, error: "ipc_timeout" });
        }
      }, timeoutMs);
    });
  }

  private sendIPC(command: unknown[], timeoutMs = 600): Promise<unknown> {
    return new Promise((resolve) => {
      if (!this.ipcClient || this.ipcClient.destroyed) {
        resolve(undefined);
        return;
      }
      const id = this.reqId++;
      this.pending.set(id, resolve);
      try {
        this.ipcClient.write(JSON.stringify({ command, request_id: id }) + "\n");
      } catch {
        this.pending.delete(id);
        resolve(undefined);
        return;
      }
      setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          resolve(undefined);
        }
      }, timeoutMs);
    });
  }

  private async downgradeAudioOutputIPC(expectedProc: ChildProcess | null, expectedSessionSeq: number): Promise<void> {
    const isAlive = () =>
      this.isActive &&
      this.proc === expectedProc &&
      Boolean(this.ipcClient && !this.ipcClient.destroyed) &&
      this.playbackSessionSeq === expectedSessionSeq;
    if (!isAlive()) return;
    this.activeAudioSpdif = "";
    this.activeAudioExclusive = "no";
    this.stuckClockStartMs = null;
    await this.sendIPC(["set_property", "audio-spdif", ""]);
    if (!isAlive()) return;
    await this.sendIPC(["set_property", "audio-exclusive", "no"]);
    if (!isAlive()) return;
    await this.sendIPC(["set_property", "audio-channels", "auto-safe"]);
    if (!isAlive()) return;
    await this.sendIPC(["ao-reload"]);
  }

  private checkStuckClockFallback(
    pos: unknown,
    paused: unknown,
    pausedForCache: unknown,
    expectedProc: ChildProcess | null,
    expectedSessionSeq: number
  ) {
    const exclusiveOrSpdifActive = this.activeAudioExclusive === "yes" || Boolean(this.activeAudioSpdif);
    const shouldMonitor =
      this.isActive &&
      this.desiredPaused !== true &&
      !this.spawnedPaused &&
      !this.eofReached &&
      paused === false &&
      pausedForCache !== true &&
      exclusiveOrSpdifActive &&
      !this.stuckClockFallbackTriggered;
    if (!shouldMonitor) {
      this.stuckClockStartMs = null;
      return;
    }
    const now = Date.now();
    const posVal = typeof pos === "number" && Number.isFinite(pos) ? Math.max(0, pos) : this.currentTime;
    if (this.stuckClockStartMs === null) {
      this.stuckClockStartMs = now;
      this.stuckClockBasePos = posVal;
      return;
    }
    if (posVal - this.stuckClockBasePos > STUCK_CLOCK_MIN_ADVANCE_SEC) {
      this.stuckClockStartMs = now;
      this.stuckClockBasePos = posVal;
      return;
    }
    if (now - this.stuckClockStartMs >= STUCK_CLOCK_FALLBACK_MS) {
      this.stuckClockFallbackTriggered = true;
      this.stuckClockStartMs = null;
      void this.downgradeAudioOutputIPC(expectedProc, expectedSessionSeq);
    }
  }

  private startPolling() {
    if (this.pollTimer) clearInterval(this.pollTimer);
    this.pollTimer = setInterval(() => {
      if (!this.isActive || !this.ipcClient) return;
      void this.pollState();
    }, 250);
  }

  private async pollState() {
    const sessionSeq = this.playbackSessionSeq;
    const proc = this.proc;
    const [
      pos,
      dur,
      paused,
      eof,
      idle,
      pausedForCache,
      tracks,
      subText,
      aid,
      sid,
      subDelay,
      speed,
      audioOutParams,
      currentAo,
      fps,
      vParams
    ] = await Promise.all([
      this.sendIPC(["get_property", "time-pos"]),
      this.sendIPC(["get_property", "duration"]),
      this.sendIPC(["get_property", "pause"]),
      this.sendIPC(["get_property", "eof-reached"]),
      this.sendIPC(["get_property", "core-idle"]),
      this.sendIPC(["get_property", "paused-for-cache"]),
      this.sendIPC(["get_property", "track-list"]),
      this.sendIPC(["get_property", "sub-text"]),
      this.sendIPC(["get_property", "aid"]),
      this.sendIPC(["get_property", "sid"]),
      this.sendIPC(["get_property", "sub-delay"]),
      this.sendIPC(["get_property", "speed"]),
      this.sendIPC(["get_property", "audio-out-params"]),
      this.sendIPC(["get_property", "current-ao"]),
      this.sendIPC(["get_property", "container-fps"]),
      this.sendIPC(["get_property", "video-params"])
    ]);

    if (!this.isActive || this.proc !== proc || this.playbackSessionSeq !== sessionSeq) {
      return;
    }

    if (typeof pos === "number" && Number.isFinite(pos)) this.currentTime = Math.max(0, pos);
    if (typeof dur === "number" && Number.isFinite(dur)) this.duration = Math.max(0, dur);
    this.eofReached = eof === true;
    if (paused === true || paused === false) {
      this.hasPolledState = true;
      this.isPlaying = paused === false && !this.eofReached;
      if (this.desiredPaused !== null && paused === this.desiredPaused) {
        this.desiredPaused = null;
      }
    } else {
      this.isPlaying = paused === false && !this.eofReached;
    }
    this.isBuffering = (idle === true || pausedForCache === true) && paused === false && !this.eofReached;
    this.checkStuckClockFallback(pos, paused, pausedForCache, proc, sessionSeq);
    this.embeddedSubtitleText = typeof subText === "string" && subText.trim() ? subText : null;
    if (typeof aid === "number") this.selectedAudioTrack = aid;
    if (sid === false || sid === "no" || sid === null) {
      this.selectedSubtitleTrack = "no";
    } else if (typeof sid === "number") {
      this.selectedSubtitleTrack = sid;
    }
    if (typeof subDelay === "number" && Number.isFinite(subDelay)) {
      this.subDelay = Number(subDelay.toFixed(3));
    }
    if (typeof speed === "number" && Number.isFinite(speed) && speed > 0) {
      this.playbackRate = speed;
    }

    if (Array.isArray(tracks)) {
      const parsedAudio: NativeAudioTrack[] = [];
      const audioEntries: NativePlayerTrack[] = [];
      const subEntries: NativePlayerTrack[] = [];
      for (const raw of tracks) {
        const t = raw as Record<string, unknown>;
        if (typeof t.id !== "number") continue;
        const rawTitle = typeof t.title === "string" ? t.title : "";
        const rawLang = typeof t.lang === "string" ? t.lang : "";
        const rawCodec = typeof t.codec === "string" ? t.codec : "";
        const selected = t.selected === true;
        const external = Boolean(t.external);
        if (t.type === "audio") {
          const langUpper = rawLang.toUpperCase();
          const codecUpper = rawCodec.toUpperCase();
          const ch = typeof t["demux-channel-count"] === "number" ? `${t["demux-channel-count"]}ch` : "";
          const label = [rawTitle || langUpper || `音轨 ${t.id}`, codecUpper, ch].filter(Boolean).join(" · ");
          parsedAudio.push({ id: t.id, label, codec: rawCodec.toLowerCase() });
          audioEntries.push({
            id: t.id,
            type: "audio",
            title: rawTitle || langUpper || `音轨 ${t.id}`,
            lang: rawLang || undefined,
            codec: rawCodec.toLowerCase() || undefined,
            selected: selected || t.id === this.selectedAudioTrack,
            external
          });
        } else if (t.type === "sub") {
          subEntries.push({
            id: t.id,
            type: "sub",
            title: rawTitle || rawLang.toUpperCase() || `字幕 ${t.id}`,
            lang: rawLang || undefined,
            codec: rawCodec.toLowerCase() || undefined,
            selected:
              selected || (typeof this.selectedSubtitleTrack === "number" && t.id === this.selectedSubtitleTrack),
            external
          });
        }
      }
      if (parsedAudio.length > 0) this.audioTracks = parsedAudio;
      this.subtitleTracks = subEntries;
      this.allTracks = [...audioEntries, ...subEntries];
    }

    this.updateAudioOutputTelemetry(audioOutParams, currentAo);
    const colorTelemetry = resolveVideoColorTelemetry(vParams, process.env.CORA_HDR_PASSTHROUGH === "1");
    if (colorTelemetry.dynamicRange !== null) {
      this.videoDynamicRange = colorTelemetry.dynamicRange;
      this.videoColorSummary = colorTelemetry.summary;
    }
    if (!this.formatNotifiedForFile && typeof fps === "number" && Number.isFinite(fps) && fps > 10) {
      this.formatNotifiedForFile = true;
      const vp = vParams && typeof vParams === "object" ? (vParams as Record<string, unknown>) : {};
      const cm = String(vp.colormatrix || "").toLowerCase();
      const primaries = String(vp.primaries || "").toLowerCase();
      const gamma = String(vp.gamma || "").toLowerCase();
      const isHdr = cm === "dolbyvision" || primaries === "bt.2020" || gamma === "pq" || gamma === "hlg";
      this.onVideoFormatDetected?.({ fps, isHdr });
    }
    this.emitTick();
  }

  private updateAudioOutputTelemetry(rawParams: unknown, rawAo: unknown) {
    if (!rawParams || typeof rawParams !== "object") return;
    const p = rawParams as Record<string, unknown>;
    const fmt = typeof p.format === "string" ? p.format.toLowerCase() : "";
    const chCount = typeof p["channel-count"] === "number" ? p["channel-count"] : 0;
    const samplerate = typeof p.samplerate === "number" ? p.samplerate : 0;
    const aoName = typeof rawAo === "string" ? rawAo : "";

    if (fmt.startsWith("spdif-") || aoName === "coreaudio_exclusive") {
      const rawCodec = fmt.replace(/^spdif-/, "").toUpperCase();
      const prettyCodec =
        rawCodec === "TRUEHD"
          ? "Dolby TrueHD"
          : rawCodec === "EAC3"
            ? "Dolby Digital+ / Atmos"
            : rawCodec === "AC3"
              ? "Dolby Digital"
              : rawCodec === "DTSHD"
                ? "DTS-HD"
                : rawCodec || "Bitstream";
      this.audioOutputMode = "passthrough";
      this.audioOutputSummary = `HDMI 源码直通 · ${prettyCodec}`;
      return;
    }

    const chLabel =
      chCount === 8 ? "7.1ch" : chCount === 6 ? "5.1ch" : chCount > 0 ? `${chCount}ch` : "";
    const rateLabel =
      samplerate > 0
        ? `${(samplerate / 1000).toFixed(samplerate % 1000 === 0 ? 0 : 1)}kHz`
        : "";

    if (this.audioPassthrough && this.activeAudioExclusive === "yes") {
      this.audioOutputMode = "exclusive-pcm";
      this.audioOutputSummary = ["独占无损 LPCM", chLabel, rateLabel].filter(Boolean).join(" · ");
    } else {
      this.audioOutputMode = "pcm";
      this.audioOutputSummary = ["多声道软解 PCM", chLabel, rateLabel].filter(Boolean).join(" · ");
    }
  }

  private buildTickPayload(): NativePlayerTickPayload {
    return {
      isActive: this.isActive,
      url: this.currentUrl || undefined,
      isPlaying: this.isPlaying,
      paused: !this.isPlaying,
      isBuffering: this.isBuffering,
      buffering: this.isBuffering,
      currentTime: this.currentTime,
      position: this.currentTime,
      duration: this.duration,
      playbackRate: this.playbackRate,
      rate: this.playbackRate,
      isBoosting2x: this.isBoosting2x,
      title: this.currentTitle,
      audioTracks: this.audioTracks,
      selectedAudioTrack: this.selectedAudioTrack,
      tracks: this.allTracks,
      subtitleTracks: this.subtitleTracks,
      selectedSubtitleTrack: this.selectedSubtitleTrack,
      subDelay: this.subDelay,
      audioFilter: { ...this.audioFilter },
      embeddedSubtitleText: this.embeddedSubtitleText,
      error: this.errorText,
      engine: "mpv",
      audioOutputMode: this.audioOutputMode,
      audioOutputSummary: this.audioOutputSummary,
      videoDynamicRange: this.videoDynamicRange,
      videoColorSummary: this.videoColorSummary
    };
  }

  private emitTick() {
    this.onTick?.(this.buildTickPayload());
  }
}
