import type { AppManifest, LaunchParams } from "./types";

export const MAX_KEEPALIVE_UI_APPS = 2;
export const MAX_RECENT_APPS = 8;

export interface AppLifecycleEntry {
  app: AppManifest;
  launch: LaunchParams;
  lastActiveAt: number;
  state: "active" | "suspended";
  keepAlive: boolean;
  mountKey: number;
}

/** 记录或置顶一次应用启动/恢复 */
export function recordAppLaunch(
  list: AppLifecycleEntry[],
  app: AppManifest,
  launch: LaunchParams,
  now = Date.now(),
  pinnedAppId: string | null = null
): AppLifecycleEntry[] {
  const existing = list.find((e) => e.app.id === app.id);
  const demoted = list
    .filter((e) => e.app.id !== app.id)
    .map((e) => ({ ...e, state: "suspended" as const }));

  const nextEntry: AppLifecycleEntry = {
    app,
    launch,
    lastActiveAt: now,
    state: "active",
    keepAlive: app.kind !== "web",
    mountKey: existing ? existing.mountKey : now
  };

  return trimLifecycleEntries([nextEntry, ...demoted], pinnedAppId);
}

/** 挂起当前前台应用（回到桌面或打开其他应用前），保留热缓存直到超出 LRU 上限 */
export function recordAppSuspend(
  list: AppLifecycleEntry[],
  appId: string,
  now = Date.now(),
  pinnedAppId: string | null = null
): AppLifecycleEntry[] {
  const updated = list.map((e) =>
    e.app.id === appId
      ? { ...e, state: "suspended" as const, lastActiveAt: now }
      : e
  );
  return trimLifecycleEntries(updated, pinnedAppId);
}

/** 强制退出某个应用：从最近与后台驻留池彻底移除，触发卸载与内存释放 */
export function recordAppQuit(list: AppLifecycleEntry[], appId: string): AppLifecycleEntry[] {
  return list.filter((e) => e.app.id !== appId);
}

/** 清理全部后台 / 最近应用（可选择保留当前正在前台运行的应用） */
export function recordQuitAll(list: AppLifecycleEntry[], activeAppId: string | null): AppLifecycleEntry[] {
  if (!activeAppId) return [];
  return list.filter((e) => e.app.id === activeAppId);
}

/** 系统低内存告警时，按 LRU 释放最久未用的 UI 保活实例（豁免正在后台发声的音频应用） */
export function evictOldestKeepAlive(
  list: AppLifecycleEntry[],
  activeAppId: string | null,
  pinnedAppId: string | null = null
): {
  next: AppLifecycleEntry[];
  evictedId: string | null;
} {
  const candidates = list
    .filter((e) => e.app.id !== activeAppId && e.app.id !== pinnedAppId && e.keepAlive)
    .sort((a, b) => a.lastActiveAt - b.lastActiveAt);

  if (candidates.length === 0) return { next: list, evictedId: null };
  const victim = candidates[0];
  const next = list.map((e) => (e.app.id === victim.app.id ? { ...e, keepAlive: false } : e));
  return { next, evictedId: victim.app.id };
}

function trimLifecycleEntries(entries: AppLifecycleEntry[], pinnedAppId: string | null = null): AppLifecycleEntry[] {
  const sorted = [...entries].sort((a, b) => {
    if (a.state !== b.state) return a.state === "active" ? -1 : 1;
    return b.lastActiveAt - a.lastActiveAt;
  });

  let uiKeepCount = 0;
  return sorted.slice(0, MAX_RECENT_APPS).map((entry) => {
    if (entry.app.kind === "web") {
      return { ...entry, keepAlive: false };
    }
    if (pinnedAppId && entry.app.id === pinnedAppId) {
      return { ...entry, keepAlive: true };
    }
    if (entry.state === "active") {
      uiKeepCount += 1;
      return { ...entry, keepAlive: true };
    }
    if (entry.keepAlive && uiKeepCount < MAX_KEEPALIVE_UI_APPS) {
      uiKeepCount += 1;
      return entry;
    }
    return { ...entry, keepAlive: false };
  });
}
