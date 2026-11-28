import type { AppManifest } from "@cora/sdk";

/**
 * 外部应用（开发直连列表，默认留空）：
 * 原先内置的 bilibili、douban、qishui-music、youtube-tv、iqiyi、qqvideo 已全部剥离为独立开源 Git 仓库（coratvos-*），
 * 并由官方社区市场源 https://github.com/xpfyg/coratvos-market 统一索引。
 * 若本地临时调试单个未发布源码，可在此按需挂载，发布版保持纯净系统核心。
 */
export const devExternalApps: AppManifest[] = [];
