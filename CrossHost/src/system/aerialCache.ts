import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { isProtectedSystemMountPath } from "./osBridge";
import { detectMemoryProfile, hostFetch } from "./runtimeEnv";
import { sysLog } from "./systemLogger";

export interface AerialCatalogEntry {
  id: string;
  kicker: string;
  title: string;
  subtitle: string;
  url: string;
  durationHintSec?: number;
}

export interface AerialSceneItem {
  id: string;
  kicker: string;
  title: string;
  subtitle: string;
  source: "builtin-cache" | "local-dir" | "remote";
  url: string;
  videoUrl: string;
  mime: string;
  ready: boolean;
  cached: boolean;
  sizeBytes: number;
  durationHintSec?: number;
}

export interface AerialCacheStats {
  cachedCount: number;
  cachedBytes: number;
  localCount: number;
  maxCacheBytes: number;
  diskFreeBytes: number | null;
}

export interface AerialPlaylistResponse {
  ok: boolean;
  memoryTier: "standard" | "compact";
  networkOnline: boolean;
  lowBandwidthHint: boolean;
  cachingActive: boolean;
  dirs: string[];
  cachedCount: number;
  items: AerialSceneItem[];
  stats: AerialCacheStats;
}

export interface AerialCacheOptions {
  userDataDir: string;
  catalog?: AerialCatalogEntry[];
  fetchFn?: (url: string, init?: RequestInit) => Promise<Response>;
  getMemoryTier?: () => "standard" | "compact";
  isIdle?: () => boolean;
  maxCacheBytes?: number;
  minFreeDiskBytes?: number;
  getDiskFreeBytes?: () => number | null;
  dirs?: string[];
  connectTimeoutMs?: number;
}

export const AERIAL_VIDEO_EXTS = new Set([".mp4", ".mov", ".mkv", ".webm", ".m4v"]);

const AERIAL_MIME_MAP: Record<string, string> = {
  ".mp4": "video/mp4",
  ".m4v": "video/mp4",
  ".mov": "video/quicktime",
  ".webm": "video/webm",
  ".mkv": "video/x-matroska"
};

/**
 * Curated royalty-free / CC0 4K slow-motion aerial scenes aligned with ScreensaverOverlay.tsx.
 * Overridable via CORA_AERIAL_CATALOG_JSON or constructor options.
 */
export const DEFAULT_AERIAL_CATALOG: AerialCatalogEntry[] = [
  {
    id: "iceland-fjord",
    kicker: "AERIAL · ICELAND",
    title: "冰岛基尔丘山 · 极光峡湾",
    subtitle: "64°56'N  23°18'W · 左右方向键切换风景 · 上键切换主题",
    url: "https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/ForBiggerEscapes.mp4",
    durationHintSec: 15
  },
  {
    id: "dolomites-dawn",
    kicker: "AERIAL · ITALY",
    title: "多洛米蒂 · 三尖峰晨雾云海",
    subtitle: "46°37'N  12°18'E · 左右方向键切换风景 · 上键切换主题",
    url: "https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/ForBiggerJoy.mp4",
    durationHintSec: 15
  },
  {
    id: "patagonia-glacier",
    kicker: "AERIAL · PATAGONIA",
    title: "巴塔哥尼亚 · 莫雷诺蓝冰川",
    subtitle: "50°29'S  73°03'W · 左右方向键切换风景 · 上键切换主题",
    url: "https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/ForBiggerBlazes.mp4",
    durationHintSec: 15
  },
  {
    id: "tokyo-midnight",
    kicker: "AERIAL · TOKYO BAY",
    title: "东京湾 · 午夜都会星轨",
    subtitle: "35°39'N  139°46'E · 左右方向键切换风景 · 上键切换主题",
    url: "https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/ForBiggerFun.mp4",
    durationHintSec: 60
  },
  {
    id: "sahara-cosmos",
    kicker: "AERIAL · NAMIB DESERT",
    title: "纳米布红沙丘 · 银河静夜",
    subtitle: "24°44'S  15°22'E · 左右方向键切换风景 · 上键切换主题",
    url: "https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/ForBiggerMeltdowns.mp4",
    durationHintSec: 15
  }
];

