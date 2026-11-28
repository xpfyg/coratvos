import type { Cookie } from "electron";
import type { DrmAuthStatus, DrmMediaRequest } from "../types";

export interface DrmKernelScripts {
  superPlayerUrl: string;
  demuxKernelUrl: string;
  hlsKernelUrl: string;
  loginCoreUrl: string;
}

/**
 * 标准版权视频平台 DRM 内核适配器契约（宿主侧）：
 * 系统内核只维护通用 DRM 接口与动态注册表，具体视频平台的 DRM 解码与鉴权页由已安装外部应用包通过 `app.json#drmProvider` 动态注册。
 */
export interface DrmProviderSpec {
  id: string;
  displayName: string;
  origin: string;
  cookieDomains: string[];
  authCookieNames: string[];
  resolveScripts?: () => Promise<Partial<DrmKernelScripts>>;
  evaluateAuthCookies: (cookies: Cookie[]) => DrmAuthStatus;
  buildKernelHtml: (req: DrmMediaRequest, scripts?: Partial<DrmKernelScripts>) => string;
  buildAuthHtml: (scripts?: Partial<DrmKernelScripts>) => string;
}

const registry = new Map<string, DrmProviderSpec>();

export function registerDrmProvider(spec: DrmProviderSpec): void {
  if (!spec?.id) return;
  registry.set(spec.id, spec);
}

export function unregisterDrmProvider(providerId: string): void {
  registry.delete(providerId);
}

export function clearDrmProviders(): void {
  registry.clear();
}

export function getDrmProvider(providerId: string): DrmProviderSpec | undefined {
  return registry.get(providerId);
}

export function listDrmProviders(): DrmProviderSpec[] {
  return Array.from(registry.values());
}
