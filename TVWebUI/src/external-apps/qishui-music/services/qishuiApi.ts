import { resolveCachedImageUrl, resolveProxiedMediaUrl, type AudioTrackItem } from "@cora/sdk";

export interface QishuiTrack extends AudioTrackItem {
  artistId?: string;
  albumName?: string;
}

export interface QishuiCollection {
  id: string;
  type: "playlist" | "artist" | "radio" | "history";
  name: string;
  coverUrl: string;
  description: string;
  trackCount?: number;
  ownerId?: string;
  creatorName?: string;
  isOwned?: boolean;
  isLiked?: boolean;
}

export interface QishuiSceneMode {
  id: string;
  name: string;
  group: string;
  coverUrl: string;
}

export interface QishuiUserProfile {
  id: string;
  nickname: string;
  avatarUrl: string;
  isVip: boolean;
}

interface BridgeResp<T> {
  ok: boolean;
  data?: T;
  error?: { code: string; message: string; upstreamCode?: string; stage?: string };
}

export async function requestQishui<T = unknown>(
  operation: string,
  params: Record<string, unknown> = {}
): Promise<T> {
  const res = await fetch("/api/qishui", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ operation, params })
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const payload = (await res.json()) as BridgeResp<T>;
  if (!payload.ok) {
    throw new Error(payload.error?.message || "汽水音乐接口请求失败");
  }
  return payload.data as T;
}

export function extractQishuiImage(raw: unknown): string {
  let rawUrl = "";
  if (typeof raw === "string") {
    rawUrl = raw.startsWith("https://") ? raw : "";
  } else if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    const rec = raw as Record<string, unknown>;
    const urls = Array.isArray(rec.urls) ? rec.urls : [];
    const base = urls.find((u): u is string => typeof u === "string" && u.startsWith("https://")) || "";
    if (base) {
      const uri = typeof rec.uri === "string" ? rec.uri : "";
      const tpl = typeof rec.template_prefix === "string" ? rec.template_prefix : "";
      rawUrl = uri && base.endsWith("/") ? `${base}${uri}${tpl ? `~${tpl}-image.image` : ""}` : base;
    }
  }
  return rawUrl ? resolveCachedImageUrl(rawUrl) : "";
}

export function normalizeQishuiTrack(raw: unknown): QishuiTrack | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  const base = (rec.base_info as Record<string, unknown> | undefined) || {};
  const id = String(base.id || rec.id || "");
  if (!/^\d+$/.test(id)) return null;

  const related = (rec.related_info as Record<string, unknown> | undefined) || {};
  const album = (related.album_link as Record<string, unknown> | undefined) || {};
  const display = (rec.display_info as Record<string, unknown> | undefined) || {};
  const rawArtists = Array.isArray(related.artist_links)
    ? (related.artist_links as Array<Record<string, unknown>>)
    : Array.isArray((base.song_maker_team as Record<string, unknown> | undefined)?.composers)
      ? ((base.song_maker_team as Record<string, unknown>).composers as Array<Record<string, unknown>>)
      : [];

  const artistNames = rawArtists.map((a) => String(a?.name || "")).filter(Boolean);
  const firstArtistId = rawArtists[0]?.id ? String(rawArtists[0].id) : undefined;
  const durationSec = Math.max(0, Math.round((Number(base.duration_ms) || 0) / 1000));

  return {
    id,
    title: String(base.name || "未知曲目"),
    artist: artistNames.join(" / ") || "未知音乐人",
    ...(firstArtistId ? { artistId: firstArtistId } : {}),
    album: String(album.name || ""),
    albumName: String(album.name || ""),
    coverUrl: extractQishuiImage(display.cover_url),
    durationSec
  };
}

export function normalizeQishuiCollection(raw: unknown, type: QishuiCollection["type"] = "playlist"): QishuiCollection | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const item = raw as Record<string, unknown>;
  const base = (item.base_info as Record<string, unknown> | undefined) || {};
  const id = String(base.id || "");
  if (!id) return null;

  const display = (item.display_info as Record<string, unknown> | undefined) || {};
  const owner = ((item.relation_info as Record<string, unknown> | undefined)?.owner as Record<string, unknown> | undefined) || {};
  const cnt = (item.resource_cnt as Record<string, unknown> | undefined)?.track_cnt;

  return {
    id,
    type,
    name: String(base.title || base.name || "歌单"),
    coverUrl: extractQishuiImage(type === "artist" ? base.url_avatar : display.url_cover),
    description: String(base.desc || base.intro || ""),
    ...(cnt != null ? { trackCount: Number(cnt) } : {}),
    ownerId: String(base.owner_id || owner.id || ""),
    creatorName: owner.nickname ? String(owner.nickname) : undefined,
    isOwned: item.isOwned != null ? Boolean(item.isOwned) : undefined,
    isLiked: Number(base.type) === 1 && item.isOwned === true
  };
}

export function normalizeQishuiUser(raw: unknown): QishuiUserProfile | null {
  if (!raw || typeof raw !== "object") return null;
  const u = raw as Record<string, unknown>;
  if (!u.id) return null;
  return {
    id: String(u.id),
    nickname: String(u.nickname || "汽水用户"),
    avatarUrl: extractQishuiImage(u.avatar),
    isVip: Boolean(u.isVip)
  };
}

export async function fetchQishuiFeed(opts: {
  queue?: "explore" | "fm";
  preference?: "familiar" | "fresh";
  scene?: string;
  first?: boolean;
  limit?: number;
} = {}): Promise<{ items: QishuiTrack[]; hasMore: boolean }> {
  const res = await requestQishui<{ items?: unknown[]; hasMore?: boolean }>("feed", {
    queue: opts.queue || "fm",
    ...(opts.preference ? { preference: opts.preference } : {}),
    ...(opts.scene ? { scene: opts.scene } : {}),
    ...(opts.first ? { first: true } : {}),
    limit: opts.limit ?? 20
  });
  const items = (res.items || []).map(normalizeQishuiTrack).filter((x): x is QishuiTrack => x !== null);
  return { items, hasMore: Boolean(res.hasMore) };
}