function parseCatalogFromEnv(): AerialCatalogEntry[] | null {
  const raw = process.env.CORA_AERIAL_CATALOG_JSON?.trim();
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return null;
    const valid: AerialCatalogEntry[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== "object") continue;
      const obj = item as Record<string, unknown>;
      const id = typeof obj.id === "string" ? obj.id.trim().replace(/[^a-zA-Z0-9_-]/g, "") : "";
      const url = typeof obj.url === "string" ? obj.url.trim() : "";
      if (!id || !url) continue;
      valid.push({
        id,
        kicker: typeof obj.kicker === "string" && obj.kicker.trim() ? obj.kicker.trim() : "AERIAL · 4K",
        title: typeof obj.title === "string" && obj.title.trim() ? obj.title.trim() : id,
        subtitle: typeof obj.subtitle === "string" ? obj.subtitle.trim() : "",
        url,
        durationHintSec: typeof obj.durationHintSec === "number" ? obj.durationHintSec : undefined
      });
    }
    return valid;
  } catch {
    return null;
  }
}

interface AerialIndexRecord {
  items: Record<string, { fileName: string; sizeBytes: number; updatedAt: number; sourceUrl: string }>;
}

const DEFAULT_MAX_CACHE_BYTES = 2 * 1024 * 1024 * 1024; // 2 GiB
const DEFAULT_MIN_FREE_DISK_BYTES = 2 * 1024 * 1024 * 1024; // 2 GiB
const WEAK_NET_SPEED_BPS = 1.5 * 1024 * 1024; // 1.5 MB/s threshold

export class AerialCacheManager {
  public readonly cacheDir: string;
  private readonly indexPath: string;
  private readonly catalog: AerialCatalogEntry[];
  private readonly fetchFn: (url: string, init?: RequestInit) => Promise<Response>;
  private readonly getMemoryTierFn: () => "standard" | "compact";
  private readonly isIdleFn: () => boolean;
  private readonly maxCacheBytes: number;
  private readonly minFreeDiskBytes: number;
  private readonly getDiskFreeBytesFn: () => number | null;
  private readonly connectTimeoutMs: number;

  private dirs: string[] = [];
  private videoMap = new Map<string, { filePath: string; mime: string }>();
  private activeAbort: AbortController | null = null;
  private activePassPromise: Promise<{ ok: boolean; started: boolean; skippedReason?: string }> | null = null;
  private pauseRequested = false;

  public cachingActive = false;
  public networkOnline = true;
  public lowBandwidthHint = false;
  public lastRttMs: number | null = null;

  constructor(opts: AerialCacheOptions) {
    this.cacheDir = path.join(opts.userDataDir, "aerial_cache");
    fs.mkdirSync(this.cacheDir, { recursive: true });
    this.indexPath = path.join(this.cacheDir, "aerial_index.json");
    this.catalog = opts.catalog ?? parseCatalogFromEnv() ?? DEFAULT_AERIAL_CATALOG;
    this.fetchFn = opts.fetchFn ?? hostFetch;
    this.getMemoryTierFn =
      opts.getMemoryTier ?? (() => (detectMemoryProfile().tier === "compact" ? "compact" : "standard"));
    this.isIdleFn = opts.isIdle ?? (() => true);
    this.maxCacheBytes =
      typeof opts.maxCacheBytes === "number" && opts.maxCacheBytes >= 0 ? opts.maxCacheBytes : DEFAULT_MAX_CACHE_BYTES;
    this.minFreeDiskBytes =
      typeof opts.minFreeDiskBytes === "number" && opts.minFreeDiskBytes >= 0
        ? opts.minFreeDiskBytes
        : DEFAULT_MIN_FREE_DISK_BYTES;
    this.getDiskFreeBytesFn = opts.getDiskFreeBytes ?? (() => this.defaultGetDiskFreeBytes());
    this.connectTimeoutMs = opts.connectTimeoutMs ?? 15_000;
    if (Array.isArray(opts.dirs)) {
      this.setDirs(opts.dirs);
    }
  }

