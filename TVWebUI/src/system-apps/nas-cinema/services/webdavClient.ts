import { NativeBridge } from "@cora/sdk";
import type {
  DirSnapshotMap,
  DiscoveredWebDAVService,
  NASVideoFile,
  WebDAVBrowseResult,
  WebDAVFolderNode,
  WebDAVRawBrowseResult,
  WebDAVRawFileEntry,
  WebDAVServerConfig
} from "../types";
import { extractMediaBadges, extractSeasonEpisode, stripReleaseNoise } from "./tmdbScraper";

const VIDEO_EXTS = new Set([
  "mp4", "mkv", "mov", "m4v", "avi", "ts", "m2ts", "webm", "flv", "wmv", "mpg", "mpeg"
]);
const SUBTITLE_EXTS = new Set(["srt", "ass", "ssa", "vtt"]);
const IMAGE_EXTS = new Set(["jpg", "jpeg", "png", "webp"]);
const IGNORED_FOLDERS = new Set([
  "@eadir", "#recycle", ".trashes", ".spotlight-v100", ".fseventsd", "system volume information", "$recycle.bin"
]);

const PROPFIND_XML = `<?xml version="1.0" encoding="utf-8" ?>
<D:propfind xmlns:D="DAV:">
  <D:prop>
    <D:displayname/>
    <D:getcontentlength/>
    <D:getlastmodified/>
    <D:getetag/>
    <D:resourcetype/>
  </D:prop>
</D:propfind>`;

export interface ScanOptions {
  prevSnapshots?: DirSnapshotMap;
  forceFullScan?: boolean;
  maxDepth?: number;
}

export interface ScanServerResult {
  files: NASVideoFile[];
  snapshots: DirSnapshotMap;
  reusedDirs: number;
  scannedDirs: number;
}

export function buildAuthHeader(server: WebDAVServerConfig): string | undefined {
  if (!server.username && !server.password) return undefined;
  const raw = `${server.username}:${server.password}`;
  const bytes = new TextEncoder().encode(raw);
  let bin = "";
  bytes.forEach((b) => (bin += String.fromCharCode(b)));
  return `Basic ${btoa(bin)}`;
}

function posixPathToFileUrl(posixPath: string): string {
  const clean = posixPath.startsWith("/") ? posixPath : `/${posixPath}`;
  return `file://${encodeURI(clean).replace(/#/g, "%23").replace(/\?/g, "%3F")}`;
}

function encodeFileRootForLocalScan(raw: string): string {
  const trimmed = raw.trim();
  if (!/^file:\/\//i.test(trimmed)) {
    const noTrail = trimmed.replace(/\/+$/, "");
    return noTrail || "/";
  }
  const prefixMatch = trimmed.match(/^file:\/\/(?:localhost)?/i);
  const prefix = prefixMatch ? prefixMatch[0] : "file://";
  const rest = trimmed.slice(prefix.length).replace(/\/+$/, "") || "/";
  return `${prefix}${rest.replace(/#/g, "%23").replace(/\?/g, "%3F")}`;
}

