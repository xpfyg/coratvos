import type { AppManifest } from "@cora/sdk";
import { manifest as bilibili } from "./bilibili/manifest";
import { manifest as douban } from "./douban/manifest";
import { manifest as youtubeTv } from "./youtube-tv/manifest";
import { manifest as iqiyi } from "./iqiyi/manifest";
import { manifest as qqvideo } from "./qqvideo/manifest";
import { manifest as qishuiMusic } from "./qishui-music/manifest";

/**
 * 外部应用（开发阶段源码直连列表）：
 * 这些应用在产品架构上属于从外部安装/扩展的应用，开发期间直接以标准目录存放于此，
 * 享受 Vite HMR 与 @cora/sdk 完整类型提示；桌面网格区默认挂载，也可在「应用商店」测试安装与移出。
 */
export const devExternalApps: AppManifest[] = [
  bilibili,
  douban,
  qishuiMusic,
  youtubeTv,
  iqiyi,
  qqvideo
];
