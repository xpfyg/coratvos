import { execFile, execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { screen } from "electron";
import { sysLog } from "./systemLogger";

export interface DisplayModeInfo {
  id: string;
  width: number;
  height: number;
  refreshHz: number;
  label: string;
  active: boolean;
}

export function parseWlrRandrOutput(stdout: string): { outputName: string | null; modes: DisplayModeInfo[] } {
  const modes: DisplayModeInfo[] = [];
  const seen = new Set<string>();
  let firstOutput: string | null = null;
  let currentOutput: string | null = null;

  for (const line of String(stdout || "").split(/\r?\n/)) {
    const outMatch = line.match(/^([A-Za-z0-9._-]+)\s+"/);
    if (outMatch) {
      currentOutput = outMatch[1];
      if (!firstOutput) firstOutput = currentOutput;
      continue;
    }
    if (!currentOutput || currentOutput !== firstOutput) continue;
    const m = line.match(/^\s*(\d+)x(\d+)\s+px,\s+([\d.]+)\s+Hz(.*)$/);
    if (!m) continue;
    const width = Number(m[1]);
    const height = Number(m[2]);
    const refreshHz = Math.round(Number(m[3]) * 100) / 100;
    if (width < 1280) continue;
    const id = `${width}x${height}@${refreshHz.toFixed(2)}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const hzLabel =
      Math.abs(refreshHz - Math.round(refreshHz)) < 0.05 ? `${Math.round(refreshHz)}Hz` : `${refreshHz.toFixed(2)}Hz`;
    modes.push({
      id,
      width,
      height,
      refreshHz,
      label: `${width}×${height} @ ${hzLabel}`,
      active: m[4].includes("current")
    });
  }

  return { outputName: firstOutput, modes };
}

const DARWIN_DISPLAY_SWIFT = `
import AppKit
import CoreGraphics
import Foundation

struct ModeOut: Encodable {
  let id: String
  let width: Int
  let height: Int
  let refreshHz: Double
  let label: String
  let active: Bool
}

struct ScreenIdxOut: Encodable {
  let id: UInt32
  let index: Int
  let scale: Double
}

let args = CommandLine.arguments
if args.count >= 2 && args[1] == "screens" {
  var list: [ScreenIdxOut] = []
  for (idx, s) in NSScreen.screens.enumerated() {
    let num = (s.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?.uint32Value ?? 0
    list.append(ScreenIdxOut(id: num, index: idx, scale: Double(s.backingScaleFactor)))
  }
  if let data = try? JSONEncoder().encode(list), let json = String(data: data, encoding: .utf8) {
    print(json)
  } else {
    print("[]")
  }
  exit(0)
}

let mainId = CGMainDisplayID()
let curMode = CGDisplayCopyDisplayMode(mainId)
let curW = curMode?.width ?? 0
let curH = curMode?.height ?? 0
let curHz = curMode?.refreshRate ?? 60.0

if args.count >= 5 && args[1] == "set" {
  let tw = Int(args[2]) ?? 0
  let th = Int(args[3]) ?? 0
  let thz = Double(args[4]) ?? 60.0
  let opts: CFDictionary = [kCGDisplayShowDuplicateLowResolutionModes: kCFBooleanFalse] as CFDictionary
  let all = (CGDisplayCopyAllDisplayModes(mainId, opts) as? [CGDisplayMode]) ?? []
  let candidates = all.filter { $0.width == tw && $0.height == th }
  if let target = candidates.min(by: { abs($0.refreshRate - thz) < abs($1.refreshRate - thz) }) {
    var cfg: CGDisplayConfigRef?
    if CGBeginDisplayConfiguration(&cfg) == .success {
      CGConfigureDisplayWithDisplayMode(cfg, mainId, target, nil)
      let err = CGCompleteDisplayConfiguration(cfg, .forSession)
      print(err == .success ? "{\\"ok\\":true}" : "{\\"ok\\":false}")
      exit(err == .success ? 0 : 1)
    }
  }
  print("{\\"ok\\":false}")
  exit(1)
}

let opts: CFDictionary = [kCGDisplayShowDuplicateLowResolutionModes: kCFBooleanFalse] as CFDictionary
let all = (CGDisplayCopyAllDisplayModes(mainId, opts) as? [CGDisplayMode]) ?? []
var seen = Set<String>()
var out: [ModeOut] = []

for m in all {
  let w = m.width
  let h = m.height
  let hz = m.refreshRate > 0 ? m.refreshRate : 60.0
  if w < 1280 || h < 720 { continue }
  let roundedHz = (hz * 100).rounded() / 100
  let key = "\\(w)x\\(h)@\\(String(format: "%.2f", roundedHz))"
  if seen.contains(key) { continue }
  seen.insert(key)
  let active = (w == curW && h == curH && abs(hz - curHz) < 0.35)
  let hzLabel = abs(roundedHz - roundedHz.rounded()) < 0.05 ? "\\(Int(roundedHz.rounded()))Hz" : String(format: "%.2fHz", roundedHz)
  out.append(ModeOut(id: key, width: w, height: h, refreshHz: roundedHz, label: "\\(w)×\\(h) @ \\(hzLabel)", active: active))
}

out.sort {
  if $0.width * $0.height != $1.width * $1.height {
    return $0.width * $0.height > $1.width * $1.height
  }
  return $0.refreshHz > $1.refreshHz
}

if let data = try? JSONEncoder().encode(out), let json = String(data: data, encoding: .utf8) {
  print(json)
} else {
  print("[]")
}
`;

function runAsync(cmd: string, args: string[], timeout = 6000): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(cmd, args, { encoding: "utf8", timeout }, (err, stdout, stderr) => {
      resolve({ ok: !err, stdout: (stdout || "").trim(), stderr: (stderr || "").trim() });
    });
  });
}

export class DisplayBridge {
  private darwinHelperBin: string | null = null;
  private darwinScreenMap = new Map<number, { index: number; scale: number }>();
  private savedDesktopMode: DisplayModeInfo | null = null;
  private winHdrToggled = false;

  constructor(private readonly cacheDir: string) {
    fs.mkdirSync(this.cacheDir, { recursive: true });
    if (process.platform === "darwin") {
      this.refreshDarwinScreenMap();
    }
  }

  /**
   * 刷新 macOS `CGDirectDisplayID (NSScreenNumber) -> NSScreen.screens 下标` 映射表。
   * Electron 的 `screen.getAllDisplays()` 按硬件 DisplayID 排序（内建屏常为 0），
   * 而 `mpv --screen=<idx>` 按 AppKit `NSScreen.screens` 排序（主菜单栏屏恒为 0）。
   * 外接拓展显示器或热插拔时直接读取 `NSScreen.screens` 可彻底消除跨屏错位与 DPI 误判。
   */
  public refreshDarwinScreenMap(): void {
    if (process.platform !== "darwin") return;
    const bin = this.ensureDarwinHelper();
    if (!bin) return;
    try {
      const out = execFileSync(bin, ["screens"], { encoding: "utf8", timeout: 2500 }).trim();
      const parsed = JSON.parse(out) as Array<{ id: number; index: number; scale: number }>;
      if (Array.isArray(parsed) && parsed.length > 0) {
        this.darwinScreenMap.clear();
        for (const item of parsed) {
          this.darwinScreenMap.set(Number(item.id), { index: Number(item.index), scale: Number(item.scale) });
        }
      }
    } catch {
      /* fallback to geometric primary-first order */
    }
  }

  public resolveDarwinScreen(displayId: number): { index: number; scale?: number } | null {
    if (process.platform !== "darwin") return null;
    if (!this.darwinScreenMap.has(displayId)) {
      this.refreshDarwinScreenMap();
    }
    return this.darwinScreenMap.get(displayId) ?? null;
  }

  private ensureDarwinHelper(): string | null {
    if (process.platform !== "darwin") return null;
    if (this.darwinHelperBin && fs.existsSync(this.darwinHelperBin)) return this.darwinHelperBin;
    if (!fs.existsSync("/usr/bin/swiftc")) return null;

    const binPath = path.join(this.cacheDir, "coraos-display-helper");
    const srcPath = path.join(this.cacheDir, "coraos-display-helper.swift");
    try {
      const existingSrc = fs.existsSync(srcPath) ? fs.readFileSync(srcPath, "utf8") : "";
      if (!fs.existsSync(binPath) || existingSrc !== DARWIN_DISPLAY_SWIFT) {
        fs.writeFileSync(srcPath, DARWIN_DISPLAY_SWIFT, "utf8");
        execFileSync("/usr/bin/swiftc", [srcPath, "-O", "-o", binPath], { timeout: 25000 });
      }
      this.darwinHelperBin = binPath;
      return binPath;
    } catch (err) {
      sysLog.warn("Display", `CoreGraphics helper 编译回落: ${(err as Error).message}`);
      return null;
    }
  }

  public async listModes(): Promise<DisplayModeInfo[]> {
    if (process.platform === "darwin") {
      const bin = this.ensureDarwinHelper();
      if (bin) {
        const res = await runAsync(bin, ["list"]);
        if (res.ok && res.stdout.startsWith("[")) {
          try {
            return JSON.parse(res.stdout) as DisplayModeInfo[];
          } catch {
            /* fallback below */
          }
        }
      }
    } else if (process.platform === "win32") {
      const ps = `
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class DispHelper {
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Ansi)]
  public struct DEVMODE {
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst=32)] public string dmDeviceName;
    public short dmSpecVersion; public short dmDriverVersion; public short dmSize; public short dmDriverExtra;
    public int dmFields; public int dmPositionX; public int dmPositionY; public int dmDisplayOrientation;
    public int dmDisplayFixedOutput; public short dmColor; public short dmDuplex; public short dmYResolution;
    public short dmTTOption; public short dmCollate;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst=32)] public string dmFormName;
    public short dmLogPixels; public int dmBitsPerPel; public int dmPelsWidth; public int dmPelsHeight;
    public int dmDisplayFlags; public int dmDisplayFrequency;
  }
  [DllImport("user32.dll")] public static extern bool EnumDisplaySettings(string lpszDeviceName, int iModeNum, ref DEVMODE lpDevMode);
}
"@
$cur = New-Object DispHelper+DEVMODE
$cur.dmSize = [System.Runtime.InteropServices.Marshal]::SizeOf($cur)
[DispHelper]::EnumDisplaySettings($null, -1, [ref]$cur) | Out-Null
$dm = New-Object DispHelper+DEVMODE
$dm.dmSize = [System.Runtime.InteropServices.Marshal]::SizeOf($dm)
$seen = @{}
$list = @()
$i = 0
while ([DispHelper]::EnumDisplaySettings($null, $i, [ref]$dm)) {
  if ($dm.dmBitsPerPel -eq 32 -and $dm.dmPelsWidth -ge 1280) {
    $k = "$($dm.dmPelsWidth)x$($dm.dmPelsHeight)@$($dm.dmDisplayFrequency)"
    if (-not $seen.ContainsKey($k)) {
      $seen[$k] = $true
      $act = ($dm.dmPelsWidth -eq $cur.dmPelsWidth -and $dm.dmPelsHeight -eq $cur.dmPelsHeight -and $dm.dmDisplayFrequency -eq $cur.dmDisplayFrequency)
      $list += [PSCustomObject]@{ id=$k; width=$dm.dmPelsWidth; height=$dm.dmPelsHeight; refreshHz=$dm.dmDisplayFrequency; label="$($dm.dmPelsWidth)×$($dm.dmPelsHeight) @ $($dm.dmDisplayFrequency)Hz"; active=$act }
    }
  }
  $i++
}
$list | Sort-Object -Property @{Expression={$_.width * $_.height}; Descending=$true}, @{Expression={$_.refreshHz}; Descending=$true} | ConvertTo-Json -Compress
`;
      const res = await runAsync("powershell", ["-NoProfile", "-Command", ps], 6000);
      if (res.ok && res.stdout) {
        try {
          const parsed = JSON.parse(res.stdout) as DisplayModeInfo | DisplayModeInfo[];
          return Array.isArray(parsed) ? parsed : [parsed];
        } catch {
          /* fallback */
        }
      }
    } else if (process.platform === "linux") {
      const wlr = await runAsync("wlr-randr", []);
      if (wlr.ok && wlr.stdout) {
        const parsed = parseWlrRandrOutput(wlr.stdout);
        if (parsed.modes.length > 0) return parsed.modes;
      }
      const xrandr = await runAsync("xrandr", ["--query"]);
      if (xrandr.ok && xrandr.stdout) {
        const out: DisplayModeInfo[] = [];
        const seen = new Set<string>();
        let inConnected = false;
        for (const line of xrandr.stdout.split(/\r?\n/)) {
          if (/^\S+\s+connected/i.test(line)) {
            inConnected = true;
            continue;
          }
          if (/^\S+\s+disconnected/i.test(line)) {
            inConnected = false;
            continue;
          }
          if (!inConnected) continue;
          const m = line.match(/^\s+(\d+)x(\d+)\s+(.+)$/);
          if (!m) continue;
          const width = Number(m[1]);
          const height = Number(m[2]);
          if (width < 1280) continue;
          const rateTokens = m[3].trim().split(/\s+/);
          for (const tok of rateTokens) {
            const active = tok.includes("*");
            const hz = Number(tok.replace(/[*+]/g, ""));
            if (!Number.isFinite(hz) || hz <= 0) continue;
            const refreshHz = Math.round(hz * 100) / 100;
            const id = `${width}x${height}@${refreshHz.toFixed(2)}`;
            if (seen.has(id)) continue;
            seen.add(id);
            out.push({
              id,
              width,
              height,
              refreshHz,
              label: `${width}×${height} @ ${Math.round(refreshHz)}Hz`,
              active
            });
          }
        }
        if (out.length > 0) return out;
      }
    }

    const disp = screen.getPrimaryDisplay();
    const w = Math.round(disp.size.width * disp.scaleFactor);
    const h = Math.round(disp.size.height * disp.scaleFactor);
    const hz = disp.displayFrequency || 60;
    return [
      {
        id: `${w}x${h}@${hz}`,
        width: w,
        height: h,
        refreshHz: hz,
        label: `${w}×${h} @ ${hz}Hz`,
        active: true
      }
    ];
  }

  public async setMode(width: number, height: number, refreshHz: number): Promise<boolean> {
    if (process.platform === "darwin") {
      const bin = this.ensureDarwinHelper();
      if (bin) {
        const res = await runAsync(bin, ["set", String(width), String(height), String(refreshHz)]);
        if (res.ok) sysLog.info("Display", `已切换显示模式 ${width}×${height} @ ${refreshHz}Hz`);
        return res.ok;
      }
      return false;
    }

    if (process.platform === "win32") {
      const ps = `
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class DispSet {
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Ansi)]
  public struct DEVMODE {
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst=32)] public string dmDeviceName;
    public short dmSpecVersion; public short dmDriverVersion; public short dmSize; public short dmDriverExtra;
    public int dmFields; public int dmPositionX; public int dmPositionY; public int dmDisplayOrientation;
    public int dmDisplayFixedOutput; public short dmColor; public short dmDuplex; public short dmYResolution;
    public short dmTTOption; public short dmCollate;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst=32)] public string dmFormName;
    public short dmLogPixels; public int dmBitsPerPel; public int dmPelsWidth; public int dmPelsHeight;
    public int dmDisplayFlags; public int dmDisplayFrequency;
  }
  [DllImport("user32.dll")] public static extern bool EnumDisplaySettings(string lpszDeviceName, int iModeNum, ref DEVMODE lpDevMode);
  [DllImport("user32.dll")] public static extern int ChangeDisplaySettingsEx(string lpszDeviceName, ref DEVMODE lpDevMode, IntPtr hwnd, int dwflags, IntPtr lParam);
}
"@
$dm = New-Object DispSet+DEVMODE
$dm.dmSize = [System.Runtime.InteropServices.Marshal]::SizeOf($dm)
[DispSet]::EnumDisplaySettings($null, -1, [ref]$dm) | Out-Null
$dm.dmPelsWidth = ${Math.round(width)}
$dm.dmPelsHeight = ${Math.round(height)}
$dm.dmDisplayFrequency = ${Math.round(refreshHz)}
$dm.dmFields = 0x580000
$rc = [DispSet]::ChangeDisplaySettingsEx($null, [ref]$dm, [IntPtr]::Zero, 0, [IntPtr]::Zero)
exit $(if ($rc -eq 0) { 0 } else { 1 })
`;
      const res = await runAsync("powershell", ["-NoProfile", "-Command", ps], 6000);
      if (res.ok) sysLog.info("Display", `已切换显示模式 ${width}×${height} @ ${refreshHz}Hz`);
      return res.ok;
    }

    if (process.platform === "linux") {
      const wlrQuery = await runAsync("wlr-randr", []);
      const parsedWlr = wlrQuery.ok && wlrQuery.stdout ? parseWlrRandrOutput(wlrQuery.stdout) : null;
      if (parsedWlr?.outputName) {
        const res = await runAsync("wlr-randr", [
          "--output",
          parsedWlr.outputName,
          "--mode",
          `${width}x${height}@${refreshHz}Hz`
        ]);
        if (res.ok) return true;
        const roundedRes = await runAsync("wlr-randr", [
          "--output",
          parsedWlr.outputName,
          "--mode",
          `${width}x${height}@${Math.round(refreshHz)}Hz`
        ]);
        if (roundedRes.ok) return true;
      }
      const xq = await runAsync("xrandr", ["--query"]);
      const connMatch = xq.stdout.match(/^(\S+)\s+connected/im);
      if (connMatch) {
        const xr = await runAsync("xrandr", [
          "--output",
          connMatch[1],
          "--mode",
          `${width}x${height}`,
          "--rate",
          String(refreshHz)
        ]);
        return xr.ok;
      }
      return false;
    }

    return false;
  }

  private async toggleWindowsHDR(): Promise<boolean> {
    if (process.platform !== "win32") return false;
    const ps = `