  private defaultGetDiskFreeBytes(): number | null {
    try {
      let targetPath = this.cacheDir;
      if (process.platform === "linux" && fs.existsSync("/data")) {
        const cacheSfs = fs.statfsSync(targetPath);
        const dataSfs = fs.statfsSync("/data");
        if (Number(dataSfs.blocks) * Number(dataSfs.bsize) > Number(cacheSfs.blocks) * Number(cacheSfs.bsize)) {
          targetPath = "/data";
        }
      }
      const sfs = fs.statfsSync(targetPath);
      return Number(sfs.bavail) * Number(sfs.bsize);
    } catch {
      return null;
    }
  }

  public getDirs(): string[] {
    return [...this.dirs];
  }

  public setDirs(dirs: string[]): void {
    const clean = Array.isArray(dirs)
      ? Array.from(
          new Set(
            dirs
              .filter((d): d is string => typeof d === "string" && d.trim().length > 0)
              .map((d) => d.trim())
          )
        )
      : [];
    this.dirs = clean;
  }

  private safeReadIndex(): AerialIndexRecord {
    try {
      if (fs.existsSync(this.indexPath)) {
        const parsed = JSON.parse(fs.readFileSync(this.indexPath, "utf8")) as Partial<AerialIndexRecord>;
        if (parsed && typeof parsed === "object" && parsed.items && typeof parsed.items === "object") {
          return { items: parsed.items };
        }
      }
    } catch {
      /* ignore corrupted index */
    }
    return { items: {} };
  }

  private writeIndex(index: AerialIndexRecord): void {
    try {
      const tmp = `${this.indexPath}.tmp.${process.pid}.${Date.now()}`;
      fs.writeFileSync(tmp, JSON.stringify(index, null, 2), "utf8");
      fs.renameSync(tmp, this.indexPath);
    } catch {
      /* ignore index write failures */
    }
  }

  public validateAerialDir(rawDir: string): string | null {
    const clean = String(rawDir || "").trim();
    if (!clean) return null;
    const resolved = path.resolve(clean);
    if (isProtectedSystemMountPath(resolved)) return null;
    try {
      const real = fs.realpathSync(resolved);
      if (isProtectedSystemMountPath(real)) return null;
      const st = fs.statSync(real);
      if (!st.isDirectory()) return null;
      return real;
    } catch {
      return null;
    }
  }

  public scanLocalDirs(): Array<{
    id: string;
    filePath: string;
    fileName: string;
    dirName: string;
    mime: string;
    sizeBytes: number;
  }> {
    const results: Array<{
      id: string;
      filePath: string;
      fileName: string;
      dirName: string;
      mime: string;
      sizeBytes: number;
    }> = [];
    const seenIds = new Set<string>();

    for (const rawDir of this.dirs) {
      const rootReal = this.validateAerialDir(rawDir);
      if (!rootReal) continue;
      const dirLabel = path.basename(rootReal) || rootReal;

      const walk = (dir: string, depth: number) => {
        if (depth > 3) return;
        let entries: fs.Dirent[];
        try {
          entries = fs.readdirSync(dir, { withFileTypes: true });
        } catch {
          return;
        }
        entries.sort((a, b) => a.name.localeCompare(b.name));
        for (const entry of entries) {
          if (entry.name.startsWith(".")) continue;
          const full = path.join(dir, entry.name);
          let realFile: string;
          let st: fs.Stats;
          try {
            realFile = fs.realpathSync(full);
            if (realFile !== rootReal && !realFile.startsWith(rootReal + path.sep)) {
              continue; // symlink escape guard
            }
            st = fs.statSync(realFile);
          } catch {
            continue;
          }
          if (st.isDirectory()) {
            walk(realFile, depth + 1);
            continue;
          }
          if (!st.isFile() || st.size <= 0) continue;
          const ext = path.extname(entry.name).toLowerCase();
          if (!AERIAL_VIDEO_EXTS.has(ext)) continue;
          const id = `local_${crypto.createHash("sha256").update(realFile).digest("hex").slice(0, 16)}`;
          if (seenIds.has(id)) continue;
          seenIds.add(id);
          const mime = AERIAL_MIME_MAP[ext] || "video/mp4";
          this.videoMap.set(id, { filePath: realFile, mime });
          results.push({
            id,
            filePath: realFile,
            fileName: entry.name,
            dirName: dirLabel,
            mime,
            sizeBytes: st.size
          });
        }
      };

      walk(rootReal, 0);
    }

    return results;
  }

