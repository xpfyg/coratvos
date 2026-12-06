import { NativeBridge } from "@cora/sdk";
import type { NASCastMember } from "../types";

export interface ParsedNfoData {
  type: "movie" | "tvshow" | "episode";
  title?: string;
  originalTitle?: string;
  year?: string;
  rating?: number;
  overview?: string;
  runtimeMin?: number;
  genres: string[];
  tmdbID?: number;
  imdbID?: string;
  tvdbID?: number;
  cast: NASCastMember[];
  season?: number;
  episode?: number;
}

function decodeEntities(raw: string): string {
  return raw
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .trim();
}

function extractTagsRegex(xml: string, tag: string): string[] {
  const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, "gi");
  const out: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml)) !== null) {
    const val = decodeEntities(m[1]);
    if (val) out.push(val);
  }
  return out;
}

function extractFirstRegex(xml: string, tag: string): string {
  const list = extractTagsRegex(xml, tag);
  return list[0] || "";
}

function parseNfoWithDOM(doc: Document): ParsedNfoData | null {
  const root = doc.documentElement;
  if (!root) return null;
  const rootName = root.localName?.toLowerCase();
  if (rootName !== "movie" && rootName !== "tvshow" && rootName !== "episodedetails") {
    return null;
  }
  const type: ParsedNfoData["type"] =
    rootName === "tvshow" ? "tvshow" : rootName === "episodedetails" ? "episode" : "movie";

  const directText = (tag: string): string => {
    const children = Array.from(root.children);
    const el = children.find((c) => c.localName?.toLowerCase() === tag);
    return el?.textContent?.trim() || "";
  };

  const directAllText = (tag: string): string[] => {
    return Array.from(root.children)
      .filter((c) => c.localName?.toLowerCase() === tag)
      .map((c) => c.textContent?.trim() || "")
      .filter(Boolean);
  };

  const title = directText("title") || undefined;
  const originalTitle = directText("originaltitle") || undefined;
  const rawYear = directText("year") || directText("premiered") || directText("aired");
  const yearMatch = rawYear.match(/(19\d\d|20\d\d)/);
  const year = yearMatch ? yearMatch[1] : undefined;

  let ratingNum = Number(directText("rating"));
  if (!Number.isFinite(ratingNum) || ratingNum <= 0) {
    const ratingVal = root.querySelector("ratings rating value")?.textContent?.trim();
    const parsedVal = Number(ratingVal);
    if (Number.isFinite(parsedVal) && parsedVal > 0) ratingNum = parsedVal;
  }
  const rating = Number.isFinite(ratingNum) && ratingNum > 0 ? Math.min(10, ratingNum) : undefined;

  const overview = directText("plot") || directText("outline") || undefined;
  const runtimeRaw = Number(directText("runtime"));
  const runtimeMin = Number.isFinite(runtimeRaw) && runtimeRaw > 0 ? Math.round(runtimeRaw) : undefined;
  const genres = Array.from(new Set(directAllText("genre")));

  let tmdbID = Number(directText("tmdbid")) || undefined;
  let imdbID = directText("imdbid") || undefined;
  let tvdbID = Number(directText("tvdbid")) || undefined;

  for (const uid of Array.from(root.children).filter((c) => c.localName?.toLowerCase() === "uniqueid")) {
    const uType = (uid.getAttribute("type") || "").toLowerCase();
    const val = uid.textContent?.trim() || "";
    if (!val) continue;
    if (uType === "tmdb" && !tmdbID) {
      const n = Number(val);
      if (Number.isFinite(n) && n > 0) tmdbID = n;
    } else if (uType === "imdb" && !imdbID) {
      imdbID = val;
    } else if (uType === "tvdb" && !tvdbID) {
      const n = Number(val);
      if (Number.isFinite(n) && n > 0) tvdbID = n;
    }
  }
  const rawId = directText("id");
  if (!imdbID && /^tt\d+$/i.test(rawId)) imdbID = rawId;

  const cast: NASCastMember[] = [];
  for (const dir of directAllText("director")) {
    cast.push({ name: dir, role: "Director", kind: "director" });
  }
  for (const actorEl of Array.from(root.children).filter((c) => c.localName?.toLowerCase() === "actor")) {
    const name = actorEl.querySelector("name")?.textContent?.trim() || "";
    if (!name) continue;
    const role = actorEl.querySelector("role")?.textContent?.trim() || undefined;
    const thumb = actorEl.querySelector("thumb")?.textContent?.trim();
    const profileURL = thumb && /^https?:\/\//i.test(thumb) ? thumb : undefined;
    cast.push({ name, role, profileURL, kind: "cast" });
  }

  const seasonRaw = Number(directText("season"));
  const episodeRaw = Number(directText("episode"));

  return {
    type,
    title,
    originalTitle,
    year,
    rating,
    overview,
    runtimeMin,
    genres,
    tmdbID,
    imdbID,
    tvdbID,
    cast: cast.slice(0, 20),
    season: Number.isFinite(seasonRaw) && seasonRaw >= 0 && directText("season") !== "" ? seasonRaw : undefined,
    episode: Number.isFinite(episodeRaw) && episodeRaw >= 0 && directText("episode") !== "" ? episodeRaw : undefined
  };
}

