import React, { useEffect, useRef, useState } from "react";
import {
  TVNavigationStack,
  useAIAction,
  useAIContext,
  useAudioSession,
  useNavigationStack,
  useRemoteProfile,
  useSystem,
  type AppProps,
  type TVRouteBase
} from "@cora/sdk";
import { CollectionDetail } from "./screens/CollectionDetail";
import { LoginSheet } from "./screens/LoginSheet";
import { MusicHome, type HomeTabId } from "./screens/MusicHome";
import { NowPlayingStage } from "./screens/NowPlayingStage";
import {
  ensureQishuiAudioProvider,
  playQishuiQueue,
  qishuiStore,
  startQishuiRadio
} from "./services/playerBridge";
import {
  fetchLoginStatus,
  fetchQishuiModes,
  searchQishuiSongs,
  type QishuiCollection,
  type QishuiUserProfile
} from "./services/qishuiApi";
import "./qishui.css";

ensureQishuiAudioProvider();

type QishuiRoute =
  | (TVRouteBase & { kind: "home" })
  | (TVRouteBase & { kind: "collection"; collectionType: "playlist" | "artist"; id: string; ownerId?: string; seed?: QishuiCollection })
  | (TVRouteBase & { kind: "now-playing" });

const QishuiMusicApp: React.FC<AppProps> = ({ launch }) => {
  const { toast } = useSystem();
  const audio = useAudioSession();
  const nav = useNavigationStack<QishuiRoute>({ key: "home", kind: "home" });

  const [tab, setTab] = useState<HomeTabId>("listen-now");
  const [searchSeed, setSearchSeed] = useState("");
  const [user, setUser] = useState<QishuiUserProfile | null>(null);
  const [loginOpen, setLoginOpen] = useState(false);
  const handledLaunchRef = useRef("");

  useEffect(() => {
    void qishuiStore.hydrate();
    void fetchLoginStatus()
      .then((u) => setUser(u))
      .catch(() => {});
  }, []);

  const openNowPlaying = () => {
    if (nav.current.kind === "now-playing") return;
    nav.push({ key: `np-${Date.now()}`, kind: "now-playing" });
  };

  const openCollection = (col: QishuiCollection) => {
    nav.push({
      key: `col-${col.type}-${col.id}`,
      kind: "collection",
      collectionType: col.type === "artist" ? "artist" : "playlist",
      id: col.id,
      ownerId: col.ownerId,
      seed: col
    });
  };

  useEffect(() => {
    const sig = JSON.stringify(launch || {});
    if (!launch.route || sig === handledLaunchRef.current) return;
    handledLaunchRef.current = sig;

    if (launch.route === "now-playing") {
      openNowPlaying();
      return;
    }
    if (launch.route === "search") {
      const q = String(launch.params?.query || "").trim();
      if (q) setSearchSeed(q);
      setTab("search");
      nav.reset({ key: "home", kind: "home" });
      return;
    }
    if (launch.route === "search-play") {
      const q = String(launch.params?.query || "").trim();
      if (q) {
        void searchQishuiSongs(q, 16, 0).then(async (res) => {
          if (res.items.length > 0) {
            await playQishuiQueue(res.items, 0, null);
            openNowPlaying();
          } else {
            toast(`未找到「${q}」相关曲目`);
          }
        });
      }
      return;
    }
    if (launch.route === "ai-radio") {
      const mode = launch.params?.mode;
      const sceneQuery = String(launch.params?.sceneQuery || "").trim().toLowerCase();
      void (async () => {
        if (sceneQuery) {
          const modes = await fetchQishuiModes().catch(() => []);
          const hit = modes.find((m) => m.name.toLowerCase().includes(sceneQuery));
          if (hit) {
            await startQishuiRadio({ queue: "fm", scene: hit.id, sceneName: hit.name });
            openNowPlaying();
            return;
          }
        }
        const pref = mode === "familiar" || mode === "fresh" ? mode : undefined;
        await startQishuiRadio({ queue: "fm", preference: pref });
        openNowPlaying();
      })();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [launch]);

  useRemoteProfile({
    scene: nav.current.kind === "now-playing" ? "nas.play" : "app.installed",
    activeAppName: audio.currentTrack ? `${audio.currentTrack.title} · 汽水音乐` : "汽水音乐"
  });

  useAIContext({
    screen: nav.current.kind === "now-playing" ? "now-playing" : tab,
    loggedIn: Boolean(user),
    nickname: user?.nickname || null,
    nowPlaying: audio.currentTrack
      ? {
          title: audio.currentTrack.title,
          artist: audio.currentTrack.artist,
          isPlaying: audio.isPlaying,
          currentTime: Math.round(audio.currentTime),
          duration: Math.round(audio.duration)
        }
      : null
  });

  useAIAction("play_recommend", async (args) => {
    const mode = args.mode === "familiar" || args.mode === "fresh" ? args.mode : undefined;
    const sceneQuery = String(args.sceneQuery || "").trim().toLowerCase();
    if (sceneQuery) {
      const modes = await fetchQishuiModes().catch(() => []);
      const hit = modes.find((m) => m.name.toLowerCase().includes(sceneQuery));
      if (hit) {
        const items = await startQishuiRadio({ queue: "fm", scene: hit.id, sceneName: hit.name });
        if (items.length > 0) openNowPlaying();
        return { ok: true, scene: hit.name, track: items[0]?.title || null };
      }
    }
    const items = await startQishuiRadio({ queue: "fm", preference: mode });
    if (items.length > 0) openNowPlaying();
    return { ok: true, mode: mode || "default", track: items[0]?.title || null };
  });

  useAIAction("search_and_play", async (args) => {
    const q = String(args.query || "").trim();
    if (!q) return { ok: false, error: "query 不能为空" };
    const res = await searchQishuiSongs(q, 16, 0);
    if (res.items.length === 0) return { ok: false, error: `未找到「${q}」相关歌曲` };
    await playQishuiQueue(res.items, 0, null);
    openNowPlaying();
    return { ok: true, playing: res.items[0].title, artist: res.items[0].artist };
  });

  useAIAction("search_music", async (args) => {
    const q = String(args.query || "").trim();
    if (!q) return { ok: false, error: "query 不能为空" };
    setSearchSeed(q);
    setTab("search");
    nav.reset({ key: "home", kind: "home" });
    return { ok: true, query: q };
  });

  useAIAction("open_now_playing", () => {
    openNowPlaying();
    return { ok: true };
  });

  return (
    <div className="qm-app">
      <TVNavigationStack
        stack={nav.stack}
        onPop={() => nav.pop()}
        renderScreen={(route, _idx, { pop }) => {
          if (route.kind === "now-playing") {
            return (
              <NowPlayingStage
                cloudLoggedIn={Boolean(user)}
                onOpenArtist={(artistId, artistName) =>
                  nav.push({
                    key: `col-artist-${artistId}`,
                    kind: "collection",
                    collectionType: "artist",
                    id: artistId,
                    seed: { id: artistId, type: "artist", name: artistName, coverUrl: "", description: "" }
                  })
                }
                onBack={pop}
              />
            );
          }
          if (route.kind === "collection") {
            return (
              <CollectionDetail
                kind={route.collectionType}
                id={route.id}
                ownerId={route.ownerId}
                seed={route.seed}
                onPlayOpenStage={openNowPlaying}
                onBack={pop}
              />
            );
          }
          return (
            <MusicHome
              tab={tab}
              onTabChange={setTab}
              user={user}
              onUserChange={setUser}
              initialSearchQuery={searchSeed}
              onOpenLogin={() => setLoginOpen(true)}
              onOpenNowPlaying={openNowPlaying}
              onOpenCollection={openCollection}
            />
          );
        }}
      />

      <LoginSheet open={loginOpen} onClose={() => setLoginOpen(false)} onSuccess={setUser} />
    </div>
  );
};

export default QishuiMusicApp;
