import { getSystemPrefs, NativeBridge, type ReactAppManifest } from "@cora/sdk";
import bg from "./icon/bg.svg";
import mid from "./icon/mid.svg";
import front from "./icon/front.svg";

export const manifest: ReactAppManifest = {
  id: "app-store",
  tier: "system",
  category: "应用分发与商店",
  kind: "react",
  name: "应用商店",
  description: "开放市场源协议（coraos.market.v1）：添加公开市场源链接，从 Git 仓库直装或更新第三方大屏应用。",
  tint: "#007AFF",
  icon: {
    layers: [
      { src: bg, depth: 0 },
      { src: mid, depth: 0.45 },
      { src: front, depth: 1 }
    ]
  },
  entry: () => import("./App"),
  ai: {
    summary:
      "CoraOS 开放应用商店：支持添加符合 coraos.market.v1 协议的公开市场源 URL，展示并一键安装/更新/卸载独立开源第三方应用（coratvos-*），同时展示系统核心应用与 CoraOS Pro 商业权益。",
    async getState() {
      const prefs = getSystemPrefs();
      const market = await NativeBridge.market.listSources();
      return {
        mode: "decentralized-market",
        sourceCount: market.sources.length,
        sources: market.sources.map((s) => ({ id: s.id, name: s.name, url: s.url, apps: s.apps.map((a) => a.id) })),
        uninstalledExternalAppIds: prefs.uninstalledExternalAppIds ?? []
      };
    },
    tools: [
      {
        name: "list_catalog",
        description: "打开应用商店查看当前已添加的市场源、可安装应用列表与本机已安装外部应用",
        async handler(_args, ctx) {
          ctx.launch();
          const market = await NativeBridge.market.listSources();
          return {
            ok: true,
            sources: market.sources.map((s) => ({
              id: s.id,
              name: s.name,
              url: s.url,
              apps: s.apps.map((a) => ({ id: a.id, name: a.name, version: a.version, runtime: a.runtime }))
            }))
          };
        }
      },
      {
        name: "add_market_source",
        description: "添加一个新的公开应用市场源 URL（若不传 url 则默认添加官方开源社区源 coratvos-market）",
        parameters: {
          url: { type: "string", description: "公开市场源 JSON 链接（coraos.market.v1）" }
        },
        async handler(args, ctx) {
          const market = await NativeBridge.market.listSources();
          const targetUrl = String(args.url || "").trim() || market.officialUrl;
          const res = await NativeBridge.market.addSource(targetUrl);
          if (!res.ok) return res;
          ctx.toast(`已添加市场源：${res.source?.name || targetUrl}`);
          return { ok: true, source: res.source?.name, appCount: res.source?.apps.length || 0 };
        }
      },
      {
        name: "install_market_app",
        description: "从已添加的市场源拉取 Git 仓库并安装指定 ID 的第三方应用",
        parameters: {
          appId: { type: "string", description: "市场源清单中列出的应用 ID", required: true }
        },
        async handler(args, ctx) {
          const appId = String(args.appId || "").trim();
          if (!appId) return { ok: false, error: "appId 不能为空" };
          const market = await NativeBridge.market.listSources();
          for (const src of market.sources) {
            const hit = src.apps.find((a) => a.id === appId);
            if (hit) {
              const res = await NativeBridge.market.installApp({ sourceId: src.id, app: hit });
              if (!res.ok) return res;
              ctx.toast(`已安装「${hit.name}」`);
              return { ok: true, appId, version: res.version, source: src.name };
            }
          }
          return { ok: false, error: `已添加的市场源中未找到应用：${appId}` };
        }
      },
      {
        name: "uninstall_external_app",
        description: "卸载指定 ID 的第三方外部应用包（系统核心应用不可卸载）",
        parameters: {
          appId: { type: "string", description: "外部应用 ID", required: true }
        },
        async handler(args, ctx) {
          const appId = String(args.appId || "").trim();
          if (!appId) return { ok: false, error: "appId 不能为空" };
          if (["nas-cinema", "ai-arcade", "cora-board", "app-store", "tv-settings"].includes(appId)) {
            return { ok: false, error: `${appId} 属于系统核心应用，不可卸载` };
          }
          const res = await NativeBridge.apps.uninstallPackage(appId);
          ctx.toast(`已卸载 ${appId}`);
          return res;
        }
      }
    ]
  }
};