export async function fetchQishuiModes(): Promise<QishuiSceneMode[]> {
  const rows = await requestQishui<Array<{ id: string; name: string; group: string; coverUrl?: unknown }>>("feed_modes");
  if (!Array.isArray(rows)) return [];
  const seen = new Set<string>();
  const out: QishuiSceneMode[] = [];
  for (const r of rows) {
    if (!r.id || !r.name || seen.has(r.id)) continue;
    seen.add(r.id);
    out.push({
      id: String(r.id),
      name: String(r.name),
      group: String(r.group || "场景"),
      coverUrl: extractQishuiImage(r.coverUrl)
    });
  }
  return out;
}

export async function searchQishuiSongs(query: string, limit = 24, offset = 0) {
  const res = await requestQishui<{ items?: unknown[]; hasMore?: boolean }>("search", { query, limit, offset });
  return {
    items: (res.items || []).map(normalizeQishuiTrack).filter((x): x is QishuiTrack => x !== null),
    hasMore: Boolean(res.hasMore)
  };
}

export async function searchQishuiPlaylists(query: string, limit = 20, offset = 0) {
  const res = await requestQishui<{ items?: unknown[]; hasMore?: boolean }>("search_playlists", { query, limit, offset });
  return {
    items: (res.items || [])
      .map((x) => normalizeQishuiCollection(x, "playlist"))
      .filter((x): x is QishuiCollection => x !== null),
    hasMore: Boolean(res.hasMore)
  };
}

export async function fetchQishuiPlaylistDetail(id: string, ownerId = ""): Promise<QishuiCollection | null> {
  const raw = await requestQishui<unknown>("playlist_detail", { id, ownerId, limit: 1 });
  return normalizeQishuiCollection(raw, "playlist");
}

export async function fetchQishuiPlaylistTracks(id: string, ownerId = "", limit = 50, offset = 0) {
  const res = await requestQishui<{ items?: unknown[]; hasMore?: boolean }>("playlist_tracks", {
    id,
    ownerId,
    limit,
    offset
  });
  return {
    items: (res.items || []).map(normalizeQishuiTrack).filter((x): x is QishuiTrack => x !== null),
    hasMore: Boolean(res.hasMore)
  };
}

export async function fetchQishuiArtistDetail(id: string): Promise<QishuiCollection | null> {
  const raw = await requestQishui<unknown>("artist_detail", { id });
  return normalizeQishuiCollection(raw, "artist");
}

export async function fetchQishuiArtistSongs(id: string, limit = 50, offset = 0) {
  const res = await requestQishui<{ items?: unknown[]; hasMore?: boolean }>("artist_songs", { id, limit, offset });
  return {
    items: (res.items || []).map(normalizeQishuiTrack).filter((x): x is QishuiTrack => x !== null),
    hasMore: Boolean(res.hasMore)
  };
}

export async function resolveQishuiAudio(
  trackId: string,
  quality: "standard" | "high" | "lossless" | "hires" = "standard"
) {
  const res = await requestQishui<{
    url: string;
    quality: string;
    preview: boolean;
    clipStartMs?: number;
  }>("audio", { id: trackId, quality });
  return {
    url: resolveProxiedMediaUrl(res.url),
    isPreview: Boolean(res.preview),
    clipStartSec: res.clipStartMs ? Math.round(res.clipStartMs / 1000) : undefined,
    badge: res.preview ? "VIP 试听片段" : "汽水音源"
  };
}

export async function fetchQishuiRawLyrics(trackId: string) {
  return requestQishui<unknown>("lyrics", { id: trackId });
}

export async function fetchLoginStatus(): Promise<QishuiUserProfile | null> {
  const raw = await requestQishui<unknown>("login_status");
  return normalizeQishuiUser(raw);
}

export async function startDouyinQrLogin(): Promise<{ key: string; imageUrl: string }> {
  const { key } = await requestQishui<{ key: string }>("login_qr_key");
  const { imageUrl } = await requestQishui<{ imageUrl: string }>("login_qr_create", { key });
  return { key, imageUrl };
}

export async function pollDouyinQrLogin(key: string): Promise<{ state: string; failure?: { case: string } }> {
  return requestQishui<{ state: string; failure?: { case: string } }>("login_qr_check", { key });
}

export async function cancelDouyinQrLogin(key: string): Promise<void> {
  await requestQishui("login_qr_cancel", { key });
}

export async function logoutQishui(): Promise<void> {
  await requestQishui("logout");
}

export async function fetchUserPlaylists(): Promise<QishuiCollection[]> {
  const res = await requestQishui<{ items?: unknown[] }>("user_playlists", { limit: 40, offset: 0 });
  return (res.items || [])
    .map((x) => normalizeQishuiCollection(x, "playlist"))
    .filter((x): x is QishuiCollection => x !== null);
}

export async function fetchRecentPlayed(): Promise<QishuiTrack[]> {
  const res = await requestQishui<{ items?: unknown[] }>("recent_played", { limit: 30, offset: 0 });
  return (res.items || []).map(normalizeQishuiTrack).filter((x): x is QishuiTrack => x !== null);
}

export async function fetchLikedIds(): Promise<string[]> {
  const res = await requestQishui<{ ids?: string[] }>("liked_songs");
  return Array.isArray(res.ids) ? res.ids : [];
}

export async function syncCloudLikeTrack(id: string, liked: boolean): Promise<void> {
  await requestQishui("like_song", { id, liked });
}
