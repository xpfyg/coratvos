import type { WebAppManifest } from "@cora/sdk";
import bg from "./icon/bg.svg";
import mid from "./icon/mid.svg";
import front from "./icon/front.svg";

export const manifest: WebAppManifest = {
  id: "youtube-tv",
  tier: "external",
  category: "流媒体",
  channelId: "youtube-tv",
  kind: "web",
  name: "YouTube",
  description: "官方十尺电视界面，遥控器焦点直接操控。",
  tint: "#FF0033",
  icon: {
    layers: [
      { src: bg, depth: 0 },
      { src: mid, depth: 0.5 },
      { src: front, depth: 1 }
    ]
  },
  ai: {
    summary: "YouTube TV 官方大屏界面，支持方向键/确认键导航和视频播控。",
    tools: [
      { name: "get_page_state", description: "读取当前 YouTube TV 标题、播放器与焦点状态" },
      {
        name: "video_control",
        description: "控制播放器的播放/暂停、快进/快退或倍速",
        parameters: {
          action: { type: "string", description: "togglePlay | seekDelta | setRate", required: true },
          value: { type: "number", description: "快进秒数或倍速值" }
        }
      }
    ]
  }
};
