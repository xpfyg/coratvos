import { afterEach, beforeEach, describe, it, vi } from "vitest";
import type ReactType from "react";
import type { SystemApi } from "../../../TVWebUI/src/system/apps/AppManager";
import { setupFakeDom, installMockCoraHost } from "../harness/reactRenderHarness.mjs";
import { assertRequirement } from "../harness/assertionHelpers.mjs";

function makeMockSystemApi(): SystemApi {
  return {
    apps: [],
    systemApps: [],
    externalCatalog: [],
    isExternalInstalled: () => false,
    installExternalApp: () => {},
    uninstallExternalApp: () => {},
    deleteExternalApp: async () => {},
    reorderApps: () => {},
    resetAppOrder: () => {},
    swapOrMoveApp: () => false,
    phase: "open",
    activeApp: null,
    recentEntries: [],
    switcherOpen: false,
    setSwitcherOpen: () => {},
    controlCenterOpen: false,
    setControlCenterOpen: () => {},
    toggleControlCenter: () => {},
    aiOpen: false,
    setAiOpen: () => {},
    toggleAi: () => {},
    refreshApps: async () => [],
    launch: () => {},
    exit: () => {},
    quitApp: () => {},
    quitAllApps: () => {},
    evictUnderMemoryPressure: () => {},
    toast: () => {},
    registerIcon: () => {}
  };
}

