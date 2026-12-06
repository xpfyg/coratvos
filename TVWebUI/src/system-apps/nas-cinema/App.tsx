import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  NativeBridge,
  TVNavigationStack,
  getActiveProfile,
  useAIAction,
  useAIContext,
  useBack,
  useDesignUnit,
  useIsAppActive,
  useNavigationStack,
  useRemoteCommand,
  useRemoteProfile,
  useSystem,
  useSystemPrefs,
  type AppProps,
  type ExternalDriveInfo,
  type TVRouteBase
} from "@cora/sdk";
import { AppActiveProvider } from "../../system/apps/AppHost";
import { CapsuleNavbar } from "./components/CapsuleNavbar";
import { ServerEditorSheet } from "./components/ServerEditorSheet";
import { FilesBrowser } from "./screens/FilesBrowser";
import { Library } from "./screens/Library";
import { MediaDetail } from "./screens/MediaDetail";
import { NasPlayerScreen } from "./screens/NasPlayerScreen";
import { SearchScreen } from "./screens/SearchScreen";
import { SettingsScreen } from "./screens/SettingsScreen";
import { extractMediaBadges, scrapeMediaIncremental } from "./services/tmdbScraper";
import { dedupeSelectedPaths, scanServerVideos } from "./services/webdavClient";
import {
  DEFAULT_NAS_SETTINGS,
  computeResumeSeconds,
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
  NASSettings,
  NASVideoFile,
  NasTabId,
  ScrapeCacheMap,
  WatchHistory,
  WebDAVServerConfig
} from "./types";
import "./nas.css";

type NasRoute =
  | (TVRouteBase & { kind: "library" })
  | (TVRouteBase & { kind: "detail"; itemId: string; snapshot?: NASMediaItem });

interface PlayingSession {
  media: NASMediaItem;
  file: NASVideoFile;
  startSeconds: number;
}

const NavbarBackRestorer: React.FC<{
  enabled: boolean;
  onRestore: () => void;
}> = ({ enabled, onRestore }) => {
  useBack(() => {
    onRestore();
  }, enabled);
  return null;
};

