import { execFile, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { hostFetch } from "./runtimeEnv";
import { sysLog } from "./systemLogger";

export type HostInstallKind =
  | "macos-dmg"
  | "windows-setup"
  | "windows-portable"
  | "linux-tvos"
  | "linux-deb"
  | "linux-appimage"
  | "linux-targz";

export type AssetFormat = "dmg" | "zip" | "setup" | "portable" | "appimage" | "deb" | "targz";
export type OtaUpdateMode = "auto" | "app" | "os-slot";
export type OtaUpdateTrack = "app" | "os-slot";
export type OtaUpdateStage =
  | "idle"
  | "checking"
  | "downloading"
  | "verifying"
  | "installing"
  | "restarting"
  | "done"
  | "error";

export interface OtaProgressSnapshot {
  active: boolean;
  stage: OtaUpdateStage;
  percent: number;
  downloadedBytes: number;
  totalBytes: number | null;
  speedBps: number;
  targetVersion: string | null;
  assetName: string | null;
  updateTrack: OtaUpdateTrack | null;
  message: string;
  error: string | null;
  updatedAt: number;
}

export interface GitHubReleaseAssetRaw {
  id?: number;
  name: string;
  size?: number;
  digest?: string | null;
  browser_download_url?: string;
}

export interface GitHubReleaseRaw {
  id?: number;
  tag_name?: string;
  name?: string;
  body?: string | null;
  draft?: boolean;
  prerelease?: boolean;
  published_at?: string | null;
  created_at?: string | null;
  html_url?: string;
  assets?: GitHubReleaseAssetRaw[];
}

export interface ClassifiedGitHubAsset {
  os: "darwin" | "win32" | "linux";
  arch: "x64" | "arm64" | "universal";
  format: AssetFormat;
  versioned: boolean;
  label: string;
}

export interface OtaCheckResult {
  currentCommit: string;
  branch: string;
  behindCount: number;
  hasUpdate: boolean;
  message: string;
  currentVersion: string;
  latestVersion?: string;
  publishedAt?: string | null;
  releaseNotes?: string;
  releaseUrl?: string | null;
  repo?: string;
  installKind?: HostInstallKind;
  platformLabel?: string;
  updateTrack?: OtaUpdateTrack;
  baseOsVersion?: string;
  activeSlot?: string;
  osSlotAssetName?: string | null;
  osSlotAssetSize?: number | null;
  assetName?: string | null;
  assetSize?: number | null;
  downloadUrl?: string | null;
  sha256?: string | null;
  forceUpdate?: boolean;
  source: "github" | "cloud";
}

interface ReleaseCacheEntry {
  key: string;
  fetchedAt: number;
  release: GitHubReleaseRaw;
}

const DEFAULT_GITHUB_REPO = "xpfyg/coratvos";
const RELEASE_CACHE_TTL_MS = 30_000;
const TVOS_OTA_HELPER_PATH = "/usr/local/libexec/cora-ota-apply.sh";

let cachedRelease: ReleaseCacheEntry | null = null;
let otaProgress: OtaProgressSnapshot = {
  active: false,
  stage: "idle",
  percent: 0,
  downloadedBytes: 0,
  totalBytes: null,
  speedBps: 0,
  targetVersion: null,
  assetName: null,
  updateTrack: null,
  message: "",
  error: null,
  updatedAt: Date.now()
};
let activeApplyPromise: Promise<{ ok: boolean; filePath?: string; message: string }> | null = null;

function patchOtaProgress(patch: Partial<OtaProgressSnapshot>): void {
  otaProgress = {
    ...otaProgress,
    ...patch,
    updatedAt: Date.now()
  };
}

export function getOtaProgress(): OtaProgressSnapshot {
  return { ...otaProgress };
}

export function clearOtaReleaseCache(): void {
  cachedRelease = null;
}

function readPackageJson(): { name?: string; version?: string; homepage?: string; repository?: string | { url?: string } } | null {
  const candidates = [
    path.resolve(__dirname, "../../package.json"),
    path.resolve(__dirname, "../package.json"),
    path.join(process.cwd(), "package.json")
  ];
  for (const pkgPath of candidates) {
    try {
      if (!fs.existsSync(pkgPath)) continue;
      const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as {
        name?: string;
        version?: string;
        homepage?: string;
        repository?: string | { url?: string };
      };
      if (pkg?.version && (pkg.name === "coraos-crosshost" || !pkg.name)) {
        return pkg;
      }
    } catch {
      /* try next candidate */
    }
  }
  return null;
}

export function readClientPackageVersion(fallback = "3.0.0"): string {
  const pkg = readPackageJson();
  if (pkg?.version) {
    return String(pkg.version).trim().replace(/^v/i, "") || "3.0.0";
  }
  return String(fallback || "3.0.0").trim().replace(/^v/i, "") || "3.0.0";
}

function parseRepoSlug(raw: string): string | null {
  const trimmed = String(raw || "").trim();
  if (!trimmed) return null;
  const cleaned = trimmed
    .replace(/^git\+/, "")
    .replace(/^https?:\/\/github\.com\//i, "")
    .replace(/^git@github\.com:/i, "")
    .replace(/\.git$/i, "")
    .replace(/#.*$/, "")
    .replace(/^\/+|\/+$/g, "");
  const m = cleaned.match(/^([a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+)/);
  return m ? m[1] : null;
}

export function resolveGitHubRepo(explicitRepo?: string): string {
  const direct = parseRepoSlug(explicitRepo || process.env.CORA_GITHUB_REPO || "");
  if (direct) return direct;

  const pkg = readPackageJson();
  if (pkg) {
    const repoField = typeof pkg.repository === "string" ? pkg.repository : pkg.repository?.url || "";
    const fromRepo = parseRepoSlug(repoField);
    if (fromRepo) return fromRepo;
    const fromHomepage = parseRepoSlug(pkg.homepage || "");
    if (fromHomepage) return fromHomepage;
  }
  return DEFAULT_GITHUB_REPO;
}

export function normalizeVersion(raw: string): string {
  return String(raw || "")
    .trim()
    .replace(/^v/i, "")
    .split("+")[0];
}

export function extractMajorVersion(raw: string): number {
  const clean = normalizeVersion(raw);
  const first = parseInt(clean.split(".")[0] || "0", 10);
  return Number.isFinite(first) ? first : 0;
}

export function readTvosSystemReleaseInfo(releaseFilePath = "/etc/coraos-release"): {
  baseOsVersion?: string;
  activeSlot?: string;
} {
  let baseOsVersion: string | undefined;
  let activeSlot: string | undefined;
  try {
    if (fs.existsSync(releaseFilePath)) {
      const text = fs.readFileSync(releaseFilePath, "utf8");
      const m = text.match(/^CORAOS_VERSION=["']?([^"'\r\n]+)["']?/m);
      if (m?.[1]) baseOsVersion = normalizeVersion(m[1]);
    }
  } catch {
    /* ignore */
  }
  try {
    if (fs.existsSync("/proc/cmdline")) {
      const cmdline = fs.readFileSync("/proc/cmdline", "utf8");
      const sm = cmdline.match(/\bcoraos\.slot=([ab])\b/i);
      if (sm?.[1]) activeSlot = sm[1].toLowerCase();
    }
  } catch {
    /* ignore */
  }
  return { baseOsVersion, activeSlot };
}

export function selectTvosSlotAsset(
  assets: GitHubReleaseAssetRaw[],
  arch: string
): GitHubReleaseAssetRaw | null {
  const targetArch: "arm64" | "x64" = arch === "arm64" || arch === "aarch64" ? "arm64" : "x64";
  const matched = assets.filter((a) => {
    const lower = String(a?.name || "").toLowerCase();
    if (!a?.browser_download_url || !lower.includes("tvos-slot-") || !lower.endsWith(".img.xz")) {
      return false;
    }
    const isArm = lower.includes("arm64") || lower.includes("aarch64");
    return targetArch === "arm64" ? isArm : !isArm;
  });
  if (matched.length === 0) return null;
  matched.sort((a, b) => Number(/^coraos-v\d+\.\d+/i.test(b.name)) - Number(/^coraos-v\d+\.\d+/i.test(a.name)));
  return matched[0];
}

export function compareSemver(a: string, b: string): number {
  const cleanA = normalizeVersion(a);
  const cleanB = normalizeVersion(b);
  const [mainA, preA = ""] = cleanA.split("-", 2);
  const [mainB, preB = ""] = cleanB.split("-", 2);
  const partsA = mainA.split(".").map((n) => parseInt(n, 10) || 0);
  const partsB = mainB.split(".").map((n) => parseInt(n, 10) || 0);
  const len = Math.max(partsA.length, partsB.length, 3);
  for (let i = 0; i < len; i += 1) {
    const va = partsA[i] || 0;
    const vb = partsB[i] || 0;
    if (va !== vb) return va - vb;
  }
  if (!preA && preB) return 1;
  if (preA && !preB) return -1;
  if (preA && preB) return preA.localeCompare(preB);
  return 0;
}

export function detectHostInstallKind(opts?: {
  platform?: string;
  arch?: string;
  env?: NodeJS.ProcessEnv;
  execPath?: string;
  hasCoraosReleaseFile?: boolean;
  hasDpkg?: boolean;
  hasDpkgPackageInfo?: boolean;
}): HostInstallKind {
  const platform = (opts?.platform || process.platform).toLowerCase();
  const env = opts?.env ?? process.env;
  const execPath = opts?.execPath ?? process.execPath;

  if (platform === "darwin" || platform === "macos") {
    return "macos-dmg";
  }
  if (platform === "win32" || platform === "windows") {
    return env.PORTABLE_EXECUTABLE_FILE ? "windows-portable" : "windows-setup";
  }

  if (env.APPIMAGE) {
    return "linux-appimage";
  }

  const hasDpkg =
    typeof opts?.hasDpkg === "boolean" ? opts.hasDpkg : fs.existsSync("/usr/bin/dpkg");
  const hasCoraosRelease =
    typeof opts?.hasCoraosReleaseFile === "boolean"
      ? opts.hasCoraosReleaseFile
      : fs.existsSync("/etc/coraos-release");

  if (hasCoraosRelease && hasDpkg) {
    return "linux-tvos";
  }

  const hasDpkgPackageInfo =
    typeof opts?.hasDpkgPackageInfo === "boolean"
      ? opts.hasDpkgPackageInfo
      : execPath.startsWith("/opt/CoraOS/") ||
        fs.existsSync("/var/lib/dpkg/info/coraos.list") ||
        fs.existsSync("/var/lib/dpkg/info/coraos-crosshost.list");

  if (hasDpkg && hasDpkgPackageInfo) {
    return "linux-deb";
  }

  return "linux-targz";
}

export function describeHostTarget(installKind: HostInstallKind, arch: string): string {
  const normArch = arch === "arm64" || arch === "aarch64" ? "ARM64" : "x64";
  switch (installKind) {
    case "macos-dmg":
      return `macOS ${normArch === "ARM64" ? "Apple Silicon" : "Intel"} (.dmg)`;
    case "windows-portable":
      return `Windows ${normArch} 便携版 (.exe)`;
    case "windows-setup":
      return `Windows ${normArch} 安装版 (.exe)`;
    case "linux-tvos":
      return `CoraOS TVOS (${normArch === "ARM64" ? "ARM64" : "x86_64"})`;
    case "linux-deb":
      return `Linux (${normArch === "ARM64" ? "ARM64" : "x86_64"})`;
    case "linux-appimage":
      return `Linux ${normArch === "ARM64" ? "ARM64" : "x86_64"} (.AppImage)`;
    case "linux-targz":
    default:
      return `Linux ${normArch === "ARM64" ? "ARM64" : "x86_64"}`;
  }
}

function extractSha256(digest?: string | null): string | null {
  const m = String(digest || "")
    .trim()
    .match(/^(?:sha256:)?([a-f0-9]{64})$/i);
  return m ? m[1].toLowerCase() : null;
}

export function classifyGitHubAsset(name: string): ClassifiedGitHubAsset | null {
  const lower = String(name || "").trim().toLowerCase();
  if (!lower) return null;

  // Strictly exclude full-disk OS flasher images, ISOs, checksums, signatures, and updater metadata
  if (
    lower.endsWith(".img") ||
    lower.endsWith(".img.xz") ||
    lower.endsWith(".img.gz") ||
    lower.endsWith(".raw.xz") ||
    lower.endsWith(".iso") ||
    lower.endsWith(".sha256") ||
    lower.endsWith(".sha256sum") ||
    lower.endsWith(".sig") ||
    lower.endsWith(".asc") ||
    lower.endsWith(".blockmap") ||
    lower.endsWith(".yml") ||
    lower.endsWith(".yaml") ||
    lower.includes("-tvos-") ||
    lower.includes("tvos-")
  ) {
    return null;
  }

  const versioned = /^coraos-v\d+\.\d+/i.test(name);

  if (lower.endsWith(".dmg") || (lower.endsWith(".zip") && (lower.includes("macos") || lower.includes("darwin") || (!lower.includes("win") && !lower.includes("linux"))))) {
    const arch: "x64" | "arm64" | "universal" =
      lower.includes("arm64") || lower.includes("aarch64")
        ? "arm64"
        : lower.includes("x64") || lower.includes("amd64") || lower.includes("x86_64")
          ? "x64"
          : "universal";
    const format: AssetFormat = lower.endsWith(".dmg") ? "dmg" : "zip";
    return {
      os: "darwin",
      arch,
      format,
      versioned,
      label: `macOS ${arch === "universal" ? "Universal" : arch.toUpperCase()} (.${format})`
    };
  }

  if (lower.endsWith(".exe") || lower.endsWith(".msi") || (lower.endsWith(".zip") && lower.includes("win"))) {
    const arch: "x64" | "arm64" = lower.includes("arm64") || lower.includes("aarch64") ? "arm64" : "x64";
    const format: AssetFormat = lower.endsWith(".zip")
      ? "zip"
      : lower.includes("portable")
        ? "portable"
        : "setup";
    return {
      os: "win32",
      arch,
      format,
      versioned,
      label:
        format === "portable"
          ? `Windows ${arch} 便携版 (.exe)`
          : format === "zip"
            ? `Windows ${arch} 压缩包 (.zip)`
            : `Windows ${arch} 安装版 (.exe)`
    };
  }

  if (lower.endsWith(".appimage") || lower.endsWith(".deb") || lower.endsWith(".tar.gz") || lower.endsWith(".tgz")) {
    const arch: "x64" | "arm64" =
      lower.includes("arm64") || lower.includes("aarch64") ? "arm64" : "x64";
    const format: AssetFormat = lower.endsWith(".appimage")
      ? "appimage"
      : lower.endsWith(".deb")
        ? "deb"
        : "targz";
    const archTag = arch === "arm64" ? "ARM64" : "x86_64";
    return {
      os: "linux",
      arch,
      format,
      versioned,
      label:
        format === "appimage"
          ? `Linux ${archTag} (.AppImage)`
          : format === "deb"
            ? `Linux ${archTag} (.deb)`
            : `Linux ${archTag} (.tar.gz)`
    };
  }

  return null;
}

export function selectReleaseAssetForHost(
  assets: GitHubReleaseAssetRaw[],
  opts?: {
    platform?: string;
    arch?: string;
    installKind?: HostInstallKind;
    hasDpkg?: boolean;
  }
): { asset: GitHubReleaseAssetRaw; meta: ClassifiedGitHubAsset } | null {
  const rawPlatform = (opts?.platform || process.platform).toLowerCase();
  const targetOs: "darwin" | "win32" | "linux" =
    rawPlatform === "darwin" || rawPlatform === "macos"
      ? "darwin"
      : rawPlatform === "win32" || rawPlatform === "windows"
        ? "win32"
        : "linux";

  const rawArch = (opts?.arch || process.arch).toLowerCase();
  const targetArch: "arm64" | "x64" =
    rawArch === "arm64" || rawArch === "aarch64" ? "arm64" : "x64";

  const installKind =
    opts?.installKind || detectHostInstallKind({ platform: targetOs, arch: targetArch, hasDpkg: opts?.hasDpkg });

  const hasDpkg =
    typeof opts?.hasDpkg === "boolean"
      ? opts.hasDpkg
      : targetOs === "linux" && fs.existsSync("/usr/bin/dpkg");

  const candidates = assets
    .filter((a) => Boolean(a?.name) && Boolean(a?.browser_download_url))
    .map((asset) => {
      const meta = classifyGitHubAsset(asset.name);
      return meta ? { asset, meta } : null;
    })
    .filter((entry): entry is { asset: GitHubReleaseAssetRaw; meta: ClassifiedGitHubAsset } => Boolean(entry))
    .filter((entry) => entry.meta.os === targetOs);

  if (candidates.length === 0) return null;

  const pickByPredicates = (
    predicates: Array<(m: ClassifiedGitHubAsset) => boolean>
  ): { asset: GitHubReleaseAssetRaw; meta: ClassifiedGitHubAsset } | null => {
    for (const pred of predicates) {
      const matched = candidates.filter((c) => pred(c.meta));
      if (matched.length > 0) {
        // Prefer versioned filename (CoraOS-vX.Y.Z-...) over unversioned alias (CoraOS-...)
        matched.sort((a, b) => Number(b.meta.versioned) - Number(a.meta.versioned));
        return matched[0];
      }
    }
    return null;
  };

  if (targetOs === "darwin") {
    return pickByPredicates([
      (m) => m.arch === targetArch && m.format === "dmg",
      (m) => m.arch === "universal" && m.format === "dmg",
      (m) => m.arch === targetArch && m.format === "zip",
      (m) => m.arch === "universal" && m.format === "zip"
    ]);
  }

  if (targetOs === "win32") {
    const formatOrder: AssetFormat[] =
      installKind === "windows-portable" ? ["portable", "setup", "zip"] : ["setup", "portable", "zip"];
    const preds: Array<(m: ClassifiedGitHubAsset) => boolean> = [];
    for (const fmt of formatOrder) {
      preds.push((m) => m.arch === targetArch && m.format === fmt);
    }
    if (targetArch === "arm64") {
      // Windows on ARM64 can transparently run x64 builds when no native ARM64 release asset exists
      for (const fmt of formatOrder) {
        preds.push((m) => m.arch === "x64" && m.format === fmt);
      }
    }
    return pickByPredicates(preds);
  }

  // Linux: strictly require exact CPU architecture (never mix amd64 and arm64)
  const linuxFormatOrder: AssetFormat[] =
    installKind === "linux-appimage"
      ? ["appimage", "targz", "deb"]
      : installKind === "linux-tvos" || installKind === "linux-deb"
        ? ["deb", "appimage", "targz"]
        : hasDpkg
          ? ["appimage", "deb", "targz"]
          : ["appimage", "targz"];

  return pickByPredicates(linuxFormatOrder.map((fmt) => (m) => m.arch === targetArch && m.format === fmt));
}

async function fetchJsonWithOptionalAuth(url: string, currentVersion: string): Promise<{ ok: boolean; status: number; data: unknown }> {
  const token = (process.env.CORA_GITHUB_TOKEN || "").trim();
  const baseHeaders: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "User-Agent": `CoraOS-Updater/${currentVersion}`
  };

  const doReq = async (withAuth: boolean) => {
    const headers = withAuth && token ? { ...baseHeaders, Authorization: `Bearer ${token}` } : baseHeaders;
    const res = await hostFetch(url, {
      headers,
      signal: AbortSignal.timeout(12_000)
    });
    const data = await res.json().catch(() => null);
    return { ok: res.ok, status: res.status, data };
  };

  const first = await doReq(Boolean(token));
  if (first.status === 401 && token) {
    return doReq(false);
  }
  return first;
}

async function fetchLatestGitHubRelease(opts: {
  repo: string;
  apiBaseUrl: string;
  currentVersion: string;
  includePrerelease: boolean;
  forceRefresh: boolean;
}): Promise<{ ok: true; release: GitHubReleaseRaw } | { ok: false; status: number; error: string }> {
  const cacheKey = `${opts.apiBaseUrl}|${opts.repo}|${opts.includePrerelease ? "pre" : "stable"}`;
  if (
    !opts.forceRefresh &&
    cachedRelease &&
    cachedRelease.key === cacheKey &&
    Date.now() - cachedRelease.fetchedAt < RELEASE_CACHE_TTL_MS
  ) {
    return { ok: true, release: cachedRelease.release };
  }

  let release: GitHubReleaseRaw | null = null;
  let lastStatus = 0;

  if (!opts.includePrerelease) {
    const latestUrl = `${opts.apiBaseUrl}/repos/${opts.repo}/releases/latest`;
    const res = await fetchJsonWithOptionalAuth(latestUrl, opts.currentVersion);
    lastStatus = res.status;
    if (res.ok && res.data && typeof res.data === "object" && !Array.isArray(res.data)) {
      const candidate = res.data as GitHubReleaseRaw;
      if (!candidate.draft) {
        release = candidate;
      }
    } else if (res.status !== 404) {
      const msg =
        (res.data as { message?: string } | null)?.message || `GitHub Release 接口返回 HTTP ${res.status}`;
      return { ok: false, status: res.status, error: msg };
    }
  }

  if (!release) {
    const listUrl = `${opts.apiBaseUrl}/repos/${opts.repo}/releases?per_page=10`;
    const res = await fetchJsonWithOptionalAuth(listUrl, opts.currentVersion);
    lastStatus = res.status;
    if (!res.ok || !Array.isArray(res.data)) {
      const msg =
        (res.data as { message?: string } | null)?.message || `GitHub Release 列表请求失败 (HTTP ${res.status})`;
      return { ok: false, status: res.status, error: msg };
    }
    const list = res.data as GitHubReleaseRaw[];
    release =
      list.find((r) => !r.draft && (opts.includePrerelease || !r.prerelease)) ||
      list.find((r) => !r.draft) ||
      null;
  }

  if (!release) {
    return { ok: false, status: lastStatus || 404, error: `仓库 ${opts.repo} 暂无已发布的 Release 版本` };
  }

  cachedRelease = { key: cacheKey, fetchedAt: Date.now(), release };
  return { ok: true, release };
}

export async function checkOtaUpdate(opts?: {
  repo?: string;
  githubApiBaseUrl?: string;
  cloudUrl?: string;
  currentVersion?: string;
  baseOsVersion?: string;
  platform?: string;
  arch?: string;
  installKind?: HostInstallKind;
  hasDpkg?: boolean;
  hasAbSlots?: boolean;
  updateMode?: OtaUpdateMode;
  includePrerelease?: boolean;
  forceRefresh?: boolean;
}): Promise<OtaCheckResult> {
  const currentVersion = normalizeVersion(opts?.currentVersion || readClientPackageVersion()) || "3.0.0";
  const platform = opts?.platform || process.platform;
  const arch = opts?.arch || process.arch;
  const repo = resolveGitHubRepo(opts?.repo);
  const apiBaseUrl = (
    opts?.githubApiBaseUrl ||
    process.env.CORA_GITHUB_API_BASE_URL ||
    "https://api.github.com"
  ).replace(/\/+$/, "");
  const includePrerelease =
    typeof opts?.includePrerelease === "boolean"
      ? opts.includePrerelease
      : process.env.CORA_INCLUDE_PRERELEASE === "1";
  const installKind =
    opts?.installKind || detectHostInstallKind({ platform, arch, hasDpkg: opts?.hasDpkg });
  const fallbackLabel = describeHostTarget(installKind, arch);
  const tvosSysInfo = installKind === "linux-tvos" ? readTvosSystemReleaseInfo() : {};
  const baseOsVersion = normalizeVersion(opts?.baseOsVersion || tvosSysInfo.baseOsVersion || currentVersion) || currentVersion;
  const activeSlot = tvosSysInfo.activeSlot;
  const hasAbSlots =
    typeof opts?.hasAbSlots === "boolean"
      ? opts.hasAbSlots
      : installKind === "linux-tvos" &&
        (fs.existsSync("/dev/disk/by-partlabel/CORAOS_SYS_B") ||
          fs.existsSync("/dev/disk/by-label/CORAOS_SYS_A") ||
          Boolean(activeSlot));
  const updateMode: OtaUpdateMode = opts?.updateMode || "auto";

  try {
    const fetched = await fetchLatestGitHubRelease({
      repo,
      apiBaseUrl,
      currentVersion,
      includePrerelease,
      forceRefresh: opts?.forceRefresh !== false
    });

    if (!fetched.ok) {
      return {
        currentCommit: `v${currentVersion}`,
        branch: includePrerelease ? "prerelease" : "stable",
        behindCount: 0,
        hasUpdate: false,
        currentVersion,
        baseOsVersion: installKind === "linux-tvos" ? baseOsVersion : undefined,
        activeSlot,
        repo,
        installKind,
        platformLabel: fallbackLabel,
        updateTrack: "app",
        source: "github",
        message: `检查更新失败：${fetched.error}`
      };
    }

    const rel = fetched.release;
    const latestTag = String(rel.tag_name || rel.name || `v${currentVersion}`).trim();
    const latestVersion = normalizeVersion(latestTag) || currentVersion;
    const releaseNotes = typeof rel.body === "string" ? rel.body.trim() : "";
    const assets = Array.isArray(rel.assets) ? rel.assets : [];

    const appMatched = selectReleaseAssetForHost(assets, {
      platform,
      arch,
      installKind,
      hasDpkg: opts?.hasDpkg
    });
    const slotAsset = installKind === "linux-tvos" && hasAbSlots ? selectTvosSlotAsset(assets, arch) : null;
    const isMajorJump = extractMajorVersion(latestVersion) > extractMajorVersion(baseOsVersion);
    const notesForceOsUpgrade = /\[tvos-os-upgrade\]|\[full-os\]|CORA_OS_UPGRADE\s*:\s*true/i.test(releaseNotes);
    const wantsOsSlot =
      installKind === "linux-tvos" &&
      hasAbSlots &&
      Boolean(slotAsset) &&
      (updateMode === "os-slot" || (updateMode === "auto" && (isMajorJump || notesForceOsUpgrade)));

    const updateTrack: OtaUpdateTrack = wantsOsSlot ? "os-slot" : "app";
    const hasUpdate = wantsOsSlot
      ? compareSemver(latestVersion, baseOsVersion) > 0
      : compareSemver(latestVersion, currentVersion) > 0;

    const chosenAsset = wantsOsSlot ? slotAsset : appMatched?.asset ?? null;
    const assetName = chosenAsset?.name ?? null;
    const assetSize = typeof chosenAsset?.size === "number" ? chosenAsset.size : null;
    const downloadUrl = chosenAsset?.browser_download_url ?? null;
    const sha256 = extractSha256(chosenAsset?.digest);
    const platformLabel = wantsOsSlot
      ? `CoraOS 完整系统固件 (${arch === "arm64" ? "ARM64" : "x86_64"})`
      : appMatched?.meta.label || fallbackLabel;

    return {
      currentCommit: `v${currentVersion}`,
      branch: rel.prerelease ? "prerelease" : "stable",
      behindCount: hasUpdate ? 1 : 0,
      hasUpdate,
      currentVersion,
      baseOsVersion: installKind === "linux-tvos" ? baseOsVersion : undefined,
      activeSlot,
      latestVersion,
      publishedAt: rel.published_at || rel.created_at || null,
      releaseNotes,
      releaseUrl: rel.html_url || `https://github.com/${repo}/releases/tag/${encodeURIComponent(latestTag)}`,
      repo,
      installKind,
      platformLabel,
      updateTrack,
      osSlotAssetName: slotAsset?.name ?? null,
      osSlotAssetSize: typeof slotAsset?.size === "number" ? slotAsset.size : null,
      assetName,
      assetSize,
      downloadUrl,
      sha256,
      forceUpdate: false,
      source: "github",
      message: hasUpdate
        ? chosenAsset
          ? wantsOsSlot
            ? `发现系统底层大版本 v${latestVersion}（支持无损系统升级）`
            : `发现新版本 v${latestVersion}`
          : `发现新版本 v${latestVersion}，但当前暂未提供适配本机的安装包`
        : `当前已是最新版本 v${latestVersion}`
    };
  } catch (err) {
    sysLog.warn("OTA", `直连 GitHub Release 检查失败 (${repo}): ${err instanceof Error ? err.message : String(err)}`);
    return {
      currentCommit: `v${currentVersion}`,
      branch: includePrerelease ? "prerelease" : "stable",
      behindCount: 0,
      hasUpdate: false,
      currentVersion,
      baseOsVersion: installKind === "linux-tvos" ? baseOsVersion : undefined,
      activeSlot,
      repo,
      installKind,
      platformLabel: fallbackLabel,
      updateTrack: "app",
      source: "github",
      message: "无法连接更新服务器，请检查网络连接或代理设置后重试"
    };
  }
}

function runExecFile(cmd: string, args: string[], timeoutMs = 120_000): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(cmd, args, { encoding: "utf8", timeout: timeoutMs }, (err, stdout, stderr) => {
      resolve({
        ok: !err,
        stdout: (stdout || "").trim(),
        stderr: (stderr || "").trim()
      });
    });
  });
}

