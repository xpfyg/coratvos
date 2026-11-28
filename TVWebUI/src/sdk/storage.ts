import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";
import { NativeBridge } from "../system/bridge/nativeBridge";

export type AppStoreSetter<T> = (updater: T | ((prev: T) => T)) => void;

/**
 * 浅比较两个值是否等价，用于防止无变化状态或切片触发冗余重渲染。
 */
export function shallowEqual<V>(a: V, b: V): boolean {
  if (Object.is(a, b)) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) {
      if (!Object.is(a[i], b[i])) return false;
    }
    return true;
  }
  const keysA = Object.keys(a as Record<string, unknown>);
  const keysB = Object.keys(b as Record<string, unknown>);
  if (keysA.length !== keysB.length) return false;
  const objA = a as Record<string, unknown>;
  const objB = b as Record<string, unknown>;
  for (const k of keysA) {
    if (!Object.prototype.hasOwnProperty.call(objB, k) || !Object.is(objA[k], objB[k])) {
      return false;
    }
  }
  return true;
}

export interface AppStoreInstance<T extends Record<string, unknown>> {
  readonly appId: string;
  get: () => T;
  set: (updater: T | ((prev: T) => T)) => T;
  hydrate: () => Promise<T>;
  clear: () => Promise<void>;
  subscribe: (listener: () => void) => () => void;
}

function mirrorKey(appId: string): string {
  return `coraos.appstore.v2.${appId}`;
}

function readMirror<T extends Record<string, unknown>>(appId: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(mirrorKey(appId));
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return { ...fallback, ...(parsed as Partial<T>) };
    }
  } catch {
    /* ignore */
  }
  return fallback;
}

function writeMirror(appId: string, data: Record<string, unknown>) {
  try {
    localStorage.setItem(mirrorKey(appId), JSON.stringify(data));
  } catch {
    /* ignore quota errors */
  }
}

/**
 * 创建按 `appId` 隔离的宿主持久化存储实例：
 * - 同步读本地镜像（确保 manifest.ai.getState 与首帧渲染零延迟）
 * - 写入时同步通知订阅者并防抖持久化到 CrossHost `/api/app-store/:appId`
 */
export function createAppStore<T extends Record<string, unknown>>(
  appId: string,
  initialData: T
): AppStoreInstance<T> {
  let state: T = readMirror(appId, initialData);
  let hydrated = false;
  let dirtyBeforeHydrate = false;
  let saveTimer: ReturnType<typeof setTimeout> | null = null;
  let inflightHydrate: Promise<T> | null = null;
  const listeners = new Set<() => void>();

  const emit = () => {
    for (const fn of listeners) fn();
  };

  const scheduleHostSave = (snapshot: T) => {
    if (saveTimer !== null) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      saveTimer = null;
      void NativeBridge.appStore.save(appId, snapshot);
    }, 180);
  };

  return {
    appId,

    get(): T {
      return state;
    },

    set(updater: T | ((prev: T) => T)): T {
      const rawNext = typeof updater === "function" ? updater(state) : updater;
      const next = { ...initialData, ...rawNext };
      if (shallowEqual(state, next)) {
        return state;
      }
      dirtyBeforeHydrate = true;
      state = next;
      writeMirror(appId, state);
      emit();
      scheduleHostSave(state);
      return state;
    },

    async hydrate(): Promise<T> {
      if (hydrated) return state;
      if (inflightHydrate) return inflightHydrate;
      inflightHydrate = (async () => {
        try {
          const remote = await NativeBridge.appStore.load(appId);
          if (!dirtyBeforeHydrate && remote && Object.keys(remote).length > 0) {
            state = { ...initialData, ...(remote as Partial<T>) };
            writeMirror(appId, state);
            emit();
          }
          hydrated = true;
        } finally {
          inflightHydrate = null;
        }
        return state;
      })();
      return inflightHydrate;
    },

    async clear(): Promise<void> {
      if (saveTimer !== null) {
        clearTimeout(saveTimer);
        saveTimer = null;
      }
      state = { ...initialData };
      try {
        localStorage.removeItem(mirrorKey(appId));
      } catch {
        /* ignore */
      }
      emit();
      await NativeBridge.appStore.clear(appId);
    },

    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    }
  };
}

/** 在 React 组件中响应式订阅并自动水合指定 `AppStoreInstance`（支持可选 `selector` 切片订阅，返回的 setter 引用恒定） */
export function useAppStore<T extends Record<string, unknown>>(
  store: AppStoreInstance<T>
): [T, AppStoreSetter<T>];
export function useAppStore<T extends Record<string, unknown>, S>(
  store: AppStoreInstance<T>,
  selector: (state: T) => S,
  isEqual?: (a: S, b: S) => boolean
): [S, AppStoreSetter<T>];
export function useAppStore<T extends Record<string, unknown>, S = T>(
  store: AppStoreInstance<T>,
  selector?: (state: T) => S,
  isEqual: (a: S, b: S) => boolean = shallowEqual
): [S, AppStoreSetter<T>] {
  const selectorRef = useRef(selector);
  selectorRef.current = selector;
  const equalRef = useRef(isEqual);
  equalRef.current = isEqual;
  const cacheRef = useRef<{ hasValue: boolean; value: S }>({
    hasValue: false,
    value: undefined as unknown as S
  });

  const getSnapshot = useCallback(() => {
    const raw = store.get();
    const next = selectorRef.current ? selectorRef.current(raw) : (raw as unknown as S);
    if (cacheRef.current.hasValue && equalRef.current(cacheRef.current.value, next)) {
      return cacheRef.current.value;
    }
    cacheRef.current = { hasValue: true, value: next };
    return next;
  }, [store]);

  const selected = useSyncExternalStore(store.subscribe, getSnapshot, getSnapshot);

  useEffect(() => {
    void store.hydrate();
  }, [store]);

  const setStore = useCallback<AppStoreSetter<T>>(
    (updater) => {
      store.set(updater);
    },
    [store]
  );

  return [selected, setStore];
}
