import { getSystemPrefs, updateSystemPrefs, type ReactAppManifest } from "@cora/sdk";
import bg from "./icon/bg.svg";
import mid from "./icon/mid.svg";
import front from "./icon/front.svg";

export const manifest: ReactAppManifest = {
  id: "app-store",
  tier: "system",
  category: "应用分发与商店",
  kind: "react",
  name: "应用商店",
  description: "预留商店框架：管理外部安装应用与运行时扩展包，区分系统核心应用边界。",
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
      "CoraOS 应用商店（架构预留 · 开发直连模式）：浏览外部应用目录与运行时 Apps/ 扩展应用，支持安装回桌面或模拟卸载外部应用，同时展示不可卸载的系统应用边界。",
    getState() {
      const prefs = getSystemPrefs();
      return {
        mode: "dev-reserved",
        uninstalledExternalAppIds: prefs.uninstalledExternalAppIds ?? []
      };
    },
    tools: [
      {
        name: "list_catalog",
        description: "打开应用商店查看当前可安装的外部应用目录与已安装的扩展应用",
        handler(_args, ctx) {
          ctx.launch();
          return {
            ok: true,
            mode: "dev-reserved",
            uninstalledExternalAppIds: getSystemPrefs().uninstalledExternalAppIds ?? []
          };
        }
      },
      {
        name: "install_external_app",
        description: "将指定 ID 的外部应用安装（挂载）到 CoraOS 桌面",
        parameters: {
          appId: { type: "string", description: "外部应用 ID，例如 bilibili、douban、youtube-tv", required: true }
        },
        handler(args, ctx) {
          const appId = String(args.appId || "").trim();
          if (!appId) return { ok: false, error: "appId 不能为空" };
          const cur = getSystemPrefs().uninstalledExternalAppIds ?? [];
          updateSystemPrefs({ uninstalledExternalAppIds: cur.filter((x) => x !== appId) });
          ctx.toast(`已安装外部应用：${appId}`);
          return { ok: true, appId, installed: true };
        }
      },
      {
        name: "uninstall_external_app",
        description: "将指定 ID 的外部应用移出 CoraOS 桌面（系统应用不可卸载）",
        parameters: {
          appId: { type: "string", description: "外部应用 ID", required: true }
        },
        handler(args, ctx) {
          const appId = String(args.appId || "").trim();
          if (!appId) return { ok: false, error: "appId 不能为空" };
          if (["nas-cinema", "ai-arcade", "cora-board", "app-store", "tv-settings"].includes(appId)) {
            return { ok: false, error: `${appId} 属于系统核心应用，不可卸载` };
          }
          const cur = getSystemPrefs().uninstalledExternalAppIds ?? [];
          if (!cur.includes(appId)) {
            updateSystemPrefs({ uninstalledExternalAppIds: [...cur, appId] });
          }
          ctx.toast(`已将 ${appId} 移出桌面`);
          return { ok: true, appId, installed: false };
        }
      }
    ]
  }
};
