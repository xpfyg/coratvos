import { NativeBridge } from "@cora/sdk";
import type {
  DirSnapshotMap,
  NASVideoFile,
  WebDAVBrowseResult,
  WebDAVFolderNode,
  WebDAVServerConfig
} from "../types";
import { extractSeasonEpisode } from "./tmdbScraper";

const VIDEO_EXTS = new Set([
  "mp4", "mkv", "mov", "m4v", "avi", "ts", "m2ts", "webm", "flv", "wmv", "mpg", "mpeg"
]);
const SUBTITLE_EXTS = new Set(["srt", "ass", "ssa", "vtt"]);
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

function parsePropfindXML(xmlText: string, baseDirURL: string): ParsedPropfind {
  const baseObj = new URL(baseDirURL);
  const selfDecodedPath = decodeURIComponent(baseObj.pathname.replace(/\/+$/, ""));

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
    const doc = new DOMParser().parseFromString(xmlText, "text/xml");
    const allElements = Array.from(doc.getElementsByTagName("*"));
    const responses = allElements.filter((el) => el.localName?.toLowerCase() === "response");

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
    const respRe = /<(?:[\w-]+:)?response\b[^>]*>([\s\S]*?)<\/(?:[\w-]+:)?response>/gi;
    let m: RegExpExecArray | null;
    while ((m = respRe.exec(xmlText)) !== null) {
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

    const itemDecodedPath = decodeURIComponent(resolved.pathname.replace(/\/+$/, ""));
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

    entries.push({
      name: decodedLast,
      fullURL,
      isDirectory: item.isCollection,
      sizeBytes: Number(item.sizeStr || "0") || 0,
      marker
    });
  }

  return { selfMarker, entries };
}

async function propfindDir(server: WebDAVServerConfig, dirURL: string): Promise<{ ok: boolean; status: number; body: string; error?: string }> {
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
    const local = await NativeBridge.scanLocalFolder(server.baseURL);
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

export async function scanServerVideos(
  server: WebDAVServerConfig,
  onProgress?: (msg: string) => void,
  options: ScanOptions = {}
): Promise<ScanServerResult> {
  const { prevSnapshots = {}, forceFullScan = false, maxDepth = 5 } = options;
  const cleanSelected = dedupeSelectedPaths(server.selectedPaths);

  // 支持本机文件夹路径
  if (server.baseURL.startsWith("/") || server.baseURL.startsWith("file://")) {
    const rootClean = server.baseURL.replace(/\/+$/, "");
    const targetPaths =
      cleanSelected.length > 0 ? cleanSelected.map((rel) => `${rootClean}${rel}`) : [server.baseURL];
    const files: NASVideoFile[] = [];
    const seenIds = new Set<string>();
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
      }
    }

    const parentShowName = pickShowFolder(task.folderChain);
    const directFiles: NASVideoFile[] = [];

    for (const vid of videos) {
      const stem = vid.name.replace(/\.[^.]+$/, "").toLowerCase();
      const matchedSubs = subs
        .filter((s) => s.name.toLowerCase().startsWith(stem) || (subs.length === 1 && videos.length === 1))
        .map((s) => s.fullURL);

      const se = extractSeasonEpisode(vid.name, task.folderChain[task.folderChain.length - 1] || "");
      const fileItem: NASVideoFile = {
        id: hashId(`${server.id}|${vid.fullURL}`),
        serverID: server.id,
        fileName: vid.name,
        parentFolder: parentShowName,
        remoteURL: vid.fullURL,
        sizeBytes: vid.sizeBytes,
        seasonNumber: se.season,
        episodeNumber: se.episode,
        subtitleURLs: matchedSubs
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
        updatedAt: Date.now()
      };
    }

    if (videos.length > 0) {
      onProgress?.(`已扫描发现 ${collected.length} 个视频（缓存跳过 ${reusedDirs} 个未变目录）…`);
    }

    if (task.depth < maxDepth) {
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
          expectedMarker: sub.marker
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
