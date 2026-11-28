import type { AppAIToolContext, AppManifest, AppTier, LaunchParams } from "../apps/types";
import { NativeBridge } from "../bridge/nativeBridge";

export interface RuntimeToolSpec {
  name: string;
  description: string;
  parameters?: Record<string, { type: "string" | "number" | "boolean"; description: string; required?: boolean; enum?: string[] }>;
}

export interface SerializedAppDescriptor {
  id: string;
  name: string;
  tier: AppTier;
  kind: AppManifest["kind"];
  description: string;
  isActive: boolean;
  summary: string;
  liveContext: Record<string, unknown> | null;
  tools: RuntimeToolSpec[];
}

export type LiveToolHandler = (args: Record<string, unknown>) => Promise<unknown> | unknown;

interface SystemController {
  getPhase: () => string;
  getActiveApp: () => AppManifest | null;
  launch: (appId: string, params?: LaunchParams) => void;
  exit: () => void;
  toast: (title: string) => void;
  reloadInstalledApps?: () => Promise<AppManifest[]>;
}

class AppAIRegistryImpl {
  private apps: AppManifest[] = [];
  private liveContexts = new Map<string, Record<string, unknown>>();
  private liveHandlers = new Map<string, Map<string, LiveToolHandler>>();
  private dynamicToolSpecs = new Map<string, Map<string, RuntimeToolSpec>>();
  private controller: SystemController = {
    getPhase: () => "home",
    getActiveApp: () => null,
    launch: () => {},
    exit: () => {},
    toast: () => {}
  };

  setApps(apps: AppManifest[]) {
    this.apps = apps;
  }

  getApps(): AppManifest[] {
    return this.apps;
  }

  setController(ctrl: SystemController) {
    this.controller = ctrl;
  }

  getController(): SystemController {
    return this.controller;
  }

  setLiveContext(appId: string, ctx: Record<string, unknown> | null) {
    if (!appId) return;
    if (ctx === null) {
      this.liveContexts.delete(appId);
    } else {
      this.liveContexts.set(appId, ctx);
    }
  }

  clearAppRuntime(appId: string) {
    this.liveContexts.delete(appId);
    this.liveHandlers.delete(appId);
    this.dynamicToolSpecs.delete(appId);
  }

  registerLiveHandler(
    appId: string,
    toolName: string,
    handler: LiveToolHandler,
    spec?: RuntimeToolSpec
  ): () => void {
    let map = this.liveHandlers.get(appId);
    if (!map) {
      map = new Map();
      this.liveHandlers.set(appId, map);
    }
    map.set(toolName, handler);

    if (spec) {
      let specMap = this.dynamicToolSpecs.get(appId);
      if (!specMap) {
        specMap = new Map();
        this.dynamicToolSpecs.set(appId, specMap);
      }
      specMap.set(toolName, spec);
    }

    return () => {
      const m = this.liveHandlers.get(appId);
      if (m && m.get(toolName) === handler) {
        m.delete(toolName);
      }
      if (spec) {
        const sm = this.dynamicToolSpecs.get(appId);
        if (sm && sm.get(toolName) === spec) {
          sm.delete(toolName);
        }
      }
    };
  }

  async describeAllApps(): Promise<SerializedAppDescriptor[]> {
    const active = this.controller.getActiveApp();
    const out: SerializedAppDescriptor[] = [];

    for (const app of this.apps) {
      const isActive = active?.id === app.id;
      let liveCtx: Record<string, unknown> | null = this.liveContexts.get(app.id) ?? null;
      if (!liveCtx && app.ai?.getState) {
        try {
          liveCtx = await app.ai.getState();
        } catch {
          liveCtx = null;
        }
      }

      const mergedTools = new Map<string, RuntimeToolSpec>();
      for (const t of app.ai?.tools || []) {
        mergedTools.set(t.name, {
          name: t.name,
          description: t.description,
          parameters: t.parameters
        });
      }
      const dyn = this.dynamicToolSpecs.get(app.id);
      if (dyn) {
        for (const [name, spec] of dyn.entries()) {
          mergedTools.set(name, spec);
        }
      }

      out.push({
        id: app.id,
        name: app.name,
        tier: app.tier ?? (app.kind === "installed" ? "external" : "system"),
        kind: app.kind,
        description: app.description || "",
        isActive,
        summary: app.ai?.summary || app.description || "",
        liveContext: liveCtx,
        tools: Array.from(mergedTools.values())
      });
    }

    return out;
  }

  async executeAppTool(
    appId: string,
    toolName: string,
    args: Record<string, unknown> = {}
  ): Promise<unknown> {
    const app = this.apps.find((a) => a.id === appId);
    if (!app) {
      return { ok: false, error: `未找到应用 ${appId}` };
    }

    // 1. 优先调用已挂载组件 / 已挂载 Installed Web App 注册的实时处理器
    const live = this.liveHandlers.get(appId)?.get(toolName);
    if (live) {
      return await live(args);
    }

    // 2. 若 manifest 中声明了静态/后台可执行 handler，则直接执行
    const declared = app.ai?.tools?.find((t) => t.name === toolName);
    if (declared?.handler) {
      const ctx: AppAIToolContext = {
        appId: app.id,
        isMounted: this.controller.getActiveApp()?.id === app.id,
        launch: (params) => this.controller.launch(app.id, params),
        exit: () => this.controller.exit(),
        toast: (title) => this.controller.toast(title)
      };
      return await declared.handler(args, ctx);
    }

    // 3. Web 频道应用（B站 / YouTube / 爱奇艺 / 腾讯视频）：若未打开先打开，再由 CrossHost 调度频道内 CoraCore
    if (app.kind === "web") {
      if (this.controller.getActiveApp()?.id !== app.id) {
        this.controller.launch(app.id);
        await sleep(1100);
      }
      return await NativeBridge.ai.callChannelTool(app.channelId, toolName, args);
    }

    // 4. Installed Web App：若未挂载则先启动并等待 iframe 注册工具，再尝试调用
    if (app.kind === "installed") {
      if (this.controller.getActiveApp()?.id !== app.id) {
        this.controller.launch(app.id);
        await sleep(550);
      }
      const mountedHandler = this.liveHandlers.get(appId)?.get(toolName);
      if (mountedHandler) {
        return await mountedHandler(args);
      }
      return { ok: false, error: `已启动 ${app.name}，但尚未注册工具 ${toolName}` };
    }

    // 5. React App 未挂载且工具仅在 UI 内注册时：先启动该 App 并等待挂载
    if (app.kind === "react") {
      if (this.controller.getActiveApp()?.id !== app.id) {
        this.controller.launch(app.id);
        await sleep(450);
        const mountedHandler = this.liveHandlers.get(appId)?.get(toolName);
        if (mountedHandler) {
          return await mountedHandler(args);
        }
      }
    }

    return { ok: false, error: `应用 ${app.name} 不支持工具 ${toolName}` };
  }
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export const AppAIRegistry = new AppAIRegistryImpl();