export function mergeScannedAndPreservedItems(
  scrapedItems: NASMediaItem[],
  preservedItems: NASMediaItem[]
): NASMediaItem[] {
  const merged: NASMediaItem[] = [];
  const byId = new Map<string, number>();
  const byMovieKey = new Map<string, number>();

  const movieMergeKey = (it: NASMediaItem): string => {
    if (it.kind !== "movie") return "";
    if (it.tmdbID) return `tmdb:${it.tmdbID}`;
    if (it.metadataSource === "nfo" && it.title) {
      return `nfo:${it.title.toLowerCase()}|${it.year}`;
    }
    return "";
  };

  const insertOrMerge = (item: NASMediaItem) => {
    const mKey = movieMergeKey(item);
    const existingIdx = byId.get(item.id) ?? (mKey ? byMovieKey.get(mKey) : undefined);
    if (existingIdx === undefined) {
      const idx = merged.length;
      merged.push(item);
      byId.set(item.id, idx);
      if (mKey) byMovieKey.set(mKey, idx);
      return;
    }

    const cur = merged[existingIdx];
    const seenFileIds = new Set(cur.files.map((f) => f.id));
    const combinedFiles = [...cur.files];
    for (const f of item.files) {
      if (!seenFileIds.has(f.id)) {
        seenFileIds.add(f.id);
        combinedFiles.push(f);
      }
    }
    if (cur.kind === "tvSeries") {
      combinedFiles.sort((a, b) => {
        const sa = a.seasonNumber ?? 1;
        const sb = b.seasonNumber ?? 1;
        if (sa !== sb) return sa - sb;
        const ea = a.episodeNumber ?? 9999;
        const eb = b.episodeNumber ?? 9999;
        if (ea !== eb) return ea - eb;
        return a.fileName.localeCompare(b.fileName, "zh-CN", { numeric: true });
      });
    } else if (cur.kind === "movie") {
      combinedFiles.sort((a, b) => {
        const ba = extractMediaBadges(a.fileName).includes("4K") ? 1 : 0;
        const bb = extractMediaBadges(b.fileName).includes("4K") ? 1 : 0;
        if (ba !== bb) return bb - ba;
        return b.sizeBytes - a.sizeBytes;
      });
    }

    const badgeSet = new Set<string>([
      ...(cur.badges || []),
      ...(item.badges || []),
      ...combinedFiles.flatMap((f) => extractMediaBadges(f.fileName))
    ]);

    const lastPlayedValid =
      cur.lastPlayedFileID && combinedFiles.some((f) => f.id === cur.lastPlayedFileID)
        ? cur.lastPlayedFileID
        : item.lastPlayedFileID && combinedFiles.some((f) => f.id === item.lastPlayedFileID)
          ? item.lastPlayedFileID
          : undefined;

    merged[existingIdx] = {
      ...cur,
      posterURL: cur.posterURL || item.posterURL,
      backdropURL: cur.backdropURL || item.backdropURL,
      logoURL: cur.logoURL || item.logoURL,
      fallbackPosterURL: cur.fallbackPosterURL || item.fallbackPosterURL,
      fallbackBackdropURL: cur.fallbackBackdropURL || item.fallbackBackdropURL,
      fallbackLogoURL: cur.fallbackLogoURL || item.fallbackLogoURL,
      episodesMeta:
        cur.episodesMeta || item.episodesMeta
          ? { ...(item.episodesMeta || {}), ...(cur.episodesMeta || {}) }
          : undefined,
      badges: Array.from(badgeSet),
      addedAt: Math.max(cur.addedAt || 0, item.addedAt || 0) || undefined,
      lastPlayedFileID: lastPlayedValid,
      files: combinedFiles
    };
  };

  for (const it of scrapedItems) insertOrMerge(it);
  for (const it of preservedItems) insertOrMerge(it);
  return merged;
}

const VALID_NAS_TABS: ReadonlySet<NasTabId> = new Set([
  "home",
  "movies",
  "series",
  "files",
  "search",
  "settings"
]);

function resolveNasTabRoute(route?: string): NasTabId | null {
  if (route && VALID_NAS_TABS.has(route as NasTabId)) {
    return route as NasTabId;
  }
  return null;
}

