import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  getActiveProfile,
  NativeBridge,
  TVNavigationStack,
  useAIAction,
  useAIContext,
  useNavigationStack,
  useRemoteCommand,
  useRemoteProfile,
  useSystem,
  useSystemPrefs,
  type AppProps,
  type NativePlayerTick,
  type TVRouteBase
} from "@cora/sdk";
import { fetchAndParseSubtitles, type SubtitleCue } from "./services/subtitleParser";
import { scrapeMediaIncremental } from "./services/tmdbScraper";
import { buildAuthHeader, dedupeSelectedPaths, scanServerVideos } from "./services/webdavClient";
import {
  enrichWithHistory,
  filterItemsForProfile,
  getProfileWatchHistory,
  loadLocalStore,
  loadStore,
  saveStore
} from "./store";
import type {
  DirSnapshotMap,
  NASMediaItem,
  NASVideoFile,
  ScrapeCacheMap,
  WatchHistory,
  WebDAVServerConfig
} from "./types";
import { Library } from "./screens/Library";
import { EpisodeSheet } from "./screens/EpisodeSheet";
import { SetupSheet } from "./screens/SetupSheet";
import { Player } from "./screens/Player";
import "./nas.css";

const EMPTY_TICK: NativePlayerTick = {
  isActive: false,
  isPlaying: false,
  isBuffering: true,
  currentTime: 0,
  duration: 0,
  playbackRate: 1,
  isBoosting2x: false,
  audioTracks: [],
  selectedAudioTrack: 0
};

type NasRoute =
  | (TVRouteBase & { kind: "library" })
  | (TVRouteBase & { kind: "player"; media: NASMediaItem; file: NASVideoFile });

