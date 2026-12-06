import { execFile, execFileSync } from "node:child_process";
import dns from "node:dns";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { app, powerSaveBlocker } from "electron";
import { sysLog } from "./systemLogger";

export interface ExternalDriveInfo {
  id: string;
  name: string;
  path: string;
  kind: "usb" | "network" | "disk";
  freeBytes: number | null;
  totalBytes: number | null;
}

export interface NetworkDiagnosticsInfo {
  hostname: string;
  dnsServers: string[];
  interfaces: Array<{ name: string; address: string; family: string }>;
}

export interface OSMemoryStats {
  availableMB: number;
  totalMB: number;
  usedMB: number;
  cachedMB?: number;
  pressureCritical: boolean;
}

export function resolveMacAudioDeviceName(
  id: string,
  availableNames: string[],
  deviceName?: string
): string | null {
  const cleanId = String(id || "").trim();
  if (!cleanId || cleanId === "auto") return null;
  const cleanNames = availableNames.map((n) => n.trim()).filter(Boolean);
  const candidates: string[] = [];
  if (typeof deviceName === "string" && deviceName.trim()) {
    candidates.push(deviceName.trim());
  }
  const stripped = cleanId.replace(/^coreaudio\//i, "").trim();
  if (stripped) candidates.push(stripped);
  if (!cleanId.includes("/")) candidates.push(cleanId);

  for (const cand of candidates) {
    const exact = cleanNames.find((n) => n === cand);
    if (exact) return exact;
    const ci = cleanNames.find((n) => n.toLowerCase() === cand.toLowerCase());
    if (ci) return ci;
  }
  for (const cand of candidates) {
    const lower = cand.toLowerCase();
    const partial = cleanNames.find((n) => lower.includes(n.toLowerCase()) || n.toLowerCase().includes(lower));
    if (partial) return partial;
  }
  const stopTokens = new Set(["in", "out", "the", "and", "for", "device", "built", "engine", "coreaudio", "audio"]);
  const tokenize = (raw: string): string[] =>
    raw
      .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
      .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
      .toLowerCase()
      .split(/[^a-z0-9\u4e00-\u9fff]+/)
      .filter(Boolean)
      .map((tok) => (tok.length > 3 && tok.endsWith("s") ? tok.slice(0, -1) : tok));
  for (const cand of candidates) {
    const candTokens = new Set(tokenize(cand).filter((t) => t.length >= 2 && !stopTokens.has(t)));
    if (candTokens.size === 0) continue;
    let bestName: string | null = null;
    let bestHits = 0;
    for (const name of cleanNames) {
      const nameTokens = tokenize(name);
      let hits = 0;
      for (const tok of nameTokens) {
        if (candTokens.has(tok)) hits += 1;
      }
      if (hits > bestHits) {
        bestHits = hits;
        bestName = name;
      }
    }
    if (bestName && bestHits > 0) return bestName;
  }
  if (typeof deviceName === "string" && deviceName.trim()) return deviceName.trim();
  if (!cleanId.includes("/")) return cleanId;
  return null;
}

export function computeDisplayAudioCapabilities(spec: {
  tvosMode: boolean;
  platform: string;
  primaryColorDepth?: number;
  mpvAvailable: boolean;
}): { hdrSupported: boolean; audioPassthroughSupported: boolean } {
  const hdrSupported =
    (spec.tvosMode && spec.platform === "linux") ||
    (spec.primaryColorDepth ?? 24) >= 30 ||
    spec.mpvAvailable;
  return {
    hdrSupported,
    audioPassthroughSupported: Boolean(spec.mpvAvailable)
  };
}

function runSync(cmd: string, args: string[], timeout = 2500): string {
  try {
    return execFileSync(cmd, args, { encoding: "utf8", timeout }).trim();
  } catch {
    return "";
  }
}

function runAsync(cmd: string, args: string[], timeout = 8000): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(cmd, args, { encoding: "utf8", timeout }, (err, stdout, stderr) => {
      resolve({ ok: !err, stdout: (stdout || "").trim(), stderr: (stderr || "").trim() });
    });
  });
}

export interface BluetoothDeviceInfo {
  mac: string;
  name: string;
  connected: boolean;
  paired: boolean;
  kind?: "audio" | "gamepad" | "keyboard" | "mouse" | "phone" | "other";
  rssi?: number;
  battery?: number;
}

export interface BluetoothStateSnapshot {
  supported: boolean;
  powered?: boolean;
  canControl?: boolean;
  controllerAddress?: string;
  devices: BluetoothDeviceInfo[];
}

const KNOWN_BIN_DIRS = ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"];

function resolveBin(cmd: string): string | null {
  for (const dir of KNOWN_BIN_DIRS) {
    const candidate = path.join(dir, cmd);
    if (fs.existsSync(candidate)) return candidate;
  }
  const probe = process.platform === "win32" ? "where" : "which";
  const found = runSync(probe, [cmd], 800);
  return found ? found.split(/\r?\n/)[0].trim() : null;
}

function hasCmd(cmd: string): boolean {
  return !!resolveBin(cmd);
}

function normalizeMac(mac: string): string {
  return String(mac || "").trim().toLowerCase().replace(/-/g, ":");
}

function inferBluetoothKind(minorType = "", name = ""): BluetoothDeviceInfo["kind"] {
  const hint = `${minorType} ${name}`.toLowerCase();
  if (/headphone|earbud|airpods|headset|speaker|soundbar|audio|buds|sony wh|bose|jbl/.test(hint)) return "audio";
  if (/gamepad|joystick|controller|dualsense|dualshock|xbox|switch pro|joy-con|8bitdo/.test(hint)) return "gamepad";
  if (/keyboard|kb|keychron|kzzi/.test(hint)) return "keyboard";
  if (/mouse|trackpad|mx anywhere|mx master/.test(hint)) return "mouse";
  if (/phone|iphone|ipad|pixel|galaxy/.test(hint)) return "phone";
  return "other";
}

export interface WifiNetworkInfo {
  ssid: string;
  signal: number;
  secure: boolean;
  active: boolean;
}

export interface WifiStateSnapshot {
  supported: boolean;
  connectedSsid: string | null;
  networks: WifiNetworkInfo[];
}

export interface ApHotspotStatus {
  active: boolean;
  ssid: string;
  password: string;
  portalUrl: string;
}

export type CoraHostRole = "standalone-os" | "nas-overlay" | "desktop-host";

export interface TvosOsAdminStatus {
  isStandaloneOs: boolean;
  hostRole: CoraHostRole;
  isKioskSession: boolean;
  activeSlot: "a" | "b" | null;
  hostname: string;
  timezone: string;
  sshEnabled: boolean;
  webTermEnabled?: boolean;
  tunReady: boolean;
  ipv4Method: "auto" | "manual";
  activeConnection: string | null;
  ipAddress: string;
  prefixLength: number;
  gateway: string;
  customDns: string[];
}

export interface HardwareSpecsInfo {
  deviceModel: string;
  cpuModel: string;
  cpuCores: number;
  gpuModel: string;
  memoryTotalBytes: number;
  memoryAvailableBytes: number;
  osName: string;
  kernelVersion: string;
  arch: string;
  uptimeSeconds: number;
}

export function detectCoraHostRole(opts?: {
  platform?: string;
  env?: NodeJS.ProcessEnv;
  hasCoraosRelease?: boolean;
  hasNasMarker?: boolean;
  cmdline?: string;
}): {
  isStandaloneOs: boolean;
  hostRole: CoraHostRole;
  isKioskSession: boolean;
  activeSlot: "a" | "b" | null;
} {
  const platform = opts?.platform ?? process.platform;
  const env = opts?.env ?? process.env;
  const hasCoraosRelease =
    typeof opts?.hasCoraosRelease === "boolean"
      ? opts.hasCoraosRelease
      : platform === "linux" && fs.existsSync("/etc/coraos-release");

  const isStandaloneOs = platform === "linux" && hasCoraosRelease;

  const hasNasMarker =
    typeof opts?.hasNasMarker === "boolean"
      ? opts.hasNasMarker
      : platform === "linux" &&
        (env.CORA_HOST_ROLE === "nas-overlay" ||
          env.CORA_HOST_ROLE === "nas-hdmi" ||
          fs.existsSync("/etc/coraos-nas-host") ||
          fs.existsSync("/usr/trim") ||
          fs.existsSync("/usr/bin/casaos") ||
          fs.existsSync("/etc/openmediavault"));

  const hostRole: CoraHostRole = isStandaloneOs
    ? "standalone-os"
    : platform === "linux" && hasNasMarker
      ? "nas-overlay"
      : "desktop-host";

  const isKioskSession = isStandaloneOs || (platform === "linux" && env.CORA_TVOS === "1");

  let activeSlot: "a" | "b" | null = null;
  if (isStandaloneOs) {
    let cmdline = opts?.cmdline;
    if (typeof cmdline !== "string") {
      try {
        cmdline = fs.existsSync("/proc/cmdline") ? fs.readFileSync("/proc/cmdline", "utf8") : "";
      } catch {
        cmdline = "";
      }
    }
    const m = cmdline.match(/\bcoraos\.slot=([ab])\b/i);
    if (m?.[1]) {
      activeSlot = m[1].toLowerCase() as "a" | "b";
    }
  }

  return { isStandaloneOs, hostRole, isKioskSession, activeSlot };
}

export function isProtectedSystemMountPath(
  rawPath: string,
  platform: string = process.platform,
  systemDrive: string = process.env.SystemDrive || "C:"
): boolean {
  const clean = String(rawPath || "").trim();
  if (!clean) return true;

  if (platform === "win32") {
    const sysLetter = systemDrive.replace(/\\+$/, "").toUpperCase();
    const norm = clean.replace(/\\+$/, "").toUpperCase();
    return norm === sysLetter;
  }

  const normalized = clean.length > 1 ? clean.replace(/\/+$/, "") : clean;
  const protectedRoots = new Set([
    "/",
    "/data",
    "/boot",
    "/boot/efi",
    "/home",
    "/usr",
    "/var",
    "/etc",
    "/opt"
  ]);
  return protectedRoots.has(normalized);
}

export function isDistinctMountPoint(targetPath: string, parentPath: string, procMountsText?: string): boolean {
  const normalizedTarget = targetPath.length > 1 ? targetPath.replace(/\/+$/, "") : targetPath;
  let mountsRaw = procMountsText;
  if (typeof mountsRaw !== "string" && process.platform === "linux") {
    try {
      if (fs.existsSync("/proc/mounts")) {
        mountsRaw = fs.readFileSync("/proc/mounts", "utf8");
      }
    } catch {
      mountsRaw = undefined;
    }
  }
  if (typeof mountsRaw === "string") {
    for (const line of mountsRaw.split(/\r?\n/)) {
      if (!line.trim()) continue;
      const cols = line.split(/\s+/);
      if (cols.length < 2) continue;
      const mnt = cols[1].replace(/\\040/g, " ").replace(/\\011/g, "\t");
      const normMnt = mnt.length > 1 ? mnt.replace(/\/+$/, "") : mnt;
      if (normMnt === normalizedTarget) return true;
    }
    return false;
  }
  try {
    return fs.statSync(targetPath).dev !== fs.statSync(parentPath).dev;
  } catch {
    return false;
  }
}

export function isValidIpv4(ip: string): boolean {
  const parts = String(ip || "").trim().split(".");
  if (parts.length !== 4) return false;
  return parts.every((p) => /^\d{1,3}$/.test(p) && Number(p) >= 0 && Number(p) <= 255);
}

