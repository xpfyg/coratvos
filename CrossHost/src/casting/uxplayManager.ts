import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { sysLog } from "../system/systemLogger";

export interface UxPlayStatusSnapshot {
  available: boolean;
  running: boolean;
  mirroring: boolean;
  enabled: boolean;
  name: string;
  binaryPath: string | null;
  lastError: string | null;
}

export interface UxPlayManagerOptions {
  projectRoot?: string;
  friendlyName?: string;
  isTvos?: boolean;
  platform?: string;
  arch?: string;
  env?: Record<string, string | undefined>;
  spawnFn?: typeof spawn;
  locateFn?: () => string | null;
  onMirrorStateChange?: (active: boolean) => void;
  onStatusChange?: () => void;
  restartDelayBaseMs?: number;
}

const MIRROR_START_RE =
  /raop_rtp_mirror|Starting mirroring|Begin streaming|OpenGL.*init|waylandsink.*set_caps|Client connected/i;
const MIRROR_STOP_RE =
  /Connection closed|Mirroring stopped|Terminating|Resetting|End of stream|raop_rtp_mirror.*close/i;
const WAYLAND_SINK_ERR_RE =
  /waylandsink.*error|no element ["']?waylandsink["']?|could not link.*waylandsink/i;

export class UxPlayManager {
  private readonly projectRoot: string;
  private readonly isTvos: boolean;
  private readonly platform: string;
  private readonly arch: string;
  private readonly env: Record<string, string | undefined>;
  private readonly spawnFn: typeof spawn;
  private readonly locateFn: () => string | null;
  private readonly restartDelayBaseMs: number;

  public onMirrorStateChange?: (active: boolean) => void;
  public onStatusChange?: () => void;

  private friendlyName: string;
  private enabled = true;
  private binaryPath: string | null = null;
  private proc: ChildProcess | null = null;
  private running = false;
  private mirroring = false;
  private stopping = false;
  private lastError: string | null = null;
  private restartTimer: ReturnType<typeof setTimeout> | null = null;
  private restartAttempt = 0;
  private consecutiveFastFailures = 0;
  private lastSpawnAt = 0;
  private omitVideoSinkFallback = false;

  constructor(opts: UxPlayManagerOptions = {}) {
    this.projectRoot = opts.projectRoot ?? path.resolve(__dirname, "..", "..");
    const cleanHost = os.hostname().replace(/\.local$/i, "") || "CoraOS";
    this.friendlyName = UxPlayManager.sanitizeName(opts.friendlyName || `CoraOS (${cleanHost})`);
    this.isTvos = Boolean(opts.isTvos);
    this.platform = opts.platform ?? process.platform;
    this.arch = opts.arch ?? process.arch;
    this.env = opts.env ?? process.env;
    this.spawnFn = opts.spawnFn ?? spawn;
    this.locateFn = opts.locateFn ?? (() => UxPlayManager.locateBinary(this.projectRoot, this.platform, this.arch, this.env));
    this.onMirrorStateChange = opts.onMirrorStateChange;
    this.onStatusChange = opts.onStatusChange;
    this.restartDelayBaseMs = opts.restartDelayBaseMs ?? 2000;
    this.binaryPath = this.locateFn();
  }

  public static sanitizeName(name: string): string {
    const clean = String(name || "").replace(/[\r\n\0]/g, "").trim().slice(0, 64);
    return clean || "CoraOS";
  }

  public static locateBinary(
    projectRoot = "",
    platform: string = process.platform,
    arch: string = process.arch,
    env: Record<string, string | undefined> = process.env
  ): string | null {
    const envCandidates = [env.CORA_UXPLAY_PATH, env.UXPLAY_BIN].filter(
      (x): x is string => typeof x === "string" && x.trim().length > 0
    );
    const exeName = platform === "win32" ? "uxplay.exe" : "uxplay";
    const bundled = projectRoot
      ? [
          path.join(projectRoot, "CrossHost", "bin", `${platform}-${arch}`, exeName),
          path.join(projectRoot, "bin", `${platform}-${arch}`, exeName)
        ]
      : [];
    const systemCandidates =
      platform === "win32" ? [] : ["/usr/bin/uxplay", "/usr/local/bin/uxplay", "/opt/homebrew/bin/uxplay"];

    for (const c of [...envCandidates, ...bundled, ...systemCandidates]) {
      try {
        if (fs.existsSync(c) && fs.statSync(c).isFile()) return c;
      } catch {
        /* ignore */
      }
    }

    const probe = platform === "win32" ? "where" : "which";
    try {
      const res = spawnSync(probe, ["uxplay"], { encoding: "utf8", timeout: 1200 });
      const found = (res.stdout || "").split(/\r?\n/).map((s) => s.trim()).find(Boolean);
      if (found && fs.existsSync(found) && fs.statSync(found).isFile()) return found;
    } catch {
      /* ignore */
    }
    return null;
  }

  public refreshBinary(): string | null {
    this.binaryPath = this.locateFn();
    return this.binaryPath;
  }

  public get isMirroring(): boolean {
    return this.mirroring;
  }

  public getStatus(): UxPlayStatusSnapshot {
    return {
      available: Boolean(this.binaryPath),
      running: this.running,
      mirroring: this.mirroring,
      enabled: this.enabled,
      name: this.friendlyName,
      binaryPath: this.binaryPath,
      lastError: this.lastError
    };
  }

  public buildArgs(): string[] {
    const args: string[] = ["-n", this.friendlyName];
    if (this.platform === "linux") {
      if (!this.omitVideoSinkFallback) {
        const vs =
          this.env.CORA_UXPLAY_VS?.trim() ||
          (this.env.XDG_SESSION_TYPE === "wayland" ? "waylandsink" : "autovideosink");
        if (vs) args.push("-vs", vs);
      }
      const as = this.env.CORA_UXPLAY_AS !== undefined ? this.env.CORA_UXPLAY_AS.trim() : "pulsesink";
      if (as) args.push("-as", as);
      if (this.isTvos) args.push("-fs");
    }
    return args;
  }

  public setFriendlyName(name: string): void {
    const cleanHost = os.hostname().replace(/\.local$/i, "") || "CoraOS";
    const next = UxPlayManager.sanitizeName(name || `CoraOS (${cleanHost})`);
    if (next === this.friendlyName) return;
    this.friendlyName = next;
    if (this.running) {
      this.restart();
    }
  }

  public setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (enabled && !this.running) {
      this.start();
    } else if (!enabled) {
      this.stop();
    }
  }

  public start(): boolean {
    if (!this.enabled) return false;
    if (this.env.CORA_DISABLE_UXPLAY === "1") return false;
    if (this.running && this.proc) return true;

    this.binaryPath = this.locateFn();
    if (!this.binaryPath) {
      this.running = false;
      return false;
    }

    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }

    this.stopping = false;
    this.lastError = null;
    const args = this.buildArgs();
    this.lastSpawnAt = Date.now();

    try {
      const child = this.spawnFn(this.binaryPath, args, {
        stdio: ["ignore", "pipe", "pipe"],
        env: { ...process.env, ...this.env } as NodeJS.ProcessEnv
      });
      this.proc = child;
      this.running = true;
      this.onStatusChange?.();

      const handleChunk = (buf: Buffer | string) => {
        if (this.proc !== child) return;
        const lines = buf.toString("utf8").split(/\r?\n/);
        for (const rawLine of lines) {
          const line = rawLine.trim();
          if (!line) continue;
          if (WAYLAND_SINK_ERR_RE.test(line)) {
            this.omitVideoSinkFallback = true;
            this.lastError = line.slice(0, 180);
          }
          if (MIRROR_START_RE.test(line) && !this.mirroring) {
            this.mirroring = true;
            this.onMirrorStateChange?.(true);
            this.onStatusChange?.();
          } else if (MIRROR_STOP_RE.test(line) && this.mirroring) {
            this.mirroring = false;
            this.onMirrorStateChange?.(false);
            this.onStatusChange?.();
          }
        }
      };

      child.stdout?.on("data", handleChunk);
      child.stderr?.on("data", handleChunk);

      child.on("error", (err) => {
        if (this.proc !== child) return;
        this.lastError = err.message;
        this.running = false;
        this.proc = null;
        this.onStatusChange?.();
      });

      child.on("exit", (code, signal) => {
        if (this.proc !== child) return;
        const uptimeMs = Date.now() - this.lastSpawnAt;
        const wasMirroring = this.mirroring;
        this.proc = null;
        this.running = false;
        this.mirroring = false;
        if (wasMirroring) {
          this.onMirrorStateChange?.(false);
        }
        if (!this.stopping && this.enabled) {
          if (uptimeMs < 1500) {
            this.consecutiveFastFailures++;
          } else {
            this.consecutiveFastFailures = 0;
            this.restartAttempt = 0;
          }
          if (code !== 0 && code !== null && !this.lastError) {
            this.lastError = `uxplay exited (${code}${signal ? `/${signal}` : ""})`;
          }
          if (this.consecutiveFastFailures <= 5) {
            const delay = Math.min(30_000, this.restartDelayBaseMs * Math.pow(2, this.restartAttempt));
            this.restartAttempt = Math.min(4, this.restartAttempt + 1);
            this.restartTimer = setTimeout(() => {
              this.restartTimer = null;
              if (!this.stopping && this.enabled) {
                this.start();
              }
            }, delay);
            this.restartTimer.unref?.();
          } else {
            sysLog.warn("AirPlay", `UxPlay 连续快速退出超过 5 次，已暂停自动重启 (${this.lastError || "unknown"})`);
          }
        }
        this.onStatusChange?.();
      });

      return true;
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : String(err);
      this.running = false;
      this.proc = null;
      this.onStatusChange?.();
      return false;
    }
  }

  public stop(): void {
    this.stopping = true;
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    const child = this.proc;
    this.proc = null;
    this.running = false;
    const wasMirroring = this.mirroring;
    this.mirroring = false;
    if (wasMirroring) {
      this.onMirrorStateChange?.(false);
    }
    if (child && child.exitCode === null) {
      try {
        child.kill("SIGTERM");
        const killTimer = setTimeout(() => {
          try {
            if (child.exitCode === null) child.kill("SIGKILL");
          } catch {
            /* ignore */
          }
        }, 1200);
        killTimer.unref?.();
      } catch {
        /* ignore */
      }
    }
    this.onStatusChange?.();
  }

  public restart(): void {
    this.stop();
    this.restartAttempt = 0;
    this.consecutiveFastFailures = 0;
    this.start();
  }
}
