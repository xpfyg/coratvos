import React, { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { AppManifest, InstalledAppManifest, LaunchParams, ReactAppManifest, WebAppManifest } from "./types";
import type { Rect } from "../focus/spatial";
import { InputRouter } from "../input/InputRouter";
import { NativeBridge, type InstalledAppEntry } from "../bridge/nativeBridge";
import { AppAIRegistry } from "../ai/AppAIRegistry";
import { AudioSession } from "../audio/AudioSession";
import { FocusEngine } from "../focus/FocusEngine";
import { useSystemPrefs } from "../prefs/systemPrefs";
import { localizeAppManifest, resolveSystemLocale } from "../i18n";
import { applyCustomAppOrder, moveAppInOrder, pruneAppFromFolders, type MoveDirection } from "./appLayout";
import { setDynamicMediaProxyRules } from "../../sdk/media";
import {
  evictOldestKeepAlive,
  recordAppLaunch,
  recordAppQuit,
  recordAppSuspend,
  recordQuitAll,
  type AppLifecycleEntry
} from "./lifecycle";

export type SystemPhase = "home" | "launching" | "open" | "closing" | "web";

export interface ToastItem {
  id: number;
  title: string;
  icon?: React.ReactNode;
}

export interface SystemApi {
  apps: AppManifest[];
  systemApps: AppManifest[];
  externalCatalog: AppManifest[];
  isExternalInstalled: (appId: string) => boolean;
  installExternalApp: (appId: string) => void;
  uninstallExternalApp: (appId: string) => void;
  deleteExternalApp: (appId: string, opts?: { removePackage?: boolean }) => Promise<void>;
  reorderApps: (orderedIds: string[]) => void;
  resetAppOrder: () => void;
  swapOrMoveApp: (appId: string, dir: MoveDirection, cols?: number) => boolean;
  phase: SystemPhase;
  activeApp: AppManifest | null;
  recentEntries: AppLifecycleEntry[];
  switcherOpen: boolean;
  setSwitcherOpen: (open: boolean) => void;
  controlCenterOpen: boolean;
  setControlCenterOpen: (open: boolean) => void;
  toggleControlCenter: () => void;
  aiOpen: boolean;
  setAiOpen: (open: boolean) => void;
  toggleAi: () => void;
  refreshApps: () => Promise<AppManifest[]>;
  launch: (appId: string, params?: LaunchParams) => void;
  exit: () => void;
  quitApp: (appId: string) => void;
  quitAllApps: () => void;
  evictUnderMemoryPressure: () => void;
  toast: (title: string, icon?: React.ReactNode) => void;
  registerIcon: (appId: string, el: HTMLElement | null) => void;
}

const SystemCtx = createContext<SystemApi | null>(null);

export function useSystem(): SystemApi {
  const ctx = useContext(SystemCtx);
  if (!ctx) throw new Error("useSystem must be used inside <SystemProvider>");
  return ctx;
}

export interface SessionState {
  phase: SystemPhase;
  app: AppManifest | null;
  origin: Rect | null;
  launch: LaunchParams;
  key: number;
}

function fallbackRect(): Rect {
  const w = window.innerWidth * (320 / 1920);
  const h = w * 0.6;
  return { left: (window.innerWidth - w) / 2, top: (window.innerHeight - h) / 2, width: w, height: h };
}

function makeInstalledIconDataUrl(name: string, tint: string): string {
  const letter = (name || "A").slice(0, 2);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 480"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="${tint}"/><stop offset="100%" stop-color="#0d111a"/></linearGradient></defs><rect width="800" height="480" fill="url(#g)"/><circle cx="400" cy="240" r="110" fill="rgba(255,255,255,0.12)"/><text x="400" y="264" text-anchor="middle" fill="#fff" font-family="sans-serif" font-size="88" font-weight="700">${letter}</text></svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

function ensureAppStyleSheet(appId: string, styleUrl?: string, version?: string) {
  if (typeof document === "undefined" || !styleUrl) return;
  const existing = document.querySelector<HTMLLinkElement>(`link[data-cora-app-style="${appId}"]`);
  const href = `${styleUrl}?v=${encodeURIComponent(version || "1")}`;
  if (existing) {
    if (existing.getAttribute("data-href") !== href) {
      existing.href = href;
      existing.setAttribute("data-href", href);
    }
    return;
  }
  const link = document.createElement("link");
  link.rel = "stylesheet";
  link.href = href;
  link.setAttribute("data-cora-app-style", appId);
  link.setAttribute("data-href", href);
  document.head.appendChild(link);
}

function removeAppStyleSheet(appId: string) {
  if (typeof document === "undefined") return;
  document.querySelectorAll(`link[data-cora-app-style="${appId}"]`).forEach((el) => el.remove());
}

async function loadInstalledManifest(entry: InstalledAppEntry): Promise<AppManifest> {
  const tint = entry.tint || "#0A84FF";
  const fallbackLayers =
    entry.iconLayers && entry.iconLayers.length > 0
      ? entry.iconLayers
      : [{ src: entry.iconUrl || makeInstalledIconDataUrl(entry.name, tint), depth: 0 }];

  const rev = entry.mtimeMs ? `${entry.version || "1"}-${entry.mtimeMs}` : (entry.version || "1");

  if (entry.runtime === "cora-react") {
    try {
      ensureAppStyleSheet(entry.id, entry.styleUrl, rev);
      const bust = `${entry.entryUrl}${entry.entryUrl.includes("?") ? "&" : "?"}v=${encodeURIComponent(rev)}`;
      const mod = (await import(/* @vite-ignore */ bust)) as {
        manifest?: ReactAppManifest;
        default?: ReactAppManifest;
      };
      const loaded = mod.manifest || mod.default;
      if (loaded && loaded.kind === "react" && typeof loaded.entry === "function") {
        return {
          ...loaded,
          id: entry.id,
          tier: "external",
          category: loaded.category || entry.category || "应用市场",
          version: entry.version || loaded.version,
          author: entry.author || loaded.author,
          capabilities: loaded.capabilities || entry.capabilities,
          i18n: (loaded.i18n || entry.i18n) as AppManifest["i18n"],
          icon: loaded.icon?.layers?.length ? loaded.icon : { layers: fallbackLayers }
        };
      }
    } catch (err) {
      console.warn(`[CoraOS] Failed to dynamically load cora-react package "${entry.id}":`, err);
    }
  }

  if (entry.runtime === "web-channel") {
    const webManifest: WebAppManifest = {
      id: entry.id,
      tier: "external",
      category: entry.category || "流媒体",
      kind: "web",
      channelId: entry.id,
      name: entry.name.slice(0, 14),
      description: entry.description || "CoraOS Web Channel",
      version: entry.version,
      author: entry.author,
      tint,
      icon: { layers: fallbackLayers },
      capabilities: entry.capabilities,
      i18n: entry.i18n as AppManifest["i18n"],
      ai: entry.ai as AppManifest["ai"],
      topShelf: entry.topShelfUrl
        ? () => {
            const bust = `${entry.topShelfUrl}${entry.topShelfUrl!.includes("?") ? "&" : "?"}v=${encodeURIComponent(rev)}`;
            return import(/* @vite-ignore */ bust).then((m: { provider?: unknown; default?: unknown }) => (m.provider || m.default) as Awaited<ReturnType<NonNullable<WebAppManifest["topShelf"]>>>);
          }
        : undefined
    };
    return webManifest;
  }

  const sandboxManifest: InstalledAppManifest = {
    id: entry.id,
    tier: "external",
    category: entry.category || "运行时扩展包",
    kind: "installed",
    name: entry.name.slice(0, 14),
    description: entry.description || "CoraOS 外部 Web 应用",
    tint,
    entryUrl: entry.entryUrl,
    version: entry.version,
    author: entry.author,
    capabilities: entry.capabilities,
    icon: {
      layers: fallbackLayers
    },
    i18n: entry.i18n as AppManifest["i18n"],
    ai: (entry.ai as AppManifest["ai"]) || {
      summary: `${entry.name}（外部安装 TVOS Web 应用）：${entry.description || "支持通过 CoraApp SDK 读取上下文与调用应用技能"}`
    }
  };
  return sandboxManifest;
}

export function useSystemState(
  rawSystemApps: AppManifest[],
  rawDevExternalApps: AppManifest[] = [],
  options: { suppressLauncherRemoteSync?: boolean; onStopCasting?: () => void } = {}
) {
  const suppressLauncherSyncRef = useRef(Boolean(options.suppressLauncherRemoteSync));
  suppressLauncherSyncRef.current = Boolean(options.suppressLauncherRemoteSync);
  const onStopCastingRef = useRef(options.onStopCasting);
  onStopCastingRef.current = options.onStopCasting;
  const [prefs, updatePrefs] = useSystemPrefs();
  const locale = resolveSystemLocale(prefs.language);
  const [installedApps, setInstalledApps] = useState<AppManifest[]>([]);
  const [aiOpen, setAiOpenState] = useState(false);
  const aiOpenRef = useRef(aiOpen);
  aiOpenRef.current = aiOpen;
  const [switcherOpen, setSwitcherOpenState] = useState(false);
  const switcherOpenRef = useRef(switcherOpen);
  switcherOpenRef.current = switcherOpen;
  const [controlCenterOpen, setControlCenterOpenState] = useState(false);
  const controlCenterOpenRef = useRef(controlCenterOpen);
  controlCenterOpenRef.current = controlCenterOpen;
  const setSwitcherOpen = useCallback((open: boolean) => {
    switcherOpenRef.current = open;
    setSwitcherOpenState(open);
  }, []);
  const setControlCenterOpen = useCallback((open: boolean) => {
    controlCenterOpenRef.current = open;
    setControlCenterOpenState(open);
  }, []);
  const toggleControlCenter = useCallback(() => {
    const next = !controlCenterOpenRef.current;
    controlCenterOpenRef.current = next;
    setControlCenterOpenState(next);
  }, []);
  const [recentEntries, setRecentEntries] = useState<AppLifecycleEntry[]>([]);
  const recentEntriesRef = useRef(recentEntries);
  recentEntriesRef.current = recentEntries;
  const lastHomeTapAtRef = useRef(0);
  const [session, setSession] = useState<SessionState>({
    phase: "home",
    app: null,
    origin: null,
    launch: {},
    key: 0
  });
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const iconEls = useRef(new Map<string, HTMLElement>());
  const sessionRef = useRef(session);
  sessionRef.current = session;

  const baseSystemApps = useMemo(
    () => rawSystemApps.map((a) => localizeAppManifest({ ...a, tier: "system" as const }, locale)),
    [rawSystemApps, locale]
  );

  const systemIdSet = useMemo(() => new Set(baseSystemApps.map((a) => a.id)), [baseSystemApps]);

  const externalCatalog = useMemo(() => {
    const devList = rawDevExternalApps
      .filter((a) => !systemIdSet.has(a.id))
      .map((a) => localizeAppManifest({ ...a, tier: "external" as const }, locale));
    const seen = new Set(devList.map((a) => a.id));
    const runtimeList = installedApps
      .filter((a) => !systemIdSet.has(a.id) && !seen.has(a.id))
      .map((a) => localizeAppManifest(a, locale));
    return [...devList, ...runtimeList];
  }, [rawDevExternalApps, installedApps, systemIdSet, locale]);

  const uninstalledSet = useMemo(
    () => new Set(prefs.uninstalledExternalAppIds ?? []),
    [prefs.uninstalledExternalAppIds]
  );

  const mountedExternalApps = useMemo(
    () => externalCatalog.filter((a) => !uninstalledSet.has(a.id)),
    [externalCatalog, uninstalledSet]
  );

  const apps = useMemo(
    () => applyCustomAppOrder([...baseSystemApps, ...mountedExternalApps], prefs.homeAppOrder),
    [baseSystemApps, mountedExternalApps, prefs.homeAppOrder]
  );

  const systemApps = useMemo(
    () => apps.filter((a) => a.tier === "system"),
    [apps]
  );

  const appsRef = useRef(apps);
  appsRef.current = apps;

  const isExternalInstalled = useCallback(
    (appId: string) => !uninstalledSet.has(appId),
    [uninstalledSet]
  );

  const installExternalApp = useCallback(
    (appId: string) => {
      const cur = prefs.uninstalledExternalAppIds ?? [];
      if (!cur.includes(appId)) return;
      updatePrefs({ uninstalledExternalAppIds: cur.filter((id) => id !== appId) });
    },
    [prefs.uninstalledExternalAppIds, updatePrefs]
  );

  const uninstallExternalApp = useCallback(
    (appId: string) => {
      if (systemIdSet.has(appId)) return;
      const cur = prefs.uninstalledExternalAppIds ?? [];
      if (!cur.includes(appId)) {
        updatePrefs({ uninstalledExternalAppIds: [...cur, appId] });
      }
      setRecentEntries((prev) => recordAppQuit(prev, appId));
    },
    [prefs.uninstalledExternalAppIds, systemIdSet, updatePrefs]
  );

  const reorderApps = useCallback(
    (orderedIds: string[]) => {
      updatePrefs({ homeAppOrder: orderedIds });
    },
    [updatePrefs]
  );

  const resetAppOrder = useCallback(() => {
    updatePrefs({ homeAppOrder: [], homeFolders: [], dockAppOrder: [], externalAppOrder: [] });
  }, [updatePrefs]);

  const swapOrMoveApp = useCallback(
    (appId: string, dir: MoveDirection, cols = 5): boolean => {
      const ids = appsRef.current.map((a) => a.id);
      const next = moveAppInOrder(ids, appId, dir, cols);
      if (!next) return false;
      reorderApps(next);
      return true;
    },
    [reorderApps]
  );

  const refreshApps = useCallback(async (): Promise<AppManifest[]> => {
    const entries = await NativeBridge.apps.listInstalled();
    setDynamicMediaProxyRules(entries.map((e) => e.mediaProxy || {}));
    const mapped = await Promise.all(entries.map(loadInstalledManifest));
    setInstalledApps(mapped);
    const devList = rawDevExternalApps
      .filter((a) => !systemIdSet.has(a.id))
      .map((a) => ({ ...a, tier: "external" as const }));
    const seen = new Set(devList.map((a) => a.id));
    const catalog = [...devList, ...mapped.filter((a) => !systemIdSet.has(a.id) && !seen.has(a.id))];
    const merged = applyCustomAppOrder(
      [...baseSystemApps, ...catalog.filter((a) => !uninstalledSet.has(a.id))],
      prefs.homeAppOrder
    );
    AppAIRegistry.setApps(merged);
    return merged;
  }, [baseSystemApps, prefs.homeAppOrder, rawDevExternalApps, systemIdSet, uninstalledSet]);

  useEffect(() => {
    void refreshApps();
  }, [refreshApps]);

  useEffect(() => {
    AppAIRegistry.setApps(apps);
  }, [apps]);

  // 宿主侧的边缘光 / 输入接管状态由 CoraAgentHUD 根据 open + Agent 运行阶段统一上报
  const setAiOpen = useCallback((open: boolean) => {
    aiOpenRef.current = open;
    setAiOpenState(open);
  }, []);

  const toggleAi = useCallback(() => {
    const next = !aiOpenRef.current;
    aiOpenRef.current = next;
    setAiOpenState(next);
  }, []);

  const measure = useCallback((appId: string): Rect => {
    const el = iconEls.current.get(appId);
    if (!el) return fallbackRect();
    const r = el.getBoundingClientRect();
    return { left: r.left, top: r.top, width: r.width, height: r.height };
  }, []);

  const launch = useCallback(
    (appId: string, params: LaunchParams = {}) => {
      const app = appsRef.current.find((a) => a.id === appId);
      if (!app) return;
      const wasCasting =
        typeof document !== "undefined" && document.documentElement.dataset.coraCastingActive === "1";
      if (wasCasting) {
        delete document.documentElement.dataset.coraCastingActive;
        NativeBridge.player.stop();
        void NativeBridge.casting.stopDlna();
        onStopCastingRef.current?.();
      }
      const pinnedId = AudioSession.getSnapshot().currentTrack ? AudioSession.getSnapshot().ownerAppId : null;
      const cur = sessionRef.current;
      if (cur.app?.id === appId && (cur.phase === "open" || cur.phase === "launching" || cur.phase === "web")) {
        if (Object.keys(params).length > 0) {
          setSession((s) => ({ ...s, launch: params }));
        }
        setSwitcherOpen(false);
        setControlCenterOpen(false);
        return;
      }
      if (cur.app && cur.app.id !== appId) {
        if (cur.app.kind === "react") NativeBridge.player.stop();
        setRecentEntries((prev) => recordAppSuspend(prev, cur.app!.id, Date.now(), pinnedId));
      }
      const existing = recentEntriesRef.current.find((e) => e.app.id === appId);
      const mergedLaunch = Object.keys(params).length > 0 ? params : app.kind === "web" ? {} : (existing?.launch ?? {});
      const mountKey = existing?.keepAlive ? existing.mountKey : sessionRef.current.key + 1;
      setRecentEntries((prev) => recordAppLaunch(prev, app, mergedLaunch, Date.now(), pinnedId));
      setSwitcherOpen(false);
      setControlCenterOpen(false);
      NativeBridge.sound("launch");
      setSession((s) => ({
        phase: "launching",
        app,
        origin: measure(appId),
        launch: mergedLaunch,
        key: app.kind === "react" && existing?.keepAlive ? mountKey : s.key + 1
      }));
    },
    [measure]
  );

  const exit = useCallback(() => {
    const cur = sessionRef.current;
    if (!cur.app || cur.phase === "home" || cur.phase === "closing") return;
    if (cur.app.kind === "react") NativeBridge.player.stop();
    const pinnedId = AudioSession.getSnapshot().currentTrack ? AudioSession.getSnapshot().ownerAppId : null;
    const appId = cur.app.id;
    setRecentEntries((prev) => recordAppSuspend(prev, appId, Date.now(), pinnedId));
    setControlCenterOpen(false);
    setSession((s) => ({ ...s, phase: "closing", origin: s.origin ?? (s.app ? measure(s.app.id) : null) }));
  }, [measure]);

  const onLaunchSettled = useCallback(() => {
    const cur = sessionRef.current;
    if (cur.phase !== "launching" || !cur.app) return;
    if (cur.app.kind === "web") {
      const rawUrl = cur.launch?.params?.url;
      const targetUrl = typeof rawUrl === "string" && rawUrl.startsWith("http") ? rawUrl : undefined;
      NativeBridge.openExternalChannel(cur.app.channelId, targetUrl);
      setSession((s) => ({ ...s, phase: "web" }));
    } else {
      setSession((s) => ({ ...s, phase: "open" }));
    }
  }, []);

  const onCloseSettled = useCallback(() => {
    setSession((s) => (s.phase === "closing" ? { ...s, phase: "home", app: null } : s));
  }, []);

  const toast = useCallback((title: string, icon?: React.ReactNode) => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t.slice(-2), { id, title, icon }]);
    window.setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 1800);
  }, []);

  const quitApp = useCallback(
    (appId: string) => {
      const target = appsRef.current.find((a) => a.id === appId);
      if (target?.kind === "web") {
        void NativeBridge.lifecycle.killChannel(target.channelId);
      } else if (!target) {
        void NativeBridge.lifecycle.killChannel(appId);
      }
      if (AudioSession.getSnapshot().ownerAppId === appId) {
        AudioSession.stop();
      }
      setRecentEntries((prev) => recordAppQuit(prev, appId));
      const cur = sessionRef.current;
      if (cur.app?.id === appId && cur.phase !== "home" && cur.phase !== "closing") {
        if (cur.app.kind === "react") NativeBridge.player.stop();
        setSession((s) => ({ ...s, phase: "closing", origin: s.origin ?? (s.app ? measure(s.app.id) : null) }));
      }
      toast(`已彻底退出：${target?.name || appId}`);
    },
    [measure, toast]
  );

  const quitAllApps = useCallback(() => {
    void NativeBridge.lifecycle.killAllChannels();
    const cur = sessionRef.current;
    const frontId = cur.app && cur.phase !== "home" && cur.phase !== "closing" ? cur.app.id : null;
    const wasCasting =
      typeof document !== "undefined" && document.documentElement.dataset.coraCastingActive === "1";
    if (wasCasting) {
      delete document.documentElement.dataset.coraCastingActive;
      NativeBridge.player.stop();
      void NativeBridge.casting.stopDlna();
      onStopCastingRef.current?.();
      if (!frontId) {
        NativeBridge.syncRemoteState({
          scene: "launcher",
          activeAppName: "CoraOS",
          activeGameId: null,
          player: {}
        });
      }
    } else if (!frontId) {
      NativeBridge.player.stop();
    }
    const audioOwner = AudioSession.getSnapshot().ownerAppId;
    if (audioOwner && audioOwner !== frontId) {
      AudioSession.stop();
    }
    setRecentEntries((prev) => recordQuitAll(prev, frontId));
    toast("已清理全部后台应用，释放系统内存");
  }, [toast]);

  const evictUnderMemoryPressure = useCallback(() => {
    const cur = sessionRef.current;
    const frontId = cur.app && cur.phase !== "home" && cur.phase !== "closing" ? cur.app.id : null;
    const pinnedId = AudioSession.getSnapshot().currentTrack ? AudioSession.getSnapshot().ownerAppId : null;
    setRecentEntries((prev) => {
      const res = evictOldestKeepAlive(prev, frontId, pinnedId);
      return res.next;
    });
  }, []);

  const registerIcon = useCallback((appId: string, el: HTMLElement | null) => {
    if (el) iconEls.current.set(appId, el);
    else iconEls.current.delete(appId);
  }, []);

  // 注册系统级 AI 控制与 UI RPC 响应器（供 CrossHost Agent 与 cora CLI 直控）
  useEffect(() => {
    AppAIRegistry.setController({
      getPhase: () => sessionRef.current.phase,
      getActiveApp: () => sessionRef.current.app,
      launch,
      exit,
      toast: (msg) => toast(msg),
      reloadInstalledApps: refreshApps
    });
  }, [launch, exit, toast, refreshApps]);

  useEffect(() => {
    NativeBridge.registerUIRpcHandler(async (req) => {
      const params = req.params || {};
      switch (req.method) {
        case "getSemanticSnapshot": {
          const snap = FocusEngine.getSemanticSnapshot();
          const audio = AudioSession.getSnapshot();
          return audio.currentTrack
            ? {
                ...snap,
                nowPlaying: {
                  ownerAppId: audio.ownerAppId,
                  ownerAppName: audio.ownerAppName,
                  title: audio.currentTrack.title,
                  artist: audio.currentTrack.artist,
                  isPlaying: audio.isPlaying,
                  currentTime: Math.round(audio.currentTime),
                  duration: Math.round(audio.duration)
                }
              }
            : snap;
        }
        case "getAudioState":
          return AudioSession.getSnapshot();
        case "controlAudio": {
          const action = String(params.action || "togglePlay");
          const val = typeof params.value === "number" ? params.value : Number(params.value);
          if (action === "toggle" || action === "togglePlay") await AudioSession.togglePlay();
          else if (action === "play") await AudioSession.play();
          else if (action === "pause") AudioSession.pause();
          else if (action === "next") await AudioSession.next();
          else if (action === "prev") await AudioSession.prev();
          else if (action === "seekTo" && Number.isFinite(val)) AudioSession.seek(val);
          else if (action === "seekDelta" && Number.isFinite(val)) AudioSession.seekDelta(val);
          else if (action === "stop") AudioSession.stop();
          else return { ok: false, error: `未知音频控制动作: ${action}` };
          const curAudio = AudioSession.getSnapshot();
          return {
            ok: true,
            isPlaying: curAudio.isPlaying,
            track: curAudio.currentTrack ? { id: curAudio.currentTrack.id, title: curAudio.currentTrack.title, artist: curAudio.currentTrack.artist } : null
          };
        }
        case "describeAllApps":
          return await AppAIRegistry.describeAllApps();
        case "executeAppTool":
          return await AppAIRegistry.executeAppTool(
            String(params.appId || ""),
            String(params.tool || ""),
            (params.args as Record<string, unknown>) || {}
          );
        case "actFocus": {
          const action = String(params.action || "select");
          if (action === "focus_target" || action === "select_target" || action === "longpress_target") {
            return FocusEngine.actByTarget(
              String(params.target || ""),
              action === "focus_target" ? "focus" : action === "longpress_target" ? "longpress" : "select"
            );
          }
          if (action === "up" || action === "down" || action === "left" || action === "right") {
            return { ok: FocusEngine.move(action) };
          }
          if (action === "select") {
            return { ok: FocusEngine.select() };
          }
          if (action === "back") {
            InputRouter.back();
            return { ok: true };
          }
          if (action === "home") {
            exit();
            return { ok: true };
          }
          return { ok: false, error: `未知焦点动作: ${action}` };
        }
        case "launchApp": {
          const appId = String(params.appId || "");
          if (appId === "home") {
            exit();
            return { ok: true };
          }
          const target = appsRef.current.find((a) => a.id === appId);
          if (!target) return { ok: false, error: `未找到应用: ${appId}` };
          launch(appId, {
            route: typeof params.route === "string" ? params.route : undefined,
            params: (params.params as Record<string, unknown>) || undefined
          });
          return { ok: true, appId, name: target.name };
        }
        case "exitApp":
          exit();
          return { ok: true };
        case "refreshApps":
          return { ok: true, apps: (await refreshApps()).map((a) => ({ id: a.id, name: a.name, kind: a.kind })) };
        default:
          return { ok: false, error: `未知 UI RPC 方法: ${req.method}` };
      }
    });
    return () => NativeBridge.registerUIRpcHandler(null);
  }, [exit, launch, refreshApps]);

  // 系统级按键与遥控指令
  useLayoutEffect(() => {
    const hasHigherBlockingModal = () =>
      InputRouter.hasModalOverlayKind("oobe", "screensaver", "sheet");
    InputRouter.setSystemHandlers({
      home: () => exit(),
      back: () => exit(),
      command: (cmd) => {
        if (cmd.type === "control_center") {
          if (cmd.action === "close") {
            setControlCenterOpen(false);
            return true;
          }
          const wantOpen = cmd.action === "open" ? true : !controlCenterOpenRef.current;
          if (wantOpen && (hasHigherBlockingModal() || aiOpenRef.current || InputRouter.hasModalOverlayKind("ai"))) {
            return true;
          }
          if (wantOpen) {
            setSwitcherOpen(false);
          }
          setControlCenterOpen(wantOpen);
          return true;
        }
        if (cmd.type === "audio") {
          const snap = AudioSession.getSnapshot();
          if (!snap.currentTrack) return false;
          if (cmd.action === "toggle" || cmd.action === "togglePlay") void AudioSession.togglePlay();
          else if (cmd.action === "play") void AudioSession.play();
          else if (cmd.action === "pause") AudioSession.pause();
          else if (cmd.action === "next") void AudioSession.next();
          else if (cmd.action === "prev") void AudioSession.prev();
          else if (cmd.action === "seekDelta" && typeof cmd.value === "number") AudioSession.seekDelta(cmd.value);
          else if (cmd.action === "seekTo" && typeof cmd.value === "number") AudioSession.seek(cmd.value);
          else if (cmd.action === "stop") AudioSession.stop();
          return true;
        }
        if (cmd.type === "player" && cmd.action === "togglePlay" && AudioSession.getSnapshot().currentTrack) {
          void AudioSession.togglePlay();
          return true;
        }
        if (cmd.type === "player" && cmd.action === "stop") {
          let handled = false;
          if (AudioSession.getSnapshot().currentTrack) {
            AudioSession.stop();
            handled = true;
          }
          if (sessionRef.current.app && sessionRef.current.phase !== "home") {
            NativeBridge.player.stop();
            handled = true;
          }
          return handled;
        }
        if (cmd.type === "multitask") {
          if (cmd.action === "close") {
            setSwitcherOpen(false);
            return true;
          }
          if (cmd.action === "killed" && cmd.channelId) {
            const chApp = appsRef.current.find((a) => a.kind === "web" && a.channelId === cmd.channelId);
            setRecentEntries((prev) => recordAppQuit(prev, chApp?.id || cmd.channelId!));
            return true;
          }
          if (cmd.action === "kill_all") {
            setRecentEntries((prev) => recordQuitAll(prev, sessionRef.current.app?.id ?? null));
            return true;
          }
          if (cmd.action === "memory_pressure") {
            evictUnderMemoryPressure();
            toast("系统内存偏低，已自动释放闲置后台应用");
            return true;
          }
          const wantOpen = cmd.action === "open" ? true : !switcherOpenRef.current;
          if (wantOpen && (hasHigherBlockingModal() || aiOpenRef.current || InputRouter.hasModalOverlayKind("ai"))) {
            return true;
          }
          if (wantOpen) {
            setControlCenterOpen(false);
            if (sessionRef.current.app && sessionRef.current.phase !== "home") exit();
          }
          setSwitcherOpen(wantOpen);
          return true;
        }
        if (cmd.type === "home") {
          const cur = sessionRef.current;
          const wasCasting =
            typeof document !== "undefined" && document.documentElement.dataset.coraCastingActive === "1";
          if (wasCasting) {
            delete document.documentElement.dataset.coraCastingActive;
            NativeBridge.player.stop();
            void NativeBridge.casting.stopDlna();
            onStopCastingRef.current?.();
            if (!cur.app || cur.phase === "home" || cur.phase === "closing") {
              NativeBridge.syncRemoteState({
                scene: "launcher",
                activeAppName: "CoraOS",
                activeGameId: null,
                player: {}
              });
            }
          }
          if (cmd.action === "force_quit" || cmd.action === "force_home") {
            lastHomeTapAtRef.current = 0;
            setControlCenterOpen(false);
            setSwitcherOpen(false);
            setAiOpen(false);
            if (cur.app && cur.phase !== "home" && cur.phase !== "closing") {
              quitApp(cur.app.id);
            } else {
              exit();
            }
            return true;
          }
          const now = Date.now();
          const isDoubleTap = now - lastHomeTapAtRef.current < 450;
          if (isDoubleTap) {
            lastHomeTapAtRef.current = 0;
            setControlCenterOpen(false);
            setAiOpen(false);
            if (cur.app && cur.phase !== "home") exit();
            setSwitcherOpen(true);
            return true;
          }
          lastHomeTapAtRef.current = now;
          setControlCenterOpen(false);
          setAiOpen(false);
          if (switcherOpenRef.current) {
            setSwitcherOpen(false);
            return true;
          }
          exit();
          return true;
        }
        if (cmd.type === "ai") {
          if (cmd.action === "voice") {
            // 手机语音输入：开始时唤起边缘光，取消时收起；实时文字由 CoraAgentHUD 自行订阅
            if (cmd.stringValue === "cancel") {
              setAiOpen(false);
            } else if (cmd.stringValue === "start") {
              if (hasHigherBlockingModal()) return true;
              setControlCenterOpen(false);
              setSwitcherOpen(false);
              setAiOpen(true);
            }
            return true;
          }
          if (cmd.action === "close") {
            setAiOpen(false);
            return true;
          }
          const wantOpen = cmd.action === "open" ? true : !aiOpenRef.current;
          if (wantOpen && hasHigherBlockingModal()) {
            return true;
          }
          if (wantOpen) {
            setControlCenterOpen(false);
            setSwitcherOpen(false);
          }
          setAiOpen(wantOpen);
          return true;
        }
        if (cmd.type === "open_channel" && cmd.channelId) {
          const target = appsRef.current.find((a) => a.id === cmd.channelId);
          if (target && target.kind !== "web") {
            launch(target.id);
            return true;
          }
        }
        if (cmd.type === "nas") {
          launch("nas-cinema", { command: cmd });
          return true;
        }
        return false;
      }
    });
  }, [evictUnderMemoryPressure, exit, launch, quitApp, setAiOpen, setControlCenterOpen, setSwitcherOpen, toast]);

  // 回到首页时同步遥控器为桌面布局（投屏叠加层激活时禁止覆盖 nas.play 状态）
  const suppressLauncherSync = Boolean(options.suppressLauncherRemoteSync);
  useEffect(() => {
    if (
      session.phase === "home" &&
      !suppressLauncherSync &&
      (typeof document === "undefined" || document.documentElement.dataset.coraCastingActive !== "1")
    ) {
      NativeBridge.syncRemoteState({
        scene: "launcher",
        activeAppName: "CoraOS",
        activeGameId: null,
        player: {}
      });
    }
  }, [session.phase, suppressLauncherSync]);

  const deleteExternalApp = useCallback(
    async (appId: string, opts?: { removePackage?: boolean }) => {
      if (systemIdSet.has(appId)) {
        toast("系统核心应用不可卸载");
        return;
      }
      const target = appsRef.current.find((a) => a.id === appId);
      void NativeBridge.lifecycle.killChannel(target?.kind === "web" ? target.channelId : appId);
      if (AudioSession.getSnapshot().ownerAppId === appId) {
        AudioSession.stop();
      }
      removeAppStyleSheet(appId);
      AppAIRegistry.clearAppRuntime(appId);
      setRecentEntries((prev) => recordAppQuit(prev, appId));
      const cur = sessionRef.current;
      if (cur.app?.id === appId && cur.phase !== "home" && cur.phase !== "closing") {
        if (cur.app.kind === "react") NativeBridge.player.stop();
        setSession((s) => ({ ...s, phase: "closing", origin: s.origin ?? (s.app ? measure(s.app.id) : null) }));
      }
      const pruned = pruneAppFromFolders(prefs.homeFolders ?? [], prefs.homeAppOrder ?? [], appId);
      if (opts?.removePackage) {
        const res = await NativeBridge.apps.uninstallPackage(appId);
        if (res.ok) {
          const curUninstalled = prefs.uninstalledExternalAppIds ?? [];
          updatePrefs({
            uninstalledExternalAppIds: curUninstalled.filter((id) => id !== appId),
            homeFolders: pruned.nextFolders,
            homeAppOrder: pruned.nextOrder
          });
          await refreshApps();
          toast(`已彻底卸载安装包「${target?.name || appId}」`);
          return;
        }
      }
      updatePrefs({ homeFolders: pruned.nextFolders, homeAppOrder: pruned.nextOrder });
      uninstallExternalApp(appId);
      toast(`已从主屏幕卸载「${target?.name || appId}」`);
    },
    [measure, prefs.homeAppOrder, prefs.homeFolders, prefs.uninstalledExternalAppIds, refreshApps, systemIdSet, toast, uninstallExternalApp, updatePrefs]
  );

  const api: SystemApi = {
    apps,
    systemApps,
    externalCatalog,
    isExternalInstalled,
    installExternalApp,
    uninstallExternalApp,
    deleteExternalApp,
    reorderApps,
    resetAppOrder,
    swapOrMoveApp,
    phase: session.phase,
    activeApp: session.app,
    recentEntries,
    switcherOpen,
    setSwitcherOpen,
    controlCenterOpen,
    setControlCenterOpen,
    toggleControlCenter,
    aiOpen,
    setAiOpen,
    toggleAi,
    refreshApps,
    launch,
    exit,
    quitApp,
    quitAllApps,
    evictUnderMemoryPressure,
    toast,
    registerIcon
  };

  return { api, session, toasts, onLaunchSettled, onCloseSettled };
}

export const SystemProvider: React.FC<{ value: SystemApi; children: React.ReactNode }> = ({ value, children }) => (
  <SystemCtx.Provider value={value}>{children}</SystemCtx.Provider>
);
