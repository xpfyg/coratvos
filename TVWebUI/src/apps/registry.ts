import type { AppManifest } from "@cora/sdk";
import { manifest as nasCinema } from "./nas-cinema/manifest";
import { manifest as aiArcade } from "./ai-arcade/manifest";
import { manifest as tvSettings } from "./tv-settings/manifest";
import { webChannelApps } from "./web-channels/manifests";

/** 桌面应用注册表：顺序即首页排列顺序，前 5 个位于 Dock（Top Shelf 绑定行） */
export const appRegistry: AppManifest[] = [nasCinema, aiArcade, ...webChannelApps, tvSettings];