function normalizeLocalFSPath(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "/";
  if (!/^file:\/\//i.test(trimmed)) {
    const noTrail = trimmed.replace(/\/+$/, "");
    return noTrail || "/";
  }
  const stripped = trimmed
    .replace(/^file:\/\/localhost(?=\/)/i, "")
    .replace(/^file:\/\//i, "");
  const decoded = safeDecodeURIComponent(stripped);
  const noTrail = decoded.replace(/\/+$/, "");
  return noTrail || "/";
}

function normalizeDirURL(raw: string): string {
  let u = raw.trim();
  if (!u) return "";
  if (!u.startsWith("http://") && !u.startsWith("https://")) {
    u = "http://" + u;
  }
  if (!u.endsWith("/")) u += "/";
  return u;
}

/** 规范化相对目录路径（如 "电影/" -> "/电影"，"" -> "/"） */
export function normalizeRelativePath(raw: string): string {
  const cleaned = raw.trim().replace(/\\/g, "/").replace(/\/+/g, "/").replace(/^\/+|\/+$/g, "");
  return cleaned ? `/${cleaned}` : "/";
}

/** 对选定目录去重并合并已被父目录覆盖的子目录 */
export function dedupeSelectedPaths(paths?: string[]): string[] {
  if (!paths || paths.length === 0) return [];
  const normalized = Array.from(new Set(paths.map(normalizeRelativePath).filter(Boolean)));
  if (normalized.includes("/")) return [];
  normalized.sort((a, b) => a.length - b.length || a.localeCompare(b, "zh-CN"));
  const out: string[] = [];
  for (const p of normalized) {
    if (!out.some((ancestor) => p === ancestor || p.startsWith(`${ancestor}/`))) {
      out.push(p);
    }
  }
  return out.sort((a, b) => a.localeCompare(b, "zh-CN", { numeric: true }));
}

/** 将相对路径安全拼接到 WebDAV 根 URL 上 */
export function joinWebDAVDirURL(baseURL: string, relativePath: string): string {
  const root = normalizeDirURL(baseURL);
  if (!root) return "";
  const rel = normalizeRelativePath(relativePath);
  if (rel === "/") return root;
  const encodedSegments = rel
    .slice(1)
    .split("/")
    .filter(Boolean)
    .map((seg) => {
      try {
        return encodeURIComponent(decodeURIComponent(seg));
      } catch {
        return encodeURIComponent(seg);
      }
    });
  return `${root}${encodedSegments.join("/")}/`;
}

function hashId(input: string): string {
  let h1 = 0xdeadbeef ^ input.length;
  let h2 = 0x41c6ce57 ^ input.length;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (h2 >>> 0).toString(16).padStart(8, "0") + (h1 >>> 0).toString(16).padStart(8, "0");
}

interface RawDAVEntry {
  name: string;
  fullURL: string;
  isDirectory: boolean;
  sizeBytes: number;
  marker: string;
  mtimeMs?: number;
}

interface ParsedPropfind {
  selfMarker: string;
  entries: RawDAVEntry[];
}

function decodeXMLEntities(str: string): string {
  return str
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

function extractFirstTagText(xmlFragment: string, localTag: string): string {
  const re = new RegExp(`<(?:[\\w-]+:)?${localTag}\\b[^>]*>([\\s\\S]*?)<\\/(?:[\\w-]+:)?${localTag}>`, "i");
  const m = xmlFragment.match(re);
  return m ? decodeXMLEntities(m[1].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1").trim()) : "";
}

function safeDecodeURIComponent(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw.replace(/(?:%[0-9a-fA-F]{2})+/g, (seq) => {
      try {
        return decodeURIComponent(seq);
      } catch {
        return seq;
      }
    });
  }
}

export function parsePropfindXML(xmlText: string, baseDirURL: string): ParsedPropfind {
  const trimmedXml = String(xmlText || "").trim();
  if (!trimmedXml || !trimmedXml.includes("<")) {
    throw new Error("WebDAV 响应不是有效的 XML");
  }

  const baseObj = new URL(baseDirURL);
  const selfDecodedPath = safeDecodeURIComponent(baseObj.pathname.replace(/\/+$/, ""));

  interface ExtractedResponse {
    rawHref: string;
    isCollection: boolean;
    sizeStr: string;
    displayName: string;
    etag: string;
    lastModified: string;
  }

  const rawResponses: ExtractedResponse[] = [];

  if (typeof DOMParser !== "undefined") {
    const doc = new DOMParser().parseFromString(trimmedXml, "text/xml");
    const parseErrors = doc.getElementsByTagName("parsererror");
    if (parseErrors.length > 0) {
      const errDetail = parseErrors[0]?.textContent?.trim()?.slice(0, 120) || "XML 格式错误";
      throw new Error(`WebDAV PROPFIND XML 解析失败: ${errDetail}`);
    }
    const rootLocal =
      doc.documentElement?.localName?.toLowerCase() ||
      doc.documentElement?.tagName?.split(":").pop()?.toLowerCase() ||
      "";
    const allElements = Array.from(doc.getElementsByTagName("*"));
    const responses = allElements.filter((el) => el.localName?.toLowerCase() === "response");
    const hasMultistatus =
      rootLocal === "multistatus" ||
      allElements.some((el) => el.localName?.toLowerCase() === "multistatus");
    if (!hasMultistatus && responses.length === 0) {
      throw new Error(
        `WebDAV 响应格式无效（缺少 multistatus 节点${rootLocal ? `，实际根节点为 <${rootLocal}>` : ""}）`
      );
    }

    for (const resp of responses) {
      const children = Array.from(resp.getElementsByTagName("*"));
      const findText = (tag: string) =>
        children.find((c) => c.localName?.toLowerCase() === tag)?.textContent?.trim() || "";
      rawResponses.push({
        rawHref: findText("href"),
        isCollection: children.some((c) => c.localName?.toLowerCase() === "collection"),
        sizeStr: findText("getcontentlength"),
        displayName: findText("displayname"),
        etag: findText("getetag"),
        lastModified: findText("getlastmodified")
      });
    }
  } else {
    // 兼容无 DOMParser 的 Node 单测环境
    const hasMultistatus = /<(?:[\w-]+:)?multistatus\b/i.test(trimmedXml);
    const hasClosingMultistatus = /<\/(?:[\w-]+:)?multistatus\s*>/i.test(trimmedXml);
    const isSelfClosingMultistatus = /<(?:[\w-]+:)?multistatus\b[^>]*\/>/i.test(trimmedXml);
    const hasResponse = /<(?:[\w-]+:)?response\b/i.test(trimmedXml);
    if (!hasMultistatus && !hasResponse) {
      throw new Error("WebDAV 响应格式无效（缺少 multistatus 节点）");
    }
    if (hasMultistatus && !hasClosingMultistatus && !isSelfClosingMultistatus) {
      throw new Error("WebDAV PROPFIND XML 解析失败: 响应被截断");
    }
    const respRe = /<(?:[\w-]+:)?response\b[^>]*>([\s\S]*?)<\/(?:[\w-]+:)?response>/gi;
    let m: RegExpExecArray | null;
    while ((m = respRe.exec(trimmedXml)) !== null) {
      const block = m[1];
      rawResponses.push({
        rawHref: extractFirstTagText(block, "href"),
        isCollection: /<(?:[\w-]+:)?collection\b[^>]*\/?>/i.test(block),
        sizeStr: extractFirstTagText(block, "getcontentlength"),
        displayName: extractFirstTagText(block, "displayname"),
        etag: extractFirstTagText(block, "getetag"),
        lastModified: extractFirstTagText(block, "getlastmodified")
      });
    }
  }

  const entries: RawDAVEntry[] = [];
  let selfMarker = "";

  for (const item of rawResponses) {
    if (!item.rawHref) continue;

    let resolved: URL;
    try {
      resolved = new URL(item.rawHref, `${baseObj.protocol}//${baseObj.host}`);
    } catch {
      continue;
    }

    const itemDecodedPath = safeDecodeURIComponent(resolved.pathname.replace(/\/+$/, ""));
    const marker = [item.etag, item.lastModified].filter(Boolean).join("|");
    if (itemDecodedPath === selfDecodedPath) {
      selfMarker = marker;
      continue;
    }

    let fullURL = resolved.toString();
    if (item.isCollection && !fullURL.endsWith("/")) fullURL += "/";

    const segments = itemDecodedPath.split("/").filter(Boolean);
    const decodedLast = segments[segments.length - 1] || item.displayName || "";
    if (!decodedLast) continue;

    const parsedDate = item.lastModified ? Date.parse(item.lastModified) : NaN;

    entries.push({
      name: decodedLast,
      fullURL,
      isDirectory: item.isCollection,
      sizeBytes: Number(item.sizeStr || "0") || 0,
      marker,
      mtimeMs: Number.isFinite(parsedDate) ? parsedDate : undefined
    });
  }

  return { selfMarker, entries };
}

async function propfindDir(
  server: WebDAVServerConfig,
  dirURL: string
): Promise<{ ok: boolean; status: number; body: string; error?: string }> {
  const headers: Record<string, string> = {
    Depth: "1",
    "Content-Type": "application/xml; charset=utf-8"
  };
  const auth = buildAuthHeader(server);
  if (auth) headers.Authorization = auth;

  return NativeBridge.proxyFetch({
    url: dirURL,
    method: "PROPFIND",
    headers,
    body: PROPFIND_XML
  });
}

export async function testWebDAVConnection(server: WebDAVServerConfig): Promise<number> {
  if (server.baseURL.startsWith("/") || server.baseURL.startsWith("file://")) {
    const local = await NativeBridge.scanLocalFolder(encodeFileRootForLocalScan(server.baseURL));
    return local.length;
  }
  const dirURL = normalizeDirURL(server.baseURL);
  if (!dirURL) throw new Error("请输入有效的 WebDAV 地址");

  const res = await propfindDir(server, dirURL);
  if (res.status === 401 || res.status === 403) {
    throw new Error("WebDAV 用户名或密码认证失败 (401)");
  }
  if (!res.ok) {
    throw new Error(res.error || `服务器返回状态码 ${res.status}`);
  }
  return parsePropfindXML(res.body, dirURL).entries.length;
}

/** 浏览 WebDAV 指定相对路径下的直接子目录，用于目录选择器 */
export async function listWebDAVSubfolders(
  server: WebDAVServerConfig,
  relativePath = "/"
): Promise<WebDAVBrowseResult> {
  const currentPath = normalizeRelativePath(relativePath);
  if (server.baseURL.startsWith("/") || server.baseURL.startsWith("file://")) {
    const res = await listWebDAVDirectoryEntries(server, currentPath);
    return {
      currentPath: res.currentPath,
      folders: res.folders,
      videoCountInCurrent: res.files.length
    };
  }
  const dirURL = joinWebDAVDirURL(server.baseURL, currentPath);
  if (!dirURL) throw new Error("请输入有效的 WebDAV 地址");

  const res = await propfindDir(server, dirURL);
  if (res.status === 401 || res.status === 403) {
    throw new Error("WebDAV 用户名或密码认证失败 (401)");
  }
  if (!res.ok) {
    throw new Error(res.error || `服务器返回状态码 ${res.status}`);
  }

  const { entries } = parsePropfindXML(res.body, dirURL);
  const folders: WebDAVFolderNode[] = [];
  let videoCountInCurrent = 0;

  for (const e of entries) {
    const lower = e.name.toLowerCase();
    if (lower.startsWith(".") || IGNORED_FOLDERS.has(lower)) continue;
    if (e.isDirectory) {
      const childRel = currentPath === "/" ? `/${e.name}` : `${currentPath}/${e.name}`;
      folders.push({
        name: e.name,
        relativePath: childRel,
        fullURL: e.fullURL
      });
    } else {
      const dotIdx = lower.lastIndexOf(".");
      const ext = dotIdx >= 0 ? lower.slice(dotIdx + 1) : "";
      if (VIDEO_EXTS.has(ext)) videoCountInCurrent++;
    }
  }

  folders.sort((a, b) => a.name.localeCompare(b.name, "zh-CN", { numeric: true }));
  return { currentPath, folders, videoCountInCurrent };
}

const SUBTITLE_LANG_TAG_RE =
  /(?:[.\-_ \[]+(?:chs|cht|chseng|engchs|zh|zho|chi|zh-cn|zh-tw|zh-hk|sc|tc|gb|big5|en|eng|jp|jpn|ja|ko|kor|forced|sdh|cc|ass|ssa|srt|vtt|简体|繁体|简中|繁中|中英|双语|特效|双语特效|中字|简繁)+\]?)+$/i;

function stripSubtitleLangTags(stem: string): string {
  return stem.replace(SUBTITLE_LANG_TAG_RE, "").trim();
}

function normalizeTitleKey(rawTitle: string): string {
  return rawTitle
    .toLowerCase()
    .replace(/['":：·,，!！?？]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function isDelimitedStemMatch(videoStem: string, subStem: string): boolean {
  if (subStem === videoStem) return true;
  if (!subStem.startsWith(videoStem)) return false;
  const nextCh = subStem.charAt(videoStem.length);
  return /^[.\-_ \[(]/.test(nextCh);
}

export function buildSubtitleMatches(
  videos: RawDAVEntry[],
  subs: RawDAVEntry[],
  folderHint = ""
): Map<string, string[]> {
  const result = new Map<string, string[]>();
  for (const v of videos) result.set(v.fullURL, []);
  if (videos.length === 0 || subs.length === 0) return result;

  const videoMeta = videos.map((v) => {
    const stem = v.name.replace(/\.[^.]+$/, "");
    const stemLower = stem.toLowerCase();
    const se = extractSeasonEpisode(v.name, folderHint);
    const cleaned = stripReleaseNoise(stem);
    return {
      entry: v,
      stemLower,
      se,
      normTitle: normalizeTitleKey(cleaned.title),
      year: cleaned.year
    };
  });

  const subMeta = subs.map((s) => {
    const rawStem = s.name.replace(/\.[^.]+$/, "");
    const strippedStem = stripSubtitleLangTags(rawStem) || rawStem;
    let se = extractSeasonEpisode(s.name, folderHint);
    if (se.episode === undefined && strippedStem !== rawStem) {
      se = extractSeasonEpisode(`${strippedStem}.srt`, folderHint);
    }
    const cleaned = stripReleaseNoise(strippedStem);
    const cleanedTitle = stripSubtitleLangTags(cleaned.title);
    return {
      entry: s,
      stemLower: rawStem.toLowerCase(),
      se,
      normTitle: normalizeTitleKey(cleanedTitle),
      year: cleaned.year
    };
  });

  const distinctVideoTitles = new Set(
    videoMeta.map((v) => v.normTitle).filter((t) => t.length > 0)
  );

  for (const vid of videoMeta) {
    const scored: Array<{ url: string; tier: number; idx: number }> = [];
    const sameEpCount =
      vid.se.episode !== undefined
        ? videoMeta.filter(
            (other) =>
              other.se.episode === vid.se.episode &&
              (other.se.season ?? 1) === (vid.se.season ?? 1)
          ).length
        : 0;

    subMeta.forEach((sub, idx) => {
      // Tier 1: Exact stem or longest delimited stem prefix in this directory
      if (isDelimitedStemMatch(vid.stemLower, sub.stemLower)) {
        const hasMoreSpecificVideo = videoMeta.some(
          (other) =>
            other !== vid &&
            other.stemLower.length > vid.stemLower.length &&
            isDelimitedStemMatch(other.stemLower, sub.stemLower)
        );
        if (!hasMoreSpecificVideo) {
          scored.push({
            url: sub.entry.fullURL,
            tier: sub.stemLower === vid.stemLower ? 0 : 1,
            idx
          });
          return;
        }
      }

      // Tier 2: Same-directory SxxExx match with title / single-show guard
      if (vid.se.episode !== undefined && sub.se.episode !== undefined) {
        const sameEp =
          vid.se.episode === sub.se.episode &&
          (vid.se.season ?? 1) === (sub.se.season ?? 1);
        if (sameEp) {
          const titleCompatible =
            vid.normTitle === sub.normTitle ||
            (!sub.normTitle && (sameEpCount === 1 || distinctVideoTitles.size <= 1)) ||
            (distinctVideoTitles.size <= 1 && sameEpCount === 1);
          if (titleCompatible) {
            scored.push({ url: sub.entry.fullURL, tier: 2, idx });
            return;
          }
        }
      }

      // Tier 3: Non-episode movie normalized title + compatible year match
      if (vid.se.episode === undefined && sub.se.episode === undefined) {
        const hasMoreSpecificMovie =
          videoMeta.some(
            (other) =>
              other !== vid &&
              (isDelimitedStemMatch(other.stemLower, sub.stemLower) ||
                (Boolean(sub.year) &&
                  !vid.year &&
                  other.normTitle === sub.normTitle &&
                  other.year === sub.year))
          );
        if (
          !hasMoreSpecificMovie &&
          vid.normTitle.length >= 1 &&
          vid.normTitle === sub.normTitle &&
          (!vid.year || !sub.year || vid.year === sub.year)
        ) {
          scored.push({ url: sub.entry.fullURL, tier: 3, idx });
          return;
        }
      }

      // Tier 4: Dedicated single-video directory fallback (skip explicit episode mismatch)
      if (videos.length === 1) {
        const epMismatch =
          vid.se.episode !== undefined &&
          sub.se.episode !== undefined &&
          (vid.se.episode !== sub.se.episode ||
            (vid.se.season ?? 1) !== (sub.se.season ?? 1));
        if (!epMismatch) {
          scored.push({ url: sub.entry.fullURL, tier: 4, idx });
        }
      }
    });

    scored.sort((a, b) => a.tier - b.tier || a.idx - b.idx);
    result.set(
      vid.entry.fullURL,
      Array.from(new Set(scored.map((s) => s.url)))
    );
  }

  return result;
}

/** 文件直览：列出 WebDAV 或本机目录树当前层级的子文件夹与视频文件（附带同目录匹配字幕） */
export async function listWebDAVDirectoryEntries(
  server: WebDAVServerConfig,
  relativePath = "/"
): Promise<WebDAVRawBrowseResult> {
  const currentPath = normalizeRelativePath(relativePath);

  if (server.baseURL.startsWith("/") || server.baseURL.startsWith("file://")) {
    const isFileUrlBase = /^file:\/\//i.test(server.baseURL.trim());
    const rootPath = normalizeLocalFSPath(server.baseURL);
    const targetPath =
      currentPath === "/"
        ? isFileUrlBase
          ? encodeFileRootForLocalScan(server.baseURL)
          : rootPath
        : `${rootPath === "/" ? "" : rootPath}${currentPath}`;
    const localFiles = await NativeBridge.scanLocalFolder(targetPath);
    const folderSet = new Set<string>();
    const files: WebDAVRawFileEntry[] = [];

    for (const f of localFiles) {
      const cleanFull = normalizeLocalFSPath(f.fullURL);
      let rel: string;
      if (rootPath === "/") {
        rel = cleanFull;
      } else if (cleanFull.startsWith(`${rootPath}/`)) {
        rel = cleanFull.slice(rootPath.length);
      } else {
        rel = `/${f.fileName}`;
      }
      const subPrefix = currentPath === "/" ? "/" : `${currentPath}/`;
      if (!rel.startsWith(subPrefix)) continue;
      const tail = rel.slice(subPrefix.length);
      const slashIdx = tail.indexOf("/");
      if (slashIdx >= 0) {
        const dirName = tail.slice(0, slashIdx);
        if (dirName && !dirName.startsWith(".")) folderSet.add(dirName);
      } else {
        files.push({
          name: f.fileName,
          relativePath: rel,
          fullURL: f.fullURL,
          sizeBytes: f.sizeBytes,
          isVideo: true,
          subtitleURLs: f.subtitleURLs || [],
          badges: extractMediaBadges(f.fileName)
        });
      }
    }

    const folders: WebDAVFolderNode[] = Array.from(folderSet)
      .sort((a, b) => a.localeCompare(b, "zh-CN", { numeric: true }))
      .map((name) => {
        const nextRel = currentPath === "/" ? `/${name}` : `${currentPath}/${name}`;
        const posixFolder = `${rootPath === "/" ? "" : rootPath}${nextRel}`;
        return {
          name,
          relativePath: nextRel,
          fullURL: isFileUrlBase ? posixPathToFileUrl(posixFolder) : posixFolder
        };
      });

    files.sort((a, b) => a.name.localeCompare(b.name, "zh-CN", { numeric: true }));
    return { currentPath, folders, files };
  }

  const dirURL = joinWebDAVDirURL(server.baseURL, currentPath);
  if (!dirURL) throw new Error("请输入有效的 WebDAV 地址");

  const res = await propfindDir(server, dirURL);
  if (res.status === 401 || res.status === 403) {
    throw new Error("WebDAV 用户名或密码认证失败 (401)");
  }
  if (!res.ok) {
    throw new Error(res.error || `服务器返回状态码 ${res.status}`);
  }

  const { entries } = parsePropfindXML(res.body, dirURL);
  const folders: WebDAVFolderNode[] = [];
  const rawVideos: RawDAVEntry[] = [];
  const subs: RawDAVEntry[] = [];

  for (const e of entries) {
    const lower = e.name.toLowerCase();
    if (lower.startsWith(".") || IGNORED_FOLDERS.has(lower)) continue;
    if (e.isDirectory) {
      const childRel = currentPath === "/" ? `/${e.name}` : `${currentPath}/${e.name}`;
      folders.push({
        name: e.name,
        relativePath: childRel,
        fullURL: e.fullURL
      });
    } else {
      const dotIdx = lower.lastIndexOf(".");
      const ext = dotIdx >= 0 ? lower.slice(dotIdx + 1) : "";
      if (VIDEO_EXTS.has(ext)) rawVideos.push(e);
      else if (SUBTITLE_EXTS.has(ext)) subs.push(e);
    }
  }

  const folderHint = currentPath.split("/").filter(Boolean).pop() || "";
  const subMatches = buildSubtitleMatches(rawVideos, subs, folderHint);
  const files: WebDAVRawFileEntry[] = rawVideos.map((vid) => ({
    name: vid.name,
    relativePath: currentPath === "/" ? `/${vid.name}` : `${currentPath}/${vid.name}`,
    fullURL: vid.fullURL,
    sizeBytes: vid.sizeBytes,
    isVideo: true,
    subtitleURLs: subMatches.get(vid.fullURL) || [],
    badges: extractMediaBadges(vid.name)
  }));

  folders.sort((a, b) => a.name.localeCompare(b.name, "zh-CN", { numeric: true }));
  files.sort((a, b) => a.name.localeCompare(b.name, "zh-CN", { numeric: true }));
  return { currentPath, folders, files };
}

/** 调用 CrossHost 局域网 WebDAV 自动探测接口 */
export async function discoverLanWebDAV(): Promise<DiscoveredWebDAVService[]> {
  try {
    const res = await fetch("/api/nas/discover-webdav");
    if (!res.ok) return [];
    const data = (await res.json()) as { ok?: boolean; services?: DiscoveredWebDAVService[] };
    return Array.isArray(data.services) ? data.services : [];
  } catch {
    return [];
  }
}

interface DirArtworkAssets {
  tvshowNfoURL?: string;
  movieNfoURL?: string;
  posterURL?: string;
  backdropURL?: string;
  logoURL?: string;
}

function classifyDirAssets(
  nfos: RawDAVEntry[],
  images: RawDAVEntry[],
  inherited?: DirArtworkAssets
): DirArtworkAssets {
  let tvshowNfoURL = inherited?.tvshowNfoURL;
  let movieNfoURL = inherited?.movieNfoURL;
  let posterURL = inherited?.posterURL;
  let backdropURL = inherited?.backdropURL;
  let logoURL = inherited?.logoURL;

  for (const n of nfos) {
    const lower = n.name.toLowerCase();
    if (lower === "tvshow.nfo") tvshowNfoURL = n.fullURL;
    else if (lower === "movie.nfo") movieNfoURL = n.fullURL;
  }

  for (const img of images) {
    const stem = img.name.replace(/\.[^.]+$/, "").toLowerCase();
    if (stem === "poster" || stem === "folder" || stem === "cover") {
      posterURL = img.fullURL;
    } else if (stem === "fanart" || stem === "backdrop") {
      backdropURL = img.fullURL;
    } else if (stem === "clearlogo" || stem === "logo") {
      logoURL = img.fullURL;
    }
  }

  return { tvshowNfoURL, movieNfoURL, posterURL, backdropURL, logoURL };
}

function matchVideoSpecificArtwork(
  videoStemLower: string,
  nfos: RawDAVEntry[],
  images: RawDAVEntry[],
  dirAssets: DirArtworkAssets
) {
  const stemNfo = nfos.find((n) => n.name.replace(/\.[^.]+$/, "").toLowerCase() === videoStemLower);
  const nfoURL = stemNfo?.fullURL || dirAssets.movieNfoURL;

  const stemPoster = images.find((img) => {
    const s = img.name.replace(/\.[^.]+$/, "").toLowerCase();
    return s === `${videoStemLower}-poster` || s === videoStemLower;
  });
  const stemBackdrop = images.find((img) => {
    const s = img.name.replace(/\.[^.]+$/, "").toLowerCase();
    return s === `${videoStemLower}-fanart` || s === `${videoStemLower}-backdrop`;
  });
  const stemLogo = images.find((img) => {
    const s = img.name.replace(/\.[^.]+$/, "").toLowerCase();
    return s === `${videoStemLower}-clearlogo` || s === `${videoStemLower}-logo`;
  });
  const stemThumb = images.find((img) => {
    const s = img.name.replace(/\.[^.]+$/, "").toLowerCase();
    return s === `${videoStemLower}-thumb` || s === `${videoStemLower}-still`;
  });

  return {
    nfoURL,
    tvshowNfoURL: dirAssets.tvshowNfoURL,
    localPosterURL: stemPoster?.fullURL || dirAssets.posterURL,
    localBackdropURL: stemBackdrop?.fullURL || dirAssets.backdropURL,
    localLogoURL: stemLogo?.fullURL || dirAssets.logoURL,
    localThumbURL: stemThumb?.fullURL
  };
}

export async function scanServerVideos(
  server: WebDAVServerConfig,
  onProgress?: (msg: string) => void,
  options: ScanOptions = {}
): Promise<ScanServerResult> {
  const { prevSnapshots = {}, forceFullScan = false } = options;
  const effectiveMaxDepth = server.scanSubdirs === false ? 0 : (options.maxDepth ?? 5);
  const cleanSelected = dedupeSelectedPaths(server.selectedPaths);

  // 支持本机文件夹路径
  if (server.baseURL.startsWith("/") || server.baseURL.startsWith("file://")) {
    const rootPath = normalizeLocalFSPath(server.baseURL);
    const targetPaths =
      cleanSelected.length > 0
        ? cleanSelected.map((rel) => `${rootPath === "/" ? "" : rootPath}${rel}`)
        : [server.baseURL.startsWith("/") ? rootPath : encodeFileRootForLocalScan(server.baseURL)];
    const files: NASVideoFile[] = [];
    const seenIds = new Set<string>();
    const now = Date.now();
    for (const target of targetPaths) {
      const list = await NativeBridge.scanLocalFolder(target);
      for (const entry of list) {
        const id = hashId(`${server.id}|${entry.fullURL}`);
        if (seenIds.has(id)) continue;
        seenIds.add(id);
        const se = extractSeasonEpisode(entry.fileName, entry.parentFolder);
        files.push({
          id,
          serverID: server.id,
          fileName: entry.fileName,
          parentFolder: entry.parentFolder,
          remoteURL: entry.fullURL,
          sizeBytes: entry.sizeBytes,
          addedAt: now,
          seasonNumber: se.season,
          episodeNumber: se.episode,
          subtitleURLs: entry.subtitleURLs
        });
      }
    }
    return { files, snapshots: {}, reusedDirs: 0, scannedDirs: targetPaths.length };
  }

  const rootURL = normalizeDirURL(server.baseURL);
  if (!rootURL) return { files: [], snapshots: {}, reusedDirs: 0, scannedDirs: 0 };

  interface CrawlTask {
    dirURL: string;
    folderChain: string[];
    depth: number;
    isRoot: boolean;
    expectedMarker?: string;
    inheritedAssets?: DirArtworkAssets;
  }

  const queue: CrawlTask[] =
    cleanSelected.length > 0
      ? cleanSelected.map((rel) => ({
          dirURL: joinWebDAVDirURL(server.baseURL, rel),
          folderChain: rel.split("/").filter(Boolean),
          depth: 0,
          isRoot: true
        }))
      : [{ dirURL: rootURL, folderChain: [], depth: 0, isRoot: true }];

  const visited = new Set<string>();
  const collected: NASVideoFile[] = [];
  const nextSnapshots: DirSnapshotMap = {};
  let reusedDirs = 0;
  let scannedDirs = 0;

  async function processTask(task: CrawlTask) {
    const cleanKey = task.dirURL.replace(/\/+$/, "");
    if (visited.has(cleanKey)) return;
    visited.add(cleanKey);

    const snapKey = `${server.id}|${cleanKey}`;
    const prev = prevSnapshots[snapKey];
    if (
      !forceFullScan &&
      task.expectedMarker &&
      prev &&
      prev.marker === task.expectedMarker &&
      !prev.hasSubdirs
    ) {
      collected.push(...prev.files);
      nextSnapshots[snapKey] = prev;
      reusedDirs++;
      return;
    }

    const resp = await propfindDir(server, task.dirURL);
    if (resp.status === 401 || resp.status === 403) {
      throw new Error("WebDAV 用户名或密码认证失败 (401)");
    }
    if (!resp.ok) {
      if (task.isRoot) {
        throw new Error(resp.error || `服务器返回状态码 ${resp.status}`);
      }
      return;
    }
    scannedDirs++;

    const { selfMarker, entries } = parsePropfindXML(resp.body, task.dirURL);
    const subDirs: RawDAVEntry[] = [];
    const videos: RawDAVEntry[] = [];
    const subs: RawDAVEntry[] = [];
    const nfos: RawDAVEntry[] = [];
    const images: RawDAVEntry[] = [];

    for (const e of entries) {
      const lower = e.name.toLowerCase();
      if (lower.startsWith(".") || IGNORED_FOLDERS.has(lower)) continue;
      if (e.isDirectory) {
        subDirs.push(e);
      } else {
        const dotIdx = lower.lastIndexOf(".");
        const ext = dotIdx >= 0 ? lower.slice(dotIdx + 1) : "";
        if (VIDEO_EXTS.has(ext)) videos.push(e);
        else if (SUBTITLE_EXTS.has(ext)) subs.push(e);
        else if (ext === "nfo") nfos.push(e);
        else if (IMAGE_EXTS.has(ext)) images.push(e);
      }
    }

    const dirAssets = classifyDirAssets(nfos, images, task.inheritedAssets);
    const parentShowName = pickShowFolder(task.folderChain);
    const folderHint = task.folderChain[task.folderChain.length - 1] || "";
    const subMatches = buildSubtitleMatches(videos, subs, folderHint);
    const directFiles: NASVideoFile[] = [];
    const scanNow = Date.now();

    for (const vid of videos) {
      const stem = vid.name.replace(/\.[^.]+$/, "").toLowerCase();
      const matchedSubs = subMatches.get(vid.fullURL) || [];

      const art = matchVideoSpecificArtwork(stem, nfos, images, dirAssets);
      const se = extractSeasonEpisode(vid.name, folderHint);
      const fileItem: NASVideoFile = {
        id: hashId(`${server.id}|${vid.fullURL}`),
        serverID: server.id,
        fileName: vid.name,
        parentFolder: parentShowName,
        remoteURL: vid.fullURL,
        sizeBytes: vid.sizeBytes,
        mtimeMs: vid.mtimeMs,
        addedAt: vid.mtimeMs || scanNow,
        seasonNumber: se.season,
        episodeNumber: se.episode,
        subtitleURLs: matchedSubs,
        nfoURL: art.nfoURL,
        tvshowNfoURL: art.tvshowNfoURL,
        localPosterURL: art.localPosterURL,
        localBackdropURL: art.localBackdropURL,
        localLogoURL: art.localLogoURL,
        localThumbURL: art.localThumbURL,
        stillURL: art.localThumbURL
      };
      directFiles.push(fileItem);
      collected.push(fileItem);
    }

    const effectiveMarker = selfMarker || task.expectedMarker || "";
    if (effectiveMarker) {
      nextSnapshots[snapKey] = {
        marker: effectiveMarker,
        hasSubdirs: subDirs.length > 0,
        files: directFiles,
        updatedAt: scanNow
      };
    }

    if (videos.length > 0) {
      onProgress?.(`已扫描发现 ${collected.length} 个视频（缓存跳过 ${reusedDirs} 个未变目录）…`);
    }

    if (task.depth < effectiveMaxDepth) {
      for (const sub of subDirs) {
        const subClean = sub.fullURL.replace(/\/+$/, "");
        if (visited.has(subClean)) continue;
        const subSnapKey = `${server.id}|${subClean}`;
        const prevSub = prevSnapshots[subSnapKey];
        if (
          !forceFullScan &&
          sub.marker &&
          prevSub &&
          prevSub.marker === sub.marker &&
          !prevSub.hasSubdirs
        ) {
          visited.add(subClean);
          collected.push(...prevSub.files);
          nextSnapshots[subSnapKey] = prevSub;
          reusedDirs++;
          continue;
        }
        queue.push({
          dirURL: sub.fullURL,
          folderChain: [...task.folderChain, sub.name],
          depth: task.depth + 1,
          isRoot: false,
          expectedMarker: sub.marker,
          inheritedAssets: dirAssets
        });
      }
    }
  }

  // 有界并发抓取目录树（同时运行最多 3 个 PROPFIND）
  const concurrency = 3;
  while (queue.length > 0) {
    const batch = queue.splice(0, concurrency);
    await Promise.all(batch.map((t) => processTask(t)));
  }

  return { files: collected, snapshots: nextSnapshots, reusedDirs, scannedDirs };
}

function pickShowFolder(chain: string[]): string {
  if (!chain.length) return "";
  const last = chain[chain.length - 1];
  const isGenericSeason = /^(season\s*\d+|s\d{1,2}|第[0-9一二三四五六七八九十]+[季部]|bdmv|stream)$/i.test(last.trim());
  if (isGenericSeason && chain.length >= 2) {
    return chain[chain.length - 2];
  }
  return last;
}