const NASCinemaApp: React.FC<AppProps> = ({ launch }) => {
  const { toast } = useSystem();
  const isAppActive = useIsAppActive();
  const [sysPrefs] = useSystemPrefs();
  const u = useDesignUnit();
  const initial = useMemo(loadLocalStore, []);

  const [hydrated, setHydrated] = useState(false);
  const [tmdbKey, setTmdbKey] = useState(initial.tmdbKey);
  const [servers, setServers] = useState<WebDAVServerConfig[]>(initial.servers);
  const [items, setItems] = useState<NASMediaItem[]>(initial.items);
  const [historyByProfile, setHistoryByProfile] = useState<Record<string, WatchHistory>>(
    initial.watchHistoryByProfile
  );
  const [scrapeCache, setScrapeCache] = useState<ScrapeCacheMap>(initial.scrapeCache);
  const [dirSnapshots, setDirSnapshots] = useState<DirSnapshotMap>(initial.dirSnapshots);
  const [settings, setSettings] = useState<NASSettings>(initial.settings || DEFAULT_NAS_SETTINGS);

  const [activeTab, setActiveTab] = useState<NasTabId>(() => resolveNasTabRoute(launch?.route) ?? "home");
  const [navHidden, setNavHidden] = useState(false);
  const [scrollTopSignal, setScrollTopSignal] = useState(0);
  const [navFocusSignal, setNavFocusSignal] = useState(0);
  const [filesCanGoUp, setFilesCanGoUp] = useState(false);

  const [isScanning, setIsScanning] = useState(false);
  const [scanProgress, setScanProgress] = useState("");
  const [errorText, setErrorText] = useState<string | null>(null);

  const [editorState, setEditorState] = useState<{
    open: boolean;
    editing: WebDAVServerConfig | null;
  }>({ open: false, editing: null });

  const [playing, setPlaying] = useState<PlayingSession | null>(null);
  const nav = useNavigationStack<NasRoute>({ key: "library", kind: "library" });

  const launchHandled = useRef(false);
  const autoScanRan = useRef(false);
  const scanSeqRef = useRef(0);

  // ---------- 持久化 ----------
  useEffect(() => {
    let alive = true;
    loadStore().then((s) => {
      if (!alive) return;
      setServers(s.servers);
      setItems(s.items);
      setTmdbKey(s.tmdbKey);
      setScrapeCache(s.scrapeCache);
      setDirSnapshots(s.dirSnapshots);
      setSettings(s.settings);
      setHistoryByProfile((prev) => ({ ...s.watchHistoryByProfile, ...prev }));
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
      servers,
      items,
      watchHistory: historyByProfile.default || {},
      watchHistoryByProfile: historyByProfile,
      scrapeCache,
      dirSnapshots,
      settings
    });
  }, [hydrated, tmdbKey, servers, items, historyByProfile, scrapeCache, dirSnapshots, settings]);

  const activeProfile = getActiveProfile(sysPrefs);
  const activeHistory = useMemo(
    () =>
      getProfileWatchHistory(
        { watchHistory: historyByProfile.default || {}, watchHistoryByProfile: historyByProfile },
        activeProfile.id
      ),
    [historyByProfile, activeProfile.id]
  );

  const enriched = useMemo(() => {
    const withProgress = enrichWithHistory(items, activeHistory);
    return filterItemsForProfile(withProgress, activeProfile.isKids);
  }, [items, activeHistory, activeProfile.isKids]);

  // ---------- 扫描 + Infuse 双引擎混合刮削 ----------
  const runScan = useCallback(
    async (
      srvList: WebDAVServerConfig[],
      opts: {
        tKey?: string;
        curSettings?: NASSettings;
        forceFull?: boolean;
        silent?: boolean;
        targetServerId?: string;
      } = {}
    ) => {
      const forceFull = !!opts.forceFull;
      const effTmdbKey = opts.tKey ?? tmdbKey;
      const effSettings = opts.curSettings ?? settings;
      const targetServers = opts.targetServerId
        ? srvList.filter((s) => s.id === opts.targetServerId)
        : srvList;

      if (srvList.length === 0) {
        scanSeqRef.current++;
        setItems([]);
        setIsScanning(false);
        return;
      }
      if (targetServers.length === 0) return;

      const mySeq = ++scanSeqRef.current;
      const reportProgress = (msg: string) => {
        if (scanSeqRef.current === mySeq) setScanProgress(msg);
      };

      setIsScanning(true);
      setErrorText(null);
      setScanProgress(forceFull ? "正在全量扫描影视目录…" : "正在增量检查目录变化…");

      const scannedFiles: NASVideoFile[] = [];
      const nextSnapshots: DirSnapshotMap = forceFull ? {} : {};
      const scannedServerIDs = new Set<string>(targetServers.map((s) => s.id));
      const failedServerIDs = new Set<string>();
      let totalReusedDirs = 0;
      let lastErr: string | null = null;

      try {
        // 保留未参与本次局部扫描的服务器快照
        if (!forceFull && opts.targetServerId) {
          for (const [k, v] of Object.entries(dirSnapshots)) {
            const sid = k.split("|")[0];
            if (!scannedServerIDs.has(sid)) nextSnapshots[k] = v;
          }
        }

        for (const s of targetServers) {
          if (scanSeqRef.current !== mySeq) return;
          try {
            const res = await scanServerVideos(s, reportProgress, {
              prevSnapshots: forceFull ? {} : dirSnapshots,
              forceFullScan: forceFull
            });
            if (scanSeqRef.current !== mySeq) return;
            scannedFiles.push(...res.files);
            Object.assign(nextSnapshots, res.snapshots);
            totalReusedDirs += res.reusedDirs;
          } catch (err) {
            if (scanSeqRef.current !== mySeq) return;
            failedServerIDs.add(s.id);
            lastErr = `${s.name}：${(err as Error).message}`;
            setErrorText(lastErr);
            const prefix = `${s.id}|`;
            for (const [k, v] of Object.entries(dirSnapshots)) {
              if (k.startsWith(prefix)) nextSnapshots[k] = v;
            }
          }
        }

        if (scanSeqRef.current !== mySeq) return;
        setDirSnapshots(nextSnapshots);

        const shouldPreserveFile = (serverID: string) =>
          failedServerIDs.has(serverID) ||
          (Boolean(opts.targetServerId) && !scannedServerIDs.has(serverID));

        const preservedItems = items.reduce<NASMediaItem[]>((acc, it) => {
          const keptFiles = it.files.filter((f) => shouldPreserveFile(f.serverID));
          if (keptFiles.length === 0) return acc;
          if (keptFiles.length === it.files.length) {
            acc.push(it);
            return acc;
          }
          const lastValid =
            it.lastPlayedFileID && keptFiles.some((f) => f.id === it.lastPlayedFileID);
          acc.push({
            ...it,
            files: keptFiles,
            lastPlayedFileID: lastValid ? it.lastPlayedFileID : keptFiles[0]?.id
          });
          return acc;
        }, []);

        if (scannedFiles.length > 0) {
          reportProgress(`发现 ${scannedFiles.length} 个视频，正在匹配本地 NFO 与元数据…`);
          const scrapeRes = await scrapeMediaIncremental(scannedFiles, {
            tmdbKey: effTmdbKey,
            tmdbBaseURL: effSettings.tmdbBaseURL,
            metadataLanguage: effSettings.metadataLanguage,
            preferLocalNfo: effSettings.preferLocalNfo,
            servers: srvList,
            existingItems: forceFull ? [] : items,
            scrapeCache: forceFull ? {} : scrapeCache,
            forceFull,
            onProgress: reportProgress
          });
          if (scanSeqRef.current !== mySeq) return;
          setScrapeCache(scrapeRes.scrapeCache);
          const mergedItems = mergeScannedAndPreservedItems(scrapeRes.items, preservedItems);
          setItems(mergedItems);

          if (!opts.silent) {
            const parts = [`影库已更新 · ${mergedItems.length} 部`];
            if (scrapeRes.nfoMatchedCount > 0) parts.push(`NFO 优先 ${scrapeRes.nfoMatchedCount}`);
            if (scrapeRes.newlyScraped > 0) parts.push(`新增 ${scrapeRes.newlyScraped}`);
            if (totalReusedDirs > 0) parts.push(`跳过 ${totalReusedDirs} 个未变目录`);
            toast(parts.join(" · "));
          }
        } else if (preservedItems.length > 0) {
          setItems(preservedItems);
        } else if (!lastErr) {
          setItems([]);
        }
      } finally {
        if (scanSeqRef.current === mySeq) {
          setIsScanning(false);
        }
      }
    },
    [dirSnapshots, items, scrapeCache, settings, tmdbKey, toast]
  );

  // 启动自动静默增量扫描
  useEffect(() => {
    if (!hydrated || autoScanRan.current) return;
    autoScanRan.current = true;
    if (settings.autoScanOnLaunch && servers.length > 0) {
      void runScan(servers, { forceFull: false, silent: true });
    }
  }, [hydrated, settings.autoScanOnLaunch, servers, runScan]);

  const saveOrUpdateServer = useCallback(
    (srv: WebDAVServerConfig) => {
      const normalizedSrv: WebDAVServerConfig = {
        ...srv,
        selectedPaths: dedupeSelectedPaths(srv.selectedPaths),
        scanSubdirs: srv.scanSubdirs !== false
      };
      const existing = servers.find(
        (s) => s.id === normalizedSrv.id || s.baseURL === normalizedSrv.baseURL
      );
      const finalSrv = existing ? { ...normalizedSrv, id: existing.id } : normalizedSrv;
      const next = [...servers.filter((s) => s.id !== finalSrv.id), finalSrv];
      setServers(next);
      void runScan(next, { forceFull: false, targetServerId: finalSrv.id });
    },
    [servers, runScan]
  );

  const updateServerPaths = useCallback(
    (serverId: string, selectedPaths: string[]) => {
      const cleanPaths = dedupeSelectedPaths(selectedPaths);
      const next = servers.map((s) => (s.id === serverId ? { ...s, selectedPaths: cleanPaths } : s));
      setServers(next);
      void runScan(next, { forceFull: false, targetServerId: serverId });
    },
    [servers, runScan]
  );

  const removeServer = useCallback((id: string) => {
    scanSeqRef.current++;
    setServers((prev) => prev.filter((s) => s.id !== id));
    setItems((prev) =>
      prev.reduce<NASMediaItem[]>((acc, it) => {
        const nextFiles = it.files.filter((f) => f.serverID !== id);
        if (nextFiles.length === 0) return acc;
        if (nextFiles.length === it.files.length) {
          acc.push(it);
          return acc;
        }
        const lastPlayedValid =
          it.lastPlayedFileID && nextFiles.some((f) => f.id === it.lastPlayedFileID);
        acc.push({
          ...it,
          files: nextFiles,
          lastPlayedFileID: lastPlayedValid ? it.lastPlayedFileID : nextFiles[0]?.id
        });
        return acc;
      }, [])
    );
    setDirSnapshots((prev) => {
      const next: DirSnapshotMap = {};
      const prefix = `${id}|`;
      for (const [k, v] of Object.entries(prev)) {
        if (!k.startsWith(prefix)) next[k] = v;
      }
      return next;
    });
    setIsScanning(false);
  }, []);

  const addDrive = useCallback(
    (drive: ExternalDriveInfo) => {
      saveOrUpdateServer({
        id: `${Date.now()}`,
        name: drive.name,
        baseURL: drive.path,
        username: "",
        password: "",
        scanSubdirs: true
      });
    },
    [saveOrUpdateServer]
  );

  useEffect(() => {
    return NativeBridge.onLocalFolderPicked((folder) => {
      saveOrUpdateServer({
        id: `${Date.now()}`,
        name: folder.name,
        baseURL: folder.path,
        username: "",
        password: "",
        scanSubdirs: true
      });
    });
  }, [saveOrUpdateServer]);

  // ---------- 播放与进度 ----------
  const startPlayback = useCallback(
    (media: NASMediaItem, file: NASVideoFile, explicitStartSec?: number) => {
      NativeBridge.sound("select");
      const startSeconds =
        explicitStartSec !== undefined
          ? explicitStartSec
          : computeResumeSeconds(file.id, activeHistory);
      setPlaying({ media, file, startSeconds });
    },
    [activeHistory]
  );

  const handlePlayerProgress = useCallback(
    (fileId: string, currentTime: number, duration: number, ended?: boolean) => {
      const nearEnd =
        Boolean(ended) ||
        (duration > 0 && (currentTime >= duration - 2 || currentTime / duration >= 0.96));
      if (!ended && (duration <= 0 || currentTime <= 3)) return;

      setHistoryByProfile((prev) => {
        const cur = prev[activeProfile.id] || {};
        const prevRec = cur[fileId];
        return {
          ...prev,
          [activeProfile.id]: {
            ...cur,
            [fileId]: {
              pos: nearEnd ? 0 : currentTime,
              dur: duration || prevRec?.dur || 0,
              watched: nearEnd ? true : false,
              updatedAt: Date.now()
            }
          }
        };
      });
    },
    [activeProfile.id]
  );

  const toggleWatched = useCallback(
    (media: NASMediaItem, watched: boolean) => {
      setHistoryByProfile((prev) => {
        const cur = { ...(prev[activeProfile.id] || {}) };
        const now = Date.now();
        for (const f of media.files) {
          const old = cur[f.id];
          cur[f.id] = {
            pos: watched ? old?.dur || 0 : 0,
            dur: old?.dur || 0,
            watched,
            updatedAt: now
          };
        }
        return { ...prev, [activeProfile.id]: cur };
      });
      toast(watched ? "已标记为已观看" : "已标记为未观看");
    },
    [activeProfile.id, toast]
  );

  const applyManualMatch = useCallback((updatedItem: NASMediaItem) => {
    setItems((prev) => prev.map((it) => (it.id === updatedItem.id ? updatedItem : it)));
    setScrapeCache((prev) => ({
      ...prev,
      [updatedItem.id]: {
        status: "hit",
        updatedAt: Date.now(),
        kind: updatedItem.kind,
        title: updatedItem.title,
        originalTitle: updatedItem.originalTitle,
        year: updatedItem.year,
        rating: updatedItem.rating,
        overview: updatedItem.overview,
        genres: updatedItem.genres,
        posterURL: updatedItem.fallbackPosterURL || updatedItem.posterURL,
        backdropURL: updatedItem.fallbackBackdropURL || updatedItem.backdropURL,
        logoURL: updatedItem.fallbackLogoURL || updatedItem.logoURL,
        tmdbID: updatedItem.tmdbID,
        imdbID: updatedItem.imdbID,
        runtimeMin: updatedItem.runtimeMin,
        cast: updatedItem.cast,
        episodesMeta: updatedItem.episodesMeta,
        similarTmdbIDs: updatedItem.similarTmdbIDs,
        manualMatch: true
      }
    }));
    toast(`已更新匹配：${updatedItem.title}`);
  }, [toast]);

  const openDetail = useCallback(
    (item: NASMediaItem) => {
      NativeBridge.sound("select");
      nav.push({
        key: `detail-${item.id}-${Date.now()}`,
        kind: "detail",
        itemId: item.id,
        snapshot: item
      });
    },
    [nav]
  );

  const selectMediaResume = useCallback(
    (item: NASMediaItem) => {
      const targetFile =
        (item.lastPlayedFileID && item.files.find((f) => f.id === item.lastPlayedFileID)) ||
        item.files[0];
      if (targetFile) {
        startPlayback(item, targetFile);
      }
    },
    [startPlayback]
  );

  // ---------- 遥控指令 ----------
  const handleNasCommand = useCallback(
    (cmd: { type: string; action?: string; webdav?: NonNullable<AppProps["launch"]["command"]>["webdav"] }) => {
      if (cmd.type !== "nas") return false;
      if (cmd.action === "save_webdav" && cmd.webdav) {
        const nextTmdb = cmd.webdav.tmdbApiKey?.trim() || tmdbKey;
        setTmdbKey(nextTmdb);
        saveOrUpdateServer({
          id: `${Date.now()}`,
          name: cmd.webdav.name || "我的 NAS",
          baseURL: cmd.webdav.baseURL,
          username: cmd.webdav.username,
          password: cmd.webdav.password,
          selectedPaths: cmd.webdav.selectedPaths,
          scanSubdirs: true
        });
        toast("已从手机端添加存储");
      } else if (cmd.action === "rescan") {
        void runScan(servers, { forceFull: false });
      }
      return true;
    },
    [saveOrUpdateServer, runScan, servers, tmdbKey, toast]
  );
  useRemoteCommand(handleNasCommand);

  // ---------- 启动参数 ----------
  useEffect(() => {
    const tabFromRoute = resolveNasTabRoute(launch?.route);
    if (tabFromRoute) {
      setActiveTab(tabFromRoute);
      setNavHidden(false);
    }
    if (!hydrated || launchHandled.current) return;
    launchHandled.current = true;
    if (launch.command) handleNasCommand(launch.command);
    if (launch.route === "play") {
      const itemId = typeof launch.params?.itemId === "string" ? launch.params.itemId : "";
      const q = typeof launch.params?.query === "string" ? launch.params.query.trim().toLowerCase() : "";
      const it = itemId
        ? enriched.find((i) => i.id === itemId)
        : q
          ? enriched.find(
              (i) => i.title.toLowerCase().includes(q) || i.originalTitle.toLowerCase().includes(q)
            )
          : undefined;
      if (it) selectMediaResume(it);
    }
  }, [hydrated, launch, enriched, selectMediaResume, handleNasCommand]);

  // ---------- Cora AI 上下文与工具 ----------
  useAIContext({
    screen: playing
      ? "player"
      : nav.current.kind === "detail"
        ? "detail"
        : editorState.open
          ? "server_editor"
          : activeTab,
    serverCount: servers.length,
    mediaCount: enriched.length,
    isScanning,
    scanProgress,
    playing: playing
      ? {
          title: playing.media.title,
          fileName: playing.file.fileName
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
    if (!hit) return { ok: false, error: `未找到「${q}」` };
    selectMediaResume(hit);
    return { ok: true, playing: hit.title };
  });

  useAIAction("rescan_library", () => {
    void runScan(servers, { forceFull: false });
    return { ok: true, message: "已开始增量扫描片库" };
  });

  useAIAction("toggle_subtitles", () => {
    const next = !settings.preferExternalSubtitles;
    setSettings((s) => ({ ...s, preferExternalSubtitles: next }));
    return { ok: true, preferExternalSubtitles: next };
  });

  // 播放中交由 <TVPlayerViewController /> 内部上报 nas.play
  useRemoteProfile(
    playing ? null : { scene: "nas.browse", activeAppName: "NAS 影院", webdavServers: servers }
  );

  const handleScrollTopChange = useCallback(
    (scrollTop: number) => {
      setNavHidden(scrollTop > 40 * u);
    },
    [u]
  );

  const restoreNavbarAndTop = useCallback(() => {
    setNavHidden(false);
    setScrollTopSignal((s) => s + 1);
  }, []);

  const restoreNavbarAndFocus = useCallback(() => {
    setNavHidden(false);
    setScrollTopSignal((s) => s + 1);
    setNavFocusSignal((s) => s + 1);
  }, []);

  const handleTabChange = useCallback((tab: NasTabId) => {
    setActiveTab(tab);
    setNavHidden(false);
    setScrollTopSignal((s) => s + 1);
  }, []);

  const updateSettings = useCallback((patch: Partial<NASSettings>) => {
    setSettings((prev) => ({ ...prev, ...patch }));
  }, []);

  return (
    <>
      <AppActiveProvider value={isAppActive && !playing}>
        <div
          className="nas-nav-underlay"
          style={playing ? { visibility: "hidden", pointerEvents: "none" } : undefined}
          aria-hidden={Boolean(playing) || undefined}
        >
          <TVNavigationStack
            stack={nav.stack}
            onPop={() => nav.pop()}
            renderScreen={(route) => {
          if (route.kind === "detail") {
            const liveItem = enriched.find((i) => i.id === route.itemId) || route.snapshot;
            if (!liveItem) return null;
            return (
              <MediaDetail
                item={liveItem}
                allItems={enriched}
                servers={servers}
                history={activeHistory}
                tmdbKey={tmdbKey}
                settings={settings}
                onPlayFile={(m, f, sec) => startPlayback(m, f, sec)}
                onToggleWatched={toggleWatched}
                onApplyManualMatch={applyManualMatch}
                onOpenSimilar={(sim) => openDetail(sim)}
                onBack={() => nav.pop()}
              />
            );
          }

          return (
            <div className="nas-shell">
              <CapsuleNavbar
                activeTab={activeTab}
                hidden={navHidden}
                focusSignal={navFocusSignal}
                isScanning={isScanning}
                scanProgress={scanProgress}
                onChangeTab={handleTabChange}
                onFocusNavbar={restoreNavbarAndTop}
              />

              <NavbarBackRestorer
                enabled={
                  !playing &&
                  !editorState.open &&
                  navHidden &&
                  nav.current.kind === "library" &&
                  !(activeTab === "files" && filesCanGoUp)
                }
                onRestore={restoreNavbarAndFocus}
              />

              {(activeTab === "home" || activeTab === "movies" || activeTab === "series") && (
                <Library
                  activeTab={activeTab}
                  items={enriched}
                  servers={servers}
                  settings={settings}
                  hasServers={servers.length > 0}
                  isScanning={isScanning}
                  scanProgress={scanProgress}
                  errorText={errorText}
                  scrollTopSignal={scrollTopSignal}
                  onScrollTopChange={handleScrollTopChange}
                  onPlayResume={selectMediaResume}
                  onOpenDetail={openDetail}
                  onRescan={() => void runScan(servers, { forceFull: false })}
                  onOpenAddWebdav={() => setEditorState({ open: true, editing: null })}
                  onOpenSettings={() => handleTabChange("settings")}
                />
              )}

              {activeTab === "files" && (
                <FilesBrowser
                  servers={servers}
                  scrollTopSignal={scrollTopSignal}
                  onScrollTopChange={handleScrollTopChange}
                  onCanGoUpChange={setFilesCanGoUp}
                  onPlayRawFile={(media, file) => startPlayback(media, file)}
                  onOpenSettings={() => handleTabChange("settings")}
                />
              )}

              {activeTab === "search" && (
                <SearchScreen
                  items={enriched}
                  servers={servers}
                  scrollTopSignal={scrollTopSignal}
                  onScrollTopChange={handleScrollTopChange}
                  onOpenDetail={openDetail}
                />
              )}

              {activeTab === "settings" && (
                <SettingsScreen
                  servers={servers}
                  tmdbKey={tmdbKey}
                  settings={settings}
                  isScanning={isScanning}
                  scanProgress={scanProgress}
                  scrollTopSignal={scrollTopSignal}
                  onScrollTopChange={handleScrollTopChange}
                  onAddWebdav={() => setEditorState({ open: true, editing: null })}
                  onEditServer={(srv) => setEditorState({ open: true, editing: srv })}
                  onAddDrive={addDrive}
                  onUpdateServerPaths={updateServerPaths}
                  onScanServer={(sid) => void runScan(servers, { forceFull: false, targetServerId: sid })}
                  onRemoveServer={removeServer}
                  onScanAll={() => void runScan(servers, { forceFull: false })}
                  onClearAndRescrape={() => {
                    setScrapeCache({});
                    setDirSnapshots({});
                    void runScan(servers, { forceFull: true });
                  }}
                  onUpdateTmdbKey={setTmdbKey}
                  onUpdateSettings={updateSettings}
                />
              )}

              <ServerEditorSheet
                open={editorState.open}
                editingServer={editorState.editing}
                onClose={() => setEditorState({ open: false, editing: null })}
                onSave={saveOrUpdateServer}
              />
            </div>
          );
        }}
          />
        </div>
      </AppActiveProvider>

      {playing && (
        <NasPlayerScreen
          media={playing.media}
          file={playing.file}
          servers={servers}
          history={activeHistory}
          settings={settings}
          startSeconds={playing.startSeconds}
          onProgress={handlePlayerProgress}
          onPlayFile={(f, sec) => startPlayback(playing.media, f, sec)}
          onExit={() => setPlaying(null)}
        />
      )}
    </>
  );
};

export default NASCinemaApp;
