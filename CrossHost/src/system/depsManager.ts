import { execFile, execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { FfmpegFallbackEngine } from "../player/ffmpegFallback";
import { MpvEngine } from "../player/mpvEngine";
import { UxPlayManager } from "../casting/uxplayManager";
import { CecBridge } from "./cecBridge";
import { sysLog } from "./systemLogger";

export interface RuntimeDepInfo {
  id: "mpv" | "ffmpeg" | "bluetooth-cli" | "audio-switch" | "libcec" | "uxplay";
  name: string;
  description: string;
  required: boolean;
  installed: boolean;
  canAutoInstall: boolean;
  packageManager: string | null;
  binaryPath: string | null;
  version: string | null;
  installHint: string;
}

export interface DepInstallResult {
  ok: boolean;
  installedIds: string[];
  failedIds: string[];
  message: string;
  deps: RuntimeDepInfo[];
}

const KNOWN_BIN_DIRS = ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"];

function findBin(cmd: string): string | null {
  for (const dir of KNOWN_BIN_DIRS) {
    const p = path.join(dir, cmd);
    if (fs.existsSync(p)) return p;
  }
  const probe = process.platform === "win32" ? "where" : "which";
  try {
    const out = execFileSync(probe, [cmd], { encoding: "utf8", timeout: 1000 }).trim();
    const first = out.split(/\r?\n/)[0]?.trim();
    return first && fs.existsSync(first) ? first : null;
  } catch {
    return null;
  }
}

function readFirstLineVersion(bin: string | null, args: string[]): string | null {
  if (!bin) return null;
  try {
    const out = execFileSync(bin, args, { encoding: "utf8", timeout: 1500 }).trim();
    return out.split(/\r?\n/)[0]?.slice(0, 72) || null;
  } catch {
    return null;
  }
}

function execCmd(
  cmd: string,
  args: string[],
  timeout = 180_000,
  extraEnv?: Record<string, string>
): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(
      cmd,
      args,
      {
        encoding: "utf8",
        timeout,
        env: extraEnv ? { ...process.env, ...extraEnv } : process.env
      },
      (err, stdout, stderr) => {
        resolve({
          ok: !err,
          stdout: (stdout || "").trim(),
          stderr: (stderr || "").trim()
        });
      }
    );
  });
}

/**
 * 跨平台运行时依赖与插件自动安装管理器（macOS / Windows / Linux）
 * 统一探测并提供非交互式一键安装：mpv / ffmpeg / 蓝牙 CLI / 声卡切换 / HDMI-CEC
 */
export class DepsManager {
  private inFlight: Promise<DepInstallResult> | null = null;
  private bootstrapTriggered = false;

  constructor(
    private readonly projectRoot: string,
    private readonly onUpdated?: () => void
  ) {}

  public detectPackageManager(): { id: string; bin: string } | null {
    if (process.platform === "darwin") {
      const brew = findBin("brew");
      return brew ? { id: "homebrew", bin: brew } : null;
    }
    if (process.platform === "win32") {
      const winget = findBin("winget");
      if (winget) return { id: "winget", bin: winget };
      const scoop = findBin("scoop");
      if (scoop) return { id: "scoop", bin: scoop };
      const choco = findBin("choco");
      if (choco) return { id: "choco", bin: choco };
      return null;
    }
    if (process.platform === "linux") {
      for (const pm of ["apt-get", "pacman", "dnf"]) {
        const b = findBin(pm);
        if (b) return { id: pm, bin: b };
      }
    }
    return null;
  }

