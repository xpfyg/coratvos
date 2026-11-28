import type { ReactAppManifest } from "@cora/sdk";
import { updateSystemPrefs, triggerScreensaverNow, LOCALE_DESCRIPTORS, type SystemLocaleSetting } from "@cora/sdk";
import bg from "./icon/bg.svg";
import mid from "./icon/mid.svg";
import front from "./icon/front.svg";

export const manifest: ReactAppManifest = {
  id: "tv-settings",
  tier: "system",
  category: "系统管理",
  kind: "react",
  name: "系统设置",
  description: "Cora 智能体密钥配置、影音杜比直通、网络与主机电源管理。",
  tint: "#636366",
  icon: {
    layers: [
      { src: bg, depth: 0 },
      { src: mid, depth: 0.45 },
      { src: front, depth: 1 }
    ]
  },
  entry: () => import("./App"),
  ai: {
    summary: "CoraOS 系统设置：配置 AI 大模型 Key 与权限、开关杜比源码直通、调节画面安全区与屏保。",
    tools: [
      {
        name: "open_tab",
        description: "打开系统设置并切换到指定分类标签页",
        parameters: {
          tab: {
            type: "string",
            description: "标签页 ID：ai | display | media | controllers | network | system",
            required: true,
            enum: ["ai", "display", "media", "controllers", "network", "system"]
          }
        },
        handler(args, ctx) {
          const tab = String(args.tab || "ai");
          ctx.launch({ route: "tab", params: { tab } });
          return { ok: true, tab };
        }
      },
      {
        name: "update_prefs",
        description: "修改 CoraOS 桌面偏好设置（系统语言、屏保时长、界面音效、过扫描缩放、24小时制等）",
        parameters: {
          language: {
            type: "string",
            description: "系统显示语言：auto | zh-CN | zh-TW | en | ja",
            enum: ["auto", "zh-CN", "zh-TW", "en", "ja"]
          },
          screensaverMinutes: { type: "number", description: "闲置屏保分钟数（0 为关闭）" },
          uiSoundEnabled: { type: "boolean", description: "是否开启界面导航音效" },
          reduceMotion: { type: "boolean", description: "是否减弱动态与 3D 视差" },
          clock24h: { type: "boolean", description: "是否使用 24 小时制时钟" },
          overscanScale: { type: "number", description: "安全区缩放比例 0.90 到 1.00" }
        },
        handler(args) {
          const updated = updateSystemPrefs(args);
          return { ok: true, prefs: updated };
        }
      },
      {
        name: "set_language",
        description: "切换 CoraOS 电视系统显示语言（简体中文 / 繁體中文 / English / 日本語 / auto）",
        parameters: {
          language: {
            type: "string",
            description: "目标语言代码：auto | zh-CN | zh-TW | en | ja",
            required: true,
            enum: ["auto", "zh-CN", "zh-TW", "en", "ja"]
          }
        },
        handler(args, ctx) {
          const lang = String(args.language || "auto") as SystemLocaleSetting;
          const updated = updateSystemPrefs({ language: lang });
          const label = lang === "auto" ? "Auto" : LOCALE_DESCRIPTORS[lang]?.nativeName || lang;
          ctx.toast(`Language: ${label}`);
          return { ok: true, language: updated.language };
        }
      },
      {
        name: "trigger_screensaver",
        description: "立即启动 OLED 极光时钟屏保",
        handler() {
          triggerScreensaverNow();
          return { ok: true };
        }
      }
    ]
  }
};
