import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { hostFetch } from "./runtimeEnv";
import { sysLog } from "./systemLogger";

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
  assetName?: string | null;
  assetSize?: number | null;
  downloadUrl?: string | null;
  sha256?: string | null;
  forceUpdate?: boolean;
  source: "cloud";
}

interface CloudReleaseCheckResponse {
  ok?: boolean;
  currentVersion?: string;
  latestVersion?: string;
  tag?: string;
  hasUpdate?: boolean;
  forceUpdate?: boolean;
  publishedAt?: string | null;
  releaseNotes?: string;
  error?: string;
  asset?: {
    id: number;
    name: string;
    size: number;
    sha256?: string | null;
    downloadUrl: string;
  } | null;
}

export function readClientPackageVersion(fallback = "3.0.0"): string {
  const candidates = [
    path.resolve(__dirname, "../../package.json"),
    path.resolve(__dirname, "../package.json"),
    path.join(process.cwd(), "package.json")
  ];
  for (const pkgPath of candidates) {
    try {
      if (!fs.existsSync(pkgPath)) continue;
      const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as { name?: string; version?: string };
      if (pkg?.version && (pkg.name === "coraos-crosshost" || !pkg.name)) {
        return String(pkg.version).trim().replace(/^v/i, "");
      }
    } catch {
      /* try next candidate */
    }
  }
  return String(fallback || "3.0.0").trim().replace(/^v/i, "") || "3.0.0";
}

export async function checkOtaUpdate(opts: {
  cloudUrl: string;
  currentVersion?: string;
  platform?: string;
  arch?: string;
}): Promise<OtaCheckResult> {
  const currentVersion = String(opts.currentVersion || readClientPackageVersion()).trim().replace(/^v/i, "");
  const platform = opts.platform || process.platform;
  const arch = opts.arch || process.arch;
  const baseUrl = String(opts.cloudUrl || "https://coratvos.netlify.app").trim().replace(/\/+$/, "");

  const qs = new URLSearchParams({
    version: currentVersion,
    platform,
    arch
  });

  try {
    const res = await hostFetch(`${baseUrl}/api/releases/check?${qs.toString()}`, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(10_000)
    });
    const data = (await res.json().catch(() => ({}))) as CloudReleaseCheckResponse;
    if (!res.ok || !data.ok) {
      return {
        currentCommit: `v${currentVersion}`,
        branch: "stable",
        behindCount: 0,
        hasUpdate: false,
        currentVersion,
        source: "cloud",
        message: data.error || `官网更新服务暂不可用 (HTTP ${res.status})`
      };
    }

    const latestVersion = data.latestVersion || currentVersion;
    const hasUpdate = Boolean(data.hasUpdate);
    const asset = data.asset ?? null;
    const downloadUrl = asset?.downloadUrl
      ? asset.downloadUrl.startsWith("http")
        ? asset.downloadUrl
        : `${baseUrl}${asset.downloadUrl.startsWith("/") ? "" : "/"}${asset.downloadUrl}`
      : null;

    return {
      currentCommit: `v${currentVersion}`,
      branch: "stable",
      behindCount: hasUpdate ? 1 : 0,
      hasUpdate,
      currentVersion,
      latestVersion,
      publishedAt: data.publishedAt ?? null,
      releaseNotes: data.releaseNotes || "",
      assetName: asset?.name ?? null,
      assetSize: typeof asset?.size === "number" ? asset.size : null,
      downloadUrl,
      sha256: asset?.sha256 ?? null,
      forceUpdate: Boolean(data.forceUpdate),
      source: "cloud",
      message: hasUpdate
        ? `发现新版本 v${latestVersion} 可供升级`
        : `当前已是最新正式版 v${latestVersion}`
    };
  } catch (err) {
    sysLog.warn("OTA", `检查官网更新失败: ${err instanceof Error ? err.message : String(err)}`);
    return {
      currentCommit: `v${currentVersion}`,
      branch: "stable",
      behindCount: 0,
      hasUpdate: false,
      currentVersion,
      source: "cloud",
      message: "无法连接官网更新服务，请稍后重试"
    };
  }
}

