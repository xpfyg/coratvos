import type { AppManifest } from "@cora/sdk";
import { manifest as nasCinema } from "./nas-cinema/manifest";
import { manifest as aiArcade } from "./ai-arcade/manifest";
import { manifest as coraBoard } from "./cora-board/manifest";
import { manifest as appStore } from "./app-store/manifest";
import { manifest as tvSettings } from "./tv-settings/manifest";

/**
 * 系统内置应用（不可卸载）：
 * 顺序即首页首行 Dock 顺序（恰好 5 席：NAS 影院、游戏工坊、Cora 看板、应用商店、系统设置）。
 */
export const systemApps: AppManifest[] = [
  nasCinema,
  aiArcade,
  coraBoard,
  appStore,
  tvSettings
];
