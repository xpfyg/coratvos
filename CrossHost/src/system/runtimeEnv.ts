import fs from "node:fs";
import os from "node:os";

export interface VirtualMachineInfo {
  isVM: boolean;
  vendor: string;
}

export type MemoryTier = "compact" | "balanced" | "full";

export interface MemoryProfile {
  /** compact: <=4GB, balanced: <=8GB, full: >8GB */
  tier: MemoryTier;
  totalMB: number;
  /** Maximum number of background suspended WebContentsViews kept alive in LRU pool */
  maxSuspendedChannels: number;
  /** Auto-evict suspended WebContentsViews after this idle duration (0 = disabled) */
  suspendedIdleTtlMs: number;
  /** Evict all suspended WebContentsViews before starting native mpv 4K playback */
  evictSuspendedOnNativePlay: boolean;
  /** Capture smaller preview thumbnails or skip on compact tier */
  previewMaxWidth: number;
  /** Chromium --force-gpu-mem-available-mb cap */
  gpuMemMb: number;
  /** Chromium --renderer-process-limit cap */
  rendererProcessLimit: number;
  /** Main/Renderer V8 --max-old-space-size cap */
  v8MaxOldSpaceMb: number;
  /** Chromium HTTP disk cache size cap (MB) */
  diskCacheSizeMb: number;
  /** mpv forward demuxer cache cap (MiB) */
  mpvDemuxerMaxMiB: number;
  /** mpv backward demuxer cache cap (MiB) */
  mpvDemuxerBackMiB: number;
  /** Idle TTL before disposing loaded coraos.app.v2 server plugin instances (0 = disabled) */
  pluginIdleTtlMs: number;
  /** Available RAM warning threshold (MB) to start proactive cleanup */
  warnFreeMB: number;
  /** Available RAM critical threshold (MB) to force aggressive eviction + cache flush */
  criticalFreeMB: number;
  /** Default to low-FX CSS mode (disables heavy GPU backdrop-filter blur) */
  lowFxDefault: boolean;
}

const VM_SIGNATURE_RE =
  /vmware|virtualbox|vbox|qemu|kvm|bochs|microsoft corporation|hyper-v|parallels|utm|xen|virtio|bhyve|innotek/i;

const LOW_POWER_LINUX_CPU_RE =
  /\b(N95|N97|N100|N150|N200|N300|N305|Celeron|Pentium|Atom|J4125|N5095|N5105|N6005)\b/i;

let cachedVmInfo: VirtualMachineInfo | null = null;
let cachedMemoryProfile: MemoryProfile | null = null;
let cachedLowPowerLinuxGpu: boolean | null = null;

/**
 * Detect whether CoraOS is running inside a virtual machine (VMware / VirtualBox / QEMU / Hyper-V / Parallels / UTM).
 * Can be explicitly overridden via `CORA_VM_MODE=1` or `CORA_VM_MODE=0`.
 */
export function detectVirtualMachine(): VirtualMachineInfo {
  if (cachedVmInfo) return cachedVmInfo;

  const override = String(process.env.CORA_VM_MODE || "").trim();
  if (override === "1" || override.toLowerCase() === "true") {
    cachedVmInfo = { isVM: true, vendor: "env-override" };
    return cachedVmInfo;
  }
  if (override === "0" || override.toLowerCase() === "false") {
    cachedVmInfo = { isVM: false, vendor: "" };
    return cachedVmInfo;
  }

  if (process.platform === "linux") {
    const dmiFiles = [
      "/sys/class/dmi/id/product_name",
      "/sys/class/dmi/id/sys_vendor",
      "/sys/class/dmi/id/board_vendor",
      "/sys/class/dmi/id/chassis_vendor"
    ];
    for (const file of dmiFiles) {
      try {
        if (!fs.existsSync(file)) continue;
        const text = fs.readFileSync(file, "utf8").trim();
        if (text && VM_SIGNATURE_RE.test(text)) {
          cachedVmInfo = { isVM: true, vendor: text };
          return cachedVmInfo;
        }
      } catch {
        /* ignore unreadable sysfs */
      }
    }

    try {
      const cpuinfo = fs.readFileSync("/proc/cpuinfo", "utf8");
      if (/\bhypervisor\b/i.test(cpuinfo)) {
        cachedVmInfo = { isVM: true, vendor: "hypervisor" };
        return cachedVmInfo;
      }
    } catch {
      /* ignore */
    }
  }

  cachedVmInfo = { isVM: false, vendor: "" };
  return cachedVmInfo;
}

/**
 * Detect hardware memory tier (`compact` <=4GB, `balanced` <=8GB, `full` >8GB)
 * and return tuned budgets for Electron, WebContentsView pool, mpv, and plugins.
 * Override with `CORA_MEM_TIER=compact|balanced|full`.
 */