  public listDeps(): RuntimeDepInfo[] {
    const pm = this.detectPackageManager();
    const mpvFound = MpvEngine.locateBinary(this.projectRoot);
    const ffmpegPath = FfmpegFallbackEngine.locateBinary("ffmpeg");
    const cecPath = CecBridge.locateBinary();
    const uxplayPath = UxPlayManager.locateBinary(this.projectRoot);

    const btBin =
      process.platform === "darwin"
        ? findBin("blueutil")
        : process.platform === "linux"
          ? findBin("bluetoothctl")
          : findBin("powershell");

    const audioBin =
      process.platform === "darwin"
        ? findBin("SwitchAudioSource")
        : process.platform === "linux"
          ? findBin("pactl") || findBin("wpctl")
          : findBin("powershell");

    const isWin = process.platform === "win32";
    const isMac = process.platform === "darwin";
    const isStandaloneOs = process.platform === "linux" && fs.existsSync("/etc/coraos-release");
    const builtinHint = "随 CoraOS 系统固件内置";

    return [
      {
        id: "mpv",
        name: "mpv 硬解与源码直通引擎",
        description: "NAS 影院 4K 杜比视界 HDR10 色调映射与 HDMI 源码直通播放内核",
        required: true,
        installed: Boolean(mpvFound.path),
        canAutoInstall: !isStandaloneOs && Boolean(pm),
        packageManager: isStandaloneOs ? "coraos-builtin" : pm?.id ?? null,
        binaryPath: mpvFound.path,
        version: readFirstLineVersion(mpvFound.path, ["--version"]),
        installHint: isStandaloneOs
          ? builtinHint
          : isMac
            ? "brew install mpv"
            : isWin
              ? "winget install shinchiro.mpv"
              : "apt install mpv / pacman -S mpv"
      },
      {
        id: "ffmpeg",
        name: "FFmpeg 转封装与封面缩略引擎",
        description: "兼容模式流式转封装、无 mpv 时零拷贝播控及媒体轨探测",
        required: true,
        installed: Boolean(ffmpegPath),
        canAutoInstall: !isStandaloneOs && Boolean(pm),
        packageManager: isStandaloneOs ? "coraos-builtin" : pm?.id ?? null,
        binaryPath: ffmpegPath,
        version: readFirstLineVersion(ffmpegPath, ["-version"]),
        installHint: isStandaloneOs
          ? builtinHint
          : isMac
            ? "brew install ffmpeg"
            : isWin
              ? "winget install Gyan.FFmpeg"
              : "apt install ffmpeg / pacman -S ffmpeg"
      },
      {
        id: "bluetooth-cli",
        name: isMac ? "blueutil 蓝牙控制插件" : isWin ? "Windows 原生蓝牙组件" : "BlueZ 蓝牙协议栈",
        description: "支持系统设置内蓝牙电源开关、周边手柄/耳机扫描与快速配对",
        required: process.platform === "linux",
        installed: Boolean(btBin),
        canAutoInstall: isStandaloneOs ? false : isMac ? Boolean(pm) : process.platform === "linux" ? Boolean(pm) : false,
        packageManager: isStandaloneOs ? "coraos-builtin" : isWin ? "windows-native" : pm?.id ?? null,
        binaryPath: btBin,
        version: isMac && btBin ? readFirstLineVersion(btBin, ["-v"]) : btBin ? "已就绪" : null,
        installHint: isStandaloneOs
          ? builtinHint
          : isMac
            ? "brew install blueutil"
            : isWin
              ? "系统内置驱动就绪"
              : "apt install bluez / pacman -S bluez-utils"
      },
      {
        id: "audio-switch",
        name: isMac ? "SwitchAudioSource 声卡切换" : isWin ? "AudioDeviceCmdlets 声卡模块" : "PipeWire / PulseAudio 工具",
        description: "支持在系统设置内直接切换桌面网页/音乐应用输出的默认物理声卡",
        required: false,
        installed: isWin ? this.hasWinAudioModule() : Boolean(audioBin),
        canAutoInstall: isStandaloneOs ? false : isWin || Boolean(pm),
        packageManager: isStandaloneOs ? "coraos-builtin" : isWin ? "powershell-gallery" : pm?.id ?? null,
        binaryPath: audioBin,
        version: isWin ? (this.hasWinAudioModule() ? "已安装" : "使用系统 WMI 兜底") : audioBin ? "已就绪" : null,
        installHint: isStandaloneOs
          ? builtinHint
          : isMac
            ? "brew install switchaudio-osx"
            : isWin
              ? "Install-Module AudioDeviceCmdlets"
              : "apt install pulseaudio-utils"
      },
      {
        id: "libcec",
        name: "HDMI-CEC 电视遥控驱动 (libcec)",
        description: "搭配原生 CEC 口或 USB-CEC 盒实现单遥控器同步开关电视机",
        required: false,
        installed: Boolean(cecPath),
        canAutoInstall: !isStandaloneOs && Boolean(pm) && !isWin,
        packageManager: isStandaloneOs ? "coraos-builtin" : pm?.id ?? null,
        binaryPath: cecPath,
        version: cecPath ? "cec-client 已就绪" : null,
        installHint: isStandaloneOs
          ? builtinHint
          : isMac
            ? "brew install libcec"
            : isWin
              ? "安装 Pulse-Eight USB-CEC Driver"
              : "apt install cec-utils / pacman -S libcec"
      },
      {
        id: "uxplay",
        name: "UxPlay AirPlay 无线镜像服务",
        description: "支持 iPhone / iPad / Mac 隔空播放屏幕镜像与音频投屏至电视",
        required: false,
        installed: Boolean(uxplayPath),
        canAutoInstall: !isStandaloneOs && Boolean(pm) && !isWin,
        packageManager: isStandaloneOs ? "coraos-builtin" : isWin ? null : pm?.id ?? null,
        binaryPath: uxplayPath,
        version: readFirstLineVersion(uxplayPath, ["-v"]),
        installHint: isStandaloneOs
          ? builtinHint
          : isMac
            ? "brew install uxplay"
            : isWin
              ? "Windows 暂请使用内置 DLNA 投屏"
              : "apt install uxplay gstreamer1.0-plugins-good gstreamer1.0-libav libavahi-compat-libdnssd1"
      }
    ];
  }

