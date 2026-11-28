import type React from "react";
import type { RemoteCommand } from "../bridge/types";
import type { AppLocalizedMeta } from "../i18n/types";

/** 分层图标中的一层。depth：0 = 背景（不动），1 = 最前景（位移最大） */
export interface IconLayer {
  src: string;
  depth: number;
}

export interface AppIconSpec {
  /** 2–5 层，从后往前；第一层必须不透明满铺 */
  layers: IconLayer[];
}

export interface DeepLink {
  appId: string;
  route?: string;
  params?: Record<string, unknown>;
}

export interface ShelfHeroItem {
  id: string;
  title: string;
  /** 可选高清透明艺术字 Logo（如 Fanart.tv ClearLogo） */
  logo?: string;
  /** 元信息行：年份 / 类型 / 画质 … */
  meta?: string[];
  overview?: string;
  /** 1920×1080，主体放在上方 60% 区域 */
  image: string;
  /** 0–1 续播进度 */
  progress?: number;
  actionLabel?: string;
  action: DeepLink;
}

export interface ShelfPosterItem {
  id: string;
  title: string;
  image: string;
  aspect?: "poster" | "landscape";
  progress?: number;
  action: DeepLink;
}

export type TopShelfContent =
  | { style: "carousel"; items: ShelfHeroItem[] }
  | { style: "sectioned"; backdrop?: string; sections: { title: string; items: ShelfPosterItem[] }[] };

export interface TopShelfProvider {
  /** 焦点停留在图标上时调用；应在 300ms 内返回，系统会缓存结果 */
  load(): Promise<TopShelfContent | null>;
}

export interface LaunchParams {
  route?: string;
  params?: Record<string, unknown>;
  /** 由遥控器触发启动时携带的原始指令（例如在手机上保存 WebDAV 配置） */
  command?: RemoteCommand;
}

export interface AppProps {
  launch: LaunchParams;
}

export interface AIToolParamSpec {
  type: "string" | "number" | "boolean";
  description: string;
  required?: boolean;
  enum?: string[];
}

export interface AppAIToolContext {
  appId: string;
  isMounted: boolean;
  launch: (params?: LaunchParams) => void;
  exit: () => void;
  toast: (title: string) => void;
}

export interface AppAIToolSpec {
  name: string;
  description: string;
  parameters?: Record<string, AIToolParamSpec>;
  /** 若未挂载或无需实时 React 状态，可直接由 manifest handler 执行 */
  handler?: (args: Record<string, unknown>, ctx: AppAIToolContext) => Promise<unknown> | unknown;
}

/** 每个 CoraOS 应用向系统 AI 声明的语义摘要、状态读取器与工具集 */
export interface AppAISpec {
  summary: string;
  tools?: AppAIToolSpec[];
  getState?: () => Promise<Record<string, unknown>> | Record<string, unknown>;
}

export type AppTier = "system" | "external";

interface BaseManifest {
  /** kebab-case，全局唯一 */
  id: string;
  /** 应用层级：system = 系统内置应用，external = 外部安装/扩展应用 */
  tier?: AppTier;
  /** 应用分类标签（用于应用商店与 Top Shelf 展示） */
  category?: string;
  /** 版本号 */
  version?: string;
  /** 开发者 / 维护者 */
  author?: string;
  /** ≤ 6 个汉字 / 14 个英文字符 */
  name: string;
  /** 一句话介绍，在无 Top Shelf 内容时展示 */
  description?: string;
  /** 环境色兜底 */
  tint: string;
  icon: AppIconSpec;
  topShelf?: () => Promise<TopShelfProvider>;
  /** AI-First 能力契约 */
  ai?: AppAISpec;
  /** 多语言元数据覆盖（可选） */
  i18n?: AppLocalizedMeta;
  /** 语义能力声明（如 ["music-player"]），避免系统壳按固定应用 ID 特判 */
  capabilities?: string[];
  /** 是否需要 CoraOS Pro 授权 */
  proRequired?: boolean;
}

export interface ReactAppManifest extends BaseManifest {
  kind: "react";
  entry: () => Promise<{ default: React.ComponentType<AppProps> }>;
}

export interface WebAppManifest extends BaseManifest {
  kind: "web";
  /** 对应 CrossHost ChannelViewManager 频道 ID */
  channelId: string;
}

export interface InstalledAppManifest extends BaseManifest {
  kind: "installed";
  /** 运行在 CoraOS Web 沙盒容器中的入口 URL */
  entryUrl: string;
  version?: string;
  author?: string;
}

export type AppManifest = ReactAppManifest | WebAppManifest | InstalledAppManifest;
