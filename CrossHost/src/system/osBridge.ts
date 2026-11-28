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

export class OSBridge {
  private sleepBlockerId: number | null = null;
  public audioPassthrough = true;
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

  public toggleMute(): boolean {
    const cur = this.getSystemAudio();
    const nextMuted = !cur.muted;
    if (process.platform === "darwin") {
      void runAsync("osascript", ["-e", `set volume output muted ${nextMuted}`]);
    } else if (process.platform === "win32") {
      const mFlag = nextMuted ? "true" : "false";
      const ps = `Add-Type -TypeDefinition 'using System;using System.Runtime.InteropServices;[Guid("5CDF2C82-841E-4546-9722-0CF74078229A"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]public interface IAudioEndpointVolume{int f0();int f1();int f2();int f3();int f4();int f5();int f6();int f7();int f8();int SetMute([MarshalAs(UnmanagedType.Bool)] bool b,ref Guid g);}[Guid("D666063F-1587-4E43-81F1-B948E807363F"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]public interface IMMDevice{int Activate(ref Guid iid,int c,IntPtr p,[MarshalAs(UnmanagedType.IUnknown)] out object o);}[Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]public interface IMMDeviceEnumerator{int f0();int GetDefaultAudioEndpoint(int d,int r,out IMMDevice dev);}[ComImport,Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]public class MMD{}public class M{public static void Set(bool m){var e=(IMMDeviceEnumerator)(new MMD());IMMDevice d;e.GetDefaultAudioEndpoint(0,1,out d);Guid g=typeof(IAudioEndpointVolume).GUID;object o;d.Activate(ref g,23,IntPtr.Zero,out o);Guid z=Guid.Empty;((IAudioEndpointVolume)o).SetMute(m,ref z);}}' -ErrorAction SilentlyContinue;[M]::Set($${mFlag})`;
      void runAsync("powershell", ["-NoProfile", "-Command", ps], 3500);
    } else if (process.platform === "linux") {
      if (hasCmd("wpctl")) void runAsync("wpctl", ["set-mute", "@DEFAULT_AUDIO_SINK@", "toggle"]);
      else if (hasCmd("pactl")) void runAsync("pactl", ["set-sink-mute", "@DEFAULT_AUDIO_SINK@", "toggle"]);
    }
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

  public async selectAudioDevice(id: string): Promise<boolean> {
    if (!id || id === "auto") return true;
    if (process.platform === "linux" && hasCmd("pactl")) {
      const sinkName = id.replace(/^(pulse|pipewire)\//, "");
      if (!sinkName.startsWith("alsa/")) {
        const res = await runAsync("pactl", ["set-default-sink", sinkName]);
        return res.ok;
      }
      return true;
    }
    if (process.platform === "darwin" && !id.includes("/")) {
      const sas = resolveBin("SwitchAudioSource");
      if (sas) {
        const res = await runAsync(sas, ["-s", id, "-t", "output"]);
        return res.ok;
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
      const args = ["dev", "wifi", "connect", cleanSsid];
      if (password) args.push("password", password);
      const res = await runAsync("nmcli", args, 15000);
      return res.ok ? { ok: true } : { ok: false, error: res.stderr || "Wi-Fi 连接失败" };
    }
    return { ok: false, error: "当前系统不支持直接接管 Wi-Fi" };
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
      const roots = [`/run/media/${user}`, `/media/${user}`, "/media", "/mnt"];
      const seen = new Set<string>();
      for (const r of roots) {
        if (!fs.existsSync(r)) continue;
        try {
          for (const name of fs.readdirSync(r)) {
            const full = path.join(r, name);
            if (seen.has(full)) continue;
            seen.add(full);
            if (!fs.statSync(full).isDirectory()) continue;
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