  private hasWinAudioModule(): boolean {
    if (process.platform !== "win32") return false;
    try {
      const out = execFileSync(
        "powershell",
        ["-NoProfile", "-Command", "if (Get-Module -ListAvailable -Name AudioDeviceCmdlets) { '1' }"],
        { encoding: "utf8", timeout: 2000 }
      ).trim();
      return out === "1";
    } catch {
      return false;
    }
  }

  public installDep(target: string): Promise<DepInstallResult> {
    if (this.inFlight) {
      return this.inFlight;
    }
    this.inFlight = this.runInstall(target).finally(() => {
      this.inFlight = null;
    });
    return this.inFlight;
  }

  private async runInstall(target: string): Promise<DepInstallResult> {
    const before = this.listDeps();
    const candidates =
      target === "all_missing"
        ? before.filter((d) => !d.installed && d.canAutoInstall)
        : before.filter((d) => d.id === target);

    if (candidates.length === 0) {
      return {
        ok: true,
        installedIds: [],
        failedIds: [],
        message: target === "all_missing" ? "所有可自动安装的依赖均已就绪" : "未找到匹配的依赖组件",
        deps: before
      };
    }

    const installedIds: string[] = [];
    const failedIds: string[] = [];
    const errors: string[] = [];

    for (const item of candidates) {
      if (item.installed) {
        installedIds.push(item.id);
        continue;
      }
      sysLog.info("Deps", `开始安装依赖组件：${item.name} (${item.id})`);
      const res = await this.installSingle(item.id);
      if (res.ok) {
        installedIds.push(item.id);
        sysLog.info("Deps", `组件安装完成：${item.name}`);
      } else {
        failedIds.push(item.id);
        errors.push(`${item.id}: ${res.error || "安装失败"}`);
        sysLog.warn("Deps", `组件安装失败：${item.name} -> ${res.error || "未知原因"}`);
      }
    }

    try {
      this.onUpdated?.();
    } catch {
      /* ignore */
    }

    const after = this.listDeps();
    const ok = failedIds.length === 0;
    const message = ok
      ? `已完成安装：${installedIds.join(", ") || "无变更"}`
      : `部分安装失败：${errors.join("；")}`;

    return { ok, installedIds, failedIds, message, deps: after };
  }