export function detectMemoryProfile(): MemoryProfile {
  if (cachedMemoryProfile) return cachedMemoryProfile;

  const totalMB = Math.max(512, Math.round(os.totalmem() / (1024 * 1024)));
  const rawOverride = String(process.env.CORA_MEM_TIER || "").trim().toLowerCase();
  let tier: MemoryTier;
  if (rawOverride === "compact" || rawOverride === "4g" || rawOverride === "low") {
    tier = "compact";
  } else if (rawOverride === "balanced" || rawOverride === "8g" || rawOverride === "mid") {
    tier = "balanced";
  } else if (rawOverride === "full" || rawOverride === "16g" || rawOverride === "high") {
    tier = "full";
  } else if (totalMB <= 4608) {
    tier = "compact";
  } else if (totalMB <= 8704) {
    tier = "balanced";
  } else {
    tier = "full";
  }

  if (tier === "compact") {
    cachedMemoryProfile = {
      tier,
      totalMB,
      maxSuspendedChannels: 0,
      suspendedIdleTtlMs: 60_000,
      evictSuspendedOnNativePlay: true,
      previewMaxWidth: 320,
      gpuMemMb: 768,
      rendererProcessLimit: 2,
      v8MaxOldSpaceMb: 384,
      diskCacheSizeMb: 64,
      mpvDemuxerMaxMiB: 48,
      mpvDemuxerBackMiB: 16,
      pluginIdleTtlMs: 5 * 60_000,
      warnFreeMB: 768,
      criticalFreeMB: 450,
      lowFxDefault: true
    };
  } else if (tier === "balanced") {
    cachedMemoryProfile = {
      tier,
      totalMB,
      maxSuspendedChannels: 1,
      suspendedIdleTtlMs: 3 * 60_000,
      evictSuspendedOnNativePlay: true,
      previewMaxWidth: 400,
      gpuMemMb: 1536,
      rendererProcessLimit: 4,
      v8MaxOldSpaceMb: 512,
      diskCacheSizeMb: 128,
      mpvDemuxerMaxMiB: 96,
      mpvDemuxerBackMiB: 24,
      pluginIdleTtlMs: 15 * 60_000,
      warnFreeMB: 1024,
      criticalFreeMB: 640,
      lowFxDefault: false
    };
  } else {
    cachedMemoryProfile = {
      tier,
      totalMB,
      maxSuspendedChannels: 3,
      suspendedIdleTtlMs: 0,
      evictSuspendedOnNativePlay: false,
      previewMaxWidth: 480,
      gpuMemMb: 2048,
      rendererProcessLimit: 8,
      v8MaxOldSpaceMb: 1024,
      diskCacheSizeMb: 256,
      mpvDemuxerMaxMiB: 128,
      mpvDemuxerBackMiB: 32,
      pluginIdleTtlMs: 0,
      warnFreeMB: 1024,
      criticalFreeMB: 512,
      lowFxDefault: false
    };
  }

  return cachedMemoryProfile;
}

export function detectLowPowerLinuxGpu(): boolean {
  if (cachedLowPowerLinuxGpu !== null) return cachedLowPowerLinuxGpu;
  if (process.platform !== "linux") {
    cachedLowPowerLinuxGpu = false;
    return false;
  }
  if (process.arch === "arm64" && detectMemoryProfile().totalMB <= 8704) {
    cachedLowPowerLinuxGpu = true;
    return true;
  }
  try {
    const cpuinfo = fs.readFileSync("/proc/cpuinfo", "utf8");
    const modelLine = cpuinfo.match(/^model name\s*:\s*(.+)$/im)?.[1] || "";
    if (modelLine && LOW_POWER_LINUX_CPU_RE.test(modelLine)) {
      cachedLowPowerLinuxGpu = true;
      return true;
    }
  } catch {
    /* ignore unreadable /proc/cpuinfo */
  }
  cachedLowPowerLinuxGpu = false;
  return false;
}

export function isLowFxGraphicsMode(): boolean {
  const override = String(process.env.CORA_LOW_FX || "").trim();
  if (override === "1" || override.toLowerCase() === "true") return true;
  if (override === "0" || override.toLowerCase() === "false") return false;
  return detectVirtualMachine().isVM || detectMemoryProfile().lowFxDefault || detectLowPowerLinuxGpu();
}

export type HostFetchFn = (url: string, init?: RequestInit) => Promise<Response>;

let customHostFetch: HostFetchFn | null = null;

/**
 * Register Electron `session.defaultSession.fetch` so all main-process outbound HTTP requests
 * (AI LLM calls, `/api/proxy`, image/media proxy) inherit `proxyURL`, system proxy, and LAN bypass rules.
 */
export function setHostFetchImpl(fn: HostFetchFn): void {
  customHostFetch = fn;
}

export function hostFetch(url: string, init?: RequestInit): Promise<Response> {
  if (customHostFetch) {
    return customHostFetch(url, init);
  }
  return fetch(url, init);
}
