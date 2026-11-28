import type { WebAppManifest } from "@cora/sdk";
import bg from "./icon/bg.svg";
import front from "./icon/front.svg";

export const manifest: WebAppManifest = {
  id: "bilibili",
  tier: "external",
  category: "流媒体",
  channelId: "bilibili",
  kind: "web",
  name: "哔哩哔哩",
  description: "大屏重绘的 B 站：推荐、热门、关注动态，弹幕与选集随手可调。",
  tint: "#FB7299",
  icon: { layers: [{ src: bg, depth: 0 }, { src: front, depth: 1 }] },
  topShelf: () => import("./topShelf").then((m) => m.provider),
  ai: {
    summary:
      "哔哩哔哩 TV 大屏频道：支持读取当前推荐/搜索视频列表、切换分类频道、搜索 UP 主或视频、按标题或序号播放、直接打开扫码登录弹窗与层级返回，以及开关半屏弹幕、切画质和一键三连。",
    tools: [
      {
        name: "get_feed",
        description: "读取当前 B 站界面路由（browse/play）、登录状态、可见视频列表或正在播放的视频/选集信息"
      },
      {
        name: "switch_tab",
        description: "切换 B 站顶部频道标签",
        parameters: {
          tabId: {
            type: "string",
            description: "目标标签：home(精选) | popular(热门) | bangumi(番剧) | dynamic(动态) | history(历史)",
            required: true,
            enum: ["home", "popular", "bangumi", "dynamic", "history"]
          }
        }
      },
      {
        name: "search_videos",
        description: "在 B 站搜索指定关键词的视频或 UP 主并返回搜索结果列表",
        parameters: {
          keyword: { type: "string", description: "搜索关键词", required: true }
        }
      },
      {
        name: "open_video",
        description: "打开并播放 B 站列表中的某个视频（可按序号 index、标题关键词 title 或 BV 号 id）",
        parameters: {
          index: { type: "number", description: "列表中第几个视频（从 0 开始）" },
          title: { type: "string", description: "视频标题关键词" },
          id: { type: "string", description: "BV 号或视频 URL" }
        }
      },
      {
        name: "open_login_qr",
        description: "直接在应用内打开 B 站扫码登录弹窗二维码"
      },
      {
        name: "go_back",
        description: "执行一次应用内返回（关闭弹窗/退出播放返回首页/回到桌面）"
      },
      {
        name: "player_control",
        description: "控制 B 站播放器（弹幕、半屏弹幕、清晰度、点赞、一键三连、打开选集抽屉）",
        parameters: {
          action: {
            type: "string",
            description: "操作名称",
            required: true,
            enum: ["toggle_danmaku", "half_danmaku", "set_quality", "like", "triple_like", "open_drawer"]
          },
          value: { type: "string", description: "当 action 为 set_quality 时的画质名称（如 1080P、4K）" }
        }
      }
    ]
  }
};
