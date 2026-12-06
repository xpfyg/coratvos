export interface OpenSubtitleSearchItem {
  fileId: number;
  fileName: string;
  language: string;
  downloadCount: number;
  ratings: number;
  fps?: number;
  release?: string;
  hearingImpaired?: boolean;
}

export interface OpenSubtitleSearchParams {
  query?: string;
  imdbId?: string;
  tmdbId?: number;
  season?: number;
  episode?: number;
  languages?: string;
  apiKey?: string;
}

export interface OpenSubtitleSearchResult {
  ok: boolean;
  items: OpenSubtitleSearchItem[];
  error?: string;
}

export interface OpenSubtitleDownloadResult {
  ok: boolean;
  localPath?: string;
  fileName?: string;
  format?: string;
  content?: string;
  error?: string;
}

export async function searchOpenSubtitles(
  params: OpenSubtitleSearchParams
): Promise<OpenSubtitleSearchResult> {
  const trimmedQuery = (params.query || "").trim();
  const hasId = Boolean(params.imdbId?.trim() || (params.tmdbId && params.tmdbId > 0));

  if (!hasId && trimmedQuery.length < 3) {
    return {
      ok: false,
      items: [],
      error: trimmedQuery
        ? "搜索关键词至少需要 3 个字符"
        : "请输入至少 3 个字符的关键词或匹配 TMDB/IMDb ID"
    };
  }

  const qs = new URLSearchParams();
  // OpenSubtitles REST API v1 对 < 3 字符的 query 会返回 HTTP 400 "Query is too short"，即使已传 imdb_id/tmdb_id
  if (trimmedQuery.length >= 3) qs.set("query", trimmedQuery);
  if (params.imdbId?.trim()) qs.set("imdbId", params.imdbId.trim());
  if (params.tmdbId && params.tmdbId > 0) qs.set("tmdbId", String(params.tmdbId));
  if (params.season && params.season > 0) qs.set("season", String(params.season));
  if (params.episode && params.episode > 0) qs.set("episode", String(params.episode));
  if (params.languages?.trim()) qs.set("languages", params.languages.trim());

  const headers: Record<string, string> = {};
  if (params.apiKey?.trim()) {
    headers["X-OpenSubtitles-Api-Key"] = params.apiKey.trim();
  }

  try {
    const res = await fetch(`/api/subtitles/search?${qs.toString()}`, { headers });
    const rawText = await res.text();
    let data: {
      ok?: boolean;
      items?: OpenSubtitleSearchItem[];
      error?: string;
    } = {};
    try {
      data = rawText ? (JSON.parse(rawText) as typeof data) : {};
    } catch {
      data = {};
    }
    if (!res.ok || data.ok === false) {
      return {
        ok: false,
        items: [],
        error: data.error || `HTTP ${res.status}`
      };
    }
    return {
      ok: true,
      items: Array.isArray(data.items) ? data.items : []
    };
  } catch (err) {
    return {
      ok: false,
      items: [],
      error: (err as Error).message || "Network error"
    };
  }
}

export async function downloadOpenSubtitle(params: {
  fileId: number;
  fileName?: string;
  apiKey?: string;
}): Promise<OpenSubtitleDownloadResult> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json"
  };
  if (params.apiKey?.trim()) {
    headers["X-OpenSubtitles-Api-Key"] = params.apiKey.trim();
  }

  try {
    const res = await fetch("/api/subtitles/download", {
      method: "POST",
      headers,
      body: JSON.stringify({
        fileId: params.fileId,
        fileName: params.fileName,
        apiKey: params.apiKey?.trim() || undefined
      })
    });
    const rawText = await res.text();
    let data: OpenSubtitleDownloadResult = { ok: false };
    try {
      data = rawText ? (JSON.parse(rawText) as OpenSubtitleDownloadResult) : { ok: false };
    } catch {
      data = { ok: false };
    }
    if (!res.ok || !data.ok) {
      return {
        ok: false,
        error: data.error || `HTTP ${res.status}`
      };
    }
    return data;
  } catch (err) {
    return {
      ok: false,
      error: (err as Error).message || "Network error"
    };
  }
}