  private async installSingle(id: RuntimeDepInfo["id"]): Promise<{ ok: boolean; error?: string }> {
    const pm = this.detectPackageManager();

    if (process.platform === "darwin") {
      if (!pm) return { ok: false, error: "未检测到 Homebrew，请先安装 brew (https://brew.sh)" };
      const pkgMap: Record<RuntimeDepInfo["id"], string> = {
        mpv: "mpv",
        ffmpeg: "ffmpeg",
        "bluetooth-cli": "blueutil",
        "audio-switch": "switchaudio-osx",
        libcec: "libcec",
        uxplay: "uxplay"
      };
      const pkg = pkgMap[id];
      const res = await execCmd(pm.bin, ["install", pkg], 300_000, {
        HOMEBREW_NO_AUTO_UPDATE: "1",
        HOMEBREW_NO_INSTALL_CLEANUP: "1"
      });
      return res.ok ? { ok: true } : { ok: false, error: res.stderr || `brew install ${pkg} 失败` };
    }

    if (process.platform === "win32") {
      if (id === "audio-switch") {
        const res = await execCmd(
          "powershell",
          [
            "-NoProfile",
            "-Command",
            "Install-Module -Name AudioDeviceCmdlets -Scope CurrentUser -Force -AllowClobber"
          ],
          120_000
        );
        return res.ok ? { ok: true } : { ok: false, error: res.stderr || "PowerShell 安装 AudioDeviceCmdlets 失败" };
      }
      if (!pm) return { ok: false, error: "未检测到 winget / scoop，请手动安装" };
      if (pm.id === "winget") {
        const wingetId = id === "mpv" ? "shinchiro.mpv" : id === "ffmpeg" ? "Gyan.FFmpeg" : null;
        if (!wingetId) return { ok: false, error: "Windows 暂不支持自动安装该驱动" };
        const res = await execCmd(
          pm.bin,
          ["install", "--id", wingetId, "-e", "--silent", "--accept-package-agreements", "--accept-source-agreements"],
          300_000
        );
        return res.ok ? { ok: true } : { ok: false, error: res.stderr || `winget install ${wingetId} 失败` };
      }
      if (pm.id === "scoop") {
        const pkg = id === "mpv" ? "mpv" : id === "ffmpeg" ? "ffmpeg" : null;
        if (!pkg) return { ok: false, error: "不支持 scoop 自动安装" };
        const res = await execCmd(pm.bin, ["install", pkg], 300_000);
        return res.ok ? { ok: true } : { ok: false, error: res.stderr };
      }
      return { ok: false, error: "不支持的 Windows 包管理器" };
    }

    if (process.platform === "linux") {
      if (!pm) return { ok: false, error: "未检测到 apt-get / pacman / dnf" };
      const map: Record<string, Record<RuntimeDepInfo["id"], string[]>> = {
        "apt-get": {
          mpv: ["mpv"],
          ffmpeg: ["ffmpeg"],
          "bluetooth-cli": ["bluez"],
          "audio-switch": ["pulseaudio-utils", "wireplumber"],
          libcec: ["cec-utils"],
          uxplay: [
            "uxplay",
            "libavahi-compat-libdnssd1",
            "gstreamer1.0-plugins-base",
            "gstreamer1.0-plugins-good",
            "gstreamer1.0-plugins-bad",
            "gstreamer1.0-libav",
            "gstreamer1.0-vaapi"
          ]
        },
        pacman: {
          mpv: ["mpv"],
          ffmpeg: ["ffmpeg"],
          "bluetooth-cli": ["bluez-utils"],
          "audio-switch": ["libpulse", "wireplumber"],
          libcec: ["libcec"],
          uxplay: ["uxplay", "gst-plugins-good", "gst-plugins-bad", "gst-libav", "gstreamer-vaapi", "avahi"]
        },
        dnf: {
          mpv: ["mpv"],
          ffmpeg: ["ffmpeg"],
          "bluetooth-cli": ["bluez"],
          "audio-switch": ["pulseaudio-utils", "wireplumber"],
          libcec: ["libcec"],
          uxplay: ["uxplay", "gstreamer1-plugins-good", "gstreamer1-plugins-bad-free", "gstreamer1-libav"]
        }
      };
      const pkgs = map[pm.id]?.[id] || [];
      if (pkgs.length === 0) return { ok: false, error: "无对应包映射" };
      const rawArgs =
        pm.id === "apt-get"
          ? ["apt-get", "install", "-y", ...pkgs]
          : pm.id === "pacman"
            ? ["pacman", "-S", "--noconfirm", "--needed", ...pkgs]
            : ["dnf", "install", "-y", ...pkgs];
      const isRoot = typeof process.getuid === "function" && process.getuid() === 0;
      const sudo = isRoot ? null : findBin("sudo");
      const cmd = isRoot ? rawArgs[0] : sudo || rawArgs[0];
      const args = isRoot ? rawArgs.slice(1) : sudo ? ["-n", ...rawArgs] : rawArgs.slice(1);
      const res = await execCmd(cmd, args, 300_000, { DEBIAN_FRONTEND: "noninteractive" });
      return res.ok
        ? { ok: true }
        : { ok: false, error: res.stderr || "Linux 安装需 sudo 免密权限或手动执行包管理器安装" };
    }

    return { ok: false, error: `不支持的平台 ${process.platform}` };
  }

  /**
   * 首次安装启动时自动检查缺失的核心依赖（如 mpv / ffmpeg），并在后台异步补齐。
   */
  public autoBootstrapOnFirstRun(userDataDir: string): void {
    if (this.bootstrapTriggered || process.env.CORA_SKIP_AUTO_DEPS === "1") return;
    this.bootstrapTriggered = true;

    const markerFile = path.join(userDataDir, "deps_bootstrapped_v1.json");
    if (fs.existsSync(markerFile)) return;

    const list = this.listDeps();
    const missingRequired = list.filter((d) => d.required && !d.installed && d.canAutoInstall);
    const writeMarker = (extra: Record<string, unknown>) => {
      try {
        fs.writeFileSync(
          markerFile,
          JSON.stringify({ platform: process.platform, ts: new Date().toISOString(), ...extra }),
          "utf8"
        );
      } catch {
        /* ignore */
      }
    };

    if (missingRequired.length === 0) {
      writeMarker({ missingCount: 0, note: "all required deps already present" });
      return;
    }

    sysLog.info("Deps", `首次启动检测到缺失核心依赖 (${missingRequired.map((d) => d.id).join(", ")})，正在后台自动补齐…`);
    void (async () => {
      const installed: string[] = [];
      for (const item of missingRequired) {
        const res = await this.installDep(item.id);
        if (res.ok) installed.push(item.id);
      }
      writeMarker({ installed });
    })();
  }
}
