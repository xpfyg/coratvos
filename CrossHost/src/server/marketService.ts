import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import zlib from "node:zlib";

const execFileAsync = promisify(execFile);

export const OFFICIAL_MARKET_SOURCE_URL =
  "https://raw.githubusercontent.com/xpfyg/coratvos-market/main/registry.json";

export type AppPackageRuntime = "cora-react" | "web-channel" | "web-app";

export interface MarketLocaleMeta {
  name?: string;
  description?: string;
  category?: string;
}

export interface MarketIconLayer {
  src: string;
  depth: number;
}

export interface MarketAppEntry {
  id: string;
  name: string;
  description: string;
  category?: string;
  version: string;
  author?: string;
  license?: string;
  tint?: string;
  iconUrl?: string;
  iconLayers?: MarketIconLayer[];
  runtime: AppPackageRuntime;
  gitUrl: string;
  repoUrl?: string;
  branch?: string;
  downloadUrl?: string;
  minSystemVersion?: string;
  i18n?: Record<string, MarketLocaleMeta>;
}

export interface MarketSourceRegistry {
  schema: "coraos.market.v1";
  id: string;
  name: string;
  description?: string;
  maintainer?: string;
  homepage?: string;
  updatedAt?: string;
  i18n?: Record<string, MarketLocaleMeta>;
  apps: MarketAppEntry[];
}

export interface StoredMarketSource {
  id: string;
  url: string;
  name: string;
  description?: string;
  maintainer?: string;
  homepage?: string;
  updatedAt?: string;
  fetchedAt: number;
  i18n?: Record<string, MarketLocaleMeta>;
  apps: MarketAppEntry[];
  lastError?: string | null;
}

const VALID_APP_ID = /^[a-z0-9][a-z0-9-]{0,62}$/;

export function normalizeSourceUrl(rawUrl: string): string {
  const trimmed = String(rawUrl || "").trim();
  const parsed = new URL(trimmed);
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error("市场源链接必须使用 http:// 或 https:// 协议");
  }
  // Convert github.com blob URLs to raw.githubusercontent.com for convenience
  if (parsed.hostname === "github.com") {
    const m = parsed.pathname.match(/^\/([^/]+)\/([^/]+)\/blob\/(.+)$/);
    if (m) {
      return `https://raw.githubusercontent.com/${m[1]}/${m[2]}/${m[3]}`;
    }
  }
  return parsed.toString();
}

