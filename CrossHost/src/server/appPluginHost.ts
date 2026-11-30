import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { clearDrmProviders, registerDrmProvider, type DrmProviderSpec } from "../player/drmProviders";

export interface AppMediaProxyConfig {
  imageHosts?: string[];
  mediaHosts?: string[];
  headers?: Record<string, string>;
  defaultMediaMime?: string;
}

export interface HostCookieRecord {
  name: string;
  value: string;
  domain?: string;
  path?: string;
  secure?: boolean;
}

export interface HostElectronBridge {
  sessionFetch: (url: string, init?: RequestInit) => Promise<Response>;
  cookies: {
    get: (filter: { domain?: string }) => Promise<HostCookieRecord[]>;
    set: (details: {
      url: string;
      name: string;
      value: string;
      domain?: string;
      path?: string;
      secure?: boolean;
      httpOnly?: boolean;
      sameSite?: "unspecified" | "no_restriction" | "lax" | "strict";
      expirationDate?: number;
    }) => Promise<void>;
    remove: (url: string, name: string) => Promise<void>;
    flushStore: () => Promise<void>;
  };
  safeStorage?: {
    isEncryptionAvailable: () => boolean;
    encryptString: (plainText: string) => Buffer;
    decryptString: (encrypted: Buffer) => string;
  };
}

export interface AppServerPluginContext {
  appId: string;
  appDir: string;
  userDataDir: string;
  sessionFetch: (url: string, init?: RequestInit) => Promise<Response>;
  cookies: HostElectronBridge["cookies"];
  safeStorage?: HostElectronBridge["safeStorage"];
}

export interface AppServerPluginInstance {
  handleRequest: (operation: string, params: Record<string, unknown>) => Promise<unknown>;
  dispose?: () => void;
}

export interface PluginPackageDescriptor {
  id: string;
  dir: string;
  mediaProxy?: AppMediaProxyConfig;
  serverEntry?: string;
  drmProvider?: string;
}

const nodeRequire = createRequire(__filename);

function matchDomain(hostname: string, patterns: readonly string[]): boolean {
  const host = hostname.toLowerCase();
  return patterns.some((raw) => {
    const clean = raw.toLowerCase().replace(/^\*\./, "");
    return Boolean(clean) && (host === clean || host.endsWith(`.${clean}`));
  });
}

function resolveSafePluginPath(appDir: string, rel: string | undefined): string | null {
  if (!rel || !rel.trim()) return null;
  const resolvedRoot = path.resolve(appDir);
  const candidate = path.resolve(resolvedRoot, rel.trim());
  if (candidate !== resolvedRoot && !candidate.startsWith(resolvedRoot + path.sep)) {
    return null;
  }
  return fs.existsSync(candidate) ? candidate : null;
}

/**
 * CoraOS 运行时插件宿主：
 * 管理由已安装第三方应用包动态声明的 `mediaProxy` 防盗链规则、`drmProvider` 解码内核与 `serverEntry` 宿主扩展服务，
 * 使 CoraOS 核心层保持 100% 与具体第三方业务解耦。
 */
export class AppPluginHost {
  private packages = new Map<string, PluginPackageDescriptor>();
  private serviceInstances = new Map<string, { entryPath: string; instance: AppServerPluginInstance; lastUsedAt: number }>();
  private mediaRules: Array<{ appId: string; imageHosts: string[]; mediaHosts: string[]; headers: Record<string, string>; defaultMediaMime: string }> = [];
  private electronBridge: HostElectronBridge | null = null;

  constructor(private readonly userDataDir: string) {}

  public setElectronBridge(bridge: HostElectronBridge): void {
    this.electronBridge = bridge;
  }

