import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import type { RemoteCommand } from "../types";
import { sysLog } from "./systemLogger";

/**
 * 跨平台 HDMI-CEC 桥接：
 *  - Linux：原生 `/dev/cec0` 或 USB-CEC 适配器
 *  - macOS / Windows：外接 Pulse-Eight USB-CEC 适配器（`cec-client`）
 */
export class CecBridge {
  private proc: ChildProcess | null = null;
  private cecBinary: string | null = null;
  private pressedAt = new Map<string, number>();
  public supported = false;
  public enabled = true;
  public onCommand?: (cmd: RemoteCommand) => void;

  public static locateBinary(): string | null {
    const candidates =
      process.platform === "win32"
        ? [
            "C:\\Program Files (x86)\\Pulse-Eight\\USB-CEC Adapter\\cec-client.exe",
            "C:\\Program Files\\Pulse-Eight\\USB-CEC Adapter\\cec-client.exe"
          ]
        : ["/opt/homebrew/bin/cec-client", "/usr/local/bin/cec-client", "/usr/bin/cec-client"];

    for (const c of candidates) {
      if (fs.existsSync(c)) return c;
    }

    const probeCmd = process.platform === "win32" ? "where" : "which";
    const res = spawnSync(probeCmd, ["cec-client"], { encoding: "utf8", timeout: 1000 });
    const found = (res.stdout || "").split(/\r?\n/)[0]?.trim();
    return found && fs.existsSync(found) ? found : null;
  }

  public start() {
    const bin = CecBridge.locateBinary();
    if (!bin) return;
    this.cecBinary = bin;

    let hasHardware = process.platform === "linux" && fs.existsSync("/dev/cec0");
    if (!hasHardware) {
      try {
        const listRes = spawnSync(bin, ["-l"], { encoding: "utf8", timeout: 2500 });
        const out = `${listRes.stdout || ""}\n${listRes.stderr || ""}`;
        const m = out.match(/Found devices:\s*(\d+)/i);
        if (m && Number(m[1]) > 0) hasHardware = true;
      } catch {
        hasHardware = false;
      }
    }
    if (!hasHardware) return;

    this.supported = true;
    sysLog.info("CEC", `已连接 HDMI-CEC 适配器 (${bin})`);
    this.proc = spawn(bin, ["-d", "8"], { stdio: ["pipe", "pipe", "ignore"] });
    let buf = "";
    this.proc.stdout?.on("data", (chunk) => {
      buf += chunk.toString("utf8");
      let nl = buf.indexOf("\n");
      while (nl >= 0) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        this.parseLine(line);
        nl = buf.indexOf("\n");
      }
    });
    this.proc.on("exit", () => {
      this.proc = null;
    });
  }

  public parseLine(line: string, nowMs = Date.now()) {
    if (!this.enabled) return;
    const lower = line.toLowerCase();

    if (lower.includes("key released:")) {
      const durMatch = lower.match(/duration[:=\s]+(\d+)/) || lower.match(/\((\d+)\s*ms\)/);
      const explicitDuration = durMatch ? Number(durMatch[1]) : null;
      if (lower.includes("exit") || lower.includes("return")) {
        const downAt = this.pressedAt.get("back");
        this.pressedAt.delete("back");
        const heldMs = explicitDuration ?? (downAt !== undefined ? nowMs - downAt : 0);
        if (heldMs >= 500) {
          this.onCommand?.({ type: "home", action: "force_quit" });
        }
        return;
      }
      if (lower.includes("root menu") || lower.includes("top menu") || /\bhome\b/.test(lower)) {
        const downAt = this.pressedAt.get("home");
        this.pressedAt.delete("home");
        const heldMs = explicitDuration ?? (downAt !== undefined ? nowMs - downAt : 0);
        if (heldMs >= 500) {
          this.onCommand?.({ type: "control_center", action: "toggle" });
        }
        return;
      }
      return;
    }

    if (!lower.includes("key pressed:")) return;

    if (lower.includes("volume up")) {
      this.onCommand?.({ type: "audio", action: "volume_up" });
    } else if (lower.includes("volume down")) {
      this.onCommand?.({ type: "audio", action: "volume_down" });
    } else if (/\bmute\b/.test(lower)) {
      this.onCommand?.({ type: "audio", action: "mute" });
    } else if (lower.includes("setup menu") || lower.includes("contents menu")) {
      this.onCommand?.({ type: "control_center", action: "toggle" });
    } else if (lower.includes("root menu") || lower.includes("top menu") || /\bhome\b/.test(lower)) {
      if (!this.pressedAt.has("home")) {
        this.pressedAt.set("home", nowMs);
        this.onCommand?.({ type: "home" });
      }
    } else if (lower.includes("fast forward")) {
      this.onCommand?.({ type: "player", action: "seekDelta", value: 15 });
    } else if (lower.includes("rewind")) {
      this.onCommand?.({ type: "player", action: "seekDelta", value: -15 });
    } else if (/\bstop\b/.test(lower)) {
      this.onCommand?.({ type: "player", action: "stop" });
    } else if (lower.includes("up")) {
      this.onCommand?.({ type: "nav", key: "up" });
    } else if (lower.includes("down")) {
      this.onCommand?.({ type: "nav", key: "down" });
    } else if (lower.includes("left")) {
      this.onCommand?.({ type: "nav", key: "left" });
    } else if (lower.includes("right")) {
      this.onCommand?.({ type: "nav", key: "right" });
    } else if (lower.includes("select")) {
      this.onCommand?.({ type: "nav", key: "select" });
    } else if (lower.includes("exit") || lower.includes("return")) {
      if (!this.pressedAt.has("back")) {
        this.pressedAt.set("back", nowMs);
        this.onCommand?.({ type: "nav", key: "back" });
      }
    } else if (/\b(play|pause)\b/.test(lower)) {
      this.onCommand?.({ type: "player", action: "togglePlay" });
    }
  }

  private writeRaw(cmd: string): boolean {
    if (!this.supported || !this.proc || !this.proc.stdin || this.proc.killed) return false;
    try {
      this.proc.stdin.write(cmd);
      return true;
    } catch {
      return false;
    }
  }

  /** 开机/唤醒时点亮电视并切换至当前 HDMI 信号源 */
  public powerOnTv(): boolean {
    const ok = this.writeRaw("on 0\nas\n");
    if (ok) sysLog.info("CEC", "已发送 One-Touch Play 点亮电视并切换信号源");
    return ok;
  }

  /** 主机休眠时通知电视待机 */
  public standbyTv(): boolean {
    const ok = this.writeRaw("standby 0\n");
    if (ok) sysLog.info("CEC", "已发送电视待机指令");
    return ok;
  }

  /** 在源码直通（绕过系统混音器）时，通过 HDMI-CEC 直接调节电视 / AV 功放物理音量 */
  public sendAudioKey(action: "volume_up" | "volume_down" | "mute"): boolean {
    const cmd = action === "volume_up" ? "volup\n" : action === "volume_down" ? "voldown\n" : "mute\n";
    return this.writeRaw(cmd);
  }

  public stop() {
    if (this.proc && !this.proc.killed) {
      this.proc.kill("SIGTERM");
    }
    this.proc = null;
  }
}