  private getCachedFileInfo(id: string): { filePath: string; sizeBytes: number } | null {
    const safeId = id.replace(/[^a-zA-Z0-9_-]/g, "");
    if (!safeId) return null;
    const fp = path.join(this.cacheDir, `${safeId}.mp4`);
    try {
      if (!fs.existsSync(fp)) return null;
      const st = fs.statSync(fp);
      if (!st.isFile() || st.size <= 0) return null;
      return { filePath: fp, sizeBytes: st.size };
    } catch {
      return null;
    }
  }

  private computeTotalCachedBytes(): number {
    let total = 0;
    try {
      for (const name of fs.readdirSync(this.cacheDir)) {
        if (!name.endsWith(".mp4") && !name.endsWith(".mp4.part")) continue;
        try {
          const st = fs.statSync(path.join(this.cacheDir, name));
          if (st.isFile()) total += st.size;
        } catch {
          /* ignore */
        }
      }
    } catch {
      /* ignore */
    }
    return total;
  }

  public listAerials(): AerialPlaylistResponse {
    const memoryTier = this.getMemoryTierFn();
    const nextMap = new Map<string, { filePath: string; mime: string }>();
    this.videoMap = nextMap;

    const localItems = this.scanLocalDirs();
    const items: AerialSceneItem[] = [];
    let cachedCount = 0;
    let cachedBytes = 0;

    // 1. User-configured local / NAS aerial video directories take top priority when non-compact
    for (const loc of localItems) {
      const displayTitle = loc.fileName.replace(/\.[^.]+$/, "").replace(/[._-]+/g, " ").trim() || loc.fileName;
      const streamUrl = `/api/screensaver/video?id=${encodeURIComponent(loc.id)}`;
      items.push({
        id: loc.id,
        kicker: `LOCAL · ${loc.dirName.toUpperCase()}`,
        title: displayTitle,
        subtitle: "4K · 本地 / NAS 航拍视频目录",
        source: "local-dir",
        url: streamUrl,
        videoUrl: streamUrl,
        mime: loc.mime,
        ready: true,
        cached: true,
        sizeBytes: loc.sizeBytes
      });
    }

    // 2. Curated catalog entries (prefer locally cached MP4 when available)
    for (const entry of this.catalog) {
      const cached = memoryTier === "compact" ? null : this.getCachedFileInfo(entry.id);
      if (cached) {
        cachedCount++;
        cachedBytes += cached.sizeBytes;
        this.videoMap.set(entry.id, { filePath: cached.filePath, mime: "video/mp4" });
        const streamUrl = `/api/screensaver/video?id=${encodeURIComponent(entry.id)}`;
        items.push({
          id: entry.id,
          kicker: entry.kicker,
          title: entry.title,
          subtitle: entry.subtitle,
          source: "builtin-cache",
          url: streamUrl,
          videoUrl: streamUrl,
          mime: "video/mp4",
          ready: true,
          cached: true,
          sizeBytes: cached.sizeBytes,
          durationHintSec: entry.durationHintSec
        });
      } else {
        items.push({
          id: entry.id,
          kicker: entry.kicker,
          title: entry.title,
          subtitle: entry.subtitle,
          source: "remote",
          url: entry.url,
          videoUrl: entry.url,
          mime: "video/mp4",
          ready: false,
          cached: false,
          sizeBytes: 0,
          durationHintSec: entry.durationHintSec
        });
      }
    }

    const diskFreeBytes = this.getDiskFreeBytesFn();
    return {
      ok: true,
      memoryTier,
      networkOnline: this.networkOnline,
      lowBandwidthHint: this.lowBandwidthHint,
      cachingActive: this.cachingActive,
      dirs: this.getDirs(),
      cachedCount,
      items,
      stats: {
        cachedCount,
        cachedBytes,
        localCount: localItems.length,
        maxCacheBytes: this.maxCacheBytes,
        diskFreeBytes
      }
    };
  }