function parseNfoWithRegex(xmlText: string): ParsedNfoData | null {
  const rootMatch = xmlText.match(/<(movie|tvshow|episodedetails)\b[^>]*>([\s\S]*?)<\/\1>/i);
  if (!rootMatch) return null;
  const rootName = rootMatch[1].toLowerCase();
  const body = rootMatch[2];
  const type: ParsedNfoData["type"] =
    rootName === "tvshow" ? "tvshow" : rootName === "episodedetails" ? "episode" : "movie";

  // Strip nested blocks when reading top-level fields like <rating>, <title>
  const topStripped = body
    .replace(/<actor\b[^>]*>[\s\S]*?<\/actor>/gi, "")
    .replace(/<ratings\b[^>]*>[\s\S]*?<\/ratings>/gi, "")
    .replace(/<fileinfo\b[^>]*>[\s\S]*?<\/fileinfo>/gi, "");

  const title = extractFirstRegex(topStripped, "title") || undefined;
  const originalTitle = extractFirstRegex(topStripped, "originaltitle") || undefined;
  const rawYear =
    extractFirstRegex(topStripped, "year") ||
    extractFirstRegex(topStripped, "premiered") ||
    extractFirstRegex(topStripped, "aired");
  const year = rawYear.match(/(19\d\d|20\d\d)/)?.[1];

  let ratingNum = Number(extractFirstRegex(topStripped, "rating"));
  if (!Number.isFinite(ratingNum) || ratingNum <= 0) {
    const valStr = extractFirstRegex(body, "value");
    const parsedVal = Number(valStr);
    if (Number.isFinite(parsedVal) && parsedVal > 0) ratingNum = parsedVal;
  }
  const rating = Number.isFinite(ratingNum) && ratingNum > 0 ? Math.min(10, ratingNum) : undefined;

  const overview = extractFirstRegex(topStripped, "plot") || extractFirstRegex(topStripped, "outline") || undefined;
  const runtimeRaw = Number(extractFirstRegex(topStripped, "runtime"));
  const runtimeMin = Number.isFinite(runtimeRaw) && runtimeRaw > 0 ? Math.round(runtimeRaw) : undefined;
  const genres = Array.from(new Set(extractTagsRegex(topStripped, "genre")));

  let tmdbID = Number(extractFirstRegex(topStripped, "tmdbid")) || undefined;
  let imdbID = extractFirstRegex(topStripped, "imdbid") || undefined;
  let tvdbID = Number(extractFirstRegex(topStripped, "tvdbid")) || undefined;

  const uidRe = /<uniqueid\b([^>]*)>([\s\S]*?)<\/uniqueid>/gi;
  let um: RegExpExecArray | null;
  while ((um = uidRe.exec(topStripped)) !== null) {
    const attrs = um[1] || "";
    const val = decodeEntities(um[2]);
    if (!val) continue;
    const typeAttr = attrs.match(/\btype\s*=\s*["']([^"']+)["']/i)?.[1]?.toLowerCase() || "";
    if (typeAttr === "tmdb" && !tmdbID) {
      const n = Number(val);
      if (Number.isFinite(n) && n > 0) tmdbID = n;
    } else if (typeAttr === "imdb" && !imdbID) {
      imdbID = val;
    } else if (typeAttr === "tvdb" && !tvdbID) {
      const n = Number(val);
      if (Number.isFinite(n) && n > 0) tvdbID = n;
    }
  }
  const rawId = extractFirstRegex(topStripped, "id");
  if (!imdbID && /^tt\d+$/i.test(rawId)) imdbID = rawId;

  const cast: NASCastMember[] = [];
  for (const dir of extractTagsRegex(topStripped, "director")) {
    cast.push({ name: dir, role: "Director", kind: "director" });
  }
  const actorRe = /<actor\b[^>]*>([\s\S]*?)<\/actor>/gi;
  let am: RegExpExecArray | null;
  while ((am = actorRe.exec(body)) !== null) {
    const block = am[1];
    const name = extractFirstRegex(block, "name");
    if (!name) continue;
    const role = extractFirstRegex(block, "role") || undefined;
    const thumb = extractFirstRegex(block, "thumb");
    const profileURL = thumb && /^https?:\/\//i.test(thumb) ? thumb : undefined;
    cast.push({ name, role, profileURL, kind: "cast" });
  }

  const seasonStr = extractFirstRegex(topStripped, "season");
  const episodeStr = extractFirstRegex(topStripped, "episode");
  const seasonRaw = Number(seasonStr);
  const episodeRaw = Number(episodeStr);

  return {
    type,
    title,
    originalTitle,
    year,
    rating,
    overview,
    runtimeMin,
    genres,
    tmdbID,
    imdbID,
    tvdbID,
    cast: cast.slice(0, 20),
    season: seasonStr !== "" && Number.isFinite(seasonRaw) && seasonRaw >= 0 ? seasonRaw : undefined,
    episode: episodeStr !== "" && Number.isFinite(episodeRaw) && episodeRaw >= 0 ? episodeRaw : undefined
  };
}

export function parseNfoXML(xmlText: string): ParsedNfoData | null {
  const trimmed = String(xmlText || "").trim();
  if (!trimmed || !trimmed.includes("<")) return null;

  if (typeof DOMParser !== "undefined") {
    try {
      const doc = new DOMParser().parseFromString(trimmed, "text/xml");
      const hasParseErr = doc.getElementsByTagName("parsererror").length > 0;
      if (!hasParseErr) {
        const parsed = parseNfoWithDOM(doc);
        if (parsed) return parsed;
      }
    } catch {
      /* fallback to regex */
    }
  }
  return parseNfoWithRegex(trimmed);
}

export async function fetchAndParseNfo(
  url: string,
  authHeader?: string
): Promise<ParsedNfoData | null> {
  if (!url || (!url.startsWith("http://") && !url.startsWith("https://"))) return null;
  try {
    const headers: Record<string, string> = {};
    if (authHeader) headers.Authorization = authHeader;
    const res = await NativeBridge.proxyFetch({ url, method: "GET", headers });
    if (!res.ok || !res.body) return null;
    return parseNfoXML(res.body);
  } catch {
    return null;
  }
}