describe("Tier 2 Player Controller", () => {
  let dom: ReturnType<typeof setupFakeDom> | null = null;
  let host: ReturnType<typeof installMockCoraHost> | null = null;
  let React: typeof ReactType;
  let CoraSDK: Record<string, any>;
  let InputRouterMod: typeof import("../../../TVWebUI/src/system/input/InputRouter");
  let SystemProvider: typeof import("../../../TVWebUI/src/system/apps/AppManager").SystemProvider;
  let mountReact: typeof import("../harness/reactRenderHarness.mjs").mountReact;
  let flushAsync: typeof import("../harness/reactRenderHarness.mjs").flushAsync;

  beforeEach(async () => {
    dom = setupFakeDom();
    host = installMockCoraHost();
    vi.resetModules();
    React = (await import("react")).default;
    CoraSDK = (await import("@cora/sdk")) as Record<string, any>;
    InputRouterMod = await import("../../../TVWebUI/src/system/input/InputRouter");
    SystemProvider = (await import("../../../TVWebUI/src/system/apps/AppManager")).SystemProvider;
    const harness = await import("../harness/reactRenderHarness.mjs");
    mountReact = harness.mountReact;
    flushAsync = harness.flushAsync;
  });

  afterEach(() => {
    host?.cleanup();
    dom?.restore();
    vi.useRealTimers();
    vi.restoreAllMocks();
    host = null;
    dom = null;
  });

  it("F12-T2-01 playback mode +-15s seek and 15s temporary auto-subtitles on rewind", async () => {
    const sdk = CoraSDK;
    assertRequirement(typeof sdk.TVPlayerViewController === "function", "F12", "@cora/sdk must export TVPlayerViewController");

    const seekDeltaSpy = vi.spyOn(sdk.NativeBridge.player, "seekDelta");
    const setSubSpy = vi.spyOn(sdk.NativeBridge.player, "setSubtitleTrack");

    vi.useFakeTimers();
    const mounted = await mountReact(
      React.createElement(
        SystemProvider,
        { value: makeMockSystemApi() },
        React.createElement(sdk.TVPlayerViewController, {
          preferNativeMpv: true,
          src: "http://127.0.0.1:9999/movie.mp4",
          title: "Dune",
          subtitles: [{ id: "1", label: "简体中文", lang: "zh", selected: false, onSelect: () => {} }],
          onBack: () => {}
        })
      )
    );
    try {
      await mounted.act(async () => {
        host!.emit("playerTick", { isActive: true, isPlaying: true, currentTime: 45, duration: 120, playbackRate: 1 });
      });
      await mounted.act(async () => {
        InputRouterMod.InputRouter.dispatch({ type: "nav", key: "left" });
      });

      assertRequirement(seekDeltaSpy.mock.calls.some(([d]) => d === -15), "F12", "ArrowLeft during playback must seekDelta(-15)");
      assertRequirement(setSubSpy.mock.calls.length > 0, "F12", "Rewind with subtitles off must temporarily enable subtitles for 15s");

      for (let i = 0; i < 16; i += 1) {
        await mounted.act(async () => {
          vi.advanceTimersByTime(1000);
        });
      }
      assertRequirement(
        setSubSpy.mock.calls.some(([t]) => t === "no"),
        "F12",
        "Temporary rewind subtitles must revert back to 'no' after 15s"
      );
    } finally {
      vi.useRealTimers();
      await mounted.unmount();
    }
  });

  it("F12-T2-02 playback mode long-press 2x boost and OK play/pause micro-flash", async () => {
    const sdk = CoraSDK;
    assertRequirement(typeof sdk.TVPlayerViewController === "function", "F12", "@cora/sdk must export TVPlayerViewController");
    const holdSpy = vi.spyOn(sdk.NativeBridge.player, "setHold2x");
    const toggleSpy = vi.spyOn(sdk.NativeBridge.player, "togglePlay");

    const mounted = await mountReact(
      React.createElement(
        SystemProvider,
        { value: makeMockSystemApi() },
        React.createElement(sdk.TVPlayerViewController, {
          preferNativeMpv: true,
          src: "http://127.0.0.1:9999/movie.mp4",
          title: "Dune",
          onBack: () => {}
        })
      )
    );

    await mounted.act(async () => {
      InputRouterMod.InputRouter.dispatch({ type: "player", action: "holdRateStart" });
    });
    assertRequirement(holdSpy.mock.calls.some(([v]) => v === true) || mounted.html().includes("2×") || mounted.html().includes("2x"), "F12", "Hold right must activate 2x boost");

    await mounted.act(async () => {
      InputRouterMod.InputRouter.dispatch({ type: "player", action: "holdRateEnd" });
    });
    assertRequirement(holdSpy.mock.calls.some(([v]) => v === false), "F12", "Releasing hold must deactivate 2x boost");

    await mounted.act(async () => {
      InputRouterMod.InputRouter.dispatch({ type: "nav", key: "select" });
    });
    assertRequirement(toggleSpy.mock.calls.length > 0, "F12", "OK/Select during playback must toggle play/pause");
    await mounted.unmount();
  });

  it("F12-T2-03 pause mode persistent timeline and scrubbing preview cursor (confirm vs back cancel)", async () => {
    const sdk = CoraSDK;
    assertRequirement(typeof sdk.TVPlayerViewController === "function", "F12", "@cora/sdk must export TVPlayerViewController");
    const seekSpy = vi.spyOn(sdk.NativeBridge.player, "seek");

    const mounted = await mountReact(
      React.createElement(
        SystemProvider,
        { value: makeMockSystemApi() },
        React.createElement(sdk.TVPlayerViewController, {
          preferNativeMpv: true,
          src: "http://127.0.0.1:9999/movie.mp4",
          title: "Dune",
          onBack: () => {}
        })
      )
    );

    await mounted.act(async () => {
      host!.emit("playerTick", { isActive: true, isPlaying: false, currentTime: 30, duration: 120, playbackRate: 1 });
    });
    await mounted.act(async () => {
      InputRouterMod.InputRouter.dispatch({ type: "nav", key: "right" });
    });
    await mounted.act(async () => {
      InputRouterMod.InputRouter.dispatch({ type: "nav", key: "right" });
    });
    assertRequirement(seekSpy.mock.calls.length === 0, "F12", "ArrowRight while paused must move preview cursor without calling seek() yet");

    await mounted.act(async () => {
      InputRouterMod.InputRouter.back();
    });
    assertRequirement(seekSpy.mock.calls.length === 0, "F12", "Back while scrubbing must cancel preview cursor without seeking");

    await mounted.act(async () => {
      InputRouterMod.InputRouter.dispatch({ type: "nav", key: "right" });
    });
    await mounted.act(async () => {
      InputRouterMod.InputRouter.dispatch({ type: "nav", key: "select" });
    });
    assertRequirement(seekSpy.mock.calls.some(([t]) => typeof t === "number" && t > 30), "F12", "Confirming scrubbing cursor must call seek(previewTime)");
    await mounted.unmount();
  });

  it("F12-T2-04 ArrowDown opens 4-tab glass drawer, toggles audio filter, and passes extraTabs context", async () => {
    const sdk = CoraSDK;
    assertRequirement(typeof sdk.TVPlayerViewController === "function", "F12", "@cora/sdk must export TVPlayerViewController");
    const setAudioFilterSpy = vi.spyOn(sdk.NativeBridge.player, "setAudioFilter");
    let capturedCtx: any = null;

    const mounted = await mountReact(
      React.createElement(
        SystemProvider,
        { value: makeMockSystemApi() },
        React.createElement(sdk.TVPlayerViewController, {
          preferNativeMpv: true,
          src: "http://127.0.0.1:9999/movie.mp4",
          title: "Dune",
          extraTabs: [
            {
              id: "related",
              label: "相关推荐",
              render: (ctx: any) => {
                capturedCtx = ctx;
                return React.createElement("div", null, "RelatedItems");
              }
            }
          ],
          onBack: () => {}
        })
      )
    );

    const clickEl = async (el: any) => {
      await mounted.act(async () => {
        const clickEv: any = { type: "click", target: el, bubbles: true, cancelable: true };
        let node: any = el;
        while (node) {
          node.dispatchEvent?.(clickEv);
          node = node.parentNode;
        }
      });
    };

    try {
      await mounted.act(async () => {
        host!.emit("playerTick", { isActive: true, isPlaying: true, currentTime: 50, duration: 120, playbackRate: 1 });
        InputRouterMod.InputRouter.dispatch({ type: "nav", key: "down" });
      });
      const html = mounted.html();
      assertRequirement(
        html.includes("简介") && html.includes("字幕") && html.includes("音轨与对白增强") && html.includes("相关推荐"),
        "F12",
        "ArrowDown must open bottom 4-tab drawer + extraTabs"
      );

      const drawer = mounted.container.querySelector(".tv-pvc-drawer");
      assertRequirement(Boolean(drawer), "F12", "ArrowDown must render .tv-pvc-drawer");

      const audioTabBtn = drawer
        .querySelectorAll("button")
        .find((b: any) => b.textContent.includes("音轨与对白增强"));
      assertRequirement(Boolean(audioTabBtn), "F12", "Drawer must expose 音轨与对白增强 tab button");
      await clickEl(audioTabBtn);

      const audioFilterBtn = mounted.container
        .querySelector(".tv-pvc-drawer-body")
        ?.querySelectorAll("button")
        .find((b: any) => b.textContent.includes("夜间响度均衡") || b.textContent.includes("人声对白增强"));
      assertRequirement(
        Boolean(audioFilterBtn),
        "F12",
        "音轨与对白增强 tab must render Night Mode / Dialogue Enhancement toggle button"
      );
      await clickEl(audioFilterBtn);
      assertRequirement(
        setAudioFilterSpy.mock.calls.length > 0 &&
          typeof setAudioFilterSpy.mock.calls[0]?.[0]?.nightMode === "boolean" &&
          typeof setAudioFilterSpy.mock.calls[0]?.[0]?.dialogueEnhance === "boolean",
        "F12",
        "Toggling audio filter in drawer must call NativeBridge.player.setAudioFilter"
      );

      const relatedTabBtn = mounted.container
        .querySelector(".tv-pvc-drawer")
        ?.querySelectorAll("button")
        .find((b: any) => b.textContent.includes("相关推荐"));
      assertRequirement(Boolean(relatedTabBtn), "F12", "Drawer must expose 相关推荐 extraTab button");
      await clickEl(relatedTabBtn);

      assertRequirement(
        Boolean(capturedCtx) &&
          typeof capturedCtx.closeDrawer === "function" &&
          typeof capturedCtx.isPaused === "boolean" &&
          typeof capturedCtx.currentTime === "number",
        "F12",
        "extraTabs render context must receive { closeDrawer, isPaused, currentTime }"
      );
      assertRequirement(mounted.html().includes("RelatedItems"), "F12", "Clicking 相关推荐 tab must render extraTab content");
    } finally {
      await mounted.unmount();
    }
  });

  it("F12-T2-05 renders Next Episode countdown capsule at <=15s remaining and triggers onPlayNext", async () => {
    const sdk = CoraSDK;
    assertRequirement(typeof sdk.TVPlayerViewController === "function", "F12", "@cora/sdk must export TVPlayerViewController");
    const onPlayNext = vi.fn();

    const mounted = await mountReact(
      React.createElement(
        SystemProvider,
        { value: makeMockSystemApi() },
        React.createElement(sdk.TVPlayerViewController, {
          preferNativeMpv: true,
          src: "http://127.0.0.1:9999/ep1.mp4",
          title: "E01",
          nextEpisode: { title: "E02", subtitle: "下一集", onPlayNext },
          onBack: () => {}
        })
      )
    );

    await mounted.act(async () => {
      host!.emit("playerTick", { isActive: true, isPlaying: true, currentTime: 108, duration: 120, playbackRate: 1 });
      await flushAsync(20);
    });
    const html = mounted.html();
    assertRequirement(html.includes("E02") && html.includes("下一集"), "F12", "Remaining <= 15s must reveal Next Episode countdown capsule");

    const nextCapsule = mounted.container.querySelector(".tv-pvc-next-capsule");
    const nextBtn = (nextCapsule ? nextCapsule.querySelectorAll("button") : mounted.container.querySelectorAll("button")).find(
      (b: any) => b.textContent.includes("立即播放") || b.textContent.includes("Play Now")
    );
    assertRequirement(Boolean(nextBtn), "F12", "Next Episode capsule must expose 立即播放 / Play Now button");
    await mounted.act(async () => {
      const clickEv: any = { type: "click", target: nextBtn, bubbles: true, cancelable: true };
      let node: any = nextBtn;
      while (node) {
        node.dispatchEvent?.(clickEv);
        node = node.parentNode;
      }
    });
    await mounted.unmount();
    assertRequirement(onPlayNext.mock.calls.length >= 1, "F12", "Selecting Next Episode capsule must invoke onPlayNext()");
  });
});
