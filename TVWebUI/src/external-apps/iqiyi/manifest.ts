import type { WebAppManifest } from "@cora/sdk";
import bg from "./icon/bg.svg";
import front from "./icon/front.svg";

export const manifest: WebAppManifest = {
  id: "iqiyi",
  tier: "external",
  category: "流媒体",
  channelId: "iqiyi",
  kind: "web",
  name: "爱奇艺",
  description: "网页会员直通，自动进入全屏播放。",
  tint: "#00C35A",
  icon: { layers: [{ src: bg, depth: 0 }, { src: front, depth: 1 }] },
  ai: {
    summary: "爱奇艺网页大屏舱，支持站内搜片、读取页面可点击剧集与强制全屏播放。",
    tools: [
      { name: "get_page_state", description: "读取当前爱奇艺页面标题、视频卡片和播放进度" },
      {
        name: "search_videos",
        description: "在爱奇艺站内搜索剧集或电影",
        parameters: { keyword: { type: "string", description: "片名关键词", required: true } }
      },
      { name: "toggle_fullscreen", description: "切换视频强制全屏影院模式" }
    ]
  }
};
