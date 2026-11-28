const CACHED_IMAGE_HOSTS = new Set(["image.tmdb.org", "assets.fanart.tv"]);

const QISHUI_IMAGE_SUFFIXES = [
  "byteimg.com",
  "douyinpic.com",
  "douyinstatic.com",
  "pstatp.com",
  "snssdk.com",
  "ibytedtos.com",
  "qishui.com"
];

const QQVIDEO_IMAGE_SUFFIXES = ["qpic.cn", "gtimg.cn", "gtimg.com", "qlogo.cn"];

const QISHUI_MEDIA_SUFFIXES = [
  "365yg.com",
  "douyinvod.com",
  "douyinscdn.com",
  "bytefcdn.com",
  "bytecdn.cn",
  "byteicdn.com",
  "ibytedtos.com",
  "pstatp.com",
  "snssdk.com",
  "bytedance.com",
  "bytetos.com",
  "volcvideo.com",
  "volccdn.com",
  "volces.com",
  "volcengineapi.com",
  "douyin.com",
  "qishui.com",
  "zijieapi.com",
  "zjcdn.com"
];

const QQVIDEO_MEDIA_SUFFIXES = ["tc.qq.com", "gtimg.com", "gtimg.cn", "ugcbsy.qq.com", "video.qq.com"];

function matchDomain(hostname: string, suffixes: readonly string[]): boolean {
  const host = hostname.toLowerCase();
  return suffixes.some((s) => host === s || host.endsWith(`.${s}`));
}

function isDoubanHost(hostname: string): boolean {
  return matchDomain(hostname, ["doubanio.com"]);
}

function normalizeHttps(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (trimmed.startsWith("//")) return `https:${trimmed}`;
  if (trimmed.startsWith("http://")) return trimmed.replace(/^http:\/\//, "https://");
  return trimmed;
}

/**
 * 将支持缓存代理的图片域名（TMDB / Fanart / *.doubanio.com / 汽水音乐 CDN）包装为 `/api/img-cache?url=...`，
 * 自动解决防盗链 403 并落盘到本地宿主缓存。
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
      (CACHED_IMAGE_HOSTS.has(parsed.hostname.toLowerCase()) ||
        isDoubanHost(parsed.hostname) ||
        matchDomain(parsed.hostname, QISHUI_IMAGE_SUFFIXES) ||
        matchDomain(parsed.hostname, QQVIDEO_IMAGE_SUFFIXES))
    ) {
      return `/api/img-cache?url=${encodeURIComponent(clean)}`;
    }
  } catch {
    /* ignore relative paths */
  }
  return clean;
}

/**
 * 将防盗链音视频直链（*.doubanio.com / 汽水音乐音源 CDN）包装为 `/api/media-proxy?url=...`，支持 Range 分片与拖动进度。
 */
export function resolveProxiedMediaUrl(rawUrl: string | undefined): string {
  if (!rawUrl) return "";
  const clean = normalizeHttps(rawUrl);
  if (!clean) return "";
  if (clean.startsWith("/api/media-proxy")) return clean;
  try {
    const parsed = new URL(clean);
    if (
      parsed.protocol === "https:" &&
      (isDoubanHost(parsed.hostname) ||
        matchDomain(parsed.hostname, QISHUI_MEDIA_SUFFIXES) ||
        matchDomain(parsed.hostname, QQVIDEO_MEDIA_SUFFIXES))
    ) {
      return `/api/media-proxy?url=${encodeURIComponent(clean)}`;
    }
  } catch {
    /* ignore */
  }
  return clean;
}