export async function applyOtaUpdate(opts: {
  cloudUrl: string;
  currentVersion?: string;
  platform?: string;
  arch?: string;
  userDataDir: string;
  openInstaller: (filePath: string) => Promise<string | void>;
}): Promise<{ ok: boolean; filePath?: string; message: string }> {
  const platform = opts.platform || process.platform;
  const info = await checkOtaUpdate(opts);
  if (!info.downloadUrl) {
    return { ok: false, message: info.message || "未获取到当前系统架构的安装包下载地址" };
  }

  const updatesDir = path.join(opts.userDataDir, "updates");
  fs.mkdirSync(updatesDir, { recursive: true });
  const rawName = path.basename(info.assetName || `CoraOS-update-${platform}.bin`);
  const safeName = rawName.replace(/[^a-zA-Z0-9._-]/g, "_") || `CoraOS-update-${platform}.bin`;
  const destPath = path.join(updatesDir, safeName);
  const partPath = `${destPath}.part`;

  try {
    sysLog.info("OTA", `开始从官网代理下载安装包 ${safeName} (${info.latestVersion || "latest"})`);
    const res = await hostFetch(info.downloadUrl, {
      redirect: "follow",
      signal: AbortSignal.timeout(10 * 60_000)
    });
    if (!res.ok || !res.body) {
      return { ok: false, message: `下载更新包失败 (HTTP ${res.status})` };
    }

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
              hash.update(buf);
              if (!ws.write(buf)) {
                await new Promise<void>((r) => ws.once("drain", r));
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

    const digest = hash.digest("hex").toLowerCase();
    if (info.sha256 && info.sha256.toLowerCase() !== digest) {
      try {
        if (fs.existsSync(partPath)) fs.unlinkSync(partPath);
      } catch {
        /* ignore */
      }
      sysLog.error("OTA", `安装包 SHA-256 校验失败: expected=${info.sha256}, actual=${digest}`);
      return { ok: false, message: "安装包 SHA-256 完整性校验失败，已拦截安装" };
    }

    fs.renameSync(partPath, destPath);
    sysLog.info("OTA", `安装包下载并校验完成: ${destPath} (sha256=${digest.slice(0, 12)})`);

    if (platform === "linux" && process.env.APPIMAGE && destPath.toLowerCase().endsWith(".appimage")) {
      fs.chmodSync(destPath, 0o755);
      const targetAppImage = process.env.APPIMAGE;
      try {
        const tmpReplace = `${targetAppImage}.new`;
        fs.copyFileSync(destPath, tmpReplace);
        fs.chmodSync(tmpReplace, 0o755);
        fs.renameSync(tmpReplace, targetAppImage);
        return {
          ok: true,
          filePath: targetAppImage,
          message: "AppImage 更新包已就绪，重启 CoraOS 即可完成升级"
        };
      } catch {
        /* fall back to opening file/folder */
      }
    }

    const openErr = await opts.openInstaller(destPath);
    if (typeof openErr === "string" && openErr.trim()) {
      sysLog.warn("OTA", `拉起安装器返回提示: ${openErr}`);
    }

    return {
      ok: true,
      filePath: destPath,
      message:
        platform === "darwin"
          ? "已下载校验完成并打开 DMG 安装镜像，拖入 Applications 即可完成升级"
          : platform === "win32"
            ? "新版本安装程序已下载校验并启动"
            : `新版本安装包已下载至 ${destPath}`
    };
  } catch (err) {
    try {
      if (fs.existsSync(partPath)) fs.unlinkSync(partPath);
    } catch {
      /* ignore */
    }
    const msg = err instanceof Error ? err.message : String(err);
    sysLog.error("OTA", `下载更新异常: ${msg}`);
    return { ok: false, message: `下载更新包失败：${msg}` };
  }
}
