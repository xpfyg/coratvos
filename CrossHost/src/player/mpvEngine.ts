import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import type { AudioDeviceInfo, NativeAudioTrack, NativePlayerTickPayload } from "../types";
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

const SPDIF_PASSTHROUGH_CODECS = "ac3,eac3,dts,dts-hd,truehd";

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
  private embeddedSubtitleText: string | null = null;
  private errorText: string | null = null;
  private audioOutputMode: "passthrough" | "exclusive-pcm" | "pcm" | null = null;
  private audioOutputSummary: string | null = null;
  private pipewireSuspendedByUs = false;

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
      return this.audioPassthrough ? "pipewire,alsa,pulse" : "pipewire,pulse,alsa";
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
    url: string,
    authHeader?: string,
    startSeconds = 0,
    bounds?: WindowBounds
  ): Promise<void> {
    if (!this.binaryPath) return;

    // 每次播放启动全新洁净的 `mpv` 实例，彻底根除 macOS 复用窗口导致的离屏残留窗口泄漏与坐标偏移
    this.killProcessOnly();

    this.currentUrl = url;
    this.currentAuthHeader = authHeader;
    this.lastBounds = bounds;
    this.isActive = true;
    this.isBuffering = true;
    this.isPlaying = false;
    this.eofReached = false;
    this.formatNotifiedForFile = false;
    this.currentTime = startSeconds > 1 ? startSeconds : 0;
    this.duration = 0;
    this.playbackRate = 1;
    this.isBoosting2x = false;
    this.audioTracks = [];
    this.selectedAudioTrack = 0;
    this.embeddedSubtitleText = null;
    this.errorText = null;
    this.audioOutputMode = null;
    this.audioOutputSummary = null;
    this.emitTick();
    this.onWindowStateNeeded?.(true);

    await this.spawnForPlayback(url, authHeader, startSeconds, bounds);
  }

  private resolveEffectiveAudioOutput(): { exclusive: "yes" | "no"; spdif: string; channels: string } {
    if (!this.audioPassthrough) {
      return { exclusive: "no", spdif: "", channels: "auto-safe" };
    }
    if (process.platform === "darwin") {
      // 标准版 macOS CoreAudio 不支持 E-AC-3 / TrueHD / DTS-HD 源码直通；
      // 在内置扬声器或普通显示器上强传 `--audio-spdif` 会导致 `ao/coreaudio_exclusive` 报错并卡死 `gpu-next` 首帧。
      // 仅当检测到定制 HBR 补丁二进制且显式选定外接设备时才启用源码直通，其余情况走 CoreAudio 无损多声道 LPCM。
      if (this.macHdmiHbrPatched && this.audioDevice && this.audioDevice !== "auto") {
        return { exclusive: "yes", spdif: SPDIF_PASSTHROUGH_CODECS, channels: "auto" };
      }
      return { exclusive: "no", spdif: "", channels: "auto-safe" };
    }
    return { exclusive: "yes", spdif: SPDIF_PASSTHROUGH_CODECS, channels: "auto" };
  }

  private async applyAudioPropertiesIPC(reloadAo: boolean) {
    if (!this.ipcClient || this.ipcClient.destroyed) return;
    const eff = this.resolveEffectiveAudioOutput();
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
        this.killProcessOnly();
        void this.spawnForPlayback(this.currentUrl, this.currentAuthHeader, resumeAt, this.lastBounds);
      }, 160);
      return;
    }

    void this.sendIPC(["set_property", "geometry", MpvEngine.buildGeometryArg(bounds)]);
  }

  public togglePlay() {
    if (!this.isActive) return;
    if (this.eofReached || (this.duration > 0 && this.currentTime >= this.duration - 0.4 && !this.isPlaying)) {
      this.eofReached = false;
      void (async () => {
        await this.sendIPC(["seek", 0, "absolute"]);
        await this.sendIPC(["set_property", "pause", false]);
      })();
      return;
    }
    void this.sendIPC(["cycle", "pause"]);
  }

  public seek(time: number) {
    if (!this.isActive) return;
    void this.sendIPC(["seek", Math.max(0, time), "absolute"]);
  }

  public seekDelta(delta: number) {
    if (!this.isActive) return;
    void this.sendIPC(["seek", delta, "relative"]);
  }

  public setRate(rate: number) {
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
    this.isActive = false;
    this.isPlaying = false;
    this.eofReached = false;
    this.isBuffering = false;
    this.formatNotifiedForFile = false;
    this.currentUrl = "";
    this.audioOutputMode = null;
    this.audioOutputSummary = null;
    this.onWindowStateNeeded?.(false);
    this.killProcessOnly();
    this.emitTick();
  }

  public dispose() {
    this.stop();
  }

  private static embedBasicAuthInUrl(rawUrl: string, authHeader?: string): { url: string; extraAuthHeader?: string } {
    if (!authHeader) return { url: rawUrl };
    const trimmed = authHeader.trim();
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

  private async spawnForPlayback(
    url: string,
    authHeader: string | undefined,
    startSeconds: number,
    bounds?: WindowBounds
  ): Promise<void> {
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

    const isLinux = process.platform === "linux";
    const resolvedMedia = MpvEngine.embedBasicAuthInUrl(url, authHeader);
    const args = [
      "--keep-open=yes",
      "--force-window=immediate",
      "--no-border",
      // Linux Wayland/labwc 下不能传 --ontop，否则 mpv 会盖住透明的 CoraOS 播控浮层
      ...(isLinuxTvos ? [] : ["--ontop"]),
      ...(isLinux ? ["--wayland-app-id=coraos-mpv", "--title=CoraOS-MPV-Underlay"] : []),
      ...(isLinuxTvos && (!bounds || bounds.width >= 1200) ? ["--fs=no", "--window-maximized=yes"] : []),
      "--no-osc",
      "--no-osd-bar",
      "--no-input-default-bindings",
      "--input-vo-keyboard=no",
      "--input-cursor=no",
      "--cursor-autohide=always",
      isVM ? "--hwdec=no" : isLinux ? "--hwdec=vaapi" : "--hwdec=auto-safe",
      isVM || isLinux ? "--vo=gpu" : "--vo=gpu-next",
      ...(isVM
        ? ["--gpu-api=opengl"]
        : isLinux
          ? ["--gpu-api=opengl", "--gpu-context=wayland"]
          : ["--target-colorspace-hint=yes"]),
      "--sub-auto=fuzzy",
      "--audio-samplerate=0",
      "--volume=100",
      `--audio-delay=${(this.audioDelayMs / 1000).toFixed(3)}`,
      `--audio-device=${this.audioDevice || "auto"}`,
      `--audio-exclusive=${isVM ? "no" : effAudio.exclusive}`,
      `--audio-channels=${isVM ? "auto-safe" : effAudio.channels}`,
      "--cache=yes",
      `--demuxer-max-bytes=${demuxerMaxMiB}MiB`,
      `--demuxer-max-back-bytes=${demuxerBackMiB}MiB`,
      "--demuxer-readahead-secs=20",
      "--stream-buffer-size=4MiB",
      "--network-timeout=20",
      `--input-ipc-server=${this.socketPath}`
    ];

    if (process.platform === "darwin") {
      args.push("--macos-app-activation-policy=accessory", "--macos-geometry-calculation=whole");
      if (bounds && typeof bounds.screenIndex === "number" && bounds.screenIndex >= 0) {
        args.push(`--screen=${bounds.screenIndex}`, `--fs-screen=${bounds.screenIndex}`);
      }
    }
    if (alang) args.push(`--alang=${alang}`);
    if (slang) args.push(`--slang=${slang}`);
    if (aoChain) {
      args.push(`--ao=${aoChain}`);
    }
    if (!isVM && effAudio.spdif) {
      args.push(`--audio-spdif=${effAudio.spdif}`);
    }
    if (resolvedMedia.extraAuthHeader) {
      args.push(`--http-header-fields=Authorization: ${resolvedMedia.extraAuthHeader}`);
    }
    if (startSeconds > 1) {
      args.push(`--start=${Math.floor(startSeconds)}`);
    }
    if (this.playbackRate !== 1) {
      args.push(`--speed=${this.playbackRate}`);
    }
    if (bounds) {
      args.push(`--geometry=${MpvEngine.buildGeometryArg(bounds)}`);
    }
    const spawnEnv: NodeJS.ProcessEnv = { ...process.env };
    if (this.proxyUrl) {
      const noProxy = "127.0.0.1,localhost,.local,192.168.0.0/16,10.0.0.0/8,172.16.0.0/12";
      spawnEnv.HTTP_PROXY = this.proxyUrl;
      spawnEnv.HTTPS_PROXY = this.proxyUrl;
      spawnEnv.ALL_PROXY = this.proxyUrl;
      spawnEnv.NO_PROXY = noProxy;
      spawnEnv.http_proxy = this.proxyUrl;
      spawnEnv.https_proxy = this.proxyUrl;
      spawnEnv.no_proxy = noProxy;
      if (!MpvEngine.isLanOrLocalUrl(url) && /^https?:\/\//i.test(this.proxyUrl)) {
        args.push(`--http-proxy=${this.proxyUrl}`);
      }
    }
    args.push(resolvedMedia.url);

    const proc = spawn(this.binaryPath!, args, { stdio: ["ignore", "ignore", "pipe"], env: spawnEnv });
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
        void (async () => {
          await this.sendIPC(["set_property", "audio-spdif", ""]);
          await this.sendIPC(["set_property", "audio-exclusive", "no"]);
          await this.sendIPC(["set_property", "audio-channels", "auto-safe"]);
          await this.sendIPC(["ao-reload"]);
        })();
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

    await this.connectIPC();
    this.startPolling();
  }

  private async connectIPC(): Promise<void> {
    for (let attempt = 0; attempt < 30; attempt++) {
      try {
        const sock = await new Promise<net.Socket>((resolve, reject) => {
          const s = net.createConnection(this.socketPath, () => resolve(s));
          s.once("error", reject);
        });
        this.ipcClient = sock;
        this.readBuffer = "";
        sock.on("data", (chunk) => this.handleIPCData(chunk.toString("utf8")));
        sock.on("error", () => {});
        return;
      } catch {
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
          const msg = JSON.parse(line) as { request_id?: number; data?: unknown };
          if (typeof msg.request_id === "number") {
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

  private startPolling() {
    if (this.pollTimer) clearInterval(this.pollTimer);
    this.pollTimer = setInterval(() => {
      if (!this.isActive || !this.ipcClient) return;
      void this.pollState();
    }, 250);
  }

  private async pollState() {
    const [pos, dur, paused, eof, idle, tracks, subText, aid, audioOutParams, currentAo, fps, vParams] = await Promise.all([
      this.sendIPC(["get_property", "time-pos"]),
      this.sendIPC(["get_property", "duration"]),
      this.sendIPC(["get_property", "pause"]),
      this.sendIPC(["get_property", "eof-reached"]),
      this.sendIPC(["get_property", "core-idle"]),
      this.sendIPC(["get_property", "track-list"]),
      this.sendIPC(["get_property", "sub-text"]),
      this.sendIPC(["get_property", "aid"]),
      this.sendIPC(["get_property", "audio-out-params"]),
      this.sendIPC(["get_property", "current-ao"]),
      this.sendIPC(["get_property", "container-fps"]),
      this.sendIPC(["get_property", "video-params"])
    ]);

    if (typeof pos === "number" && Number.isFinite(pos)) this.currentTime = Math.max(0, pos);
    if (typeof dur === "number" && Number.isFinite(dur)) this.duration = Math.max(0, dur);
    this.eofReached = eof === true;
    this.isPlaying = paused === false && !this.eofReached;
    this.isBuffering = idle === true && paused === false && !this.eofReached;
    this.embeddedSubtitleText = typeof subText === "string" && subText.trim() ? subText : null;
    if (typeof aid === "number") this.selectedAudioTrack = aid;

    if (Array.isArray(tracks)) {
      const parsed: NativeAudioTrack[] = [];
      for (const raw of tracks) {
        const t = raw as Record<string, unknown>;
        if (t.type === "audio" && typeof t.id === "number") {
          const title = typeof t.title === "string" ? t.title : "";
          const lang = typeof t.lang === "string" ? t.lang.toUpperCase() : "";
          const codec = typeof t.codec === "string" ? t.codec.toUpperCase() : "";
          const ch = typeof t["demux-channel-count"] === "number" ? `${t["demux-channel-count"]}ch` : "";
          const label = [title || lang || `音轨 ${t.id}`, codec, ch].filter(Boolean).join(" · ");
          parsed.push({ id: t.id, label, codec: codec.toLowerCase() });
        }
      }
      if (parsed.length > 0) this.audioTracks = parsed;
    }

    this.updateAudioOutputTelemetry(audioOutParams, currentAo);
    if (!this.formatNotifiedForFile && typeof fps === "number" && Number.isFinite(fps) && fps > 10) {
      this.formatNotifiedForFile = true;
      const vp = vParams && typeof vParams === "object" ? (vParams as Record<string, unknown>) : {};
      const primaries = String(vp.primaries || "").toLowerCase();
      const gamma = String(vp.gamma || "").toLowerCase();
      const isHdr = primaries === "bt.2020" || gamma === "pq" || gamma === "hlg";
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

    if (this.audioPassthrough) {
      this.audioOutputMode = "exclusive-pcm";
      this.audioOutputSummary = ["独占无损 LPCM", chLabel, rateLabel].filter(Boolean).join(" · ");
    } else {
      this.audioOutputMode = "pcm";
      this.audioOutputSummary = ["多声道软解 PCM", chLabel, rateLabel].filter(Boolean).join(" · ");
    }
  }

  private emitTick() {
    this.onTick?.({
      isActive: this.isActive,
      isPlaying: this.isPlaying,
      isBuffering: this.isBuffering,
      currentTime: this.currentTime,
      duration: this.duration,
      playbackRate: this.playbackRate,
      isBoosting2x: this.isBoosting2x,
      audioTracks: this.audioTracks,
      selectedAudioTrack: this.selectedAudioTrack,
      embeddedSubtitleText: this.embeddedSubtitleText,
      error: this.errorText,
      engine: "mpv",
      audioOutputMode: this.audioOutputMode,
      audioOutputSummary: this.audioOutputSummary
    });
  }
}
