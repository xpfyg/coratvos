import { AudioSession, createAppStore, type AudioTrackItem } from "@cora/sdk";
import { parseQishuiLyrics } from "./lyricsParser";
import {
  fetchQishuiFeed,
  fetchQishuiRawLyrics,
  resolveQishuiAudio,
  syncCloudLikeTrack,
  type QishuiTrack
} from "./qishuiApi";

export type QishuiLocalStore = {
  localLikedTracks: QishuiTrack[];
  recentTracks: QishuiTrack[];
  lastSceneId: string;
  lastSceneName: string;
};

export const qishuiStore = createAppStore<QishuiLocalStore>("qishui-music", {
  localLikedTracks: [],
  recentTracks: [],
  lastSceneId: "",
  lastSceneName: ""
});

export interface QishuiRadioOptions {
  queue?: "fm" | "explore";
  preference?: "familiar" | "fresh";
  scene?: string;
  sceneName?: string;
}

let activeRadioOpts: QishuiRadioOptions | null = { queue: "fm" };

function recordRecentTrack(track: AudioTrackItem) {
  const item: QishuiTrack = {
    id: track.id,
    title: track.title,
    artist: track.artist,
    album: track.album,
    coverUrl: track.coverUrl,
    durationSec: track.durationSec,
    ...(track.extra?.artistId ? { artistId: String(track.extra.artistId) } : {})
  };
  qishuiStore.set((prev) => {
    const deduped = prev.recentTracks.filter((t) => t.id !== item.id);
    return { ...prev, recentTracks: [item, ...deduped].slice(0, 30) };
  });
}

let providerRegistered = false;
export function ensureQishuiAudioProvider() {
  if (providerRegistered) return;
  providerRegistered = true;

  AudioSession.registerProvider("qishui-music", {
    appName: "汽水音乐",
    async resolveStream(track) {
      recordRecentTrack(track);
      const res = await resolveQishuiAudio(track.id, "standard");
      return {
        url: res.url,
        isPreview: res.isPreview,
        clipStartSec: res.clipStartSec,
        badge: res.badge
      };
    },
    async resolveLyrics(track) {
      const raw = await fetchQishuiRawLyrics(track.id);
      return parseQishuiLyrics(raw);
    },
    async onQueueNearEnd() {
      if (!activeRadioOpts) return [];
      const feed = await fetchQishuiFeed({
        queue: activeRadioOpts.queue || "fm",
        preference: activeRadioOpts.preference,
        scene: activeRadioOpts.scene,
        limit: 16
      });
      return feed.items.map(toAudioTrack);
    }
  });
}

ensureQishuiAudioProvider();

export function toAudioTrack(t: QishuiTrack): AudioTrackItem {
  return {
    id: t.id,
    title: t.title,
    artist: t.artist,
    album: t.album || t.albumName,
    coverUrl: t.coverUrl,
    durationSec: t.durationSec,
    ...(t.artistId ? { extra: { artistId: t.artistId } } : {})
  };
}

export async function playQishuiQueue(
  tracks: QishuiTrack[],
  startIndex = 0,
  radioFallback: QishuiRadioOptions | null = null
): Promise<void> {
  if (!tracks.length) return;
  ensureQishuiAudioProvider();
  activeRadioOpts = radioFallback;
  await AudioSession.playQueue({
    appId: "qishui-music",
    appName: "汽水音乐",
    tracks: tracks.map(toAudioTrack),
    startIndex
  });
}

export async function startQishuiRadio(opts: QishuiRadioOptions = {}): Promise<QishuiTrack[]> {
  ensureQishuiAudioProvider();
  activeRadioOpts = opts;
  if (opts.scene) {
    qishuiStore.set((prev) => ({
      ...prev,
      lastSceneId: opts.scene || "",
      lastSceneName: opts.sceneName || ""
    }));
  }
  const feed = await fetchQishuiFeed({
    queue: opts.queue || "fm",
    preference: opts.preference,
    scene: opts.scene,
    first: true,
    limit: 20
  });
  if (feed.items.length > 0) {
    await AudioSession.playQueue({
      appId: "qishui-music",
      appName: opts.sceneName ? `汽水 · ${opts.sceneName}` : "汽水音乐",
      tracks: feed.items.map(toAudioTrack),
      startIndex: 0
    });
  }
  return feed.items;
}

export function isTrackLikedLocally(trackId: string): boolean {
  return qishuiStore.get().localLikedTracks.some((t) => t.id === trackId);
}

export async function toggleLikeQishuiTrack(
  track: QishuiTrack,
  cloudUserLoggedIn: boolean
): Promise<{ liked: boolean; cloudSynced: boolean }> {
  const already = isTrackLikedLocally(track.id);
  const nextLiked = !already;

  qishuiStore.set((prev) => {
    const rest = prev.localLikedTracks.filter((t) => t.id !== track.id);
    return {
      ...prev,
      localLikedTracks: nextLiked ? [track, ...rest].slice(0, 200) : rest
    };
  });

  if (!cloudUserLoggedIn) {
    return { liked: nextLiked, cloudSynced: false };
  }
  try {
    await syncCloudLikeTrack(track.id, nextLiked);
    return { liked: nextLiked, cloudSynced: true };
  } catch {
    return { liked: nextLiked, cloudSynced: false };
  }
}