  public resolveVideoStreamTarget(id: string): { filePath: string; mime: string } | null {
    const cleanId = String(id || "").trim();
    if (!cleanId || !/^[a-zA-Z0-9_-]+$/.test(cleanId)) return null;
    if (!this.videoMap.has(cleanId)) {
      this.listAerials();
    }
    const target = this.videoMap.get(cleanId);
    if (!target) return null;
    try {
      const st = fs.statSync(target.filePath);
      if (!st.isFile()) return null;
      return target;
    } catch {
      return null;
    }
  }

  public pauseForActivity(reason: string): void {
    this.pauseRequested = true;
    if (this.activeAbort && !this.activeAbort.signal.aborted) {
      sysLog.info("AerialCache", `检测到媒体/投屏活动 (${reason})，暂停后台航拍缓存并保留断点文件`);
      this.activeAbort.abort(reason);
    }
  }

  public async waitForActivePass(): Promise<void> {
    if (this.activePassPromise) {
      await this.activePassPromise.catch(() => {});
    }
  }

  public refreshCache(opts?: {
    force?: boolean;
    dirs?: string[];
  }): {
    ok: boolean;
    started: boolean;
    skippedReason?: string;
    stats: AerialCacheStats;
    promise: Promise<{ ok: boolean; started: boolean; skippedReason?: string }>;
  } {
    if (Array.isArray(opts?.dirs)) {
      this.setDirs(opts.dirs);
    }
    const playlist = this.listAerials();
    const memoryTier = this.getMemoryTierFn();

    if (memoryTier === "compact") {
      const res = { ok: true, started: false, skippedReason: "compact_memory_tier" };
      return { ...res, stats: playlist.stats, promise: Promise.resolve(res) };
    }
    if (!this.isIdleFn()) {
      const res = { ok: true, started: false, skippedReason: "not_idle" };
      return { ...res, stats: playlist.stats, promise: Promise.resolve(res) };
    }
    if (this.activePassPromise) {
      return { ok: true, started: true, stats: playlist.stats, promise: this.activePassPromise };
    }

    const diskFree = playlist.stats.diskFreeBytes;
    if (diskFree !== null && diskFree < this.minFreeDiskBytes) {
      const res = { ok: true, started: false, skippedReason: "insufficient_disk_space" };
      return { ...res, stats: playlist.stats, promise: Promise.resolve(res) };
    }
    if (this.computeTotalCachedBytes() >= this.maxCacheBytes) {
      const res = { ok: true, started: false, skippedReason: "cache_budget_reached" };
      return { ...res, stats: playlist.stats, promise: Promise.resolve(res) };
    }

    this.pauseRequested = false;
    const passPromise = this.runDownloadPass().finally(() => {
      this.activePassPromise = null;
      this.cachingActive = false;
    });
    this.activePassPromise = passPromise;

    return {
      ok: true,
      started: true,
      stats: playlist.stats,
      promise: passPromise
    };
  }

  private async runDownloadPass(): Promise<{ ok: boolean; started: boolean; skippedReason?: string }> {
    this.cachingActive = true;
    let allHealthy = true;
    for (const entry of this.catalog) {
      if (this.pauseRequested || !this.isIdleFn() || this.getMemoryTierFn() === "compact") {
        return { ok: true, started: true, skippedReason: "paused_for_activity" };
      }
      if (this.getCachedFileInfo(entry.id)) {
        continue;
      }
      const diskFree = this.getDiskFreeBytesFn();
      if (diskFree !== null && diskFree < this.minFreeDiskBytes) {
        return { ok: true, started: true, skippedReason: "insufficient_disk_space" };
      }
      const currentTotal = this.computeTotalCachedBytes();
      if (currentTotal >= this.maxCacheBytes) {
        return { ok: true, started: true, skippedReason: "cache_budget_reached" };
      }

      const ok = await this.downloadCatalogItem(entry, this.maxCacheBytes - currentTotal);
      if (!ok) {
        allHealthy = false;
      }
    }
    if (allHealthy) {
      this.lowBandwidthHint = false;
    }
    return { ok: true, started: true };
  }

