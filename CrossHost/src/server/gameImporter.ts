import fs from "node:fs";
import type http from "node:http";
import path from "node:path";
import type { GameManifestItem } from "../types";

export const GAME_MIME_MAP: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".wasm": "application/wasm",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
  ".mp3": "audio/mpeg",
  ".ogg": "audio/ogg",
  ".wav": "audio/wav",
  ".m4a": "audio/mp4",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".glb": "model/gltf-binary",
  ".gltf": "model/gltf+json",
  ".bin": "application/octet-stream",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".ttf": "font/ttf",
  ".otf": "font/otf"
};

export interface ImportGameSpec {
  title?: string;
  url?: string;
  htmlContent?: string;
  fileName?: string;
  subtitle?: string;
  genre?: string;
  players?: string;
  cover?: string;
  tint?: string;
}

interface ImportedGameSourceMeta {
  sourceUrl: string;
  baseUrl: string;
  importedAt: string;
}

const CHROME_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36";

const CODE_HOSTING_DOMAINS = new Set([
  "raw.githubusercontent.com",
  "gist.githubusercontent.com",
  "github.com",
  "gist.github.com",
  "gitlab.com",
  "codeberg.org",
  "cdn.jsdelivr.net",
  "unpkg.com"
]);

const GAME_TINTS = ["#5E5CE6", "#0A84FF", "#BF5AF2", "#FF375F", "#30D158", "#FF9F0A"];
const MAX_GAME_BYTES = 50 * 1024 * 1024;
const SAFE_GAME_ID_RE = /^[a-zA-Z0-9_-]+$/;

function isBlockedHostname(hostname: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (!host) return true;
  if (host === "localhost" || host === "0.0.0.0" || host === "::1") return true;
  if (host.startsWith("127.") || host.startsWith("169.254.")) return true;
  return false;
}

export function assertSafeImportUrl(parsed: URL): void {
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("仅支持 http 或 https 协议的游戏链接");
  }
  if (isBlockedHostname(parsed.hostname)) {
    throw new Error("不允许导入指向本机环回或链路本地地址的链接");
  }
}

export function normalizeGameImportUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    throw new Error("请提供有效的网页游戏 URL 或本地 HTML 文件");
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("游戏链接格式无效，请输入完整的 http(s):// 地址");
  }

  assertSafeImportUrl(parsed);

  const host = parsed.hostname.toLowerCase();
  if (host === "github.com") {
    const match = parsed.pathname.match(/^\/([^/]+)\/([^/]+)\/(?:blob|raw)\/(.+)$/);
    if (match) {
      const [, owner, repo, rest] = match;
      return `https://raw.githubusercontent.com/${owner}/${repo}/${rest}`;
    }
  }

  return parsed.toString();
}

function decodeBasicHtmlEntities(text: string): string {
  return text
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&nbsp;/gi, " ");
}