export function deriveGithubTarballUrl(gitOrRepoUrl: string, branch = "main"): string | null {
  const clean = String(gitOrRepoUrl || "").trim();
  const httpsMatch = clean.match(/^https?:\/\/github\.com\/([^/]+)\/([^/#?]+?)(?:\.git)?\/?$/i);
  if (httpsMatch) {
    return `https://codeload.github.com/${httpsMatch[1]}/${httpsMatch[2]}/tar.gz/refs/heads/${encodeURIComponent(branch)}`;
  }
  const sshMatch = clean.match(/^git@github\.com:([^/]+)\/([^/#?]+?)(?:\.git)?$/i);
  if (sshMatch) {
    return `https://codeload.github.com/${sshMatch[1]}/${sshMatch[2]}/tar.gz/refs/heads/${encodeURIComponent(branch)}`;
  }
  return null;
}

export function resolveMaybeRelativeUrl(maybeUrl: unknown, baseUrl: string): string | undefined {
  if (typeof maybeUrl !== "string" || !maybeUrl.trim()) return undefined;
  const raw = maybeUrl.trim();
  if (/^https?:\/\//i.test(raw) || raw.startsWith("data:")) return raw;
  try {
    return new URL(raw, baseUrl).toString();
  } catch {
    return raw;
  }
}

export function compareSemver(a?: string, b?: string): number {
  const pa = String(a || "0.0.0")
    .replace(/^v/i, "")
    .split(".")
    .map((n) => parseInt(n, 10) || 0);
  const pb = String(b || "0.0.0")
    .replace(/^v/i, "")
    .split(".")
    .map((n) => parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length, 3);
  for (let i = 0; i < len; i++) {
    const va = pa[i] || 0;
    const vb = pb[i] || 0;
    if (va !== vb) return va - vb;
  }
  return 0;
}

export function validateMarketRegistry(raw: unknown, sourceUrl: string): MarketSourceRegistry {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("市场源返回的不是合法 JSON 对象");
  }
  const obj = raw as Record<string, unknown>;
  if (obj.schema !== "coraos.market.v1") {
    throw new Error(`不支持的市场源协议版本：${String(obj.schema || "unknown")}（需 coraos.market.v1）`);
  }
  const id = String(obj.id || "").trim();
  const name = String(obj.name || "").trim();
  if (!id || !name) {
    throw new Error("市场源缺少必填字段 id 或 name");
  }
  if (!Array.isArray(obj.apps)) {
    throw new Error("市场源缺少 apps 应用列表字段");
  }

  const apps: MarketAppEntry[] = [];
  for (const item of obj.apps) {
    if (!item || typeof item !== "object") continue;
    const a = item as Record<string, unknown>;
    const appId = String(a.id || "").trim();
    const appName = String(a.name || "").trim();
    const gitUrl = String(a.gitUrl || "").trim();
    const downloadUrlRaw = typeof a.downloadUrl === "string" ? a.downloadUrl.trim() : "";
    const runtime = String(a.runtime || "web-app").trim() as AppPackageRuntime;
    if (!VALID_APP_ID.test(appId) || !appName) continue;
    if (!gitUrl && !downloadUrlRaw) continue;
    if (runtime !== "cora-react" && runtime !== "web-channel" && runtime !== "web-app") continue;

    const branch = typeof a.branch === "string" && a.branch.trim() ? a.branch.trim() : "main";
    const downloadUrl =
      resolveMaybeRelativeUrl(downloadUrlRaw, sourceUrl) ||
      deriveGithubTarballUrl(gitUrl, branch) ||
      undefined;

    const rawLayers = Array.isArray(a.iconLayers)
      ? a.iconLayers
          .filter((l): l is { src: string; depth?: number } => Boolean(l && typeof l === "object" && typeof (l as { src?: unknown }).src === "string"))
          .map((l) => ({
            src: resolveMaybeRelativeUrl(l.src, sourceUrl) || l.src,
            depth: typeof l.depth === "number" ? l.depth : 0
          }))
      : undefined;

    apps.push({
      id: appId,
      name: appName,
      description: String(a.description || ""),
      category: typeof a.category === "string" ? a.category : undefined,
      version: String(a.version || "1.0.0"),
      author: typeof a.author === "string" ? a.author : undefined,
      license: typeof a.license === "string" ? a.license : undefined,
      tint: typeof a.tint === "string" ? a.tint : "#0A84FF",
      iconUrl: resolveMaybeRelativeUrl(a.iconUrl, sourceUrl) || rawLayers?.[0]?.src,
      iconLayers: rawLayers && rawLayers.length > 0 ? rawLayers : undefined,
      runtime,
      gitUrl: gitUrl || downloadUrl || "",
      repoUrl: typeof a.repoUrl === "string" ? a.repoUrl : gitUrl.replace(/\.git$/i, ""),
      branch,
      downloadUrl,
      minSystemVersion: typeof a.minSystemVersion === "string" ? a.minSystemVersion : undefined,
      i18n: a.i18n && typeof a.i18n === "object" ? (a.i18n as Record<string, MarketLocaleMeta>) : undefined
    });
  }

  return {
    schema: "coraos.market.v1",
    id,
    name,
    description: typeof obj.description === "string" ? obj.description : undefined,
    maintainer: typeof obj.maintainer === "string" ? obj.maintainer : undefined,
    homepage: typeof obj.homepage === "string" ? obj.homepage : undefined,
    updatedAt: typeof obj.updatedAt === "string" ? obj.updatedAt : undefined,
    i18n: obj.i18n && typeof obj.i18n === "object" ? (obj.i18n as Record<string, MarketLocaleMeta>) : undefined,
    apps
  };
}

/**
 * Extract a .tar.gz buffer safely into targetDir, stripping common single top-level wrapper directories
 * (such as GitHub tarball `repo-main/`). Rejects path traversal & symlinks escaping targetDir.
 */
export function extractTarGzBuffer(gzBuffer: Buffer, targetDir: string): void {
  const tar = zlib.gunzipSync(gzBuffer);
  const files: Array<{ relPath: string; content: Buffer; typeFlag: string; mode: number }> = [];

  let offset = 0;
  let paxPath: string | null = null;

  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    offset += 512;

    if (header.every((b) => b === 0)) break;

    const rawName = readCString(header.subarray(0, 100));
    const rawPrefix = readCString(header.subarray(345, 500));
    const sizeStr = readCString(header.subarray(124, 136)).trim();
    const size = parseInt(sizeStr || "0", 8) || 0;
    const typeFlag = String.fromCharCode(header[156] || 48);
    const mode = parseInt(readCString(header.subarray(100, 108)).trim() || "644", 8) || 0o644;

    const dataStart = offset;
    const dataEnd = dataStart + size;
    if (dataEnd > tar.length) {
      throw new Error("损坏的压缩包：tar 数据截断");
    }
    const body = tar.subarray(dataStart, dataEnd);
    offset += Math.ceil(size / 512) * 512;

    if (typeFlag === "x" || typeFlag === "g") {
      const parsedPax = parsePaxPath(body.toString("utf8"));
      if (parsedPax) paxPath = parsedPax;
      continue;
    }

    const combinedName = paxPath || (rawPrefix ? `${rawPrefix}/${rawName}` : rawName);
    paxPath = null;

    if (!combinedName || typeFlag === "L" || typeFlag === "K") continue;
    if (combinedName === "pax_global_header") continue;

    files.push({ relPath: combinedName.replace(/^\.\//, ""), content: Buffer.from(body), typeFlag, mode });
  }

  // Strip common single top-level wrapper folder (e.g. "coratvos-bilibili-main/")
  const nonEmptyTops = new Set(
    files
      .map((f) => f.relPath.split("/").filter(Boolean)[0])
      .filter(Boolean)
  );
  const shouldStripTop =
    nonEmptyTops.size === 1 &&
    !files.some((f) => {
      const parts = f.relPath.split("/").filter(Boolean);
      return parts.length === 1 && (f.typeFlag === "0" || f.typeFlag === "\0");
    });

  const resolvedRoot = path.resolve(targetDir);
  fs.mkdirSync(resolvedRoot, { recursive: true });

  for (const item of files) {
    const parts = item.relPath.split("/").filter(Boolean);
    const effectiveParts = shouldStripTop ? parts.slice(1) : parts;
    if (effectiveParts.length === 0) continue;
    if (effectiveParts.some((p) => p === ".." || p === ".")) continue;

    const relJoined = effectiveParts.join("/");
    if (relJoined.startsWith(".git/") || relJoined === ".git") continue;

    const destPath = path.resolve(resolvedRoot, relJoined);
    if (destPath !== resolvedRoot && !destPath.startsWith(resolvedRoot + path.sep)) {
      throw new Error(`压缩包存在非法越界路径：${item.relPath}`);
    }

    if (item.typeFlag === "5") {
      fs.mkdirSync(destPath, { recursive: true });
    } else if (item.typeFlag === "0" || item.typeFlag === "\0" || item.typeFlag === "") {
      fs.mkdirSync(path.dirname(destPath), { recursive: true });
      fs.writeFileSync(destPath, item.content, { mode: item.mode || 0o644 });
    }
  }
}

function readCString(buf: Buffer): string {
  const zero = buf.indexOf(0);
  return buf.subarray(0, zero === -1 ? buf.length : zero).toString("utf8");
}

function parsePaxPath(text: string): string | null {
  for (const line of text.split("\n")) {
    const eq = line.indexOf("=");
    if (eq === -1) continue;
    const key = line.slice(0, eq).replace(/^\d+\s+/, "");
    if (key === "path") return line.slice(eq + 1);
  }
  return null;
}

export class MarketService {
  private readonly sourcesFile: string;

  constructor(
    private readonly userDataDir: string,
    private readonly appsInstallRoot: string
  ) {
    this.sourcesFile = path.join(userDataDir, "market_sources.json");
  }

  public readSources(): StoredMarketSource[] {
    if (!fs.existsSync(this.sourcesFile)) return [];
    try {
      const parsed = JSON.parse(fs.readFileSync(this.sourcesFile, "utf8")) as StoredMarketSource[];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  private writeSources(sources: StoredMarketSource[]): void {
    fs.mkdirSync(this.userDataDir, { recursive: true });
    fs.writeFileSync(this.sourcesFile, JSON.stringify(sources, null, 2), "utf8");
  }

  public async fetchRegistry(rawUrl: string): Promise<{ url: string; registry: MarketSourceRegistry }> {
    const url = normalizeSourceUrl(rawUrl);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    try {
      const res = await fetch(url, {
        signal: controller.signal,
        headers: {
          Accept: "application/json",
          "User-Agent": "CoraOS-MarketClient/1.0"
        }
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} ${res.statusText}`);
      }
      const data = (await res.json()) as unknown;
      const registry = validateMarketRegistry(data, url);
      return { url, registry };
    } finally {
      clearTimeout(timer);
    }
  }

  public async addSource(rawUrl: string): Promise<{ source: StoredMarketSource; sources: StoredMarketSource[] }> {
    const { url, registry } = await this.fetchRegistry(rawUrl);
    const source: StoredMarketSource = {
      id: registry.id,
      url,
      name: registry.name,
      description: registry.description,
      maintainer: registry.maintainer,
      homepage: registry.homepage,
      updatedAt: registry.updatedAt,
      fetchedAt: Date.now(),
      i18n: registry.i18n,
      apps: registry.apps,
      lastError: null
    };

    const existing = this.readSources();
    const idx = existing.findIndex((s) => s.id === source.id || s.url === url);
    if (idx >= 0) {
      existing[idx] = source;
    } else {
      existing.push(source);
    }
    this.writeSources(existing);
    return { source, sources: existing };
  }

  public removeSource(idOrUrl: string): { ok: boolean; sources: StoredMarketSource[] } {
    const target = String(idOrUrl || "").trim();
    const existing = this.readSources();
    const next = existing.filter((s) => s.id !== target && s.url !== target);
    this.writeSources(next);
    return { ok: next.length !== existing.length, sources: next };
  }

  public async refreshSources(targetId?: string): Promise<StoredMarketSource[]> {
    const existing = this.readSources();
    const next: StoredMarketSource[] = [];
    for (const s of existing) {
      if (targetId && s.id !== targetId) {
        next.push(s);
        continue;
      }
      try {
        const { registry } = await this.fetchRegistry(s.url);
        next.push({
          ...s,
          name: registry.name,
          description: registry.description,
          maintainer: registry.maintainer,
          homepage: registry.homepage,
          updatedAt: registry.updatedAt,
          fetchedAt: Date.now(),
          i18n: registry.i18n,
          apps: registry.apps,
          lastError: null
        });
      } catch (err) {
        next.push({
          ...s,
          lastError: err instanceof Error ? err.message : String(err)
        });
      }
    }
    this.writeSources(next);
    return next;
  }

  public async installApp(spec: {
    sourceId?: string;
    app: MarketAppEntry;
  }): Promise<{ ok: boolean; appId: string; version: string; installDir: string; method: "git" | "tarball" }> {
    const appEntry = spec.app;
    const cleanId = String(appEntry?.id || "").trim();
    if (!VALID_APP_ID.test(cleanId)) {
      throw new Error(`非法应用 ID: ${cleanId}`);
    }
    const branch = (appEntry.branch || "main").trim() || "main";
    const gitUrl = String(appEntry.gitUrl || "").trim();
    const downloadUrl =
      String(appEntry.downloadUrl || "").trim() || deriveGithubTarballUrl(gitUrl, branch) || "";

    const stageRoot = fs.mkdtempSync(path.join(os.tmpdir(), `cora-pkg-${cleanId}-`));
    const stageAppDir = path.join(stageRoot, "pkg");

    let method: "git" | "tarball" = "git";
    let commitSha = "";

    try {
      let cloned = false;
      if (gitUrl && !gitUrl.endsWith(".tar.gz") && !gitUrl.endsWith(".tgz")) {
        try {
          await execFileAsync(
            "git",
            ["clone", "--depth", "1", "--branch", branch, gitUrl, stageAppDir],
            {
              timeout: 45000,
              env: { ...process.env, GIT_TERMINAL_PROMPT: "0" }
            }
          );
          try {
            const { stdout } = await execFileAsync("git", ["-C", stageAppDir, "rev-parse", "HEAD"], { timeout: 5000 });
            commitSha = stdout.trim();
          } catch {
            /* ignore sha read */
          }
          fs.rmSync(path.join(stageAppDir, ".git"), { recursive: true, force: true });
          cloned = true;
          method = "git";
        } catch {
          fs.rmSync(stageAppDir, { recursive: true, force: true });
        }
      }

      if (!cloned) {
        if (!downloadUrl) {
          throw new Error("未找到可用的 Git 仓库或归档下载地址");
        }
        method = "tarball";
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 45000);
        try {
          const res = await fetch(downloadUrl, {
            signal: controller.signal,
            headers: { "User-Agent": "CoraOS-MarketClient/1.0" }
          });
          if (!res.ok) {
            throw new Error(`下载应用包失败 (HTTP ${res.status})`);
          }
          const buf = Buffer.from(await res.arrayBuffer());
          extractTarGzBuffer(buf, stageAppDir);
        } finally {
          clearTimeout(timer);
        }
      }

      const manifestFile = path.join(stageAppDir, "app.json");
      if (!fs.existsSync(manifestFile)) {
        // Synthesize app.json for bare repositories that carry index.html
        if (fs.existsSync(path.join(stageAppDir, "index.html"))) {
          fs.writeFileSync(
            manifestFile,
            JSON.stringify(
              {
                schema: "coraos.app.v1",
                id: cleanId,
                name: appEntry.name,
                description: appEntry.description,
                category: appEntry.category,
                version: appEntry.version || "1.0.0",
                author: appEntry.author,
                tint: appEntry.tint || "#0A84FF",
                runtime: "web-app",
                entry: "index.html",
                i18n: appEntry.i18n
              },
              null,
              2
            ),
            "utf8"
          );
        } else {
          throw new Error("应用仓库缺少根目录 app.json 清单文件");
        }
      }

      const pkgMeta = JSON.parse(fs.readFileSync(manifestFile, "utf8")) as Record<string, unknown>;
      const installedVersion = String(pkgMeta.version || appEntry.version || "1.0.0");

      fs.writeFileSync(
        path.join(stageAppDir, ".cora-install.json"),
        JSON.stringify(
          {
            sourceId: spec.sourceId || null,
            gitUrl,
            repoUrl: appEntry.repoUrl || null,
            branch,
            installedVersion,
            commitSha: commitSha || null,
            method,
            installedAt: Date.now()
          },
          null,
          2
        ),
        "utf8"
      );

      fs.mkdirSync(this.appsInstallRoot, { recursive: true });
      const destDir = path.join(this.appsInstallRoot, cleanId);
      fs.rmSync(destDir, { recursive: true, force: true });
      fs.cpSync(stageAppDir, destDir, { recursive: true });

      return {
        ok: true,
        appId: cleanId,
        version: installedVersion,
        installDir: destDir,
        method
      };
    } finally {
      fs.rmSync(stageRoot, { recursive: true, force: true });
    }
  }
}
