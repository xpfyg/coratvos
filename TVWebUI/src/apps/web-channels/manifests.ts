import type { WebAppManifest } from "@cora/sdk";
import biliBg from "./icons/bilibili-bg.svg";
import biliFront from "./icons/bilibili-front.svg";
import ytBg from "./icons/youtube-bg.svg";
import ytMid from "./icons/youtube-mid.svg";
import ytFront from "./icons/youtube-front.svg";
import iqBg from "./icons/iqiyi-bg.svg";
import iqFront from "./icons/iqiyi-front.svg";
import qqBg from "./icons/qqvideo-bg.svg";
import qqMid from "./icons/qqvideo-mid.svg";
import qqFront from "./icons/qqvideo-front.svg";
import dbBg from "./icons/douban-bg.svg";
import dbFront from "./icons/douban-front.svg";

/**
 * CoraOS Web 频道应用：由 CrossHost WebContentsView + Adapters/ 注入脚本承载，
 * 通过 CoraCore / CoraAdapterKit 向系统 AI 暴露统一的内容读取与交互动作。
 */
export const webChannelApps: WebAppManifest[] = [
  {
    id: "bilibili",
    channelId: "bilibili",
    kind: "web",
    name: "哔哩哔哩",
    description: "大屏重绘的 B 站：推荐、热门、关注动态，弹幕与选集随手可调。",
    tint: "#FB7299",
    icon: { layers: [{ src: biliBg, depth: 0 }, { src: biliFront, depth: 1 }] },
    ai: {
      summary: "哔哩哔哩 TV 大屏频道：支持读取当前推荐/搜索视频列表、切换分类频道、搜索 UP 主或视频、按标题或序号播放，以及开关半屏弹幕、切画质和一键三连。",
      tools: [
        {
          name: "get_feed",
          description: "读取当前 B 站界面路由（browse/play）、可见视频列表或正在播放的视频/选集信息"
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
  },
  {
    id: "youtube-tv",
    channelId: "youtube-tv",
    kind: "web",
    name: "YouTube",
    description: "官方十尺电视界面，遥控器焦点直接操控。",
    tint: "#FF0033",
    icon: {
      layers: [
        { src: ytBg, depth: 0 },
        { src: ytMid, depth: 0.5 },
        { src: ytFront, depth: 1 }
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
  },
  {
    id: "iqiyi",
    channelId: "iqiyi",
    kind: "web",
    name: "爱奇艺",
    description: "网页会员直通，自动进入全屏播放。",
    tint: "#00C35A",
    icon: { layers: [{ src: iqBg, depth: 0 }, { src: iqFront, depth: 1 }] },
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
  },
  {
    id: "qqvideo",
    channelId: "qqvideo",
    kind: "web",
    name: "腾讯视频",
    description: "臻彩视听，滚轮与倍速由遥控器接管。",
    tint: "#FF8A1F",
    icon: {
      layers: [
        { src: qqBg, depth: 0 },
        { src: qqMid, depth: 0.45 },
        { src: qqFront, depth: 1 }
      ]
    },
    ai: {
      summary: "腾讯视频网页大屏舱，支持站内搜片、读取页面内容与强制全屏播放。",
      tools: [
        { name: "get_page_state", description: "读取当前腾讯视频页面标题与可点击内容" },
        {
          name: "search_videos",
          description: "在腾讯视频站内搜索影片",
          parameters: { keyword: { type: "string", description: "片名关键词", required: true } }
        },
        { name: "toggle_fullscreen", description: "切换视频强制全屏影院模式" }
      ]
    }
  },
  {
    id: "douban",
    channelId: "douban",
    kind: "web",
    name: "豆瓣电影",
    description: "口碑热榜找片，一键联动搜索。",
    tint: "#2E963D",
    icon: { layers: [{ src: dbBg, depth: 0 }, { src: dbFront, depth: 1 }] },
    ai: {
      summary: "豆瓣高分电影热榜与选片指南，支持搜索电影并查看口碑评分。",
      tools: [
        { name: "get_page_state", description: "读取当前豆瓣电影页面榜单或影片条目" },
        {
          name: "search_videos",
          description: "在豆瓣电影搜索指定影片",
          parameters: { keyword: { type: "string", description: "电影名称", required: true } }
        }
      ]
    }
  }
];