const NASCinemaApp: React.FC<AppProps> = ({ launch }) => {
  const { toast } = useSystem();
  const [sysPrefs] = useSystemPrefs();
  const initial = useMemo(loadLocalStore, []);

  const [hydrated, setHydrated] = useState(false);
  const [tmdbKey, setTmdbKey] = useState(initial.tmdbKey);
  const [fanartKey, setFanartKey] = useState(initial.fanartKey);
  const [servers, setServers] = useState<WebDAVServerConfig[]>(initial.servers);
  const [items, setItems] = useState<NASMediaItem[]>(initial.items);
  const [historyByProfile, setHistoryByProfile] = useState<Record<string, WatchHistory>>(
    initial.watchHistoryByProfile
  );
  const [scrapeCache, setScrapeCache] = useState<ScrapeCacheMap>(initial.scrapeCache);
  const [dirSnapshots, setDirSnapshots] = useState<DirSnapshotMap>(initial.dirSnapshots);
  const [isScanning, setIsScanning] = useState(false);
  const [scanProgress, setScanProgress] = useState("");
  const [errorText, setErrorText] = useState<string | null>(null);

  const [episodeItem, setEpisodeItem] = useState<NASMediaItem | null>(null);
  const [showSetup, setShowSetup] = useState(false);

  const nav = useNavigationStack<NasRoute>({ key: "library", kind: "library" });
  const playerBackRef = useRef<(() => boolean) | null>(null);
  const playing = nav.current.kind === "player" ? { media: nav.current.media, file: nav.current.file } : null;
  const [tick, setTick] = useState<NativePlayerTick>(EMPTY_TICK);
  const [subtitlesEnabled, setSubtitlesEnabled] = useState(() => sysPrefs.preferredSubLang !== "off");
  const [cues, setCues] = useState<SubtitleCue[]>([]);

  const launchHandled = useRef(false);

  // ---------- 持久化 ----------
  useEffect(() => {
    let alive = true;
    loadStore().then((s) => {
      if (!alive) return;
      if (s.servers.length > 0 || s.items.length > 0 || Object.keys(s.scrapeCache).length > 0) {
        setServers(s.servers);
        setItems(s.items);
        setTmdbKey(s.tmdbKey);
        setFanartKey(s.fanartKey);
        setScrapeCache(s.scrapeCache);
        setDirSnapshots(s.dirSnapshots);
        setHistoryByProfile((prev) => ({ ...s.watchHistoryByProfile, ...prev }));
      }
      setHydrated(true);
    });
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    if (!hydrated) return;
    saveStore({
      tmdbKey,
      fanartKey,
      servers,
      items,
      watchHistory: historyByProfile.default || {},
      watchHistoryByProfile: historyByProfile,
      scrapeCache,
      dirSnapshots
    });
  }, [hydrated, tmdbKey, fanartKey, servers, items, historyByProfile, scrapeCache, dirSnapshots]);

  const activeProfile = getActiveProfile(sysPrefs);
  const activeHistory = useMemo(
    () => getProfileWatchHistory({ watchHistory: historyByProfile.default || {}, watchHistoryByProfile: historyByProfile }, activeProfile.id),
    [historyByProfile, activeProfile.id]
  );

  const enriched = useMemo(() => {
    const withProgress = enrichWithHistory(items, activeHistory);
    return filterItemsForProfile(withProgress, activeProfile.isKids);
  }, [items, activeHistory, activeProfile.isKids]);

  // ---------- 扫描 + 增量刮削 ----------
  const runScan = useCallback(
    async (
      srvList: WebDAVServerConfig[],
      tKey: string,
      fKey: string,
      opts: { forceFull?: boolean } = {}
    ) => {
      const forceFull = !!opts.forceFull;
      if (srvList.length === 0) {
        setItems([]);
        return;
      }
      setIsScanning(true);
      setErrorText(null);
      setScanProgress(forceFull ? "正在全量扫描影视目录…" : "正在增量检查目录变化…");

      const scannedFiles: NASVideoFile[] = [];
      const nextSnapshots: DirSnapshotMap = forceFull ? {} : {};
      const failedServerIDs = new Set<string>();
      let totalReusedDirs = 0;
      let lastErr: string | null = null;

      for (const s of srvList) {
        try {
          const res = await scanServerVideos(s, setScanProgress, {
            prevSnapshots: forceFull ? {} : dirSnapshots,
            forceFullScan: forceFull
          });
          scannedFiles.push(...res.files);
          Object.assign(nextSnapshots, res.snapshots);
          totalReusedDirs += res.reusedDirs;
        } catch (err) {
          failedServerIDs.add(s.id);
          lastErr = `${s.name}：${(err as Error).message}`;
          setErrorText(lastErr);
          // 连接失败时保留该服务器的历史目录快照
          const prefix = `${s.id}|`;
          for (const [k, v] of Object.entries(dirSnapshots)) {
            if (k.startsWith(prefix)) nextSnapshots[k] = v;
          }
        }
      }

      setDirSnapshots(nextSnapshots);

      const preservedItems = items.filter((it) =>
        it.files.some((f) => failedServerIDs.has(f.serverID))
      );

      if (scannedFiles.length > 0) {
        setScanProgress(`发现 ${scannedFiles.length} 个视频，正在增量匹配海报与艺术字…`);
        const scrapeRes = await scrapeMediaIncremental(scannedFiles, {
          tmdbKey: tKey,
          fanartKey: fKey,
          existingItems: forceFull ? [] : items,
          scrapeCache: forceFull ? {} : scrapeCache,
          forceFull,
          onProgress: setScanProgress
        });
        setScrapeCache(scrapeRes.scrapeCache);
        setItems([...scrapeRes.items, ...preservedItems]);

        const parts = [`影库已更新 · ${scrapeRes.items.length + preservedItems.length} 部`];
        if (scrapeRes.newlyScraped > 0) parts.push(`新增 ${scrapeRes.newlyScraped}`);
        if (scrapeRes.fanartBackfilled > 0) parts.push(`补充艺术字 ${scrapeRes.fanartBackfilled}`);
        if (totalReusedDirs > 0) parts.push(`跳过 ${totalReusedDirs} 个未变目录`);
        toast(parts.join(" · "));
      } else if (preservedItems.length > 0) {
        setItems(preservedItems);
      } else if (!lastErr) {
        setItems([]);
      }
      setIsScanning(false);
    },
    [dirSnapshots, items, scrapeCache, toast]
  );

  const addServer = useCallback(
    (srv: WebDAVServerConfig, keys: { tmdbKey: string; fanartKey: string }) => {
      setTmdbKey(keys.tmdbKey);
      setFanartKey(keys.fanartKey);
      const existing = servers.find((s) => s.baseURL === srv.baseURL);
      const normalizedSrv: WebDAVServerConfig = existing
        ? { ...srv, id: existing.id, selectedPaths: dedupeSelectedPaths(srv.selectedPaths) }
        : { ...srv, selectedPaths: dedupeSelectedPaths(srv.selectedPaths) };
      const next = [...servers.filter((s) => s.baseURL !== srv.baseURL), normalizedSrv];
      setServers(next);
      void runScan(next, keys.tmdbKey, keys.fanartKey, { forceFull: false });
    },
    [servers, runScan]
  );

  const updateServerPaths = useCallback(
    (serverId: string, selectedPaths: string[]) => {
      const cleanPaths = dedupeSelectedPaths(selectedPaths);
      const next = servers.map((s) => (s.id === serverId ? { ...s, selectedPaths: cleanPaths } : s));
      setServers(next);
      void runScan(next, tmdbKey, fanartKey, { forceFull: false });
    },
    [servers, runScan, tmdbKey, fanartKey]
  );

  const saveKeysAndBackfill = useCallback(
    (keys: { tmdbKey: string; fanartKey: string }) => {
      setTmdbKey(keys.tmdbKey);
      setFanartKey(keys.fanartKey);
      if (servers.length > 0) {
        void runScan(servers, keys.tmdbKey, keys.fanartKey, { forceFull: false });
      } else {
        toast("API Key 已保存");
      }
    },
    [servers, runScan, toast]
  );

  const forceRescrape = useCallback(
    (keys: { tmdbKey: string; fanartKey: string }) => {
      setTmdbKey(keys.tmdbKey);
      setFanartKey(keys.fanartKey);
      void runScan(servers, keys.tmdbKey, keys.fanartKey, { forceFull: true });
    },
    [servers, runScan]
  );

  const removeServer = useCallback((id: string) => {
    setServers((prev) => prev.filter((s) => s.id !== id));
    setItems((prev) => prev.filter((it) => it.files[0]?.serverID !== id));
    setDirSnapshots((prev) => {
      const next: DirSnapshotMap = {};
      const prefix = `${id}|`;
      for (const [k, v] of Object.entries(prev)) {
        if (!k.startsWith(prefix)) next[k] = v;
      }
      return next;
    });
  }, []);

  useEffect(() => {
    return NativeBridge.onLocalFolderPicked((folder) => {
      addServer(
        { id: `${Date.now()}`, name: folder.name, baseURL: folder.path, username: "", password: "" },
        { tmdbKey, fanartKey }
      );
    });
  }, [addServer, tmdbKey, fanartKey]);

  // ---------- 播放 ----------
  const startPlayback = useCallback(
    (media: NASMediaItem, file: NASVideoFile) => {
      NativeBridge.sound("select");
      setEpisodeItem(null);
      const route: NasRoute = { key: `player-${media.id}-${file.id}`, kind: "player", media, file };
      if (nav.current.kind === "player") nav.replace(route);
      else nav.push(route);
      setCues([]);
      setTick(EMPTY_TICK);
      const srv = servers.find((s) => s.id === file.serverID);
      const auth = srv ? buildAuthHeader(srv) : undefined;
      const rec = activeHistory[file.id];
      const resumeSec =
        rec && rec.pos > 5 && (rec.dur <= 0 || (rec.pos < rec.dur - 4 && rec.pos / rec.dur < 0.94))
          ? rec.pos
          : 0;
      NativeBridge.player.open(file.remoteURL, auth, resumeSec);
      if (file.subtitleURLs.length > 0) {
        void fetchAndParseSubtitles(file.subtitleURLs[0], auth).then((c) => c.length > 0 && setCues(c));
      }
    },
    [servers, activeHistory, nav]
  );

  const exitPlayer = useCallback(() => {
    NativeBridge.sound("back");
    NativeBridge.player.stop();
    nav.reset({ key: "library", kind: "library" });
  }, [nav]);

  useEffect(() => {
    return NativeBridge.onPlayerTick((t) => {
      setTick(t);
      if (t.isActive && t.duration > 0 && t.currentTime > 3 && playing) {
        const nearEnd = t.currentTime >= t.duration - 2 || t.currentTime / t.duration >= 0.96;
        setHistoryByProfile((prev) => {
          const cur = prev[activeProfile.id] || {};
          return {
            ...prev,
            [activeProfile.id]: {
              ...cur,
              [playing.file.id]: { pos: nearEnd ? 0 : t.currentTime, dur: t.duration }
            }
          };
        });
      }
    });
  }, [playing, activeProfile.id]);

  const videoSurfaceReady = !!playing && (tick.isPlaying || tick.currentTime > 0 || !tick.isBuffering);

  useEffect(() => {
    document.documentElement.classList.toggle("native-video-playing", videoSurfaceReady);
    return () => document.documentElement.classList.remove("native-video-playing");
  }, [videoSurfaceReady]);

  const selectMedia = useCallback(
    (item: NASMediaItem, preferResume = false) => {
      if (item.kind === "tvSeries" && item.files.length > 1) {
        const resume = preferResume && item.lastPlayedFileID ? item.files.find((f) => f.id === item.lastPlayedFileID) : null;
        if (resume) startPlayback(item, resume);
        else {
          NativeBridge.sound("select");
          setEpisodeItem(item);
        }
      } else if (item.files[0]) {
        startPlayback(item, item.files[0]);
      }
    },
    [startPlayback]
  );

  // ---------- 遥控指令（NAS 专属） ----------
  const handleNasCommand = useCallback(
    (cmd: { type: string; action?: string; webdav?: NonNullable<AppProps["launch"]["command"]>["webdav"] }) => {
      if (cmd.type !== "nas") return false;
      if (cmd.action === "save_webdav" && cmd.webdav) {
        addServer(
          {
            id: `${Date.now()}`,
            name: cmd.webdav.name || "我的 NAS",
            baseURL: cmd.webdav.baseURL,
            username: cmd.webdav.username,
            password: cmd.webdav.password,
            selectedPaths: cmd.webdav.selectedPaths
          },
          {
            tmdbKey: cmd.webdav.tmdbApiKey?.trim() || tmdbKey,
            fanartKey: cmd.webdav.fanartApiKey?.trim() || fanartKey
          }
        );
        toast("已从 iPhone 添加存储");
      } else if (cmd.action === "rescan") {
        void runScan(servers, tmdbKey, fanartKey, { forceFull: false });
      }
      return true;
    },
    [addServer, runScan, servers, tmdbKey, fanartKey, toast]
  );
  useRemoteCommand(handleNasCommand);

  // ---------- 启动参数（深链 / 遥控指令） ----------
  useEffect(() => {
    if (!hydrated || launchHandled.current) return;
    launchHandled.current = true;
    if (launch.command) handleNasCommand(launch.command);
    if (launch.route === "play") {
      const itemId = typeof launch.params?.itemId === "string" ? launch.params.itemId : "";
      const q = typeof launch.params?.query === "string" ? launch.params.query.trim().toLowerCase() : "";
      const it = itemId
        ? enriched.find((i) => i.id === itemId)
        : q
          ? enriched.find((i) => i.title.toLowerCase().includes(q) || i.originalTitle.toLowerCase().includes(q))
          : undefined;
      if (it) selectMedia(it, true);
    }
  }, [hydrated, launch, enriched, selectMedia, handleNasCommand]);

  // ---------- Cora AI 实时上下文与工具 ----------
  useAIContext({
    screen: playing ? "player" : episodeItem ? "episode_sheet" : showSetup ? "setup" : "library",
    profile: activeProfile.name,
    isKidsMode: activeProfile.isKids,
    serverCount: servers.length,
    mediaCount: enriched.length,
    isScanning,
    scanProgress,
    playing: playing
      ? {
          title: playing.media.title,
          fileName: playing.file.fileName,
          currentTime: Math.round(tick.currentTime),
          duration: Math.round(tick.duration),
          isPlaying: tick.isPlaying,
          audioTracks: tick.audioTracks,
          selectedAudioTrack: tick.selectedAudioTrack,
          subtitlesEnabled
        }
      : null,
    sampleTitles: enriched.slice(0, 20).map((i) => ({ id: i.id, title: i.title, kind: i.kind, year: i.year }))
  });

  useAIAction("list_media", (args) => {
    const q = String(args.query || "").trim().toLowerCase();
    const list = q
      ? enriched.filter(
          (i) =>
            i.title.toLowerCase().includes(q) ||
            i.originalTitle.toLowerCase().includes(q) ||
            i.genres.some((g) => g.toLowerCase().includes(q))
        )
      : enriched;
    return {
      ok: true,
      total: list.length,
      items: list.slice(0, 25).map((i) => ({ id: i.id, title: i.title, kind: i.kind, year: i.year, rating: i.rating }))
    };
  });

  useAIAction("play_media", (args) => {
    const q = String(args.query || "").trim();
    if (!q) return { ok: false, error: "请提供影片名称" };
    const lower = q.toLowerCase();
    const hit =
      enriched.find((i) => i.id === q) ||
      enriched.find((i) => i.title.toLowerCase() === lower) ||
      enriched.find((i) => i.title.toLowerCase().includes(lower) || i.originalTitle.toLowerCase().includes(lower));
    if (!hit) return { ok: false, error: `当前档案下未找到「${q}」` };
    selectMedia(hit, true);
    return { ok: true, playing: hit.title };
  });

  useAIAction("rescan_library", () => {
    void runScan(servers, tmdbKey, fanartKey, { forceFull: false });
    return { ok: true, message: "已开始增量扫描片库" };
  });

  useAIAction("toggle_subtitles", () => {
    setSubtitlesEnabled((v) => !v);
    return { ok: true, subtitlesEnabled: !subtitlesEnabled };
  });

  // ---------- 遥控器布局 ----------
  useRemoteProfile(
    playing
      ? {
          scene: "nas.play",
          activeAppName: playing.media.title,
          player: {
            title: playing.media.title,
            duration: tick.duration,
            currentTime: Math.floor(tick.currentTime / 2) * 2,
            paused: !tick.isPlaying,
            subtitlesEnabled
          },
          webdavServers: servers
        }
      : { scene: "nas.browse", activeAppName: "NAS 影院", webdavServers: servers }
  );

  return (
    <TVNavigationStack
      stack={nav.stack}
      onPop={() => {
        if (playerBackRef.current?.()) return;
        exitPlayer();
      }}
      renderScreen={(route) =>
        route.kind === "player" ? (
          <Player
            media={route.media}
            file={route.file}
            tick={tick}
            cues={cues}
            subtitlesEnabled={subtitlesEnabled}
            backHandlerRef={playerBackRef}
            onToggleSubtitles={() => setSubtitlesEnabled((v) => !v)}
            onPlayFile={(f) => startPlayback(route.media, f)}
            onExit={exitPlayer}
          />
        ) : (
          <>
            <Library
              items={enriched}
              hasServers={servers.length > 0}
              isScanning={isScanning}
              scanProgress={scanProgress}
              errorText={errorText}
              isKidsMode={activeProfile.isKids}
              onSelect={(it) => selectMedia(it, true)}
              onRescan={() => void runScan(servers, tmdbKey, fanartKey, { forceFull: false })}
              onOpenSetup={() => setShowSetup(true)}
              overlayOpen={!!episodeItem || showSetup}
            />
            <EpisodeSheet
              item={episodeItem}
              history={activeHistory}
              onClose={() => setEpisodeItem(null)}
              onPlay={(f) => episodeItem && startPlayback(episodeItem, f)}
            />
            <SetupSheet
              open={showSetup}
              servers={servers}
              tmdbKey={tmdbKey}
              fanartKey={fanartKey}
              onClose={() => setShowSetup(false)}
              onSave={addServer}
              onUpdateServerPaths={updateServerPaths}
              onSaveKeys={saveKeysAndBackfill}
              onForceRescrape={forceRescrape}
              onRemove={removeServer}
            />
          </>
        )
      }
    />
  );
};

export default NASCinemaApp;