  private closeWriteStream(stream: fs.WriteStream): Promise<void> {
    return new Promise((resolve) => {
      if (stream.destroyed || stream.writableEnded) {
        resolve();
        return;
      }
      const done = () => resolve();
      stream.once("error", done);
      stream.end(done);
    });
  }

  private async downloadCatalogItem(entry: AerialCatalogEntry, remainingBudgetBytes: number): Promise<boolean> {
    if (remainingBudgetBytes <= 0) return false;
    const safeId = entry.id.replace(/[^a-zA-Z0-9_-]/g, "");
    if (!safeId) return false;
    const finalPath = path.join(this.cacheDir, `${safeId}.mp4`);
    const partPath = `${finalPath}.part`;

    let existingOffset = 0;
    try {
      if (fs.existsSync(partPath)) {
        const st = fs.statSync(partPath);
        if (st.isFile() && st.size > 0) {
          existingOffset = st.size;
        }
      }
    } catch {
      existingOffset = 0;
    }

    const ac = new AbortController();
    this.activeAbort = ac;
    const timeoutId = setTimeout(() => {
      if (!ac.signal.aborted) ac.abort("connect_timeout");
    }, this.connectTimeoutMs);
    const startMs = Date.now();
    let ws: fs.WriteStream | null = null;
    let writeError: Error | null = null;

    try {
      const headers: Record<string, string> = {};
      if (existingOffset > 0) {
        headers.Range = `bytes=${existingOffset}-`;
      }
      const res = await this.fetchFn(entry.url, { headers, signal: ac.signal });
      clearTimeout(timeoutId);
      this.lastRttMs = Math.max(1, Date.now() - startMs);

      if (res.status === 416) {
        // Invalid/stale .part offset; clear and skip this pass
        try {
          if (fs.existsSync(partPath)) fs.unlinkSync(partPath);
        } catch {
          /* ignore */
        }
        return false;
      }

      if (!res.ok) {
        this.lowBandwidthHint = true;
        return false;
      }

      this.networkOnline = true;
      const isPartial = res.status === 206;
      const appendMode = isPartial && existingOffset > 0;
      const contentLen = Number(res.headers.get("content-length") || "0") || 0;
      let expectedTotalBytes = 0;
      const contentRange = res.headers.get("content-range") || "";
      const crMatch = /bytes\s+\d+-\d+\/(\d+)/i.exec(contentRange);
      if (crMatch?.[1]) {
        expectedTotalBytes = Number.parseInt(crMatch[1], 10) || 0;
      } else if (!appendMode && contentLen > 0) {
        expectedTotalBytes = contentLen;
      } else if (appendMode && contentLen > 0) {
        expectedTotalBytes = existingOffset + contentLen;
      }

      if (contentLen > 0 && contentLen > remainingBudgetBytes) {
        // Respect disk budget strictly without bloating cache
        return false;
      }

      ws = fs.createWriteStream(partPath, { flags: appendMode ? "a" : "w" });
      ws.on("error", (streamErr) => {
        writeError = streamErr instanceof Error ? streamErr : new Error(String(streamErr));
        if (!ac.signal.aborted) {
          ac.abort("write_error");
        }
      });
      let sessionWritten = 0;

      if (res.body && typeof res.body.getReader === "function") {
        const reader = res.body.getReader();
        while (true) {
          if (writeError) throw writeError;
          if (this.pauseRequested || !this.isIdleFn() || ac.signal.aborted) {
            try {
              await reader.cancel();
            } catch {
              /* ignore */
            }
            await this.closeWriteStream(ws);
            ws = null;
            return false;
          }
          const { done, value } = await reader.read();
          if (done) break;
          if (writeError) throw writeError;
          if (value && value.byteLength > 0) {
            if (sessionWritten + value.byteLength > remainingBudgetBytes) {
              try {
                await reader.cancel();
              } catch {
                /* ignore */
              }
              await this.closeWriteStream(ws);
              ws = null;
              return false;
            }
            const ok = ws.write(Buffer.from(value));
            sessionWritten += value.byteLength;
            if (!ok) {
              await new Promise<void>((resolve) => {
                const finish = () => resolve();
                ws!.once("drain", finish);
                ws!.once("error", finish);
              });
              if (writeError) throw writeError;
            }
          }
        }
      } else {
        const buf = Buffer.from(await res.arrayBuffer());
        if (writeError) throw writeError;
        if (this.pauseRequested || !this.isIdleFn() || ac.signal.aborted) {
          await this.closeWriteStream(ws);
          ws = null;
          return false;
        }
        if (buf.byteLength > remainingBudgetBytes) {
          await this.closeWriteStream(ws);
          ws = null;
          return false;
        }
        ws.write(buf);
        sessionWritten = buf.byteLength;
      }

      await this.closeWriteStream(ws);
      ws = null;
      if (writeError) throw writeError;

      if (this.pauseRequested || ac.signal.aborted || !this.isIdleFn()) {
        return false;
      }

      const elapsedSec = Math.max(0.05, (Date.now() - startMs) / 1000);
      const isSlow = sessionWritten >= 256 * 1024 && sessionWritten / elapsedSec < WEAK_NET_SPEED_BPS;
      if (isSlow) {
        this.lowBandwidthHint = true;
      } else if (sessionWritten > 0) {
        this.lowBandwidthHint = false;
      }

      const finalSt = fs.existsSync(partPath) ? fs.statSync(partPath) : null;
      if (!finalSt || finalSt.size <= 0) return false;
      if (expectedTotalBytes > 0 && finalSt.size < expectedTotalBytes) {
        // Incomplete download; preserve .part for next resume
        return false;
      }

      fs.renameSync(partPath, finalPath);
      const index = this.safeReadIndex();
      index.items[safeId] = {
        fileName: path.basename(finalPath),
        sizeBytes: finalSt.size,
        updatedAt: Date.now(),
        sourceUrl: entry.url
      };
      this.writeIndex(index);
      this.videoMap.set(safeId, { filePath: finalPath, mime: "video/mp4" });
      return !isSlow;
    } catch (err) {
      clearTimeout(timeoutId);
      if (ws) {
        try {
          await this.closeWriteStream(ws);
        } catch {
          /* ignore */
        }
      }
      const reason = ac.signal.aborted ? String(ac.signal.reason || "") : "";
      const isActivityPause = this.pauseRequested || (reason && reason !== "connect_timeout" && reason !== "write_error");
      if (!isActivityPause) {
        this.lowBandwidthHint = true;
        if (err instanceof Error && /ECONNREFUSED|ENOTFOUND|ENETUNREACH|fetch failed/i.test(err.message)) {
          this.networkOnline = false;
        }
      }
      return false;
    } finally {
      clearTimeout(timeoutId);
      if (this.activeAbort === ac) {
        this.activeAbort = null;
      }
    }
  }

