import { useCallback, useEffect, useState } from "react";
import { NativeBridge, type DrmAuthStatus } from "../system/bridge/nativeBridge";

let underlaySurfaceRefs = 0;

/**
 * 申请开启主窗口底层透明穿透通道（引用计数，安全适配同时切换/多实例卸载）：
 * 为 `documentElement` 挂载 `native-video-playing` 类，使主桌面/应用卡片让出透明空洞以显露底层 `mpv` / DRM 内核画面。
 */
export function acquireUnderlaySurface(): () => void {
  underlaySurfaceRefs += 1;
  if (typeof document !== "undefined") {
    document.documentElement.classList.toggle("native-video-playing", underlaySurfaceRefs > 0);
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    releaseUnderlaySurface();
  };
}

export function releaseUnderlaySurface(): void {
  underlaySurfaceRefs = Math.max(0, underlaySurfaceRefs - 1);
  if (typeof document !== "undefined") {
    document.documentElement.classList.toggle("native-video-playing", underlaySurfaceRefs > 0);
  }
}

export function resetUnderlaySurfaceForTests(): void {
  underlaySurfaceRefs = 0;
  if (typeof document !== "undefined") {
    document.documentElement.classList.remove("native-video-playing");
  }
}

export interface DrmAuthController {
  status: DrmAuthStatus;
  loading: boolean;
  openLogin: () => Promise<{ ok: boolean; error?: string }>;
  logout: () => Promise<void>;
  refresh: () => Promise<DrmAuthStatus>;
}

/**
 * 标准版权平台登录授权 Hook（`@cora/sdk` v2.3）：
 * 自动同步指定第三方扩展 `provider`（由 `drmProvider` 声明）的宿主 Cookie 登录态，提供一键拉起扫码授权浮层与注销能力。
 */
export function useDrmAuth(provider: string): DrmAuthController {
  const [status, setStatus] = useState<DrmAuthStatus>({ provider, loggedIn: false });
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const next = await NativeBridge.drm.getAuthStatus(provider);
      setStatus(next);
      return next;
    } finally {
      setLoading(false);
    }
  }, [provider]);

  useEffect(() => {
    let alive = true;
    void NativeBridge.drm.getAuthStatus(provider).then((s) => {
      if (!alive) return;
      setStatus(s);
      setLoading(false);
    });
    const unsub = NativeBridge.drm.onAuthChange((s) => {
      if (s.provider === provider) {
        setStatus(s);
        setLoading(false);
      }
    });
    return () => {
      alive = false;
      unsub();
    };
  }, [provider]);

  const openLogin = useCallback(async () => {
    return await NativeBridge.drm.openAuth(provider);
  }, [provider]);

  const logout = useCallback(async () => {
    const next = await NativeBridge.drm.logout(provider);
    setStatus(next);
  }, [provider]);

  return { status, loading, openLogin, logout, refresh };
}