export function extractHtmlTitle(html: string): string | null {
  const match = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  if (!match) return null;
  const cleaned = decodeBasicHtmlEntities(match[1].replace(/<[^>]+>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return null;
  return cleaned.slice(0, 32);
}

export function looksLikeHtmlDocument(buf: Buffer, contentType: string, pathname: string): boolean {
  const ct = contentType.split(";")[0].trim().toLowerCase();
  if (ct === "text/html" || ct === "application/xhtml+xml") {
    return true;
  }
  const lowerPath = pathname.toLowerCase();
  if (lowerPath.endsWith(".html") || lowerPath.endsWith(".htm")) {
    return true;
  }
  const headText = buf
    .subarray(0, 4096)
    .toString("utf8")
    .replace(/^\uFEFF/, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .trimStart()
    .toLowerCase();
  if (headText.includes("<!doctype html") || headText.includes("<html")) {
    return true;
  }
  if (headText.includes("<script") && (headText.includes("<body") || headText.includes("<canvas"))) {
    return true;
  }
  return false;
}

export function shouldLocalizeRemoteHtml(parsedUrl: URL, headers: Headers, isHtml: boolean): boolean {
  if (!isHtml) return false;

  const host = parsedUrl.hostname.toLowerCase();
  if (CODE_HOSTING_DOMAINS.has(host)) return true;

  const lowerPath = parsedUrl.pathname.toLowerCase();
  if (lowerPath.endsWith(".html") || lowerPath.endsWith(".htm")) return true;

  const ct = (headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
  if (ct !== "text/html" && ct !== "application/xhtml+xml") return true;

  const xfo = (headers.get("x-frame-options") || "").trim().toLowerCase();
  if (xfo) return true;

  const csp = (headers.get("content-security-policy") || "").toLowerCase();
  if (csp.includes("frame-ancestors") || csp.includes("sandbox") || csp.includes("default-src 'none'")) {
    return true;
  }

  return false;
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export function generateGameCoverSvg(title: string, subtitle: string, tint: string): string {
  const safeTitle = escapeXml(title.trim() || "网页游戏");
  const safeSub = escapeXml((subtitle.trim() || "HTML5 / WebGL 游戏").slice(0, 36));
  const safeTint = /^#[0-9a-fA-F]{6}$/.test(tint) ? tint : "#5E5CE6";

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 450" width="800" height="450">
  <defs>
    <linearGradient id="bg" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#0b0d17" />
      <stop offset="55%" stop-color="${safeTint}" stop-opacity="0.72" />
      <stop offset="100%" stop-color="#14182b" />
    </linearGradient>
    <radialGradient id="glow" cx="78%" cy="22%" r="55%">
      <stop offset="0%" stop-color="#ffffff" stop-opacity="0.28" />
      <stop offset="100%" stop-color="#ffffff" stop-opacity="0" />
    </radialGradient>
  </defs>
  <rect width="800" height="450" fill="url(#bg)" />
  <rect width="800" height="450" fill="url(#glow)" />
  <circle cx="670" cy="110" r="140" fill="${safeTint}" fill-opacity="0.22" />
  <rect x="48" y="46" width="176" height="32" rx="16" fill="rgba(255,255,255,0.16)" />
  <text x="136" y="67" text-anchor="middle" fill="#ffffff" font-family="-apple-system, BlinkMacSystemFont, 'SF Pro Display', sans-serif" font-size="14" font-weight="600" letter-spacing="1.6">HTML5 ARCADE</text>
  <text x="48" y="290" fill="#ffffff" font-family="-apple-system, BlinkMacSystemFont, 'SF Pro Display', 'PingFang SC', sans-serif" font-size="48" font-weight="700">${safeTitle}</text>
  <text x="48" y="340" fill="rgba(255,255,255,0.78)" font-family="-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'PingFang SC', sans-serif" font-size="22" font-weight="400">${safeSub}</text>
</svg>
`;
}

export function importedGamesRootDir(userDataDir: string): string {
  return path.join(userDataDir, "imported_games");
}

function createImportedGameId(): string {
  const rand = Math.random().toString(36).slice(2, 6);
  return `custom-${Date.now().toString(36)}-${rand}`;
}

function safeDecodeURIComponent(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value.replace(/%[0-9A-Fa-f]{2}/g, (seq) => {
      try {
        return decodeURIComponent(seq);
      } catch {
        return seq;
      }
    });
  }
}

function inferTitleFromUrl(parsedUrl: URL): string {
  const base = path.basename(parsedUrl.pathname).replace(/\.(html|htm)$/i, "");
  if (base && base.toLowerCase() !== "index") {
    return safeDecodeURIComponent(base).slice(0, 28);
  }
  const segs = parsedUrl.pathname.split("/").filter(Boolean);
  if (segs.length >= 2) {
    return safeDecodeURIComponent(segs[segs.length - 2]).slice(0, 28);
  }
  return parsedUrl.hostname.slice(0, 28) || "未命名游戏";
}

function pickTint(seed: string): string {
  let sum = 0;
  for (let i = 0; i < seed.length; i += 1) sum += seed.charCodeAt(i);
  return GAME_TINTS[sum % GAME_TINTS.length];
}

function writeCoverFile(gameDir: string, id: string, title: string, subtitle: string, tint: string): string {
  fs.mkdirSync(gameDir, { recursive: true });
  const svg = generateGameCoverSvg(title, subtitle, tint);
  fs.writeFileSync(path.join(gameDir, "cover.svg"), svg, "utf8");
  return `/games/imported/${encodeURIComponent(id)}/cover.svg`;
}

async function readResponseBufferLimited(res: Response, maxBytes: number): Promise<Buffer> {
  const lenHeader = res.headers.get("content-length");
  if (lenHeader) {
    const declared = Number(lenHeader);
    if (Number.isFinite(declared) && declared > maxBytes) {
      throw new Error(`游戏文件超过最大限制 (${Math.round(maxBytes / 1024 / 1024)} MB)`);
    }
  }
  const reader = res.body?.getReader();
  if (!reader) {
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > maxBytes) {
      throw new Error(`游戏文件超过最大限制 (${Math.round(maxBytes / 1024 / 1024)} MB)`);
    }
    return buf;
  }
  const chunks: Buffer[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new Error(`游戏文件超过最大限制 (${Math.round(maxBytes / 1024 / 1024)} MB)`);
      }
      chunks.push(Buffer.from(value));
    }
  }
  return Buffer.concat(chunks, total);
}

export async function importCustomGame(userDataDir: string, spec: ImportGameSpec): Promise<GameManifestItem> {
  const id = createImportedGameId();
  const gameDir = path.join(importedGamesRootDir(userDataDir), id);
  const players = (spec.players || "1-2P").trim() || "1-2P";

  if (typeof spec.htmlContent === "string" && spec.htmlContent.trim().length > 0) {
    const htmlBuf = Buffer.from(spec.htmlContent, "utf8");
    if (htmlBuf.length > MAX_GAME_BYTES) {
      throw new Error("本地 HTML 文件超过 50MB 上限");
    }
    fs.mkdirSync(gameDir, { recursive: true });
    fs.writeFileSync(path.join(gameDir, "index.html"), htmlBuf);

    const fileStem = spec.fileName ? path.basename(spec.fileName).replace(/\.(html|htm)$/i, "") : "";
    const resolvedTitle = (
      spec.title?.trim() ||
      extractHtmlTitle(spec.htmlContent) ||
      fileStem ||
      "本地 HTML 游戏"
    ).slice(0, 28);
    const subtitle = spec.subtitle?.trim() || "本地导入 HTML5 / WebGL 游戏";
    const tint = spec.tint || pickTint(resolvedTitle);
    const cover = spec.cover || writeCoverFile(gameDir, id, resolvedTitle, subtitle, tint);

    return {
      id,
      title: resolvedTitle,
      subtitle,
      genre: spec.genre || "网页游戏",
      players,
      url: `/games/imported/${encodeURIComponent(id)}/index.html`,
      localized: true,
      cover,
      tint,
      builtin: false
    };
  }

  const normalizedUrl = normalizeGameImportUrl(spec.url || "");
  const initialParsed = new URL(normalizedUrl);
  const isCodeHostOrHtmlUrl =
    CODE_HOSTING_DOMAINS.has(initialParsed.hostname.toLowerCase()) ||
    /\.(html|htm)$/i.test(initialParsed.pathname);

  let upstream: Response;
  try {
    upstream = await fetch(normalizedUrl, {
      headers: {
        "User-Agent": CHROME_UA,
        Accept: "text/html,application/xhtml+xml,*/*;q=0.9"
      },
      redirect: "follow",
      signal: AbortSignal.timeout(25000)
    });
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(`无法连接游戏地址：${detail}`);
  }

  const finalUrl = upstream.url || normalizedUrl;
  const finalParsed = new URL(finalUrl);
  assertSafeImportUrl(finalParsed);

  if (!upstream.ok) {
    if (!isCodeHostOrHtmlUrl && upstream.status === 403) {
      const fallbackTitle = (spec.title?.trim() || inferTitleFromUrl(finalParsed)).slice(0, 28);
      const subtitle = spec.subtitle?.trim() || "在线网页游戏";
      const tint = spec.tint || pickTint(fallbackTitle);
      const cover = spec.cover || writeCoverFile(gameDir, id, fallbackTitle, subtitle, tint);
      return {
        id,
        title: fallbackTitle,
        subtitle,
        genre: spec.genre || "网页游戏",
        players,
        url: finalUrl,
        sourceUrl: finalUrl,
        localized: false,
        cover,
        tint,
        builtin: false
      };
    }
    throw new Error(`拉取游戏失败 (HTTP ${upstream.status})`);
  }

  const buf = await readResponseBufferLimited(upstream, MAX_GAME_BYTES);
  const contentType = upstream.headers.get("content-type") || "";
  const isHtml = looksLikeHtmlDocument(buf, contentType, finalParsed.pathname);
  const localize = shouldLocalizeRemoteHtml(finalParsed, upstream.headers, isHtml);

  const htmlPreview = isHtml ? buf.subarray(0, Math.min(buf.length, 64 * 1024)).toString("utf8") : "";
  const detectedTitle = isHtml ? extractHtmlTitle(htmlPreview) : null;
  const resolvedTitle = (spec.title?.trim() || detectedTitle || inferTitleFromUrl(finalParsed)).slice(0, 28);
  const subtitle = spec.subtitle?.trim() || (localize ? "已本地化托管的 HTML5 游戏" : "在线网页游戏");
  const tint = spec.tint || pickTint(resolvedTitle);
  const cover = spec.cover || writeCoverFile(gameDir, id, resolvedTitle, subtitle, tint);

  if (localize) {
    fs.mkdirSync(gameDir, { recursive: true });
    fs.writeFileSync(path.join(gameDir, "index.html"), buf);
    const meta: ImportedGameSourceMeta = {
      sourceUrl: finalUrl,
      baseUrl: new URL(".", finalUrl).toString(),
      importedAt: new Date().toISOString()
    };
    fs.writeFileSync(path.join(gameDir, "source.json"), JSON.stringify(meta, null, 2), "utf8");

    return {
      id,
      title: resolvedTitle,
      subtitle,
      genre: spec.genre || "网页游戏",
      players,
      url: `/games/imported/${encodeURIComponent(id)}/index.html`,
      sourceUrl: finalUrl,
      localized: true,
      cover,
      tint,
      builtin: false
    };
  }

  return {
    id,
    title: resolvedTitle,
    subtitle,
    genre: spec.genre || "网页游戏",
    players,
    url: finalUrl,
    sourceUrl: finalUrl,
    localized: false,
    cover,
    tint,
    builtin: false
  };
}

export async function serveImportedGameAsset(
  userDataDir: string,
  relAfterImported: string,
  res: http.ServerResponse
): Promise<void> {
  const cleanComps = relAfterImported.split("/").filter((s) => s && s !== "." && s !== "..");
  if (cleanComps.length === 0) {
    res.writeHead(404);
    res.end("Not Found");
    return;
  }

  const gameId = cleanComps[0];
  if (!SAFE_GAME_ID_RE.test(gameId)) {
    res.writeHead(400);
    res.end("Invalid game id");
    return;
  }

  const gameDir = path.resolve(importedGamesRootDir(userDataDir), gameId);
  if (!fs.existsSync(gameDir)) {
    res.writeHead(404);
    res.end("Not Found");
    return;
  }

  const subComps = cleanComps.slice(1);
  const relSubPath = subComps.length > 0 ? subComps.join("/") : "index.html";
  let targetPath = path.resolve(gameDir, relSubPath);
  if (targetPath !== gameDir && !targetPath.startsWith(gameDir + path.sep)) {
    res.writeHead(403);
    res.end("Forbidden");
    return;
  }

  if (fs.existsSync(targetPath) && fs.statSync(targetPath).isDirectory()) {
    targetPath = path.join(targetPath, "index.html");
  }

  if (!fs.existsSync(targetPath)) {
    const sourceMetaPath = path.join(gameDir, "source.json");
    if (fs.existsSync(sourceMetaPath)) {
      try {
        const meta = JSON.parse(fs.readFileSync(sourceMetaPath, "utf8")) as ImportedGameSourceMeta;
        if (meta.baseUrl) {
          const baseParsed = new URL(meta.baseUrl);
          const upstreamUrl = new URL(relSubPath, baseParsed);
          if (upstreamUrl.origin === baseParsed.origin) {
            assertSafeImportUrl(upstreamUrl);
            const upstream = await fetch(upstreamUrl.toString(), {
              headers: { "User-Agent": CHROME_UA },
              redirect: "follow",
              signal: AbortSignal.timeout(15000)
            });
            if (upstream.ok) {
              const buf = await readResponseBufferLimited(upstream, MAX_GAME_BYTES);
              fs.mkdirSync(path.dirname(targetPath), { recursive: true });
              const tmp = `${targetPath}.tmp.${process.pid}.${Date.now()}`;
              fs.writeFileSync(tmp, buf);
              fs.renameSync(tmp, targetPath);
            }
          }
        }
      } catch {
        /* ignore relative proxy fetch failure and fall through to 404 */
      }
    }
  }

  if (!fs.existsSync(targetPath) || !fs.statSync(targetPath).isFile()) {
    res.writeHead(404);
    res.end("Not Found");
    return;
  }

  const ext = path.extname(targetPath).toLowerCase();
  const contentType = GAME_MIME_MAP[ext] || "application/octet-stream";
  const headers: Record<string, string> = {
    "Content-Type": contentType
  };
  if (ext === ".html" || ext === ".htm") {
    headers["Cache-Control"] = "no-cache";
    const patched = injectGameLifecyclePrelude(fs.readFileSync(targetPath));
    headers["Content-Length"] = String(patched.length);
    res.writeHead(200, headers);
    res.end(patched);
    return;
  }
  res.writeHead(200, headers);
  fs.createReadStream(targetPath).pipe(res);
}

const GAME_LIFECYCLE_PRELUDE = `<script data-cora-lifecycle>
(function(){
  if (window.__coraLifecycleInstalled) return;
  window.__coraLifecycleInstalled = true;
  var suspended = false;
  var contexts = new Set();
  var pendingRaf = new Map();
  var nextRafId = 9000000;
  var origRAF = window.requestAnimationFrame ? window.requestAnimationFrame.bind(window) : null;
  var origCAF = window.cancelAnimationFrame ? window.cancelAnimationFrame.bind(window) : null;

  function patchAudioCtx(name) {
    var Orig = window[name];
    if (typeof Orig !== "function") return;
    var Patched = function() {
      var ctx = Reflect.construct(Orig, arguments, new.target || Orig);
      try {
        contexts.add(ctx);
        if (suspended && typeof ctx.suspend === "function") ctx.suspend().catch(function(){});
      } catch(_) {}
      return ctx;
    };
    Patched.prototype = Orig.prototype;
    try { Object.setPrototypeOf(Patched, Orig); } catch(_) {}
    window[name] = Patched;
  }
  patchAudioCtx("AudioContext");
  patchAudioCtx("webkitAudioContext");

  if (origRAF) {
    window.requestAnimationFrame = function(cb) {
      if (!suspended) return origRAF(cb);
      var id = ++nextRafId;
      pendingRaf.set(id, cb);
      return id;
    };
    window.cancelAnimationFrame = function(id) {
      pendingRaf.delete(id);
      if (origCAF) return origCAF(id);
    };
  }

  function applySuspended(next) {
    suspended = !!next;
    window.__coraSuspended = suspended;
    contexts.forEach(function(ctx) {
      try {
        if (suspended && typeof ctx.suspend === "function") ctx.suspend().catch(function(){});
        else if (!suspended && typeof ctx.resume === "function") ctx.resume().catch(function(){});
      } catch(_) {}
    });
    try {
      var media = document.querySelectorAll("audio,video");
      for (var i = 0; i < media.length; i++) {
        var m = media[i];
        if (suspended) {
          if (!m.paused) {
            m.__coraWasPlaying = true;
            m.pause();
          }
        } else if (m.__coraWasPlaying) {
          m.__coraWasPlaying = false;
          var p = m.play();
          if (p && p.catch) p.catch(function(){});
        }
      }
    } catch(_) {}
    if (suspended) {
      try { window.dispatchEvent(new Event("blur")); } catch(_) {}
    } else if (origRAF && pendingRaf.size > 0) {
      var queued = Array.from(pendingRaf.values());
      pendingRaf.clear();
      for (var j = 0; j < queued.length; j++) origRAF(queued[j]);
    }
  }

  window.addEventListener("message", function(ev) {
    if (ev && ev.data && ev.data.type === "cora:lifecycle") {
      applySuspended(!!ev.data.suspended);
    }
  });
})();
</script>`;

export function injectGameLifecyclePrelude(htmlBuf: Buffer): Buffer {
  const html = htmlBuf.toString("utf8");
  if (html.includes("data-cora-lifecycle")) {
    return htmlBuf;
  }
  if (/<head\b[^>]*>/i.test(html)) {
    return Buffer.from(
      html.replace(/(<head\b[^>]*>)/i, (_, tag: string) => `${tag}\n${GAME_LIFECYCLE_PRELUDE}`),
      "utf8"
    );
  }
  if (/<!doctype\b[^>]*>/i.test(html)) {
    return Buffer.from(
      html.replace(/(<!doctype\b[^>]*>)/i, (_, tag: string) => `${tag}\n${GAME_LIFECYCLE_PRELUDE}`),
      "utf8"
    );
  }
  return Buffer.from(`${GAME_LIFECYCLE_PRELUDE}\n${html}`, "utf8");
}

export function removeImportedGameFiles(userDataDir: string, id: string): void {
  const cleanId = id.trim();
  if (!SAFE_GAME_ID_RE.test(cleanId)) return;
  const dir = path.join(importedGamesRootDir(userDataDir), cleanId);
  if (fs.existsSync(dir)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
