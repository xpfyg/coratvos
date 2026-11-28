const CORE_CACHED_IMAGE_HOSTS = new Set(["image.tmdb.org", "assets.fanart.tv"]);

let dynamicImageHosts: string[] = [];
let dynamicMediaHosts: string[] = [];

export function setDynamicMediaProxyRules(
  rules: Array<{ imageHosts?: string[]; mediaHosts?: string[] }>
): void {
  const imgSet = new Set<string>();
  const mediaSet = new Set<string>();
  for (const r of rules) {
    if (Array.isArray(r.imageHosts)) {
      for (const h of r.imageHosts) {
        const clean = String(h || "").trim().toLowerCase().replace(/^\*\./, "");
        if (clean) imgSet.add(clean);
      }
    }
    if (Array.isArray(r.mediaHosts)) {
      for (const h of r.mediaHosts) {
        const clean = String(h || "").trim().toLowerCase().replace(/^\*\./, "");
        if (clean) mediaSet.add(clean);
      }
    }
  }
  dynamicImageHosts = Array.from(imgSet);
  dynamicMediaHosts = Array.from(mediaSet);
}

function matchDomain(hostname: string, suffixes: readonly string[]): boolean {
  const host = hostname.toLowerCase();
  return suffixes.some((s) => host === s || host.endsWith(`.${s}`));
}

function normalizeHttps(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (trimmed.startsWith("//")) return `https:${trimmed}`;
  if (trimmed.startsWith("http://")) return trimmed.replace(/^http:\/\//, "https://");
  return trimmed;
}

/**
 * 将支持缓存代理的图片域名（系统默认 TMDB/Fanart + 已安装应用声明的 `mediaProxy.imageHosts`）
 * 包装为 `/api/img-cache?url=...`，自动解决防盗链 403 并落盘到本地宿主缓存。
 */
export function resolveCachedImageUrl(rawUrl: string | undefined): string {
  if (!rawUrl) return "";
  const clean = normalizeHttps(rawUrl);
  if (!clean) return "";
  if (clean.startsWith("/api/img-cache")) return clean;
  try {
    const parsed = new URL(clean);
    if (
      parsed.protocol === "https:" &&
      (CORE_CACHED_IMAGE_HOSTS.has(parsed.hostname.toLowerCase()) ||
        matchDomain(parsed.hostname, dynamicImageHosts))
    ) {
      return `/api/img-cache?url=${encodeURIComponent(clean)}`;
    }
  } catch {
    /* ignore relative paths */
  }
  return clean;
}

/**
 * 将防盗链音视频直链（由已安装应用通过 `mediaProxy.mediaHosts` 动态注册）
 * 包装为 `/api/media-proxy?url=...`，支持 Range 分片与拖动进度。
 */
export function resolveProxiedMediaUrl(rawUrl: string | undefined): string {
  if (!rawUrl) return "";
  const clean = normalizeHttps(rawUrl);
  if (!clean) return "";
  if (clean.startsWith("/api/media-proxy")) return clean;
  try {
    const parsed = new URL(clean);
    if (parsed.protocol === "https:" && matchDomain(parsed.hostname, dynamicMediaHosts)) {
      return `/api/media-proxy?url=${encodeURIComponent(clean)}`;
    }
  } catch {
    /* ignore */
  }
  return clean;
}
