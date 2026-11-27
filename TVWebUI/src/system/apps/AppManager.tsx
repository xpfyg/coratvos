import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import type { AppManifest, InstalledAppManifest, LaunchParams } from "./types";
import type { Rect } from "../focus/spatial";
import { InputRouter } from "../input/InputRouter";
import { NativeBridge, type InstalledAppEntry } from "../bridge/nativeBridge";
import { AppAIRegistry } from "../ai/AppAIRegistry";
import { FocusEngine } from "../focus/FocusEngine";

export type SystemPhase = "home" | "launching" | "open" | "closing" | "web";

export interface ToastItem {
  id: number;
  title: string;
  icon?: React.ReactNode;
}

export interface SystemApi {
  apps: AppManifest[];
  phase: SystemPhase;
  activeApp: AppManifest | null;
  aiOpen: boolean;
  setAiOpen: (open: boolean) => void;
  toggleAi: () => void;
  refreshApps: () => Promise<AppManifest[]>;
  launch: (appId: string, params?: LaunchParams) => void;
  exit: () => void;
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

function toInstalledManifest(entry: InstalledAppEntry): InstalledAppManifest {
  const tint = entry.tint || "#0A84FF";
  const iconSrc = entry.iconUrl || makeInstalledIconDataUrl(entry.name, tint);
  return {
    id: entry.id,
    kind: "installed",
    name: entry.name.slice(0, 14),
    description: entry.description || "CoraOS Web TVOS 应用",
    tint,
    entryUrl: entry.entryUrl,
    version: entry.version,
    author: entry.author,
    icon: {
      layers: [{ src: iconSrc, depth: 0 }]
    },
    ai: {
      summary: `${entry.name}（已安装 TVOS Web 应用）：${entry.description || "支持通过 CoraApp SDK 读取上下文与调用应用技能"}`
    }
  };
}

export function useSystemState(builtinApps: AppManifest[]) {
  const [installedApps, setInstalledApps] = useState<InstalledAppManifest[]>([]);
  const [aiOpen, setAiOpenState] = useState(false);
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

  const apps = useMemo(() => {
    const ids = new Set(builtinApps.map((a) => a.id));
    return [...builtinApps, ...installedApps.filter((a) => !ids.has(a.id))];
  }, [builtinApps, installedApps]);

  const appsRef = useRef(apps);
  appsRef.current = apps;

  const refreshApps = useCallback(async (): Promise<AppManifest[]> => {
    const entries = await NativeBridge.apps.listInstalled();
    const mapped = entries.map(toInstalledManifest);
    setInstalledApps(mapped);
    const ids = new Set(builtinApps.map((a) => a.id));
    const merged = [...builtinApps, ...mapped.filter((a) => !ids.has(a.id))];
    AppAIRegistry.setApps(merged);
    return merged;
  }, [builtinApps]);

  useEffect(() => {
    void refreshApps();
  }, [refreshApps]);

  useEffect(() => {
    AppAIRegistry.setApps(apps);
  }, [apps]);

  // 宿主侧的边缘光 / 输入接管状态由 CoraAgentHUD 根据 open + Agent 运行阶段统一上报
  const setAiOpen = useCallback((open: boolean) => {
    setAiOpenState(open);
  }, []);

  const toggleAi = useCallback(() => {
    setAiOpenState((prev) => !prev);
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
      const cur = sessionRef.current;
      if (cur.app?.id === appId && (cur.phase === "open" || cur.phase === "launching" || cur.phase === "web")) {
        return;
      }
      NativeBridge.sound("select");
      setSession((s) => ({ phase: "launching", app, origin: measure(appId), launch: params, key: s.key + 1 }));
    },
    [measure]
  );

  const exit = useCallback(() => {
    const cur = sessionRef.current;
    if (!cur.app || cur.phase === "home" || cur.phase === "closing") return;
    if (cur.app.kind === "react") NativeBridge.player.stop();
    setSession((s) => ({ ...s, phase: "closing", origin: s.origin ?? (s.app ? measure(s.app.id) : null) }));
  }, [measure]);

  const onLaunchSettled = useCallback(() => {
    const cur = sessionRef.current;
    if (cur.phase !== "launching" || !cur.app) return;
    if (cur.app.kind === "web") {
      NativeBridge.openExternalChannel(cur.app.channelId);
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
        case "getSemanticSnapshot":
          return FocusEngine.getSemanticSnapshot();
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
  useEffect(() => {
    InputRouter.setSystemHandlers({
      home: () => exit(),
      back: () => exit(),
      command: (cmd) => {
        if (cmd.type === "ai") {
          if (cmd.action === "open") setAiOpen(true);
          else if (cmd.action === "close") setAiOpen(false);
          else toggleAi();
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
  }, [exit, launch, setAiOpen, toggleAi]);

  // 回到首页时同步遥控器为桌面布局
  useEffect(() => {
    if (session.phase === "home") {
      NativeBridge.syncRemoteState({ scene: "launcher", activeAppName: "CoraOS" });
    }
  }, [session.phase]);

  const api: SystemApi = {
    apps,
    phase: session.phase,
    activeApp: session.app,
    aiOpen,
    setAiOpen,
    toggleAi,
    refreshApps,
    launch,
    exit,
    toast,
    registerIcon
  };

  return { api, session, toasts, onLaunchSettled, onCloseSettled };
}

export const SystemProvider: React.FC<{ value: SystemApi; children: React.ReactNode }> = ({ value, children }) => (
  <SystemCtx.Provider value={value}>{children}</SystemCtx.Provider>
);