  public syncInstalledPackages(list: PluginPackageDescriptor[]): void {
    const nextMap = new Map<string, PluginPackageDescriptor>();
    for (const item of list) {
      nextMap.set(item.id, item);
    }

    // Dispose services for uninstalled or updated serverEntry paths
    for (const [appId, active] of this.serviceInstances.entries()) {
      const next = nextMap.get(appId);
      const nextPath = next ? resolveSafePluginPath(next.dir, next.serverEntry) : null;
      if (!next || nextPath !== active.entryPath) {
        try {
          active.instance.dispose?.();
        } catch {
          /* ignore dispose error */
        }
        this.serviceInstances.delete(appId);
        this.evictModuleCache(active.entryPath);
      }
    }

    this.packages = nextMap;

    // Rebuild dynamic mediaProxy domain rules
    const nextMedia: typeof this.mediaRules = [];
    for (const pkg of list) {
      if (!pkg.mediaProxy) continue;
      const imageHosts = Array.isArray(pkg.mediaProxy.imageHosts)
        ? pkg.mediaProxy.imageHosts.map((h) => String(h).trim()).filter(Boolean)
        : [];
      const mediaHosts = Array.isArray(pkg.mediaProxy.mediaHosts)
        ? pkg.mediaProxy.mediaHosts.map((h) => String(h).trim()).filter(Boolean)
        : [];
      if (imageHosts.length === 0 && mediaHosts.length === 0) continue;
      const headers: Record<string, string> = {};
      if (pkg.mediaProxy.headers && typeof pkg.mediaProxy.headers === "object") {
        for (const [k, v] of Object.entries(pkg.mediaProxy.headers)) {
          if (typeof v === "string" && v.trim()) headers[k] = v;
        }
      }
      nextMedia.push({
        appId: pkg.id,
        imageHosts,
        mediaHosts,
        headers,
        defaultMediaMime:
          typeof pkg.mediaProxy.defaultMediaMime === "string" && pkg.mediaProxy.defaultMediaMime.trim()
            ? pkg.mediaProxy.defaultMediaMime.trim()
            : "video/mp4"
      });
    }
    this.mediaRules = nextMedia;

    // Rebuild dynamic DRM providers
    clearDrmProviders();
    for (const pkg of list) {
      const drmPath = resolveSafePluginPath(pkg.dir, pkg.drmProvider);
      if (!drmPath) continue;
      try {
        this.evictModuleCache(drmPath);
        const mod = nodeRequire(drmPath) as { drmProvider?: DrmProviderSpec; default?: DrmProviderSpec };
        const spec = mod?.drmProvider || mod?.default;
        if (spec && typeof spec.id === "string" && typeof spec.buildKernelHtml === "function") {
          registerDrmProvider(spec);
        }
      } catch (err) {
        console.warn(`[AppPluginHost] Failed to load drmProvider for ${pkg.id}:`, err);
      }
    }
  }

  public matchImageProxy(hostname: string): { headers: Record<string, string> } | null {
    for (const rule of this.mediaRules) {
      if (rule.imageHosts.length > 0 && matchDomain(hostname, rule.imageHosts)) {
        return { headers: rule.headers };
      }
    }
    return null;
  }

  public matchMediaProxy(hostname: string): { headers: Record<string, string>; defaultMediaMime: string } | null {
    for (const rule of this.mediaRules) {
      if (rule.mediaHosts.length > 0 && matchDomain(hostname, rule.mediaHosts)) {
        return { headers: rule.headers, defaultMediaMime: rule.defaultMediaMime };
      }
    }
    return null;
  }

  public async invokeAppRpc(
    appId: string,
    operation: string,
    params: Record<string, unknown> = {}
  ): Promise<unknown> {
    const pkg = this.packages.get(appId);
    if (!pkg) {
      return { ok: false, error: `应用 ${appId} 未安装或未就绪` };
    }
    const entryPath = resolveSafePluginPath(pkg.dir, pkg.serverEntry);
    if (!entryPath) {
      return { ok: false, error: `应用 ${appId} 未提供 serverEntry 后端插件` };
    }

    let rec = this.serviceInstances.get(appId);
    if (!rec || rec.entryPath !== entryPath) {
      this.evictModuleCache(entryPath);
      const mod = nodeRequire(entryPath) as {
        createAppService?: (ctx: AppServerPluginContext) => AppServerPluginInstance;
        default?: (ctx: AppServerPluginContext) => AppServerPluginInstance;
      };
      const factory = mod?.createAppService || mod?.default;
      if (typeof factory !== "function") {
        return { ok: false, error: `应用 ${appId} 的 serverEntry 未导出 createAppService` };
      }
      const ctx: AppServerPluginContext = {
        appId,
        appDir: pkg.dir,
        userDataDir: this.userDataDir,
        sessionFetch: (url, init) =>
          this.electronBridge ? this.electronBridge.sessionFetch(url, init) : fetch(url, init),
        cookies: this.electronBridge?.cookies ?? {
          get: async () => [],
          set: async () => {},
          remove: async () => {},
          flushStore: async () => {}
        },
        safeStorage: this.electronBridge?.safeStorage
      };
      const instance = factory(ctx);
      rec = { entryPath, instance, lastUsedAt: Date.now() };
      this.serviceInstances.set(appId, rec);
    } else {
      rec.lastUsedAt = Date.now();
    }

    return await rec.instance.handleRequest(operation, params);
  }

  /**
   * Dispose and unload idle server plugin instances on 4–8GB memory tiers to reclaim Node heap.
   */
  public reapIdleServices(maxIdleMs: number): string[] {
    if (maxIdleMs <= 0) return [];
    const now = Date.now();
    const reaped: string[] = [];
    for (const [appId, active] of Array.from(this.serviceInstances.entries())) {
      if (now - active.lastUsedAt < maxIdleMs) continue;
      try {
        active.instance.dispose?.();
      } catch {
        /* ignore dispose error */
      }
      this.serviceInstances.delete(appId);
      this.evictModuleCache(active.entryPath);
      reaped.push(appId);
    }
    return reaped;
  }

  private evictModuleCache(filePath: string): void {
    try {
      const resolved = nodeRequire.resolve(filePath);
      delete nodeRequire.cache[resolved];
    } catch {
      /* not in require cache */
    }
  }
}