export function parseDnsList(raw: string): string[] {
  const tokens = String(raw || "")
    .split(/[\s,;]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const out: string[] = [];
  for (const tok of tokens) {
    if (isValidIpv4(tok) && !out.includes(tok)) {
      out.push(tok);
    }
  }
  return out;
}

export class OSBridge {
  private sleepBlockerId: number | null = null;
  public audioPassthrough = false;
  private cachedMemStats: OSMemoryStats | null = null;
  private cachedMemAt = 0;
  private memRefreshInFlight = false;
  private cachedBtProfiler: {
    at: number;
    powered: boolean;
    controllerAddress?: string;
    devices: Map<string, BluetoothDeviceInfo>;
  } | null = null;
  private recentScannedBtDevices = new Map<string, { at: number; device: BluetoothDeviceInfo }>();
  private cachedWifi: { at: number; state: WifiStateSnapshot } | null = null;
  private wifiRefreshInFlight = false;
  private cachedWinBt: { at: number; state: BluetoothStateSnapshot } | null = null;
  private cachedStaticHw: Omit<HardwareSpecsInfo, "memoryTotalBytes" | "memoryAvailableBytes" | "uptimeSeconds"> | null = null;

  public keepDisplayAwake(active: boolean) {
    if (active) {
      if (this.sleepBlockerId === null || !powerSaveBlocker.isStarted(this.sleepBlockerId)) {
        this.sleepBlockerId = powerSaveBlocker.start("prevent-display-sleep");
      }
    } else if (this.sleepBlockerId !== null) {
      if (powerSaveBlocker.isStarted(this.sleepBlockerId)) {
        powerSaveBlocker.stop(this.sleepBlockerId);
      }
      this.sleepBlockerId = null;
    }
  }

  public getSystemAudio(): { volume: number; muted: boolean } {
    if (process.platform === "darwin") {
      const out = runSync("osascript", ["-e", "get volume settings"]);
      const volMatch = out.match(/output volume:(\d+)/);
      const muteMatch = out.match(/output muted:(true|false)/);
      return {
        volume: volMatch ? Number(volMatch[1]) : 50,
        muted: muteMatch ? muteMatch[1] === "true" : false
      };
    }
    if (process.platform === "win32") {
      const ps = `
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
[Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IAudioEndpointVolume {
  int f0(); int f1(); int f2(); int f3();
  int SetMasterVolumeLevelScalar(float fLevel, ref Guid pguidEventContext);
  int f5();
  int GetMasterVolumeLevelScalar(out float pfLevel);
  int f7(); int f8();
  int SetMute([MarshalAs(UnmanagedType.Bool)] bool bMute, ref Guid pguidEventContext);
  int GetMute(out bool pbMute);
}
[Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IMMDevice { int Activate(ref Guid iid, int dwClsCtx, IntPtr pActivationParams, [MarshalAs(UnmanagedType.IUnknown)] out object ppInterface); }
[Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IMMDeviceEnumerator { int f0(); int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice ppDevice); }
[ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] public class MMDeviceEnumeratorCom {}
public class WinAudioHelper {
  static IAudioEndpointVolume Endpoint() {
    var enumerator = (IMMDeviceEnumerator)(new MMDeviceEnumeratorCom());
    IMMDevice dev; enumerator.GetDefaultAudioEndpoint(0, 1, out dev);
    Guid g = typeof(IAudioEndpointVolume).GUID;
    object obj; dev.Activate(ref g, 23, IntPtr.Zero, out obj);
    return (IAudioEndpointVolume)obj;
  }
  public static string Get() {
    var ep = Endpoint(); float v; bool m;
    ep.GetMasterVolumeLevelScalar(out v); ep.GetMute(out m);
    return ((int)Math.Round(v * 100)) + ":" + (m ? "1" : "0");
  }
}
"@ -ErrorAction SilentlyContinue
[WinAudioHelper]::Get()`;
      const out = runSync("powershell", ["-NoProfile", "-Command", ps], 3000);
      const m = out.match(/(\d+):(0|1)/);
      if (m) return { volume: Math.max(0, Math.min(100, Number(m[1]))), muted: m[2] === "1" };
    }
    if (process.platform === "linux") {
      if (hasCmd("wpctl")) {
        const out = runSync("wpctl", ["get-volume", "@DEFAULT_AUDIO_SINK@"]);
        const m = out.match(/Volume:\s*([\d.]+)/);
        const vol = m ? Math.round(Number(m[1]) * 100) : 50;
        return { volume: Math.max(0, Math.min(100, vol)), muted: out.includes("[MUTED]") };
      }
      if (hasCmd("pactl")) {
        const out = runSync("pactl", ["get-sink-volume", "@DEFAULT_SINK@"]);
        const m = out.match(/(\d+)%/);
        const muteOut = runSync("pactl", ["get-sink-mute", "@DEFAULT_SINK@"]);
        return { volume: m ? Number(m[1]) : 50, muted: muteOut.includes("yes") };
      }
    }
    return { volume: 50, muted: false };
  }

  public setSystemVolume(volume: number) {
    const v = Math.max(0, Math.min(100, Math.round(volume)));
    if (process.platform === "darwin") {
      void runAsync("osascript", ["-e", `set volume output volume ${v}`]);
    } else if (process.platform === "win32") {
      const scalar = (v / 100).toFixed(3);
      const ps = `Add-Type -TypeDefinition 'using System;using System.Runtime.InteropServices;[Guid("5CDF2C82-841E-4546-9722-0CF74078229A"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]public interface IAudioEndpointVolume{int f0();int f1();int f2();int f3();int SetMasterVolumeLevelScalar(float l,ref Guid g);}[Guid("D666063F-1587-4E43-81F1-B948E807363F"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]public interface IMMDevice{int Activate(ref Guid iid,int c,IntPtr p,[MarshalAs(UnmanagedType.IUnknown)] out object o);}[Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]public interface IMMDeviceEnumerator{int f0();int GetDefaultAudioEndpoint(int d,int r,out IMMDevice dev);}[ComImport,Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]public class MMD{}public class S{public static void Set(float v){var e=(IMMDeviceEnumerator)(new MMD());IMMDevice d;e.GetDefaultAudioEndpoint(0,1,out d);Guid g=typeof(IAudioEndpointVolume).GUID;object o;d.Activate(ref g,23,IntPtr.Zero,out o);Guid z=Guid.Empty;((IAudioEndpointVolume)o).SetMasterVolumeLevelScalar(v,ref z);}}' -ErrorAction SilentlyContinue;[S]::Set(${scalar})`;
      void runAsync("powershell", ["-NoProfile", "-Command", ps], 3500);
    } else if (process.platform === "linux") {
      if (hasCmd("wpctl")) void runAsync("wpctl", ["set-volume", "@DEFAULT_AUDIO_SINK@", `${(v / 100).toFixed(2)}`]);
      else if (hasCmd("pactl")) void runAsync("pactl", ["set-sink-volume", "@DEFAULT_SINK@", `${v}%`]);
    }
  }

  public setSystemMute(muted: boolean) {
    if (process.platform === "darwin") {
      void runAsync("osascript", ["-e", `set volume output muted ${muted}`]);
    } else if (process.platform === "win32") {
      const mFlag = muted ? "true" : "false";
      const ps = `Add-Type -TypeDefinition 'using System;using System.Runtime.InteropServices;[Guid("5CDF2C82-841E-4546-9722-0CF74078229A"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]public interface IAudioEndpointVolume{int f0();int f1();int f2();int f3();int f4();int f5();int f6();int f7();int f8();int SetMute([MarshalAs(UnmanagedType.Bool)] bool b,ref Guid g);}[Guid("D666063F-1587-4E43-81F1-B948E807363F"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]public interface IMMDevice{int Activate(ref Guid iid,int c,IntPtr p,[MarshalAs(UnmanagedType.IUnknown)] out object o);}[Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]public interface IMMDeviceEnumerator{int f0();int GetDefaultAudioEndpoint(int d,int r,out IMMDevice dev);}[ComImport,Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]public class MMD{}public class M{public static void Set(bool m){var e=(IMMDeviceEnumerator)(new MMD());IMMDevice d;e.GetDefaultAudioEndpoint(0,1,out d);Guid g=typeof(IAudioEndpointVolume).GUID;object o;d.Activate(ref g,23,IntPtr.Zero,out o);Guid z=Guid.Empty;((IAudioEndpointVolume)o).SetMute(m,ref z);}}' -ErrorAction SilentlyContinue;[M]::Set($${mFlag})`;
      void runAsync("powershell", ["-NoProfile", "-Command", ps], 3500);
    } else if (process.platform === "linux") {
      const flag = muted ? "1" : "0";
      if (hasCmd("wpctl")) void runAsync("wpctl", ["set-mute", "@DEFAULT_AUDIO_SINK@", flag]);
      else if (hasCmd("pactl")) void runAsync("pactl", ["set-sink-mute", "@DEFAULT_AUDIO_SINK@", flag]);
    }
  }

  public toggleMute(): boolean {
    const cur = this.getSystemAudio();
    const nextMuted = !cur.muted;
    this.setSystemMute(nextMuted);
    return nextMuted;
  }

  public listAudioDevices(): Array<{ id: string; name: string; active: boolean }> {
    if (process.platform === "linux" && hasCmd("pactl")) {
      const defSink = runSync("pactl", ["get-default-sink"]);
      const raw = runSync("pactl", ["list", "short", "sinks"]);
      return raw
        .split(/\r?\n/)
        .map((line) => line.split(/\s+/))
        .filter((cols) => cols.length >= 2)
        .map((cols) => ({
          id: `pulse/${cols[1]}`,
          name: cols[1].replace(/^alsa_output\./, ""),
          active: cols[1] === defSink
        }));
    }
    if (process.platform === "linux" && hasCmd("wpctl")) {
      const raw = runSync("wpctl", ["status"]);
      const out: Array<{ id: string; name: string; active: boolean }> = [];
      let inSinks = false;
      for (const line of raw.split(/\r?\n/)) {
        if (/Sinks:/i.test(line)) {
          inSinks = true;
          continue;
        }
        if (inSinks && /^\s*[├└│]?\s*(Sources|Filters|Streams|Video|Settings)/i.test(line)) {
          inSinks = false;
          continue;
        }
        if (!inSinks) continue;
        const m = line.match(/^\s*[│|]?\s*(\*)?\s*(\d+)\.\s+(.+?)(?:\s+\[vol:.*)?$/);
        if (m) {
          out.push({
            id: `pipewire/${m[2]}`,
            name: m[3].trim(),
            active: Boolean(m[1])
          });
        }
      }
      if (out.length > 0) return out;
    }
    if (process.platform === "darwin") {
      const sas = resolveBin("SwitchAudioSource");
      if (sas) {
        const cur = runSync(sas, ["-c", "-t", "output"]);
        const all = runSync(sas, ["-a", "-t", "output"]);
        return all
          .split(/\r?\n/)
          .map((s) => s.trim())
          .filter(Boolean)
          .map((name) => ({ id: name, name, active: name === cur }));
      }
      const raw = runSync("system_profiler", ["SPAudioDataType", "-json"], 2500);
      if (raw) {
        try {
          const json = JSON.parse(raw) as { SPAudioDataType?: Array<{ _items?: Array<Record<string, unknown>> }> };
          const items = json.SPAudioDataType?.[0]?._items || [];
          return items
            .filter((it) => Number(it.coreaudio_device_output || 0) > 0 && typeof it._name === "string")
            .map((it) => ({
              id: String(it._name),
              name: String(it._name),
              active: it.coreaudio_default_audio_output_device === "spaudio_yes"
            }));
        } catch {
          /* ignore */
        }
      }
    }
    if (process.platform === "win32") {
      const ps = `if (Get-Module -ListAvailable -Name AudioDeviceCmdlets) { Get-AudioDevice -List | Where-Object { $_.Type -eq 'Playback' } | Select-Object ID,Name,Default | ConvertTo-Json -Compress } else { Get-CimInstance Win32_SoundDevice | Select-Object DeviceID,Name,Status | ConvertTo-Json -Compress }`;
      const out = runSync("powershell", ["-NoProfile", "-Command", ps], 3500);
      if (out) {
        try {
          const parsed = JSON.parse(out) as Array<Record<string, unknown>> | Record<string, unknown>;
          const list = Array.isArray(parsed) ? parsed : [parsed];
          return list
            .filter((d) => d && typeof d.Name === "string")
            .map((d, idx) => ({
              id: String(d.ID || d.DeviceID || d.Name),
              name: String(d.Name),
              active: typeof d.Default === "boolean" ? d.Default : idx === 0
            }));
        } catch {
          /* ignore */
        }
      }
    }
    return [];
  }

  public async selectAudioDevice(id: string, deviceName?: string): Promise<boolean> {
    if (!id || id === "auto") return true;
    if (process.platform === "linux") {
      const sinkName = id.replace(/^(pulse|pipewire)\//, "");
      if (hasCmd("pactl") && !sinkName.startsWith("alsa/") && !/^\d+$/.test(sinkName)) {
        const res = await runAsync("pactl", ["set-default-sink", sinkName]);
        return res.ok;
      }
      if (hasCmd("wpctl") && /^\d+$/.test(sinkName)) {
        const res = await runAsync("wpctl", ["set-default", sinkName]);
        return res.ok;
      }
      return true;
    }
    if (process.platform === "darwin") {
      const sas = resolveBin("SwitchAudioSource");
      if (sas) {
        const allOut = runSync(sas, ["-a", "-t", "output"]);
        const availableNames = allOut
          .split(/\r?\n/)
          .map((s) => s.trim())
          .filter(Boolean);
        const fallbackNames = availableNames.length > 0 ? availableNames : this.listAudioDevices().map((d) => d.name);
        const resolved = resolveMacAudioDeviceName(id, fallbackNames, deviceName);
        if (resolved) {
          const res = await runAsync(sas, ["-s", resolved, "-t", "output"]);
          return res.ok;
        }
      }
    }
    if (process.platform === "win32") {
      const escaped = id.replace(/'/g, "''");
      const ps = `if (Get-Module -ListAvailable -Name AudioDeviceCmdlets) { Set-AudioDevice -ID '${escaped}' | Out-Null }`;
      const res = await runAsync("powershell", ["-NoProfile", "-Command", ps], 4000);
      return res.ok;
    }
    return true;
  }

  private getMacWifiInterface(): string | null {
    const out = runSync("/usr/sbin/networksetup", ["-listallhardwareports"], 2000);
    const lines = out.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      if (/Wi-?Fi|AirPort/i.test(lines[i])) {
        const devLine = lines[i + 1] || "";
        const m = devLine.match(/Device:\s*(\S+)/);
        if (m) return m[1];
      }
    }
    return "en0";
  }

  private sampleMacWifiSync(): WifiStateSnapshot {
    const iface = this.getMacWifiInterface() || "en0";
    let connectedSsid: string | null = null;
    const netMap = new Map<string, WifiNetworkInfo>();

    const curOut = runSync("/usr/sbin/networksetup", ["-getairportnetwork", iface], 1500);
    const curMatch = curOut.match(/Current Wi-?Fi Network:\s*(.+)$/i);
    if (curMatch && !/not associated/i.test(curMatch[1])) {
      connectedSsid = curMatch[1].trim();
      netMap.set(connectedSsid, { ssid: connectedSsid, signal: 92, secure: true, active: true });
    }

    const raw = runSync("/usr/sbin/system_profiler", ["SPAirPortDataType", "-json"], 4500);
    if (raw) {
      try {
        const json = JSON.parse(raw) as {
          SPAirPortDataType?: Array<{
            spairport_airport_interfaces?: Array<{
              spairport_current_network_information?: { _name?: string; spairport_signal_noise?: string };
              spairport_airport_other_local_wireless_networks?: Array<{
                _name?: string;
                spairport_security_mode?: string;
                spairport_signal_noise?: string;
              }>;
            }>;
          }>;
        };
        const ifInfo = json.SPAirPortDataType?.[0]?.spairport_airport_interfaces?.[0];
        const curName = ifInfo?.spairport_current_network_information?._name;
        if (curName) {
          connectedSsid = curName;
          netMap.set(curName, { ssid: curName, signal: 95, secure: true, active: true });
        }
        for (const net of ifInfo?.spairport_airport_other_local_wireless_networks || []) {
          const ssid = (net._name || "").trim();
          if (!ssid || ssid === "<redacted>") continue;
          const rssiMatch = String(net.spairport_signal_noise || "").match(/(-?\d+)\s*dBm/i);
          const rssi = rssiMatch ? Number(rssiMatch[1]) : -60;
          const signal = Math.max(5, Math.min(100, Math.round((rssi + 100) * 1.6)));
          if (!netMap.has(ssid)) {
            netMap.set(ssid, {
              ssid,
              signal,
              secure: !/none/i.test(String(net.spairport_security_mode || "wpa")),
              active: ssid === connectedSsid
            });
          }
        }
      } catch {
        /* ignore airport json error */
      }
    }

    const networks = Array.from(netMap.values())
      .sort((a, b) => (a.active !== b.active ? (a.active ? -1 : 1) : b.signal - a.signal))
      .slice(0, 15);
    return { supported: true, connectedSsid, networks };
  }

  public getWifiState(): WifiStateSnapshot {
    if (process.platform === "darwin") {
      const now = Date.now();
      if (this.cachedWifi) {
        if (now - this.cachedWifi.at > 15_000 && !this.wifiRefreshInFlight) {
          this.wifiRefreshInFlight = true;
          void runAsync("/usr/sbin/system_profiler", ["SPAirPortDataType", "-json"], 5000)
            .then(() => {
              this.cachedWifi = { at: Date.now(), state: this.sampleMacWifiSync() };
            })
            .finally(() => {
              this.wifiRefreshInFlight = false;
            });
        }
        return this.cachedWifi.state;
      }
      const iface = this.getMacWifiInterface() || "en0";
      const curOut = runSync("/usr/sbin/networksetup", ["-getairportnetwork", iface], 1200);
      const curMatch = curOut.match(/Current Wi-?Fi Network:\s*(.+)$/i);
      const connectedSsid = curMatch && !/not associated/i.test(curMatch[1]) ? curMatch[1].trim() : null;
      const quick: WifiStateSnapshot = {
        supported: true,
        connectedSsid,
        networks: connectedSsid ? [{ ssid: connectedSsid, signal: 92, secure: true, active: true }] : []
      };
      this.cachedWifi = { at: 0, state: quick };
      return quick;
    }

    if (process.platform === "win32") {
      const ifOut = runSync("netsh", ["wlan", "show", "interfaces"], 2000);
      const netOut = runSync("netsh", ["wlan", "show", "networks", "mode=bssid"], 2500);
      if (!ifOut && !netOut) return { supported: false, connectedSsid: null, networks: [] };
      const ssidMatch = ifOut.match(/^\s*SSID\s*:\s*(.+)$/im);
      const connectedSsid = ssidMatch ? ssidMatch[1].trim() : null;
      const networks: WifiNetworkInfo[] = [];
      let curSsid = "";
      let curSig = 70;
      let curSec = true;
      for (const line of netOut.split(/\r?\n/)) {
        const sm = line.match(/^SSID\s+\d+\s*:\s*(.+)$/i);
        if (sm) {
          if (curSsid) {
            networks.push({ ssid: curSsid, signal: curSig, secure: curSec, active: curSsid === connectedSsid });
          }
          curSsid = sm[1].trim();
          curSig = 70;
          curSec = true;
          continue;
        }
        const auth = line.match(/^\s*(?:Authentication|身份验证)\s*:\s*(.+)$/i);
        if (auth) curSec = !/open|开放/i.test(auth[1]);
        const sig = line.match(/^\s*(?:Signal|信号)\s*:\s*(\d+)%/i);
        if (sig) curSig = Number(sig[1]);
      }
      if (curSsid) {
        networks.push({ ssid: curSsid, signal: curSig, secure: curSec, active: curSsid === connectedSsid });
      }
      return {
        supported: true,
        connectedSsid,
        networks: networks.filter((n) => n.ssid).slice(0, 15)
      };
    }

    if (process.platform === "linux" && hasCmd("nmcli")) {
      const raw = runSync("nmcli", ["-t", "-f", "ACTIVE,SSID,SIGNAL,SECURITY", "dev", "wifi"]);
      const networks = raw
        .split(/\r?\n/)
        .filter(Boolean)
        .map((line) => {
          const [active, ssid, signal, sec] = line.split(":");
          return {
            active: active === "yes",
            ssid: ssid || "",
            signal: Number(signal || "0") || 0,
            secure: !!sec && sec !== "--"
          };
        })
        .filter((n) => n.ssid);
      const current = networks.find((n) => n.active)?.ssid ?? null;
      return { supported: true, connectedSsid: current, networks: networks.slice(0, 12) };
    }
    return { supported: false, connectedSsid: null, networks: [] };
  }

  public async scanWifi(): Promise<WifiStateSnapshot> {
    if (process.platform === "darwin") {
      const state = this.sampleMacWifiSync();
      this.cachedWifi = { at: Date.now(), state };
      return state;
    }
    if (process.platform === "linux" && hasCmd("nmcli")) {
      await runAsync("nmcli", ["dev", "wifi", "rescan"]);
    }
    return this.getWifiState();
  }

  public async connectWifi(ssid: string, password = ""): Promise<{ ok: boolean; error?: string }> {
    const cleanSsid = ssid.trim();
    if (!cleanSsid) return { ok: false, error: "Wi-Fi 名称不能为空" };

    if (process.platform === "darwin") {
      const iface = this.getMacWifiInterface() || "en0";
      const args = ["-setairportnetwork", iface, cleanSsid];
      if (password) args.push(password);
      const res = await runAsync("/usr/sbin/networksetup", args, 15_000);
      this.cachedWifi = null;
      return res.ok && !/error|failed/i.test(res.stdout)
        ? { ok: true }
        : { ok: false, error: res.stderr || res.stdout || "macOS Wi-Fi 连接失败，请检查密码" };
    }

    if (process.platform === "win32") {
      const escXml = (s: string) =>
        s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
      const authBlock = password
        ? `<security><authEncryption><authentication>WPA2PSK</authentication><encryption>AES</encryption><useOneX>false</useOneX></authEncryption><sharedKey><keyType>passPhrase</keyType><protected>false</protected><keyMaterial>${escXml(password)}</keyMaterial></sharedKey></security>`
        : `<security><authEncryption><authentication>open</authentication><encryption>none</encryption><useOneX>false</useOneX></authEncryption></security>`;
      const profileXml = `<?xml version="1.0"?><WLANProfile xmlns="http://www.microsoft.com/networking/WLAN/profile/v1"><name>${escXml(cleanSsid)}</name><SSIDConfig><SSID><name>${escXml(cleanSsid)}</name></SSID></SSIDConfig><connectionType>ESS</connectionType><connectionMode>auto</connectionMode><MSM>${authBlock}</MSM></WLANProfile>`;
      const tmpXml = path.join(os.tmpdir(), `coraos-wlan-${Date.now()}.xml`);
      try {
        fs.writeFileSync(tmpXml, profileXml, "utf8");
        await runAsync("netsh", ["wlan", "add", "profile", `filename=${tmpXml}`, "user=current"], 5000);
      } finally {
        try {
          fs.unlinkSync(tmpXml);
        } catch {
          /* ignore */
        }
      }
      const res = await runAsync("netsh", ["wlan", "connect", `name=${cleanSsid}`, `ssid=${cleanSsid}`], 10_000);
      return res.ok ? { ok: true } : { ok: false, error: res.stderr || res.stdout || "Windows Wi-Fi 连接失败" };
    }

    if (process.platform === "linux" && hasCmd("nmcli")) {
      const activeCons = runSync("nmcli", ["-t", "-f", "NAME", "con", "show", "--active"], 2000);
      const hotspotWasActive =
        Boolean(this.getApHotspotState()?.active) ||
        activeCons.split(/\r?\n/).some((n) => n.trim() === "CoraOS-Setup");

      if (hotspotWasActive) {
        await runAsync("nmcli", ["con", "down", "CoraOS-Setup"], 6000);
        await new Promise((r) => setTimeout(r, 800));
        await runAsync("nmcli", ["dev", "wifi", "rescan"], 5000);
      }

      const args = ["dev", "wifi", "connect", cleanSsid];
      if (password) args.push("password", password);
      const res = await runAsync("nmcli", args, 18_000);
      if (res.ok) {
        if (hotspotWasActive) {
          await runAsync("nmcli", ["con", "delete", "CoraOS-Setup"], 4000);
          if (fs.existsSync("/usr/local/libexec/cora-net-onboarding.sh")) {
            await runAsync("sudo", ["-n", "/usr/local/libexec/cora-net-onboarding.sh", "--clear-hotspot"], 5000);
          }
        }
        return { ok: true };
      }

      if (hotspotWasActive) {
        // Restore onboarding AP hotspot so phone remote control is not lost on wrong password
        await runAsync("nmcli", ["con", "up", "CoraOS-Setup"], 6000);
      }
      return { ok: false, error: res.stderr || "Wi-Fi 连接失败，请检查密码" };
    }
    return { ok: false, error: "当前系统不支持直接接管 Wi-Fi" };
  }

  public getApHotspotState(): ApHotspotStatus | null {
    if (process.platform !== "linux") return null;
    const stateFile = "/run/coraos/ap-hotspot.json";
    if (!fs.existsSync(stateFile)) return null;
    try {
      const parsed = JSON.parse(fs.readFileSync(stateFile, "utf8")) as Partial<ApHotspotStatus>;
      if (!parsed?.active || !parsed.ssid) return null;
      return {
        active: true,
        ssid: String(parsed.ssid),
        password: String(parsed.password || "coraos888"),
        portalUrl: String(parsed.portalUrl || "http://10.42.0.1:8765")
      };
    } catch {
      return null;
    }
  }

  private readMacBluetoothProfiler(force = false) {
    const now = Date.now();
    if (!force && this.cachedBtProfiler && now - this.cachedBtProfiler.at < 8000) {
      return this.cachedBtProfiler;
    }
    const devices = new Map<string, BluetoothDeviceInfo>();
    let powered = true;
    let controllerAddress: string | undefined;
    try {
      const profilerBin = resolveBin("system_profiler") || "system_profiler";
      const raw = runSync(profilerBin, ["SPBluetoothDataType", "-json"], 3200);
      if (raw) {
        const json = JSON.parse(raw) as {
          SPBluetoothDataType?: Array<{
            controller_properties?: { controller_state?: string; controller_address?: string };
            device_connected?: Array<Record<string, Record<string, string>>>;
            device_not_connected?: Array<Record<string, Record<string, string>>>;
          }>;
        };
        const root = json.SPBluetoothDataType?.[0];
        if (root?.controller_properties) {
          powered = root.controller_properties.controller_state !== "attrib_off";
          controllerAddress = root.controller_properties.controller_address;
        }
        const ingestList = (list: Array<Record<string, Record<string, string>>> | undefined, connected: boolean) => {
          if (!Array.isArray(list)) return;
          for (const entry of list) {
            for (const [devName, props] of Object.entries(entry)) {
              const mac = normalizeMac(props?.device_address || "");
              if (!mac) continue;
              const rssiNum = Number.parseInt(String(props?.device_rssi || ""), 10);
              const batStr = String(
                props?.device_batteryLevelMain ||
                  props?.device_batteryPercent ||
                  props?.device_batteryLevelLeft ||
                  ""
              ).replace(/%/g, "");
              const batNum = Number.parseInt(batStr, 10);
              devices.set(mac, {
                mac,
                name: devName.trim(),
                connected,
                paired: true,
                kind: inferBluetoothKind(props?.device_minorType || "", devName),
                rssi: Number.isFinite(rssiNum) ? rssiNum : undefined,
                battery: Number.isFinite(batNum) ? batNum : undefined
              });
            }
          }
        };
        ingestList(root?.device_connected, true);
        ingestList(root?.device_not_connected, false);
      }
    } catch {
      /* ignore profiler parse error */
    }
    this.cachedBtProfiler = { at: now, powered, controllerAddress, devices };
    return this.cachedBtProfiler;
  }

  public getBluetoothState(): BluetoothStateSnapshot {
    if (process.platform === "darwin") {
      const profiler = this.readMacBluetoothProfiler();
      const blueutil = resolveBin("blueutil");
      const merged = new Map<string, BluetoothDeviceInfo>();
      for (const [mac, dev] of profiler.devices.entries()) {
        merged.set(mac, { ...dev });
      }
      let powered = profiler.powered;

      if (blueutil) {
        const pwrOut = runSync(blueutil, ["-p"], 1200);
        if (pwrOut === "0" || pwrOut === "1") {
          powered = pwrOut === "1";
        }
        const pairedJson = runSync(blueutil, ["--format", "json", "--paired"], 1800);
        if (pairedJson) {
          try {
            const list = JSON.parse(pairedJson) as Array<{
              address?: string;
              name?: string;
              connected?: boolean;
              paired?: boolean;
            }>;
            for (const item of list) {
              const mac = normalizeMac(item.address || "");
              if (!mac) continue;
              const prev = merged.get(mac);
              const name = (item.name || prev?.name || mac).trim();
              merged.set(mac, {
                mac,
                name,
                connected: Boolean(item.connected),
                paired: item.paired !== false,
                kind: prev?.kind || inferBluetoothKind("", name),
                rssi: prev?.rssi,
                battery: prev?.battery
              });
            }
          } catch {
            /* ignore invalid blueutil json */
          }
        }
      }

      const now = Date.now();
      for (const [mac, item] of this.recentScannedBtDevices.entries()) {
        if (now - item.at > 45_000) {
          this.recentScannedBtDevices.delete(mac);
          continue;
        }
        if (!merged.has(mac)) {
          merged.set(mac, item.device);
        }
      }

      const devices = Array.from(merged.values()).sort((a, b) => {
        if (a.connected !== b.connected) return a.connected ? -1 : 1;
        if (a.paired !== b.paired) return a.paired ? -1 : 1;
        return a.name.localeCompare(b.name, "zh-CN");
      });

      return {
        supported: true,
        powered,
        canControl: Boolean(blueutil),
        controllerAddress: profiler.controllerAddress,
        devices
      };
    }

    const btctl = resolveBin("bluetoothctl");
    if (process.platform === "linux" && btctl) {
      const showRaw = runSync(btctl, ["show"]);
      const powered = !/Powered:\s*no/i.test(showRaw);
      const raw = runSync(btctl, ["devices"]);
      const pairedRaw = runSync(btctl, ["devices", "Paired"]);
      const connRaw = runSync(btctl, ["devices", "Connected"]);
      const devices = raw
        .split(/\r?\n/)
        .map((line) => line.match(/^Device\s+([0-9A-F:]+)\s+(.+)$/i))
        .filter((m): m is RegExpMatchArray => !!m)
        .map((m) => {
          const mac = m[1];
          const name = m[2].trim();
          return {
            mac,
            name,
            paired: pairedRaw ? pairedRaw.includes(mac) : true,
            connected: connRaw.includes(mac),
            kind: inferBluetoothKind("", name)
          };
        });
      return { supported: true, powered, canControl: true, devices };
    }
    if (process.platform === "win32") {
      const now = Date.now();
      if (this.cachedWinBt && now - this.cachedWinBt.at < 6000) {
        return this.cachedWinBt.state;
      }
      const ps = `
try {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime | Out-Null
  $asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1' })[0]
  $null = [Windows.Devices.Radios.Radio,Windows.System.Devices,ContentType=WindowsRuntime]
  $op = [Windows.Devices.Radios.Radio]::GetRadiosAsync()
  $radios = $asTask.MakeGenericMethod([System.Collections.Generic.IReadOnlyList[Windows.Devices.Radios.Radio]]).Invoke($null, @($op)).Result
  $bt = $radios | Where-Object { $_.Kind -eq 'Bluetooth' } | Select-Object -First 1
  $pwr = if ($bt) { $bt.State -eq 'On' } else { $true }
  $devs = @(Get-PnpDevice -Class Bluetooth -ErrorAction SilentlyContinue | Where-Object { $_.InstanceId -match '^BTHENUM\\\\DEV_' } | Select-Object FriendlyName,Status,InstanceId)
  @{ powered=$pwr; hasRadio=($null -ne $bt); devices=$devs } | ConvertTo-Json -Compress -Depth 3
} catch { '{"powered":false,"hasRadio":false,"devices":[]}' }`;
      const out = runSync("powershell", ["-NoProfile", "-Command", ps], 3500);
      let state: BluetoothStateSnapshot = { supported: false, powered: false, canControl: false, devices: [] };
      if (out) {
        try {
          const data = JSON.parse(out) as {
            powered?: boolean;
            hasRadio?: boolean;
            devices?: Array<{ FriendlyName?: string; Status?: string; InstanceId?: string }>;
          };
          const devices: BluetoothDeviceInfo[] = (Array.isArray(data.devices) ? data.devices : [])
            .map((d) => {
              const rawId = String(d.InstanceId || "");
              const macMatch = rawId.match(/DEV_([0-9A-F]{12})/i);
              const mac = macMatch
                ? macMatch[1].match(/.{2}/g)!.join(":").toLowerCase()
                : rawId;
              const name = (d.FriendlyName || mac).trim();
              return {
                mac,
                name,
                paired: true,
                connected: d.Status === "OK",
                kind: inferBluetoothKind("", name)
              };
            })
            .filter((d) => Boolean(d.mac));
          state = {
            supported: Boolean(data.hasRadio) || devices.length > 0,
            powered: Boolean(data.powered),
            canControl: Boolean(data.hasRadio),
            devices
          };
        } catch {
          /* ignore */
        }
      }
      this.cachedWinBt = { at: now, state };
      return state;
    }

    return { supported: false, powered: false, canControl: false, devices: [] };
  }

  public async setBluetoothPower(enabled: boolean): Promise<{ ok: boolean; powered?: boolean; error?: string }> {
    if (process.platform === "darwin") {
      const blueutil = resolveBin("blueutil");
      if (!blueutil) {
        return { ok: false, error: "需要安装 blueutil（可在设置页一键安装）以控制 Mac 蓝牙开关" };
      }
      const res = await runAsync(blueutil, ["--power", enabled ? "1" : "0"], 4000);
      this.cachedBtProfiler = null;
      return res.ok
        ? { ok: true, powered: enabled }
        : { ok: false, error: res.stderr || "切换 Mac 蓝牙电源失败" };
    }
    if (process.platform === "win32") {
      const target = enabled ? "On" : "Off";
      const ps = `
Add-Type -AssemblyName System.Runtime.WindowsRuntime | Out-Null
$asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1' })[0]
$null = [Windows.Devices.Radios.Radio,Windows.System.Devices,ContentType=WindowsRuntime]
$op = [Windows.Devices.Radios.Radio]::GetRadiosAsync()
$radios = $asTask.MakeGenericMethod([System.Collections.Generic.IReadOnlyList[Windows.Devices.Radios.Radio]]).Invoke($null, @($op)).Result
$bt = $radios | Where-Object { $_.Kind -eq 'Bluetooth' } | Select-Object -First 1
if ($bt) { $null = $asTask.MakeGenericMethod([Windows.Devices.Radios.RadioAccessStatus]).Invoke($null, @($bt.SetStateAsync('${target}'))).Result; 'OK' }`;
      const res = await runAsync("powershell", ["-NoProfile", "-Command", ps], 5000);
      this.cachedWinBt = null;
      return res.ok && res.stdout.includes("OK")
        ? { ok: true, powered: enabled }
        : { ok: false, error: res.stderr || "切换 Windows 蓝牙电源失败" };
    }
    const btctl = resolveBin("bluetoothctl");
    if (process.platform === "linux" && btctl) {
      const res = await runAsync(btctl, ["power", enabled ? "on" : "off"], 4000);
      return res.ok ? { ok: true, powered: enabled } : { ok: false, error: res.stderr || "切换蓝牙电源失败" };
    }
    return { ok: false, error: "当前平台不支持控制蓝牙电源" };
  }

  public async scanBluetooth(): Promise<BluetoothStateSnapshot> {
    if (process.platform === "darwin") {
      this.cachedBtProfiler = null;
      const blueutil = resolveBin("blueutil");
      if (blueutil) {
        const res = await runAsync(blueutil, ["--inquiry", "4", "--format", "json"], 6500);
        if (res.ok && res.stdout) {
          try {
            const found = JSON.parse(res.stdout) as Array<{
              address?: string;
              name?: string;
              connected?: boolean;
              paired?: boolean;
              RSSI?: number;
            }>;
            const now = Date.now();
            for (const item of found) {
              const mac = normalizeMac(item.address || "");
              if (!mac) continue;
              const name = (item.name || mac).trim();
              this.recentScannedBtDevices.set(mac, {
                at: now,
                device: {
                  mac,
                  name,
                  connected: Boolean(item.connected),
                  paired: Boolean(item.paired),
                  kind: inferBluetoothKind("", name),
                  rssi: typeof item.RSSI === "number" ? item.RSSI : undefined
                }
              });
            }
          } catch {
            /* ignore inquiry parse error */
          }
        }
      }
      return this.getBluetoothState();
    }
    if (process.platform === "win32") {
      this.cachedWinBt = null;
      return this.getBluetoothState();
    }
    const btctl = resolveBin("bluetoothctl");
    if (process.platform === "linux" && btctl) {
      await runAsync(btctl, ["--timeout", "4", "scan", "on"], 6000);
    }
    return this.getBluetoothState();
  }

  public async pairBluetooth(
    mac: string,
    action: "connect" | "disconnect" | "unpair"
  ): Promise<{ ok: boolean; error?: string }> {
    const cleanMac = normalizeMac(mac);
    if (!cleanMac) return { ok: false, error: "无效蓝牙 MAC 地址" };

    if (process.platform === "darwin") {
      const blueutil = resolveBin("blueutil");
      if (!blueutil) {
        return { ok: false, error: "请先执行 brew install blueutil 或在 macOS 系统设置中配对" };
      }
      const blueMac = cleanMac.replace(/:/g, "-");
      this.cachedBtProfiler = null;
      if (action === "connect") {
        const state = this.getBluetoothState();
        const existing = state.devices.find((d) => normalizeMac(d.mac) === cleanMac);
        if (!existing?.paired) {
          await runAsync(blueutil, ["--pair", blueMac], 10_000);
        }
        const res = await runAsync(blueutil, ["--connect", blueMac], 10_000);
        return res.ok ? { ok: true } : { ok: false, error: res.stderr || "蓝牙连接失败（请确认设备已开机在附近）" };
      }
      if (action === "disconnect") {
        const res = await runAsync(blueutil, ["--disconnect", blueMac], 6000);
        return res.ok ? { ok: true } : { ok: false, error: res.stderr || "断开连接失败" };
      }
      await runAsync(blueutil, ["--disconnect", blueMac], 4000);
      const res = await runAsync(blueutil, ["--unpair", blueMac], 6000);
      this.recentScannedBtDevices.delete(cleanMac);
      return res.ok ? { ok: true } : { ok: false, error: res.stderr || "移除配对失败" };
    }

    const btctl = resolveBin("bluetoothctl");
    if (process.platform !== "linux" || !btctl) {
      return { ok: false, error: "仅 macOS（blueutil）或 Linux TVOS 支持内置蓝牙控制" };
    }
    if (action === "connect") {
      await runAsync(btctl, ["pair", mac], 10000);
      await runAsync(btctl, ["trust", mac], 4000);
      const res = await runAsync(btctl, ["connect", mac], 10000);
      return res.ok ? { ok: true } : { ok: false, error: res.stderr || "蓝牙连接失败" };
    }
    if (action === "unpair") {
      await runAsync(btctl, ["disconnect", mac], 4000);
      const res = await runAsync(btctl, ["remove", mac], 5000);
      return res.ok ? { ok: true } : { ok: false, error: res.stderr || "移除设备失败" };
    }
    const res = await runAsync(btctl, ["disconnect", mac], 5000);
    return res.ok ? { ok: true } : { ok: false, error: res.stderr || "断开失败" };
  }

  public async powerAction(action: "sleep" | "reboot" | "poweroff"): Promise<boolean> {
    if (process.platform === "darwin") {
      if (action === "sleep") {
        const res = await runAsync("pmset", ["sleepnow"]);
        return res.ok;
      }
      if (action === "reboot") {
        const res = await runAsync("osascript", ["-e", 'tell application "System Events" to restart']);
        return res.ok;
      }
      if (action === "poweroff") {
        const res = await runAsync("osascript", ["-e", 'tell application "System Events" to shut down']);
        return res.ok;
      }
      return false;
    }
    if (process.platform === "win32") {
      if (action === "sleep") {
        await runAsync("rundll32.exe", ["powrprof.dll,SetSuspendState", "0,1,0"]);
        return true;
      }
      if (action === "reboot") {
        await runAsync("shutdown", ["/r", "/t", "0"]);
        return true;
      }
      if (action === "poweroff") {
        await runAsync("shutdown", ["/s", "/t", "0"]);
        return true;
      }
    }
    if (process.platform === "linux") {
      if (action === "sleep" && detectCoraHostRole().hostRole === "nas-overlay") {
        sysLog.info("Power", "NAS 宿主叠加模式已拦截整机挂起指令，保持后台存储与容器服务运行");
        return false;
      }
      const cmd = action === "sleep" ? "suspend" : action;
      if (hasCmd("systemctl")) {
        const res = await runAsync("systemctl", [cmd]);
        if (res.ok) return true;
      }
      if (hasCmd("loginctl")) {
        const res = await runAsync("loginctl", [cmd]);
        return res.ok;
      }
    }
    return false;
  }

  public isCecAvailable(): boolean {
    return process.platform === "linux" && hasCmd("cec-client") && fs.existsSync("/dev/cec0");
  }

  /** 自动发现外接移动硬盘 / U 盘 / 已挂载存储卷（免权限） */
  public async listExternalDrives(): Promise<ExternalDriveInfo[]> {
    const drives: ExternalDriveInfo[] = [];

    if (process.platform === "darwin") {
      const skip = new Set(["Macintosh HD", "Macintosh HD - Data", "Preboot", "Recovery", "VM", "Update"]);
      try {
        for (const name of fs.readdirSync("/Volumes")) {
          if (name.startsWith(".") || skip.has(name)) continue;
          const full = path.join("/Volumes", name);
          try {
            const st = fs.lstatSync(full);
            if (st.isSymbolicLink() && fs.realpathSync(full) === "/") continue;
            if (!st.isDirectory()) continue;
            let freeBytes: number | null = null;
            let totalBytes: number | null = null;
            try {
              const sfs = fs.statfsSync(full);
              freeBytes = Number(sfs.bavail) * Number(sfs.bsize);
              totalBytes = Number(sfs.blocks) * Number(sfs.bsize);
            } catch {
              /* ignore */
            }
            drives.push({ id: full, name, path: full, kind: "usb", freeBytes, totalBytes });
          } catch {
            /* ignore */
          }
        }
      } catch {
        /* ignore */
      }
      return drives;
    }

    if (process.platform === "win32") {
      const ps = `Get-CimInstance Win32_LogicalDisk | Where-Object { $_.DriveType -in 2,3,4 -and $_.DeviceID -ne 'C:' } | Select-Object DeviceID,VolumeName,DriveType,FreeSpace,Size | ConvertTo-Json -Compress`;
      const res = await runAsync("powershell", ["-NoProfile", "-Command", ps], 4000);
      if (res.ok && res.stdout) {
        try {
          const parsed = JSON.parse(res.stdout) as
            | { DeviceID: string; VolumeName?: string; DriveType: number; FreeSpace?: number; Size?: number }
            | Array<{ DeviceID: string; VolumeName?: string; DriveType: number; FreeSpace?: number; Size?: number }>;
          const list = Array.isArray(parsed) ? parsed : [parsed];
          for (const d of list) {
            if (!d?.DeviceID) continue;
            const drivePath = `${d.DeviceID}\\`;
            drives.push({
              id: drivePath,
              name: d.VolumeName ? `${d.VolumeName} (${d.DeviceID})` : `本地磁盘 (${d.DeviceID})`,
              path: drivePath,
              kind: d.DriveType === 4 ? "network" : d.DriveType === 2 ? "usb" : "disk",
              freeBytes: typeof d.FreeSpace === "number" ? d.FreeSpace : null,
              totalBytes: typeof d.Size === "number" ? d.Size : null
            });
          }
        } catch {
          /* ignore */
        }
      }
      return drives;
    }

    if (process.platform === "linux") {
      const user = os.userInfo().username;
      const uid = typeof process.getuid === "function" ? process.getuid() : 1000;
      const { hostRole } = detectCoraHostRole();
      let procMountsText: string | undefined;
      try {
        if (fs.existsSync("/proc/mounts")) {
          procMountsText = fs.readFileSync("/proc/mounts", "utf8");
        }
      } catch {
        procMountsText = undefined;
      }

      const seen = new Set<string>();
      const pushMountDir = (full: string, name: string, kind: ExternalDriveInfo["kind"]) => {
        if (seen.has(full)) return;
        seen.add(full);
        let freeBytes: number | null = null;
        let totalBytes: number | null = null;
        try {
          const sfs = fs.statfsSync(full);
          freeBytes = Number(sfs.bavail) * Number(sfs.bsize);
          totalBytes = Number(sfs.blocks) * Number(sfs.bsize);
        } catch {
          /* ignore */
        }
        drives.push({ id: full, name, path: full, kind, freeBytes, totalBytes });
      };

      const usbRoots = [`/run/media/${user}`, `/media/${user}`, "/media"];
      for (const r of usbRoots) {
        if (!fs.existsSync(r)) continue;
        try {
          for (const name of fs.readdirSync(r)) {
            const full = path.join(r, name);
            if (!fs.statSync(full).isDirectory()) continue;
            if (!isDistinctMountPoint(full, r, procMountsText)) continue;
            pushMountDir(full, name, "usb");
          }
        } catch {
          /* ignore */
        }
      }

      const smbRoot = "/mnt/coraos-smb";
      if (fs.existsSync(smbRoot)) {
        try {
          for (const name of fs.readdirSync(smbRoot)) {
            const full = path.join(smbRoot, name);
            if (!fs.statSync(full).isDirectory()) continue;
            if (!isDistinctMountPoint(full, smbRoot, procMountsText)) continue;
            pushMountDir(full, `SMB · ${name}`, "network");
          }
        } catch {
          /* ignore */
        }
      }

      const gvfsRoot = `/run/user/${uid}/gvfs`;
      if (fs.existsSync(gvfsRoot)) {
        try {
          for (const name of fs.readdirSync(gvfsRoot)) {
            if (!name.startsWith("smb-share:")) continue;
            const full = path.join(gvfsRoot, name);
            if (!fs.statSync(full).isDirectory()) continue;
            pushMountDir(full, `SMB · ${name.replace(/^smb-share:/, "")}`, "network");
          }
        } catch {
          /* ignore */
        }
      }

      if (fs.existsSync("/mnt")) {
        try {
          for (const name of fs.readdirSync("/mnt")) {
            if (name === "coraos-smb") continue;
            if (hostRole === "nas-overlay" && /^(vol\d+|disk\d+|user\d*|md\d+|zfs|pool)/i.test(name)) continue;
            const full = path.join("/mnt", name);
            if (!fs.statSync(full).isDirectory()) continue;
            if (!isDistinctMountPoint(full, "/mnt", procMountsText)) continue;
            pushMountDir(full, name, "disk");
          }
        } catch {
          /* ignore */
        }
      }
    }

    return drives;
  }

  /** 免管理员挂载局域网 SMB 共享目录 */
  public async mountSmbShare(spec: {
    url: string;
    username?: string;
    password?: string;
    mountRootDir: string;
  }): Promise<{ ok: boolean; localPath?: string; name?: string; error?: string }> {
    const raw = spec.url.trim().replace(/\\/g, "/").replace(/^smb:\/\//i, "").replace(/^\/+/, "");
    const parts = raw.split("/").filter(Boolean);
    if (parts.length < 2) {
      return { ok: false, error: "请输入有效 SMB 地址，例如 smb://192.168.1.10/Media" };
    }
    const host = parts[0];
    const share = parts[1];
    const subParts = parts.slice(2);
    const displayName = `${share} (${host})`;

    if (process.platform === "win32") {
      const uncBase = `\\\\${host}\\${share}`;
      const uncTarget = subParts.length > 0 ? `${uncBase}\\${subParts.join("\\")}` : uncBase;
      if (spec.username) {
        const args = ["use", uncBase, `/user:${spec.username}`];
        if (spec.password) args.splice(2, 0, spec.password);
        const res = await runAsync("net", args, 10000);
        if (!res.ok && !fs.existsSync(uncTarget)) {
          return { ok: false, error: res.stderr || "SMB 挂载认证失败" };
        }
      }
      if (fs.existsSync(uncTarget)) {
        sysLog.info("SMB", `已连接共享 ${uncTarget}`);
        return { ok: true, localPath: uncTarget, name: displayName };
      }
      return { ok: false, error: "无法访问该 SMB 共享路径，请检查地址与权限" };
    }

    if (process.platform === "darwin") {
      fs.mkdirSync(spec.mountRootDir, { recursive: true });
      const safeFolder = `${host}_${share}`.replace(/[^a-zA-Z0-9._-]/g, "_");
      const mountPoint = path.join(spec.mountRootDir, safeFolder);
      fs.mkdirSync(mountPoint, { recursive: true });

      const mountedNow = runSync("/sbin/mount", []);
      if (!mountedNow.includes(mountPoint)) {
        const userPart = spec.username
          ? `${encodeURIComponent(spec.username)}${spec.password ? `:${encodeURIComponent(spec.password)}` : ""}@`
          : "guest:@";
        const smbURL = `//${userPart}${host}/${encodeURIComponent(share)}`;
        const res = await runAsync("/sbin/mount_smbfs", ["-o", "nobrowse", smbURL, mountPoint], 10000);
        if (!res.ok) {
          return { ok: false, error: res.stderr || "mount_smbfs 挂载失败，请检查账号密码" };
        }
      }

      const finalPath = subParts.length > 0 ? path.join(mountPoint, ...subParts) : mountPoint;
      sysLog.info("SMB", `已挂载 ${finalPath}`);
      return { ok: true, localPath: finalPath, name: displayName };
    }

    if (process.platform === "linux" && fs.existsSync("/usr/local/libexec/cora-mount-smb.sh")) {
      const cifsRes = await new Promise<{ ok: boolean; stdout: string; stderr: string }>((resolve) => {
        const child = execFile(
          "sudo",
          ["-n", "/usr/local/libexec/cora-mount-smb.sh", host, share],
          { encoding: "utf8", timeout: 12_000 },
          (err, stdout, stderr) => {
            resolve({ ok: !err, stdout: (stdout || "").trim(), stderr: (stderr || "").trim() });
          }
        );
        if (child.stdin) {
          child.stdin.write(`${spec.username || ""}\n${spec.password || ""}\n`);
          child.stdin.end();
        }
      });
      if (cifsRes.ok && cifsRes.stdout) {
        const mountBase = cifsRes.stdout.split(/\r?\n/).pop()?.trim() || "";
        if (mountBase && fs.existsSync(mountBase)) {
          const finalPath = subParts.length > 0 ? path.join(mountBase, ...subParts) : mountBase;
          sysLog.info("SMB", `已通过内核 CIFS 挂载 ${finalPath}`);
          return { ok: true, localPath: finalPath, name: displayName };
        }
      }
      sysLog.warn("SMB", `内核 CIFS 挂载回落至 gio: ${cifsRes.stderr || "unknown"}`);
    }

    if (process.platform === "linux" && hasCmd("gio")) {
      const targetSmb = `smb://${host}/${share}`;
      const res = await new Promise<{ ok: boolean; stdout: string; stderr: string }>((resolve) => {
        const child = execFile("gio", ["mount", targetSmb], { encoding: "utf8", timeout: 10000 }, (err, stdout, stderr) => {
          resolve({ ok: !err, stdout: (stdout || "").trim(), stderr: (stderr || "").trim() });
        });
        if (child.stdin) {
          if (spec.username) {
            child.stdin.write(`${spec.username}\nWORKGROUP\n${spec.password || ""}\n`);
          }
          child.stdin.end();
        }
      });
      const uid = typeof process.getuid === "function" ? process.getuid() : 1000;
      const gvfsBase = `/run/user/${uid}/gvfs/smb-share:server=${host},share=${share}`;
      const finalPath = subParts.length > 0 ? path.join(gvfsBase, ...subParts) : gvfsBase;
      if (res.ok || fs.existsSync(finalPath)) {
        sysLog.info("SMB", `已挂载 ${finalPath}`);
        return { ok: true, localPath: finalPath, name: displayName };
      }
      return { ok: false, error: res.stderr || "gio mount 挂载失败" };
    }

    return { ok: false, error: "当前平台不支持直接挂载 SMB" };
  }

  public getNetworkDiagnostics(): NetworkDiagnosticsInfo {
    const nets = os.networkInterfaces();
    const interfaces: Array<{ name: string; address: string; family: string }> = [];
    for (const [name, addrs] of Object.entries(nets)) {
      if (!addrs) continue;
      for (const a of addrs) {
        if (a.internal || a.address.startsWith("169.254.") || a.address.startsWith("fe80:")) continue;
        interfaces.push({ name, address: a.address, family: a.family });
      }
    }
    return {
      hostname: os.hostname(),
      dnsServers: dns.getServers(),
      interfaces
    };
  }

  private findActiveNmConnection(): string | null {
    if (process.platform !== "linux" || !hasCmd("nmcli")) return null;
    const raw = runSync("nmcli", ["-t", "-f", "NAME,TYPE,DEVICE", "connection", "show", "--active"], 2000);
    for (const line of raw.split(/\r?\n/)) {
      const [name, type, dev] = line.split(":");
      if (!name || !dev || dev === "lo" || name === "CoraOS-Setup") continue;
      if (/ethernet|wireless|wifi/i.test(type || "")) {
        return name;
      }
    }
    return null;
  }

  public getTvosAdminStatus(): TvosOsAdminStatus {
    const { isStandaloneOs, hostRole, isKioskSession, activeSlot } = detectCoraHostRole();

    let timezone = "Asia/Shanghai";
    try {
      if (process.platform === "linux" && fs.existsSync("/etc/timezone")) {
        const tz = fs.readFileSync("/etc/timezone", "utf8").trim();
        if (tz) timezone = tz;
      } else {
        timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || "Asia/Shanghai";
      }
    } catch {
      /* fallback */
    }

    const diag = this.getNetworkDiagnostics();
    let ipAddress = diag.interfaces[0]?.address || "";
    let prefixLength = 24;
    let gateway = "";
    let ipv4Method: "auto" | "manual" = "auto";
    let customDns: string[] = [];
    let sshEnabled = false;
    let webTermEnabled = false;
    const tunReady = process.platform === "linux" ? fs.existsSync("/dev/net/tun") : true;
    const activeConnection = this.findActiveNmConnection();

    if (process.platform === "linux") {
      const sshState = runSync("systemctl", ["is-active", "ssh.service"], 1200);
      sshEnabled = sshState === "active" || runSync("systemctl", ["is-active", "sshd.service"], 1200) === "active";
      webTermEnabled = runSync("systemctl", ["is-active", "cora-webterm.service"], 1000) === "active";

      if (activeConnection && hasCmd("nmcli")) {
        const methodRaw = runSync("nmcli", ["-g", "ipv4.method", "connection", "show", activeConnection], 1500);
        if (methodRaw === "manual") ipv4Method = "manual";

        const dnsRaw = runSync("nmcli", ["-g", "ipv4.dns", "connection", "show", activeConnection], 1500);
        customDns = parseDnsList(dnsRaw);

        const addrRaw = runSync("nmcli", ["-g", "IP4.ADDRESS", "connection", "show", activeConnection], 1500);
        const firstAddr = addrRaw.split(/[|\r\n]+/)[0]?.trim() || "";
        const m = firstAddr.match(/^(\d+\.\d+\.\d+\.\d+)\/(\d+)$/);
        if (m) {
          ipAddress = m[1];
          prefixLength = Number(m[2]) || 24;
        }
        const gwRaw = runSync("nmcli", ["-g", "IP4.GATEWAY", "connection", "show", activeConnection], 1500);
        const firstGw = gwRaw.split(/\r?\n/)[0]?.trim() || "";
        if (isValidIpv4(firstGw)) gateway = firstGw;
      }
    }

    return {
      isStandaloneOs,
      hostRole,
      isKioskSession,
      activeSlot,
      hostname: os.hostname().replace(/\.local$/, ""),
      timezone,
      sshEnabled,
      webTermEnabled,
      tunReady,
      ipv4Method,
      activeConnection,
      ipAddress,
      prefixLength,
      gateway,
      customDns
    };
  }

  public getHardwareSpecs(currentVersion?: string): HardwareSpecsInfo {
    if (!this.cachedStaticHw) {
      const cleanDmi = (raw: string): string => {
        const s = raw.replace(/\0/g, "").replace(/\s+/g, " ").trim();
        if (!s || /^(default string|to be filled.*|system product name|system manufacturer|unknown|none|not specified|o\.e\.m\.?|standard pc.*)$/i.test(s)) {
          return "";
        }
        return s;
      };
      const readTrim = (p: string): string => {
        try {
          return fs.existsSync(p) ? cleanDmi(fs.readFileSync(p, "utf8")) : "";
        } catch {
          return "";
        }
      };

      const cpus = os.cpus() || [];
      const cpuCores = cpus.length || 1;
      const cpuModel =
        (cpus[0]?.model || "").replace(/\s+/g, " ").trim() ||
        (process.arch === "arm64" ? "ARM64 Processor" : "x86_64 Processor");
      const arch = process.arch === "x64" ? "x86_64" : process.arch === "arm64" ? "ARM64" : process.arch;
      const kernelVersion = `${os.type()} ${os.release()}`;

      let deviceModel = "";
      let gpuModel = "";
      let osName = "";

      if (process.platform === "linux") {
        const vendor = readTrim("/sys/class/dmi/id/sys_vendor");
        const product = readTrim("/sys/class/dmi/id/product_name");
        const board = readTrim("/sys/class/dmi/id/board_name");
        const dtModel = readTrim("/sys/firmware/devicetree/base/model");
        if (vendor && product) {
          deviceModel = product.toLowerCase().startsWith(vendor.toLowerCase()) ? product : `${vendor} ${product}`;
        } else {
          deviceModel = product || dtModel || board || vendor || "Mini PC";
        }

        for (const card of ["card0", "card1"]) {
          const devPath = `/sys/class/drm/${card}/device`;
          if (!fs.existsSync(devPath)) continue;
          const udevOut = runSync("udevadm", ["info", "-q", "property", "-p", devPath], 1200);
          if (udevOut) {
            const mModel = udevOut.match(/^ID_MODEL_FROM_DATABASE=(.+)$/m);
            const mVendor = udevOut.match(/^ID_VENDOR_FROM_DATABASE=(.+)$/m);
            if (mModel?.[1]) {
              const rawM = mModel[1].trim();
              const rawV = (mVendor?.[1] || "").replace(/\s+Corporation$/i, "").trim();
              gpuModel = rawV && !rawM.toLowerCase().includes(rawV.toLowerCase().split(" ")[0]) ? `${rawV} ${rawM}` : rawM;
              break;
            }
          }
        }
        if (!gpuModel && hasCmd("lspci")) {
          const pci = runSync("lspci", [], 1200);
          const line = pci.split(/\r?\n/).find((l) => /VGA compatible controller|3D controller|Display controller/i.test(l));
          if (line) {
            gpuModel = line.replace(/^.*?(?:VGA compatible controller|3D controller|Display controller):\s*/i, "").replace(/\s*\(rev [^)]+\)\s*$/i, "").trim();
          }
        }
        if (!gpuModel) {
          const vendorHex = readTrim("/sys/class/drm/card0/device/vendor").toLowerCase();
          if (vendorHex === "0x8086") gpuModel = "Intel Graphics";
          else if (vendorHex === "0x1002") gpuModel = "AMD Radeon Graphics";
          else if (vendorHex === "0x10de") gpuModel = "NVIDIA Graphics";
          else gpuModel = "Integrated Graphics";
        }

        if (fs.existsSync("/etc/coraos-release")) {
          osName = currentVersion ? `CoraOS TVOS v${currentVersion}` : "CoraOS TVOS";
        } else if (fs.existsSync("/etc/os-release")) {
          try {
            const rel = fs.readFileSync("/etc/os-release", "utf8");
            const pm = rel.match(/^PRETTY_NAME=["']?([^"'\r\n]+)["']?/m);
            osName = pm?.[1]?.trim() || "Linux";
          } catch {
            osName = "Linux";
          }
        } else {
          osName = "Linux";
        }
      } else if (process.platform === "darwin") {
        deviceModel = runSync("sysctl", ["-n", "hw.model"], 1000) || "Mac";
        gpuModel = process.arch === "arm64" ? `${cpuModel} GPU` : "macOS Graphics";
        const ver = runSync("sw_vers", ["-productVersion"], 1000);
        osName = ver ? `macOS ${ver}` : `macOS ${os.release()}`;
      } else if (process.platform === "win32") {
        deviceModel =
          runSync("powershell", ["-NoProfile", "-Command", "(Get-CimInstance Win32_ComputerSystem).Model"], 2000) ||
          "Windows PC";
        gpuModel =
          runSync(
            "powershell",
            ["-NoProfile", "-Command", "(Get-CimInstance Win32_VideoController | Select-Object -First 1).Name"],
            2000
          ) || "DirectX Graphics";
        osName = `Windows (${os.release()})`;
      } else {
        deviceModel = os.hostname();
        gpuModel = "Integrated Graphics";
        osName = os.type();
      }

      this.cachedStaticHw = {
        deviceModel,
        cpuModel,
        cpuCores,
        gpuModel,
        osName,
        kernelVersion,
        arch
      };
    }

    const mem = this.getMemoryStats();
    return {
      ...this.cachedStaticHw,
      memoryTotalBytes: os.totalmem(),
      memoryAvailableBytes: Math.max(0, Math.round(mem.availableMB * 1024 * 1024)),
      uptimeSeconds: Math.floor(os.uptime())
    };
  }

  public async configureNetworkIp(spec: {
    mode: "auto" | "manual";
    ipAddress?: string;
    prefixLength?: number;
    gateway?: string;
    dns?: string;
  }): Promise<{ ok: boolean; message: string }> {
    if (!detectCoraHostRole().isStandaloneOs || !hasCmd("nmcli")) {
      return { ok: false, message: "仅独立 Linux TVOS 系统支持直接修改底层网络与 DNS 配置" };
    }
    const conn = this.findActiveNmConnection();
    if (!conn) {
      return { ok: false, message: "当前未检测到已连接的以太网或 Wi-Fi 接口" };
    }

    const rawDns = String(spec.dns || "").trim();
    const dnsList = parseDnsList(rawDns);
    if (rawDns && dnsList.length === 0) {
      return { ok: false, message: "请输入有效的 IPv4 DNS 地址（例如 223.5.5.5, 119.29.29.29）" };
    }
    const dnsArg = dnsList.join(" ");
    const ignoreAutoDns = dnsList.length > 0 ? "yes" : "no";

    let modArgs: string[];
    if (spec.mode === "manual") {
      const ip = String(spec.ipAddress || "").trim();
      const gw = String(spec.gateway || "").trim();
      const prefix = Math.max(8, Math.min(30, Math.round(Number(spec.prefixLength || 24) || 24)));
      if (!isValidIpv4(ip)) {
        return { ok: false, message: "请输入有效的静态 IPv4 地址（例如 192.168.1.50）" };
      }
      if (!isValidIpv4(gw)) {
        return { ok: false, message: "请输入有效的默认网关 IPv4 地址（例如 192.168.1.1）" };
      }
      modArgs = [
        "connection",
        "modify",
        conn,
        "ipv4.method",
        "manual",
        "ipv4.addresses",
        `${ip}/${prefix}`,
        "ipv4.gateway",
        gw,
        "ipv4.dns",
        dnsArg,
        "ipv4.ignore-auto-dns",
        ignoreAutoDns
      ];
    } else {
      modArgs = [
        "connection",
        "modify",
        conn,
        "ipv4.method",
        "auto",
        "ipv4.addresses",
        "",
        "ipv4.gateway",
        "",
        "ipv4.dns",
        dnsArg,
        "ipv4.ignore-auto-dns",
        ignoreAutoDns
      ];
    }

    const modRes = await runAsync("nmcli", modArgs, 8000);
    if (!modRes.ok) {
      return { ok: false, message: modRes.stderr || "修改 NetworkManager 配置失败" };
    }
    const upRes = await runAsync("nmcli", ["connection", "up", conn], 12_000);
    if (!upRes.ok) {
      return { ok: false, message: upRes.stderr || "应用新网络配置失败，请检查网关与 IP 是否冲突" };
    }
    sysLog.info("Network", `已更新 ${conn}: mode=${spec.mode}, dns=${dnsArg || "auto"}`);
    return {
      ok: true,
      message:
        spec.mode === "manual"
          ? `已切换静态 IP (${spec.ipAddress}) 并应用网关与 DNS`
          : dnsList.length > 0
            ? `已启用自定义 DNS (${dnsList.join(", ")})`
            : "已恢复 DHCP 自动获取 IP 与 DNS"
    };
  }

  public async ejectExternalDrive(mountPath: string): Promise<{ ok: boolean; message: string }> {
    const clean = String(mountPath || "").trim();
    if (isProtectedSystemMountPath(clean)) {
      return { ok: false, message: "拒绝卸载系统根目录" };
    }
    if (process.platform === "darwin") {
      const res = await runAsync("/usr/sbin/diskutil", ["unmount", clean], 8000);
      return res.ok ? { ok: true, message: "外接存储已安全弹出，可放心拔出" } : { ok: false, message: res.stderr || "弹出失败（请先停止播放该盘内影片）" };
    }
    if (process.platform === "linux") {
      if (clean.startsWith("/mnt/coraos-smb/") && fs.existsSync("/usr/local/libexec/cora-mount-smb.sh")) {
        const res = await runAsync("sudo", ["-n", "/usr/local/libexec/cora-mount-smb.sh", "--unmount", clean], 8000);
        if (res.ok) return { ok: true, message: "SMB 网络共享已安全断开" };
        return { ok: false, message: res.stderr || "断开 SMB 共享失败（请确认没有正在播放该共享中的文件）" };
      }
      const src = runSync("findmnt", ["-n", "-o", "SOURCE", clean], 2000);
      if (src.startsWith("/dev/") && hasCmd("udisksctl")) {
        const res = await runAsync("udisksctl", ["unmount", "-b", src], 8000);
        if (res.ok) return { ok: true, message: "外接存储已安全弹出，可放心拔出" };
      }
      if (hasCmd("gio") && clean.includes("/gvfs/")) {
        const res = await runAsync("gio", ["mount", "-u", clean], 6000);
        if (res.ok) return { ok: true, message: "共享目录已安全断开" };
      }
      const um = await runAsync("umount", [clean], 6000);
      if (um.ok) return { ok: true, message: "外接存储已安全弹出，可放心拔出" };
      return { ok: false, message: um.stderr || "卸载失败（请确认没有正在播放该盘中的文件）" };
    }
    if (process.platform === "win32") {
      if (clean.startsWith("\\\\")) {
        const m = clean.match(/^(\\\\[^\\]+\\[^\\]+)/);
        if (!m?.[1]) {
          return { ok: false, message: "无效的 Windows 网络共享路径" };
        }
        const res = await runAsync("net", ["use", m[1], "/delete", "/y"], 8000);
        return res.ok
          ? { ok: true, message: "SMB 网络共享已安全断开" }
          : { ok: false, message: res.stderr || "断开网络共享失败" };
      }
      if (/^[A-Za-z]:\\?$/.test(clean)) {
        const driveId = clean.slice(0, 2).toUpperCase();
        const typeRes = await runAsync(
          "powershell",
          ["-NoProfile", "-Command", `(Get-CimInstance Win32_LogicalDisk -Filter "DeviceID='${driveId}'").DriveType`],
          5000
        );
        if (typeRes.ok && typeRes.stdout.trim() === "4") {
          const netRes = await runAsync("net", ["use", driveId, "/delete", "/y"], 8000);
          return netRes.ok
            ? { ok: true, message: "SMB 网络共享已安全断开" }
            : { ok: false, message: netRes.stderr || "断开映射网络盘失败" };
        }
        const ejectRes = await runAsync(
          "powershell",
          [
            "-NoProfile",
            "-Command",
            `$sh = New-Object -ComObject Shell.Application; $item = $sh.Namespace(17).ParseName('${driveId}'); if ($null -eq $item) { exit 1 }; $item.InvokeVerb('Eject')`
          ],
          8000
        );
        return ejectRes.ok
          ? { ok: true, message: "外接存储已安全弹出，可放心拔出" }
          : { ok: false, message: ejectRes.stderr || "弹出失败（请先停止播放该盘内影片）" };
      }
    }
    return { ok: false, message: "请在当前桌面系统的资源管理器中安全弹出外接磁盘" };
  }

  public async runTvosAdminAction(spec: {
    action: "set_hostname" | "set_timezone" | "set_ssh" | "factory_reset";
    value?: string;
  }): Promise<{ ok: boolean; message: string }> {
    const helper = "/usr/local/libexec/cora-sysadmin.sh";
    if (process.platform !== "linux" || !fs.existsSync(helper)) {
      return { ok: false, message: "仅独立 Linux TVOS 系统镜像支持此底层管理操作" };
    }
    const val = String(spec.value || "").trim();
    let args: string[];
    if (spec.action === "set_hostname") {
      if (!/^[a-zA-Z0-9][a-zA-Z0-9-]{0,30}$/.test(val)) {
        return { ok: false, message: "主机名仅支持字母、数字与短横线（1–31 位）" };
      }
      args = ["-n", helper, "set-hostname", val];
    } else if (spec.action === "set_timezone") {
      if (!/^[A-Za-z0-9_+/-]+$/.test(val)) {
        return { ok: false, message: "无效的时区标识" };
      }
      args = ["-n", helper, "set-timezone", val];
    } else if (spec.action === "set_ssh") {
      args = ["-n", helper, "set-ssh", val === "on" ? "on" : "off"];
    } else if (spec.action === "factory_reset") {
      args = ["-n", helper, "factory-reset"];
    } else {
      return { ok: false, message: "不支持的系统管理动作" };
    }

    const res = await runAsync("sudo", args, 15_000);
    if (!res.ok) {
      return { ok: false, message: res.stderr || res.stdout || "执行系统管理操作失败" };
    }
    if (spec.action === "set_hostname") return { ok: true, message: `设备主机名已更新为 ${val} (${val}.local)` };
    if (spec.action === "set_timezone") return { ok: true, message: `系统时区已切换为 ${val}` };
    if (spec.action === "set_ssh") return { ok: true, message: val === "on" ? "SSH 远程维护服务已开启" : "SSH 远程维护服务已关闭" };
    return { ok: true, message: "已清空 /data 用户数据，主机正在重启进入首次开箱引导…" };
  }

  public setOpenAtLogin(enabled: boolean, mainJsPath?: string): boolean {
    try {
      const isPackaged = app.isPackaged || !mainJsPath;
      if (process.platform === "darwin") {
        const agentsDir = path.join(os.homedir(), "Library", "LaunchAgents");
        const plistPath = path.join(agentsDir, "com.coraos.crosshost.plist");
        const legacyPlistPath = path.join(agentsDir, "com.mactv.crosshost.plist");
        if (enabled) {
          fs.mkdirSync(agentsDir, { recursive: true });
          const programArgs = isPackaged
            ? `    <string>${process.execPath}</string>\n    <string>--tvos</string>`
            : `    <string>${process.execPath}</string>\n    <string>${mainJsPath}</string>\n    <string>--tvos</string>`;
          const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>com.coraos.crosshost</string>
  <key>ProgramArguments</key>
  <array>
${programArgs}
  </array>
  <key>RunAtLoad</key><true/>
</dict>
</plist>
`;
          fs.writeFileSync(plistPath, plist, "utf8");
          if (fs.existsSync(legacyPlistPath)) {
            fs.unlinkSync(legacyPlistPath);
          }
        } else {
          if (fs.existsSync(plistPath)) fs.unlinkSync(plistPath);
          if (fs.existsSync(legacyPlistPath)) fs.unlinkSync(legacyPlistPath);
        }
      }
      if (process.platform === "linux") {
        const autostartDir = path.join(os.homedir(), ".config", "autostart");
        const desktopFile = path.join(autostartDir, "coraos.desktop");
        if (enabled) {
          fs.mkdirSync(autostartDir, { recursive: true });
          const execBin = process.env.APPIMAGE || process.execPath;
          const execLine = isPackaged
            ? `Exec="${execBin}" --tvos`
            : `Exec="${execBin}" "${mainJsPath}" --tvos`;
          const desktop = [
            "[Desktop Entry]",
            "Type=Application",
            "Name=CoraOS",
            execLine,
            "X-GNOME-Autostart-enabled=true",
            "Terminal=false"
          ].join("\n");
          fs.writeFileSync(desktopFile, `${desktop}\n`, "utf8");
        } else if (fs.existsSync(desktopFile)) {
          fs.unlinkSync(desktopFile);
        }
        sysLog.info("Boot", `Linux 开机自启已${enabled ? "开启" : "关闭"}`);
        return enabled;
      }
      app.setLoginItemSettings({
        openAtLogin: enabled,
        args: isPackaged ? ["--tvos"] : [mainJsPath, "--tvos"]
      });
      sysLog.info("Boot", `开机自启已${enabled ? "开启" : "关闭"}`);
      return enabled;
    } catch (err) {
      sysLog.warn("Boot", `设置开机自启失败: ${(err as Error).message}`);
      return false;
    }
  }

  public getOpenAtLogin(): boolean {
    if (process.platform === "darwin") {
      const plistPath = path.join(os.homedir(), "Library", "LaunchAgents", "com.coraos.crosshost.plist");
      if (fs.existsSync(plistPath)) return true;
    }
    if (process.platform === "linux") {
      return fs.existsSync(path.join(os.homedir(), ".config", "autostart", "coraos.desktop"));
    }
    try {
      return app.getLoginItemSettings().openAtLogin;
    } catch {
      return false;
    }
  }

  public async checkGitUpdate(projectRoot: string): Promise<{
    currentCommit: string;
    branch: string;
    behindCount: number;
    hasUpdate: boolean;
    message: string;
  }> {
    const commit = runSync("git", ["-C", projectRoot, "rev-parse", "--short", "HEAD"]) || "release";
    const branch = runSync("git", ["-C", projectRoot, "rev-parse", "--abbrev-ref", "HEAD"]) || "main";
    const fetchRes = await runAsync("git", ["-C", projectRoot, "fetch", "--quiet"], 8000);
    if (!fetchRes.ok) {
      return {
        currentCommit: commit,
        branch,
        behindCount: 0,
        hasUpdate: false,
        message: "当前为离线或本地构建版本（未连接远端更新源）"
      };
    }
    const countRaw = runSync("git", ["-C", projectRoot, "rev-list", "--count", "HEAD..@{u}"]);
    const behind = Number(countRaw || "0") || 0;
    return {
      currentCommit: commit,
      branch,
      behindCount: behind,
      hasUpdate: behind > 0,
      message: behind > 0 ? `发现 ${behind} 个新版本提交可更新` : "当前已是最新版本"
    };
  }

  public async applyGitUpdate(projectRoot: string): Promise<{ ok: boolean; message: string }> {
    const pull = await runAsync("git", ["-C", projectRoot, "pull", "--ff-only"], 15000);
    if (!pull.ok) {
      return { ok: false, message: pull.stderr || "拉取代码更新失败" };
    }
    sysLog.info("OTA", `代码已拉取更新：${pull.stdout}`);
    return { ok: true, message: "更新已拉取完成，重启应用后生效" };
  }

  /**
   * 跨平台真实可用内存采样（对齐 macOS 活动监视器 / Linux MemAvailable / Windows GlobalMemoryStatusEx）：
   * Node 原生 `os.freemem()` 在 macOS 上只返回 `Pages free`（往往只有 200~500MB），忽略了数 GB 可瞬时回收的文件缓存；
   * 在 Linux 上只看 `MemFree` 而非 `/proc/meminfo` 的 `MemAvailable`。
   */
  public getMemoryStats(): OSMemoryStats {
    const now = Date.now();
    if (this.cachedMemStats) {
      if (process.platform === "darwin" && now - this.cachedMemAt > 4000 && !this.memRefreshInFlight) {
        this.refreshDarwinMemoryAsync();
      } else if (process.platform !== "darwin" && now - this.cachedMemAt < 4000) {
        return this.cachedMemStats;
      }
      if (process.platform === "darwin") {
        return this.cachedMemStats;
      }
    }

    const fresh = this.sampleMemorySync();
    this.cachedMemStats = fresh;
    this.cachedMemAt = now;
    return fresh;
  }

  private refreshDarwinMemoryAsync() {
    this.memRefreshInFlight = true;
    void Promise.all([
      runAsync("vm_stat", [], 1500),
      runAsync("sysctl", ["-n", "kern.memorystatus_vm_pressure_level"], 1500)
    ])
      .then(([vmRes, pressureRes]) => {
        if (vmRes.ok && vmRes.stdout) {
          this.cachedMemStats = this.parseDarwinMemory(vmRes.stdout, pressureRes.stdout);
          this.cachedMemAt = Date.now();
        }
      })
      .finally(() => {
        this.memRefreshInFlight = false;
      });
  }

  private sampleMemorySync(): OSMemoryStats {
    const totalBytes = os.totalmem();
    const totalMB = Math.round(totalBytes / (1024 * 1024));

    if (process.platform === "darwin") {
      const vmOut = runSync("vm_stat", [], 1500);
      if (vmOut) {
        const pressureOut = runSync("sysctl", ["-n", "kern.memorystatus_vm_pressure_level"], 1500);
        return this.parseDarwinMemory(vmOut, pressureOut);
      }
    }

    if (process.platform === "linux") {
      try {
        const raw = fs.readFileSync("/proc/meminfo", "utf8");
        const readKB = (key: string) => {
          const m = raw.match(new RegExp(`^${key}:\\s+(\\d+)\\s+kB`, "m"));
          return m ? Number(m[1]) : 0;
        };
        const memTotalKB = readKB("MemTotal") || totalMB * 1024;
        const memAvailableKB = readKB("MemAvailable");
        const memFreeKB = readKB("MemFree");
        const buffersKB = readKB("Buffers");
        const cachedKB = readKB("Cached") + readKB("SReclaimable");
        const availKB = memAvailableKB > 0 ? memAvailableKB : memFreeKB + buffersKB + cachedKB;
        const tMB = Math.round(memTotalKB / 1024);
        const availableMB = Math.max(0, Math.min(tMB, Math.round(availKB / 1024)));
        const usedMB = Math.max(0, tMB - availableMB);
        return {
          availableMB,
          totalMB: tMB,
          usedMB,
          cachedMB: Math.round((buffersKB + cachedKB) / 1024),
          pressureCritical: availableMB < 512 || (tMB > 0 && availableMB / tMB < 0.06)
        };
      } catch {
        /* fallback to os.freemem */
      }
    }

    const freeMB = Math.round(os.freemem() / (1024 * 1024));
    return {
      availableMB: freeMB,
      totalMB,
      usedMB: Math.max(0, totalMB - freeMB),
      pressureCritical: freeMB < 512 || (totalMB > 0 && freeMB / totalMB < 0.06)
    };
  }

  private parseDarwinMemory(vmOut: string, pressureOut: string): OSMemoryStats {
    const totalBytes = os.totalmem();
    const totalMB = Math.round(totalBytes / (1024 * 1024));
    const pageMatch = vmOut.match(/page size of (\d+) bytes/);
    const pageSize = pageMatch ? Number(pageMatch[1]) : process.arch === "arm64" ? 16384 : 4096;

    const readPages = (label: string) => {
      const m = vmOut.match(new RegExp(`${label}:\\s+(\\d+)\\.`));
      return m ? Number(m[1]) : 0;
    };

    const free = readPages("Pages free");
    const speculative = readPages("Pages speculative");
    const wired = readPages("Pages wired down");
    const purgeable = readPages("Pages purgeable");
    const fileBacked = readPages("File-backed pages");
    const anon = readPages("Anonymous pages");
    const compressor = readPages("Pages occupied by compressor");

    // 对齐 macOS Activity Monitor 内存公式：
    // App Memory = Anonymous - Purgeable；Used = App + Wired + Compressed；其余(空闲 + 文件缓存 + 可清除)均为系统可用内存
    const appBytes = Math.max(0, anon - purgeable) * pageSize;
    const wiredBytes = wired * pageSize;
    const compressedBytes = compressor * pageSize;
    const usedBytes = Math.min(totalBytes, appBytes + wiredBytes + compressedBytes);
    const reclaimableBytes = (free + speculative + fileBacked + purgeable) * pageSize;
    const availableBytes = Math.max(0, Math.min(totalBytes, Math.max(reclaimableBytes, totalBytes - usedBytes)));

    const availableMB = Math.round(availableBytes / (1024 * 1024));
    const usedMB = Math.round(usedBytes / (1024 * 1024));
    const cachedMB = Math.round((fileBacked + purgeable) * pageSize / (1024 * 1024));
    const pressureLevel = Number(pressureOut.trim()) || 1;
    // kern.memorystatus_vm_pressure_level: 1=正常, 2=警告(Warn), 4=紧急(Critical)
    const pressureCritical = pressureLevel >= 4 || availableMB < 512;

    return {
      availableMB,
      totalMB,
      usedMB,
      cachedMB,
      pressureCritical
    };
  }
}