Add-Type @"
using System.Runtime.InteropServices;
public class KeySim {
  [DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, int dwFlags, int dwExtraInfo);
}
"@
[KeySim]::keybd_event(0x5B, 0, 0, 0)
[KeySim]::keybd_event(0x12, 0, 0, 0)
[KeySim]::keybd_event(0x42, 0, 0, 0)
Start-Sleep -Milliseconds 60
[KeySim]::keybd_event(0x42, 0, 2, 0)
[KeySim]::keybd_event(0x12, 0, 2, 0)
[KeySim]::keybd_event(0x5B, 0, 2, 0)
`;
    const res = await runAsync("powershell", ["-NoProfile", "-Command", ps], 4000);
    return res.ok;
  }

  public async enterVideoMode(spec: {
    fps: number;
    isHdr: boolean;
    matchFrameRate: boolean;
    matchDynamicRange: boolean;
  }) {
    if (spec.matchFrameRate && spec.fps > 10) {
      const modes = await this.listModes();
      const active = modes.find((m) => m.active) || modes[0];
      if (active) {
        const sameRes = modes.filter((m) => m.width === active.width && m.height === active.height);
        const candidates = sameRes.length > 0 ? sameRes : modes;
        // 查找最贴近片源帧率（或整数倍如 24->24/48/120, 25->25/50）的刷新率
        const best = candidates.reduce((prev, cur) => {
          const prevDiff = Math.abs(prev.refreshHz - spec.fps);
          const curDiff = Math.abs(cur.refreshHz - spec.fps);
          return curDiff < prevDiff ? cur : prev;
        });

        if (Math.abs(best.refreshHz - active.refreshHz) >= 1 && Math.abs(best.refreshHz - spec.fps) < 2.5) {
          if (!this.savedDesktopMode) this.savedDesktopMode = active;
          await this.setMode(best.width, best.height, best.refreshHz);
          sysLog.info("Display", `匹配片源帧率 ${spec.fps.toFixed(3)}fps -> ${best.label}`);
        }
      }
    }

    if (spec.matchDynamicRange && spec.isHdr && process.platform === "win32" && !this.winHdrToggled) {
      if (await this.toggleWindowsHDR()) {
        this.winHdrToggled = true;
        sysLog.info("Display", "检测到 HDR 片源，已触发 Windows HDR 模式");
      }
    }
  }

  public async restoreDesktopMode() {
    if (this.savedDesktopMode) {
      const prev = this.savedDesktopMode;
      this.savedDesktopMode = null;
      await this.setMode(prev.width, prev.height, prev.refreshHz);
      sysLog.info("Display", `已恢复桌面刷新率 ${prev.label}`);
    }
    if (this.winHdrToggled && process.platform === "win32") {
      this.winHdrToggled = false;
      await this.toggleWindowsHDR();
      sysLog.info("Display", "已恢复 Windows SDR 桌面模式");
    }
  }
}