export async function applyOtaUpdate(opts: {
  repo?: string;
  githubApiBaseUrl?: string;
  cloudUrl?: string;
  currentVersion?: string;
  baseOsVersion?: string;
  platform?: string;
  arch?: string;
  installKind?: HostInstallKind;
  hasDpkg?: boolean;
  hasAbSlots?: boolean;
  updateMode?: OtaUpdateMode;
  appImagePath?: string;
  tvosHelperPath?: string;
  userDataDir: string;
  openInstaller: (filePath: string) => Promise<string | void>;
}): Promise<{ ok: boolean; filePath?: string; message: string }> {
  if (activeApplyPromise) {
    return activeApplyPromise;
  }

  const run = async (): Promise<{ ok: boolean; filePath?: string; message: string }> => {
    const platform = opts.platform || process.platform;
    patchOtaProgress({
      active: true,
      stage: "checking",
      percent: 2,
      downloadedBytes: 0,
      totalBytes: null,
      speedBps: 0,
      targetVersion: null,
      assetName: null,
      updateTrack: null,
      message: "正在连接更新服务器并匹配安装包…",
      error: null
    });

    const info = await checkOtaUpdate({
      repo: opts.repo,
      githubApiBaseUrl: opts.githubApiBaseUrl,
      cloudUrl: opts.cloudUrl,
      currentVersion: opts.currentVersion,
      baseOsVersion: opts.baseOsVersion,
      platform,
      arch: opts.arch,
      installKind: opts.installKind,
      hasDpkg: opts.hasDpkg,
      hasAbSlots: opts.hasAbSlots,
      updateMode: opts.updateMode,
      forceRefresh: false
    });

    if (!info.downloadUrl) {
      const msg = info.message || "未匹配到适用于当前设备的更新包";
      patchOtaProgress({ active: false, stage: "error", percent: 0, speedBps: 0, error: msg, message: msg });
      return { ok: false, message: msg };
    }

    const updatesDir = path.join(opts.userDataDir, "updates");
    fs.mkdirSync(updatesDir, { recursive: true });
    const rawName = path.basename(info.assetName || `CoraOS-update-${platform}.bin`);
    const safeName = rawName.replace(/[^a-zA-Z0-9._-]/g, "_") || `CoraOS-update-${platform}.bin`;
    const destPath = path.join(updatesDir, safeName);
    const partPath = `${destPath}.part`;

    try {
      sysLog.info(
        "OTA",
        `开始从 GitHub Release (${info.repo || DEFAULT_GITHUB_REPO}) 下载 ${safeName} (${info.latestVersion || "latest"})`
      );
      patchOtaProgress({
        active: true,
        stage: "downloading",
        percent: 4,
        downloadedBytes: 0,
        totalBytes: info.assetSize ?? null,
        speedBps: 0,
        targetVersion: info.latestVersion || null,
        assetName: safeName,
        updateTrack: info.updateTrack || "app",
        message: `正在下载 v${info.latestVersion || ""} 系统更新…`,
        error: null
      });

      const res = await hostFetch(info.downloadUrl, {
        redirect: "follow",
        headers: {
          "User-Agent": `CoraOS-Updater/${info.currentVersion}`
        },
        signal: AbortSignal.timeout(10 * 60_000)
      });
      if (!res.ok || !res.body) {
        const msg = `下载更新包失败 (HTTP ${res.status})`;
        patchOtaProgress({ active: false, stage: "error", speedBps: 0, error: msg, message: msg });
        return { ok: false, message: msg };
      }

      const contentLen = Number(res.headers.get("content-length") || 0);
      const totalBytes = contentLen > 0 ? contentLen : info.assetSize && info.assetSize > 0 ? info.assetSize : null;
      let downloadedBytes = 0;
      let lastTickAt = Date.now();
      let lastTickBytes = 0;
      let smoothedSpeed = 0;

      const hash = crypto.createHash("sha256");
      const ws = fs.createWriteStream(partPath);
      const reader = res.body.getReader();

      await new Promise<void>((resolve, reject) => {
        let settled = false;
        const fail = (err: unknown) => {
          if (settled) return;
          settled = true;
          ws.destroy();
          reject(err);
        };
        ws.on("error", fail);
        (async () => {
          try {
            while (true) {
              const { done, value } = await reader.read();
              if (done) break;
              if (value && value.byteLength > 0) {
                const buf = Buffer.from(value);
                downloadedBytes += buf.byteLength;
                hash.update(buf);
                if (!ws.write(buf)) {
                  await new Promise<void>((r) => ws.once("drain", r));
                }
                const now = Date.now();
                const dt = now - lastTickAt;
                if (dt >= 150) {
                  const instSpeed = ((downloadedBytes - lastTickBytes) * 1000) / Math.max(dt, 1);
                  smoothedSpeed = smoothedSpeed > 0 ? smoothedSpeed * 0.65 + instSpeed * 0.35 : instSpeed;
                  lastTickAt = now;
                  lastTickBytes = downloadedBytes;
                  const pct =
                    totalBytes && totalBytes > 0
                      ? Math.min(85, Math.max(4, Math.round(4 + (downloadedBytes / totalBytes) * 81)))
                      : Math.min(80, 10 + Math.floor(downloadedBytes / (2 * 1024 * 1024)));
                  patchOtaProgress({
                    active: true,
                    stage: "downloading",
                    percent: pct,
                    downloadedBytes,
                    totalBytes,
                    speedBps: Math.round(smoothedSpeed),
                    message: `正在下载 v${info.latestVersion || ""} 系统更新…`
                  });
                }
              }
            }
            ws.end(() => {
              if (!settled) {
                settled = true;
                resolve();
              }
            });
          } catch (err) {
            fail(err);
          }
        })();
      });

      patchOtaProgress({
        active: true,
        stage: "verifying",
        percent: 88,
        downloadedBytes,
        totalBytes: totalBytes ?? downloadedBytes,
        speedBps: 0,
        message: "正在校验更新包完整性 (SHA-256)…"
      });

      const digest = hash.digest("hex").toLowerCase();
      if (info.sha256 && info.sha256.toLowerCase() !== digest) {
        try {
          if (fs.existsSync(partPath)) fs.unlinkSync(partPath);
        } catch {
          /* ignore */
        }
        sysLog.error("OTA", `安装包 SHA-256 校验失败: expected=${info.sha256}, actual=${digest}`);
        const msg = "安装包 SHA-256 完整性校验失败，已自动拦截安装";
        patchOtaProgress({ active: false, stage: "error", speedBps: 0, error: msg, message: msg });
        return { ok: false, message: msg };
      }

      fs.renameSync(partPath, destPath);
      sysLog.info("OTA", `安装包下载并校验完成: ${destPath} (sha256=${digest.slice(0, 12)})`);

      const lowerDest = destPath.toLowerCase();

      patchOtaProgress({
        active: true,
        stage: "installing",
        percent: 94,
        speedBps: 0,
        message:
          info.updateTrack === "os-slot"
            ? "正在写入新系统固件，请勿断电…"
            : "正在安装新版本系统组件…"
      });

      // 1. Linux AppImage: atomic in-place replacement
      const targetAppImage = opts.appImagePath ?? process.env.APPIMAGE;
      if (platform === "linux" && targetAppImage && lowerDest.endsWith(".appimage")) {
        fs.chmodSync(destPath, 0o755);
        try {
          const tmpReplace = `${targetAppImage}.new`;
          fs.copyFileSync(destPath, tmpReplace);
          fs.chmodSync(tmpReplace, 0o755);
          fs.renameSync(tmpReplace, targetAppImage);
          const msg = `已升级至 v${info.latestVersion || ""}，重启 CoraOS 即可生效`;
          patchOtaProgress({ active: false, stage: "done", percent: 100, speedBps: 0, message: msg });
          return { ok: true, filePath: targetAppImage, message: msg };
        } catch (err) {
          sysLog.warn("OTA", `AppImage 原地替换失败，回退打开下载目录: ${(err as Error).message}`);
        }
      }

      // 2. Standalone Linux TVOS: Track-2 Major A/B Full-OS Slot Image OR Track-1 Minor App Hot-Overlay (.deb)
      const tvosHelper = opts.tvosHelperPath ?? TVOS_OTA_HELPER_PATH;
      if (platform === "linux" && info.updateTrack === "os-slot" && lowerDest.endsWith(".img.xz") && fs.existsSync(tvosHelper)) {
        const slotRes = await runExecFile(
          "sudo",
          ["-n", tvosHelper, "--slot-image", destPath, "--version", info.latestVersion || "latest"],
          10 * 60_000
        );
        if (slotRes.ok) {
          const msg = `系统底层固件 v${info.latestVersion || ""} 已写入完成，正在重启切换至新系统…`;
          patchOtaProgress({ active: true, stage: "restarting", percent: 100, speedBps: 0, message: msg });
          return { ok: true, filePath: destPath, message: msg };
        }
        const msg = `写入系统固件失败：${slotRes.stderr || slotRes.stdout || "请检查系统权限"}`;
        patchOtaProgress({ active: false, stage: "error", speedBps: 0, error: msg, message: msg });
        return { ok: false, filePath: destPath, message: msg };
      }

      if (platform === "linux" && lowerDest.endsWith(".deb") && fs.existsSync(tvosHelper)) {
        const installRes = await runExecFile("sudo", ["-n", tvosHelper, destPath], 120_000);
        if (installRes.ok) {
          const msg = `已安装 v${info.latestVersion || ""} 更新，正在自动重启桌面生效…`;
          patchOtaProgress({ active: true, stage: "restarting", percent: 100, speedBps: 0, message: msg });
          return { ok: true, filePath: destPath, message: msg };
        }
        sysLog.warn("OTA", `TVOS 静默安装助手返回失败，回退桌面打开: ${installRes.stderr || installRes.stdout}`);
      }

      // 3. Windows Setup Installer (.exe): launch detached NSIS wizard
      if (platform === "win32" && lowerDest.endsWith(".exe") && !lowerDest.includes("portable")) {
        try {
          const child = spawn(destPath, [], { detached: true, stdio: "ignore" });
          child.unref();
          const msg = `已下载并启动 v${info.latestVersion || ""} 安装向导，按提示完成升级即可`;
          patchOtaProgress({ active: false, stage: "done", percent: 100, speedBps: 0, message: msg });
          return { ok: true, filePath: destPath, message: msg };
        } catch (err) {
          sysLog.warn("OTA", `spawn 启动 Windows 安装器失败，回退 shell.openPath: ${(err as Error).message}`);
        }
      }

      if (platform === "linux" && lowerDest.endsWith(".appimage")) {
        try {
          fs.chmodSync(destPath, 0o755);
        } catch {
          /* ignore */
        }
      }

      const openErr = await opts.openInstaller(destPath);
      if (typeof openErr === "string" && openErr.trim()) {
        sysLog.warn("OTA", `拉起安装器返回提示: ${openErr}`);
      }

      const msg =
        platform === "darwin"
          ? `已下载并校验 ${safeName}，拖入 Applications 即可完成升级`
          : platform === "win32"
            ? lowerDest.includes("portable")
              ? `新版本便携版 ${safeName} 已下载校验完成`
              : `新版本安装程序 ${safeName} 已下载校验并启动`
            : lowerDest.endsWith(".deb")
              ? `新版本安装包已下载至 ${destPath}`
              : `新版本安装包已下载至 ${destPath}`;

      patchOtaProgress({ active: false, stage: "done", percent: 100, speedBps: 0, message: msg });
      return { ok: true, filePath: destPath, message: msg };
    } catch (err) {
      try {
        if (fs.existsSync(partPath)) fs.unlinkSync(partPath);
      } catch {
        /* ignore */
      }
      const msg = `下载更新失败：${err instanceof Error ? err.message : String(err)}`;
      sysLog.error("OTA", msg);
      patchOtaProgress({ active: false, stage: "error", speedBps: 0, error: msg, message: msg });
      return { ok: false, message: msg };
    }
  };

  activeApplyPromise = run().finally(() => {
    activeApplyPromise = null;
  });
  return activeApplyPromise;
}
