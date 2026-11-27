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

function hasCmd(cmd: string): boolean {
  const probe = process.platform === "win32" ? "where" : "which";
  return !!runSync(probe, [cmd], 800);
}

export class OSBridge {
  private sleepBlockerId: number | null = null;
  public audioPassthrough = true;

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
    } else if (process.platform === "linux") {
      if (hasCmd("wpctl")) void runAsync("wpctl", ["set-mute", "@DEFAULT_AUDIO_SINK@", "toggle"]);
      else if (hasCmd("pactl")) void runAsync("pactl", ["set-sink-mute", "@DEFAULT_SINK@", "toggle"]);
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
    if (process.platform === "darwin" && hasCmd("SwitchAudioSource")) {
      const cur = runSync("SwitchAudioSource", ["-c", "-t", "output"]);
      const all = runSync("SwitchAudioSource", ["-a", "-t", "output"]);
      return all
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean)
        .map((name) => ({ id: name, name, active: name === cur }));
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
    if (process.platform === "darwin" && hasCmd("SwitchAudioSource") && !id.includes("/")) {
      const res = await runAsync("SwitchAudioSource", ["-s", id, "-t", "output"]);
      return res.ok;
    }
    return true;
  }

  public getWifiState() {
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

  public async scanWifi() {
    if (process.platform === "linux" && hasCmd("nmcli")) {
      await runAsync("nmcli", ["dev", "wifi", "rescan"]);
    }
    return this.getWifiState();
  }

  public async connectWifi(ssid: string, password = ""): Promise<{ ok: boolean; error?: string }> {
    if (process.platform !== "linux" || !hasCmd("nmcli")) {
      return { ok: false, error: "当前系统不支持直接接管 Wi-Fi" };
    }
    const args = ["dev", "wifi", "connect", ssid];
    if (password) args.push("password", password);
    const res = await runAsync("nmcli", args, 15000);
    return res.ok ? { ok: true } : { ok: false, error: res.stderr || "Wi-Fi 连接失败" };
  }

  public getBluetoothState() {
    if (process.platform === "linux" && hasCmd("bluetoothctl")) {
      const raw = runSync("bluetoothctl", ["devices"]);
      const pairedRaw = runSync("bluetoothctl", ["devices", "Connected"]);
      const devices = raw
        .split(/\r?\n/)
        .map((line) => line.match(/^Device\s+([0-9A-F:]+)\s+(.+)$/i))
        .filter((m): m is RegExpMatchArray => !!m)
        .map((m) => ({
          mac: m[1],
          name: m[2].trim(),
          paired: true,
          connected: pairedRaw.includes(m[1])
        }));
      return { supported: true, devices };
    }
    return { supported: false, devices: [] };
  }

  public async scanBluetooth() {
    if (process.platform === "linux" && hasCmd("bluetoothctl")) {
      await runAsync("bluetoothctl", ["--timeout", "4", "scan", "on"], 6000);
    }
    return this.getBluetoothState();
  }

  public async pairBluetooth(
    mac: string,
    action: "connect" | "disconnect"
  ): Promise<{ ok: boolean; error?: string }> {
    if (process.platform !== "linux" || !hasCmd("bluetoothctl")) {
      return { ok: false, error: "仅 Linux TVOS 支持内置蓝牙控制" };
    }
    if (action === "connect") {
      await runAsync("bluetoothctl", ["pair", mac], 10000);
      await runAsync("bluetoothctl", ["trust", mac], 4000);
      const res = await runAsync("bluetoothctl", ["connect", mac], 10000);
      return res.ok ? { ok: true } : { ok: false, error: res.stderr || "蓝牙连接失败" };
    }
    const res = await runAsync("bluetoothctl", ["disconnect", mac], 5000);
    return res.ok ? { ok: true } : { ok: false, error: res.stderr || "断开失败" };
  }

  public async powerAction(action: "sleep" | "reboot" | "poweroff"): Promise<boolean> {
    if (process.platform === "darwin") {
      if (action === "sleep") {
        await runAsync("pmset", ["sleepnow"]);
        return true;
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
    if (process.platform === "linux" && hasCmd("systemctl")) {
      const cmd = action === "sleep" ? "suspend" : action;
      const res = await runAsync("systemctl", [cmd]);
      return res.ok;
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
      const res = await runAsync("gio", ["mount", `smb://${host}/${share}`], 10000);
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

  public setOpenAtLogin(enabled: boolean, mainJsPath: string): boolean {
    try {
      if (process.platform === "darwin") {
        const agentsDir = path.join(os.homedir(), "Library", "LaunchAgents");
        const plistPath = path.join(agentsDir, "com.coraos.crosshost.plist");
        const legacyPlistPath = path.join(agentsDir, "com.mactv.crosshost.plist");
        if (enabled) {
          fs.mkdirSync(agentsDir, { recursive: true });
          const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>com.coraos.crosshost</string>
  <key>ProgramArguments</key>
  <array>
    <string>${process.execPath}</string>
    <string>${mainJsPath}</string>
    <string>--tvos</string>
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
      app.setLoginItemSettings({
        openAtLogin: enabled,
        args: [mainJsPath, "--tvos"]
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
}
