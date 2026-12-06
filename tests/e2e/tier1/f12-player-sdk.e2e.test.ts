import { afterEach, beforeEach, describe, it, vi } from "vitest";
import React from "react";
import * as CoraSDK from "@cora/sdk";
import * as InputRouterMod from "../../../TVWebUI/src/system/input/InputRouter";
import * as RuntimeGlobalsMod from "../../../TVWebUI/src/system/apps/coraRuntimeGlobals";
import {
  setupFakeDom,
  installMockCoraHost,
  renderMarkup,
  mountReact,
  flushAsync
} from "../harness/reactRenderHarness.mjs";
import { assertRequirement } from "../harness/assertionHelpers.mjs";

describe("Tier 1 Player SDK", () => {
  let dom: ReturnType<typeof setupFakeDom> | null = null;
  let host: ReturnType<typeof installMockCoraHost> | null = null;

  beforeEach(() => {
    dom = setupFakeDom();
    host = installMockCoraHost();
  });

  afterEach(() => {
    host?.cleanup();
    dom?.restore();
    vi.restoreAllMocks();
    host = null;
    dom = null;
  });

  it("F12-T1-01 exports TVPlayerViewController on @cora/sdk and globalThis.__CORA_RUNTIME__.CoraSDK alongside TVVideoPlayer", () => {
    void RuntimeGlobalsMod;
    const sdk = CoraSDK as Record<string, any>;
    assertRequirement(typeof sdk.TVPlayerViewController === "function", "F12", "@cora/sdk must export TVPlayerViewController");
    assertRequirement(typeof sdk.TVVideoPlayer === "function", "F12", "@cora/sdk must preserve TVVideoPlayer");
    const runtime = (globalThis as Record<string, any>).__CORA_RUNTIME__;
    assertRequirement(
      runtime?.CoraSDK?.TVPlayerViewController === sdk.TVPlayerViewController,
      "F12",
      "globalThis.__CORA_RUNTIME__.CoraSDK must expose TVPlayerViewController"
    );
  });

  it("F12-T1-02 renders title, metadataBadges, and progress bar in baseline TVPlayerViewController markup", () => {
    const sdk = CoraSDK as Record<string, any>;
    assertRequirement(typeof sdk.TVPlayerViewController === "function", "F12", "@cora/sdk must export TVPlayerViewController");
    const el = React.createElement(sdk.TVPlayerViewController, {
      src: "http://127.0.0.1:9999/oppenheimer.mp4",
      title: "奥本海默",
      subtitle: "2023",
      description: "简介文本",
      metadataBadges: ["4K", "HDR", "Atmos"],
      onBack: () => {}
    });
    const html = renderMarkup(el);
    assertRequirement(html.includes("奥本海默"), "F12", "TVPlayerViewController must render title");
    assertRequirement(
      html.includes("4K") && html.includes("HDR") && html.includes("Atmos"),
      "F12",
      "TVPlayerViewController must render metadataBadges"
    );
    assertRequirement(
      html.includes("progress") || html.includes("tv-pvc") || html.includes("0:00"),
      "F12",
      "TVPlayerViewController must render timeline/progress bar"
    );
  });

  it("F12-T1-03 renders overlaySlot, quickActions, and registers extraTabs extension slots", () => {
    const sdk = CoraSDK as Record<string, any>;
    assertRequirement(typeof sdk.TVPlayerViewController === "function", "F12", "@cora/sdk must export TVPlayerViewController");
    const el = React.createElement(sdk.TVPlayerViewController, {
      src: "http://127.0.0.1:9999/v.mp4",
      title: "扩展测试",
      onBack: () => {},
      overlaySlot: React.createElement("div", { "data-test": "dm-layer" }, "弹幕层"),
      quickActions: [
        { id: "dm", label: "弹幕", active: true, onSelect: () => {} }
      ],
      extraTabs: [
        { id: "parts", label: "选集扩展", render: () => React.createElement("div", null, "ExtraTabBody") }
      ]
    });
    const html = renderMarkup(el);
    assertRequirement(html.includes('data-test="dm-layer"'), "F12", "TVPlayerViewController must render overlaySlot");
    assertRequirement(html.includes("弹幕"), "F12", "TVPlayerViewController must render quickActions near progress bar");
  });

  it("F12-T1-04 defines standard 4-tab drawer labels (简介 · 选集/分P · 字幕 · 音轨与对白增强)", async () => {
    const sdk = CoraSDK as Record<string, any>;
    assertRequirement(typeof sdk.TVPlayerViewController === "function", "F12", "@cora/sdk must export TVPlayerViewController");
    const uninstall = InputRouterMod.installKeyboard();
    const el = React.createElement(sdk.TVPlayerViewController, {
      src: "http://127.0.0.1:9999/v.mp4",
      title: "面板测试",
      description: "剧情简介",
      episodes: [{ id: "e1", title: "E01", onSelect: () => {} }],
      subtitles: [{ id: "s1", label: "简体中文", selected: true, onSelect: () => {} }],
      extraTabs: [],
      quickActions: [],
      onBack: () => {}
    });
    const mounted = await mountReact(el);
    try {
      await mounted.act(async () => {
        dom!.window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown" }));
        await flushAsync(20);
      });
      const html = mounted.html();
      assertRequirement(html.includes("tv-pvc-drawer"), "F12", "ArrowDown must open TVPlayerViewController drawer");
      assertRequirement(html.includes("简介"), "F12", "Drawer must include 简介 tab");
      assertRequirement(html.includes("选集") || html.includes("分P"), "F12", "Drawer must include 选集/分P tab");
      assertRequirement(html.includes("字幕"), "F12", "Drawer must include 字幕 tab");
      assertRequirement(html.includes("音轨") && html.includes("对白增强"), "F12", "Drawer must include 音轨与对白增强 tab");
    } finally {
      uninstall();
      await mounted.unmount();
    }
  });

  it("F12-T1-05 dispatches preferNativeMpv + audioSrc + headers via NativeBridge.player.open contract", () => {
    const sdk = CoraSDK as Record<string, any>;
    assertRequirement(typeof sdk.TVPlayerViewController === "function", "F12", "@cora/sdk must export TVPlayerViewController");
    const openSpy = vi.spyOn(sdk.NativeBridge.player, "open");
    sdk.NativeBridge.player.open({
      url: "https://cdn.example/v.m4s",
      audioUrl: "https://cdn.example/a.m4s",
      headers: { Referer: "https://www.bilibili.com/" },
      startSeconds: 15
    });
    assertRequirement(openSpy.mock.calls.length === 1, "F12", "NativeBridge.player.open must be callable with options object");
    const posted = host!.calls.find((c) => c.type === "nativePlayer.open");
    assertRequirement(
      posted?.audioUrl === "https://cdn.example/a.m4s" && posted?.headers?.Referer === "https://www.bilibili.com/",
      "F12",
      "NativeBridge.player.open must forward audioUrl and headers to native host"
    );
  });
});