  public getSummary(): {
    enabled: boolean;
    memoryTier: "standard" | "compact";
    caching: boolean;
    cachedCount: number;
    cachedBytes: number;
    localCount: number;
    lowBandwidthHint: boolean;
    networkOnline: boolean;
  } {
    const list = this.listAerials();
    return {
      enabled: list.memoryTier !== "compact",
      memoryTier: list.memoryTier,
      caching: this.cachingActive,
      cachedCount: list.stats.cachedCount,
      cachedBytes: list.stats.cachedBytes,
      localCount: list.stats.localCount,
      lowBandwidthHint: this.lowBandwidthHint,
      networkOnline: this.networkOnline
    };
  }

  public clearCache(): { ok: boolean; freedBytes: number; removedEntries: number } {
    this.pauseForActivity("clear_cache");
    let freedBytes = 0;
    let removedEntries = 0;
    try {
      for (const name of fs.readdirSync(this.cacheDir)) {
        const fp = path.join(this.cacheDir, name);
        try {
          const st = fs.statSync(fp);
          if (st.isFile()) {
            freedBytes += st.size;
            fs.unlinkSync(fp);
            removedEntries++;
          }
        } catch {
          /* ignore */
        }
      }
    } catch {
      return { ok: false, freedBytes, removedEntries };
    }
    return { ok: true, freedBytes, removedEntries };
  }
}
