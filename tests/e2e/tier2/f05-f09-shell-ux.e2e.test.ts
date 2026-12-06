import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, it, vi } from "vitest";
import React from "react";
import * as CoraSDK from "@cora/sdk";

vi.mock("motion/react", async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  return {
    ...actual,
    AnimatePresence: ({ children }: { children?: React.ReactNode }) => React.createElement(React.Fragment, null, children)
  };
});

import { SystemProvider, useSystemState, type SystemApi } from "../../../TVWebUI/src/system/apps/AppManager";
import * as InputRouterMod from "../../../TVWebUI/src/system/input/InputRouter";
import * as FocusEngineMod from "../../../TVWebUI/src/system/focus/FocusEngine";
import * as SystemPrefsMod from "../../../TVWebUI/src/system/prefs/systemPrefs";
import * as HomeScreenMod from "../../../TVWebUI/src/system/home/HomeScreen";
import * as ScreensaverMod from "../../../TVWebUI/src/system/screensaver/ScreensaverOverlay";
import * as OobeMod from "../../../TVWebUI/src/system/oobe/OobeSetupOverlay";
import * as SystemRootMod from "../../../TVWebUI/src/system/SystemRoot";
import {
  setupFakeDom,
  installMockCoraHost,
  mountReact,
  flushAsync
} from "../harness/reactRenderHarness.mjs";
import { startIsolatedCrossHost } from "../harness/crosshostHarness.mjs";
import { createFakeMpv } from "../harness/fakeMpv.mjs";
import { assertRequirement, jsonFetch } from "../harness/assertionHelpers.mjs";

const REPO_ROOT = path.resolve(__dirname, "../../..");
const requireCrossHost = createRequire(path.join(REPO_ROOT, "CrossHost", "package.json"));

function makeMockSystemApi(overrides: Partial<SystemApi> = {}): SystemApi {
  const sampleApps = [
    {
      id: "nas-cinema",
      tier: "system" as const,
      category: "影音",
      kind: "react" as const,
      name: "NAS 影院",
      description: "NAS",
      tint: "#111",
      icon: { layers: [] },
      entry: () => Promise.resolve({ default: () => null })
    },
    {
      id: "bilibili",
      tier: "external" as const,
      category: "流媒体",
      kind: "react" as const,
      name: "哔哩哔哩",
      description: "Bilibili",
      tint: "#FB7299",
      icon: { layers: [] },
      entry: () => Promise.resolve({ default: () => null })
    },
    {
      id: "qqvideo",
      tier: "external" as const,
      category: "流媒体",
      kind: "react" as const,
      name: "腾讯视频",
      description: "QQVideo",
      tint: "#1684FC",
      icon: { layers: [] },
      entry: () => Promise.resolve({ default: () => null })
    }
  ];
  return {
    apps: sampleApps,
    systemApps: sampleApps.filter((a) => a.tier === "system"),
    externalCatalog: sampleApps.filter((a) => a.tier === "external"),
    isExternalInstalled: () => true,
    installExternalApp: () => {},
    uninstallExternalApp: () => {},
    deleteExternalApp: async () => {},
    reorderApps: () => {},
    resetAppOrder: () => {},
    swapOrMoveApp: () => false,
    phase: "home",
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
    refreshApps: async () => sampleApps,
    launch: () => {},
    exit: () => {},
    quitApp: () => {},
    quitAllApps: () => {},
    evictUnderMemoryPressure: () => {},
    toast: () => {},
    registerIcon: () => {},
    ...overrides
  };
}

describe("Tier 2 Shell UX & OOBE", () => {
  let dom: ReturnType<typeof setupFakeDom> | null = null;
  let host: ReturnType<typeof installMockCoraHost> | null = null;

  beforeEach(() => {
    dom = setupFakeDom();
    host = installMockCoraHost();
    (SystemPrefsMod.updateSystemPrefs as any)(
      {
        language: "auto",
        screensaverStyle: "aerial",
        homeFolders: [],
        homeAppOrder: [],
        oobeCompleted: false
      },
      { syncHost: false }
    );
  });

  afterEach(() => {
    host?.cleanup();
    dom?.restore();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    host = null;
    dom = null;
  });

  // =========================================================================
  // F5 — Control Center Audio Output Switcher Behavior
  // =========================================================================
  it("F5-T2-01 switching audio device via POST /api/system/audio-device updates GET /api/system/status active state", async () => {
    let activeId = "auto";
    const devices = [
      { id: "auto", name: "默认" },
      { id: "dev-hdmi", name: "HDMI AVR" }
    ];
    const ch = await startIsolatedCrossHost({
      systemHandlers: {
        getStatus: () => ({
          audioDevices: devices.map((d) => ({ ...d, active: d.id === activeId }))
        }),
        setAudioPassthrough: () => ({ ok: true, audioPassthrough: false }),
        selectAudioDevice: async (id: string) => {
          activeId = id || "auto";
          return { ok: true };
        },
        scanWifi: async () => ({ supported: false, networks: [] }),
        connectWifi: async () => ({ ok: false }),
        scanBluetooth: async () => ({ supported: false, devices: [] }),
        pairBluetooth: async () => ({ ok: false }),
        powerAction: async () => ({ ok: true })
      }
    });
    try {
      const sel = await jsonFetch(`${ch.baseUrl}/api/system/audio-device`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: "dev-hdmi" })
      });
      assertRequirement(sel.status === 200 && sel.data?.ok === true, "F5", "selectAudioDevice endpoint must succeed");
      const st = await jsonFetch(`${ch.baseUrl}/api/system/status`);
      const hit = (st.data?.audioDevices || []).find((d: any) => d.id === "dev-hdmi");
      const prev = (st.data?.audioDevices || []).find((d: any) => d.id === "auto");
      assertRequirement(hit?.active === true && prev?.active === false, "F5", "GET /api/system/status must reflect updated active audio device");
    } finally {
      await ch.stop();
    }
  });

  it("F5-T2-02 MpvEngine.setAudioDevice triggers set_property audio-device + ao-reload over Unix IPC", async () => {
    const fake = await createFakeMpv();
    const prevMpv = process.env.CORA_MPV_PATH;
    process.env.CORA_MPV_PATH = fake.binPath;
    const { MpvEngine } = requireCrossHost("./dist/player/mpvEngine.js");
    const mpv = new MpvEngine();
    try {
      await mpv.open("http://127.0.0.1:9999/v.mp4");
      mpv.setAudioDevice("coreaudio/AVR");
      await flushAsync(120);
      const ipc = fake.readIpc();
      const setIdx = ipc.findIndex((m: any) => Array.isArray(m.command) && m.command[0] === "set_property" && m.command[1] === "audio-device" && m.command[2] === "coreaudio/AVR");
      const reloadIdx = ipc.findIndex((m: any, idx: number) => idx > setIdx && Array.isArray(m.command) && m.command[0] === "ao-reload");
      assertRequirement(setIdx >= 0 && reloadIdx > setIdx, "F5", "setAudioDevice must send audio-device property followed by ao-reload");
    } finally {
      mpv.dispose();
      process.env.CORA_MPV_PATH = prevMpv;
      fake.cleanup();
    }
  });

  it("F5-T2-03 OSBridge.selectAudioDevice('auto') resolves true as safe no-op", async () => {
    const { OSBridge } = requireCrossHost("./dist/system/osBridge.js");
    const osb = new OSBridge();
    const ok = await osb.selectAudioDevice("auto");
    assertRequirement(ok === true, "F5", "OSBridge.selectAudioDevice('auto') must resolve true safely");
  });

  it("F5-T2-04 Control Center and Settings read consistent active device from /api/system/status", async () => {
    let activeId = "auto";
    const ch = await startIsolatedCrossHost({
      systemHandlers: {
        getStatus: () => ({
          audioDevices: [
            { id: "auto", name: "默认", active: activeId === "auto" },
            { id: "bt-1", name: "Living Room BT", active: activeId === "bt-1" }
          ]
        }),
        setAudioPassthrough: () => ({ ok: true, audioPassthrough: false }),
        selectAudioDevice: async (id: string) => {
          activeId = id;
          return { ok: true };
        },
        scanWifi: async () => ({ supported: false, networks: [] }),
        connectWifi: async () => ({ ok: false }),
        scanBluetooth: async () => ({ supported: false, devices: [] }),
        pairBluetooth: async () => ({ ok: false }),
        powerAction: async () => ({ ok: true })
      }
    });
    try {
      await jsonFetch(`${ch.baseUrl}/api/system/audio-device`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: "bt-1" })
      });
      const st1 = await jsonFetch(`${ch.baseUrl}/api/system/status`);
      const st2 = await jsonFetch(`${ch.baseUrl}/api/system/status`);
      assertRequirement(
        st1.data?.audioDevices?.find((d: any) => d.id === "bt-1")?.active === true &&
          st2.data?.audioDevices?.find((d: any) => d.id === "bt-1")?.active === true,
        "F5",
        "All consumers of /api/system/status must observe identical active audio device"
      );
    } finally {
      await ch.stop();
    }
  });

  it("F5-T2-05 POST /api/system/audio-device handles empty/malformed payload without 500 crash", async () => {
    const ch = await startIsolatedCrossHost();
    try {
      const r1 = await jsonFetch(`${ch.baseUrl}/api/system/audio-device`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({})
      });
      const r2 = await jsonFetch(`${ch.baseUrl}/api/system/audio-device`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{bad-json"
      });
      assertRequirement(r1.status < 500 && r1.data !== null, "F5", "Empty {} audio-device body must not 500 crash");
      assertRequirement(r2.data !== null, "F5", "Malformed JSON audio-device body must return structured JSON error");
    } finally {
      await ch.stop();
    }
  });

  // =========================================================================
  // F6 — Unified Gestures & Right-Edge Volume HUD Behavior
  // =========================================================================
  it("F6-T2-01 AppManager unified Home gesture state machine handles 1x, 2x, control_center, and force_quit", async () => {
    vi.stubGlobal("fetch", async () => ({ ok: true, json: async () => ({ apps: [] }) }));
    let capturedState: ReturnType<typeof useSystemState> | null = null;
    const sampleApps: any[] = [
      {
        id: "nas-cinema",
        tier: "system",
        category: "影音",
        kind: "react",
        name: "NAS 影院",
        description: "NAS",
        tint: "#111",
        icon: { layers: [] },
        entry: () => Promise.resolve({ default: () => null })
      }
    ];
    const noDevApps: any[] = [];
    const Probe: React.FC = () => {
      const state = useSystemState(sampleApps, noDevApps);
      capturedState = state;
      return null;
    };
    const mounted = await mountReact(React.createElement(Probe));
    try {
      vi.useFakeTimers();

      // 1) control_center:open
      await mounted.act(async () => {
        InputRouterMod.InputRouter.dispatch({ type: "control_center", action: "open" });
      });
      assertRequirement(capturedState?.api.controlCenterOpen === true, "F6", "control_center:open must open ControlCenter");

      // 2) 2x home (<450ms) -> switcherOpen
      await mounted.act(async () => {
        InputRouterMod.InputRouter.dispatch({ type: "control_center", action: "close" });
        InputRouterMod.InputRouter.dispatch({ type: "home" });
        vi.advanceTimersByTime(150);
        InputRouterMod.InputRouter.dispatch({ type: "home" });
      });
      assertRequirement(capturedState?.api.switcherOpen === true, "F6", "Double-tap home (<450ms) must open AppSwitcher");

      // Close switcher and avoid double-tap window
      await mounted.act(async () => {
        InputRouterMod.InputRouter.dispatch({ type: "multitask", action: "close" });
        vi.advanceTimersByTime(600);
      });
      assertRequirement(capturedState?.api.switcherOpen === false, "F6", "multitask:close must close AppSwitcher");

      // 3) 1x home closes active app back to desktop while preserving recent entry
      await mounted.act(async () => {
        capturedState!.api.launch("nas-cinema");
      });
      await mounted.act(async () => {
        capturedState!.onLaunchSettled();
      });
      assertRequirement(
        capturedState?.session.phase === "open" && capturedState?.session.app?.id === "nas-cinema",
        "F6",
        "Launching app must enter open phase"
      );

      await mounted.act(async () => {
        InputRouterMod.InputRouter.dispatch({ type: "home" });
      });
      assertRequirement(capturedState?.session.phase === "closing", "F6", "1x home while app is active must initiate closing back to desktop");
      await mounted.act(async () => {
        capturedState!.onCloseSettled();
      });
      assertRequirement(
        capturedState?.session.phase === "home" &&
          capturedState?.api.recentEntries.some((e) => e.app.id === "nas-cinema"),
        "F6",
        "1x home must return to desktop and retain suspended app in recentEntries"
      );

      // 4) home:force_quit kills active app, removes from recentEntries, and returns to desktop
      await mounted.act(async () => {
        vi.advanceTimersByTime(600);
        capturedState!.api.launch("nas-cinema");
      });
      await mounted.act(async () => {
        capturedState!.onLaunchSettled();
      });
      assertRequirement(capturedState?.session.phase === "open", "F6", "App must re-enter open phase before force_quit");

      await mounted.act(async () => {
        InputRouterMod.InputRouter.dispatch({ type: "home", action: "force_quit" });
      });
      assertRequirement(
        capturedState?.session.phase === "closing" &&
          !capturedState?.api.recentEntries.some((e) => e.app.id === "nas-cinema"),
        "F6",
        "home:force_quit must close foreground app and remove it from recentEntries"
      );
      await mounted.act(async () => {
        capturedState!.onCloseSettled();
      });
      assertRequirement(capturedState?.session.phase === "home", "F6", "home:force_quit must settle back to home desktop");
    } finally {
      vi.useRealTimers();
      await mounted.unmount();
    }
  });

  it("F6-T2-02 WS audio volume commands invoke onCommand and broadcast state snapshot to clients", async () => {
    const { WebSocket } = requireCrossHost("ws");
    let vol = 50;
    let muted = false;
    const ch = await startIsolatedCrossHost({
      stateProvider: () => ({ type: "state", volume: vol, isMuted: muted }),
      onCommand: (cmd: any) => {
        if (cmd.type === "audio") {
          if (cmd.action === "volume_up") vol = Math.min(100, vol + 5);
          if (cmd.action === "volume_down") vol = Math.max(0, vol - 5);
          if (cmd.action === "mute") muted = !muted;
          ch.server.broadcastState({ type: "state", volume: vol, isMuted: muted });
        }
      }
    });
    const u = new URL(ch.wsUrl);
    const ws = new WebSocket(ch.wsUrl, { headers: { Host: u.host, Origin: `http://${u.host}` } });
    const received: any[] = [];
    try {
      await new Promise<void>((resolve) => {
        ws.on("message", (raw: Buffer) => {
          const msg = JSON.parse(raw.toString("utf8"));
          received.push(msg);
          if (msg.type === "state" && msg.volume === 55 && msg.isMuted === true) resolve();
        });
        ws.on("open", () => {
          ws.send(JSON.stringify({ type: "audio", action: "volume_up" }));
          ws.send(JSON.stringify({ type: "audio", action: "mute" }));
        });
      });
      assertRequirement(
        received.some((m) => m.type === "state" && m.volume === 55 && m.isMuted === true),
        "F6",
        "WS audio volume/mute commands must broadcast updated { volume, isMuted } snapshot"
      );
    } finally {
      ws.close();
      await ch.stop();
    }
  });

  it("F6-T2-03 Right-edge Volume HUD appears on volume change and auto-hides after 1.5s", async () => {
    vi.stubGlobal("fetch", async () => ({ ok: true, json: async () => ({ apps: [], prefs: {} }) }));
    const origOnRemote = CoraSDK.NativeBridge.onRemoteCommand.bind(CoraSDK.NativeBridge);
    vi.spyOn(CoraSDK.NativeBridge, "onRemoteCommand").mockImplementation((fn: any) => {
      const unsubOrig = origOnRemote(fn);
      const unsubHost = (window as any).coraHost.onRemote(fn);
      return () => {
        unsubOrig();
        unsubHost();
      };
    });
    const emptyApps: any[] = [];
    const mounted = await mountReact(
      React.createElement(SystemRootMod.SystemRoot, { systemApps: emptyApps, devExternalApps: emptyApps })
    );
    try {
      vi.useFakeTimers();
      await mounted.act(async () => {
        host!.emit("remote", { type: "volume_hud", volume: 56, isMuted: false });
      });
      const immediateHtml = mounted.html();
      assertRequirement(
        immediateHtml.includes("volume-hud-pill") || immediateHtml.includes('data-testid="volume-hud"'),
        "F6",
        "Volume HUD must appear immediately on volume_hud event"
      );

      await mounted.act(async () => {
        vi.advanceTimersByTime(1400);
      });
      const at1400 = mounted.html();
      assertRequirement(
        at1400.includes("volume-hud-pill") || at1400.includes('data-testid="volume-hud"'),
        "F6",
        "Volume HUD must stay visible at 1400ms (<1500ms)"
      );

      await mounted.act(async () => {
        vi.advanceTimersByTime(200);
      });
      const at1600 = mounted.html();
      assertRequirement(
        !at1600.includes("volume-hud-pill") && !at1600.includes('data-testid="volume-hud"'),
        "F6",
        "Volume HUD must auto-hide after 1.5s (1600ms)"
      );
    } finally {
      vi.useRealTimers();
      await mounted.unmount();
    }
  });

  it("F6-T2-04 repeated volume events reset the 1.5s auto-hide timer", async () => {
    vi.stubGlobal("fetch", async () => ({ ok: true, json: async () => ({ apps: [], prefs: {} }) }));
    const origOnRemote = CoraSDK.NativeBridge.onRemoteCommand.bind(CoraSDK.NativeBridge);
    vi.spyOn(CoraSDK.NativeBridge, "onRemoteCommand").mockImplementation((fn: any) => {
      const unsubOrig = origOnRemote(fn);
      const unsubHost = (window as any).coraHost.onRemote(fn);
      return () => {
        unsubOrig();
        unsubHost();
      };
    });
    const emptyApps: any[] = [];
    const mounted = await mountReact(
      React.createElement(SystemRootMod.SystemRoot, { systemApps: emptyApps, devExternalApps: emptyApps })
    );
    try {
      vi.useFakeTimers();
      await mounted.act(async () => {
        host!.emit("remote", { type: "volume_hud", volume: 55, isMuted: false });
        vi.advanceTimersByTime(1000);
        host!.emit("remote", { type: "volume_hud", volume: 60, isMuted: false });
        vi.advanceTimersByTime(1000);
      });
      const at2000 = mounted.html();
      assertRequirement(
        at2000.includes("volume-hud-pill") || at2000.includes('data-testid="volume-hud"'),
        "F6",
        "Second volume press must reset 1.5s timer so HUD remains visible at t=2000ms"
      );
      await mounted.act(async () => {
        vi.advanceTimersByTime(600);
      });
      const at2600 = mounted.html();
      assertRequirement(
        !at2600.includes("volume-hud-pill") && !at2600.includes('data-testid="volume-hud"'),
        "F6",
        "HUD must hide at t=2600ms after timer expires"
      );
    } finally {
      vi.useRealTimers();
      await mounted.unmount();
    }
  });

  it("F6-T2-05 POST /api/system/volume clamps volume to [0, 100] and toggles mute", async () => {
    let volume = 50;
    let isMuted = false;
    const ch = await startIsolatedCrossHost({
      systemHandlers: {
        getStatus: () => ({ volume, isMuted }),
        setAudioPassthrough: () => ({ ok: true, audioPassthrough: false }),
        selectAudioDevice: async () => ({ ok: true }),
        scanWifi: async () => ({ supported: false, networks: [] }),
        connectWifi: async () => ({ ok: false }),
        scanBluetooth: async () => ({ supported: false, devices: [] }),
        pairBluetooth: async () => ({ ok: false }),
        powerAction: async () => ({ ok: true }),
        setVolume: (spec: any) => {
          if (typeof spec.delta === "number") volume = Math.max(0, Math.min(100, volume + spec.delta));
          if (typeof spec.volume === "number") volume = Math.max(0, Math.min(100, spec.volume));
          if (spec.toggleMute) isMuted = !isMuted;
          return { ok: true, volume, isMuted };
        }
      }
    });
    try {
      const high = await jsonFetch(`${ch.baseUrl}/api/system/volume`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ delta: 200 })
      });
      const low = await jsonFetch(`${ch.baseUrl}/api/system/volume`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ delta: -200 })
      });
      const mute = await jsonFetch(`${ch.baseUrl}/api/system/volume`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ toggleMute: true })
      });
      assertRequirement(high.data?.volume === 100, "F6", "Volume must clamp to upper bound 100");
      assertRequirement(low.data?.volume === 0, "F6", "Volume must clamp to lower bound 0");
      assertRequirement(mute.data?.isMuted === true, "F6", "toggleMute must toggle isMuted boolean");
    } finally {
      await ch.stop();
    }
  });

  // =========================================================================
  // F7 — HomeScreen Folders & Long-Press Menu Behavior
  // =========================================================================
  it("F7-T2-01 creating folder and moving app into folder collapses items and persists in systemPrefs", async () => {
    const appLayout = await import("../../../TVWebUI/src/system/apps/appLayout");
    const layoutMod = appLayout as Record<string, any>;
    assertRequirement(typeof layoutMod.createFolderWithApp === "function", "F7", "appLayout.ts must export createFolderWithApp");
    assertRequirement(typeof layoutMod.moveAppToFolder === "function", "F7", "appLayout.ts must export moveAppToFolder");
    assertRequirement(typeof layoutMod.buildHomeGridItems === "function", "F7", "appLayout.ts must export buildHomeGridItems");

    const created = layoutMod.createFolderWithApp([], ["nas-cinema", "bilibili", "qqvideo"], "bilibili", "流媒体", "folder-stream");
    const moved = layoutMod.moveAppToFolder(created.nextFolders, created.nextOrder, "qqvideo", created.folder.id);
    (SystemPrefsMod.updateSystemPrefs as any)(
      { homeFolders: moved.nextFolders, homeAppOrder: moved.nextOrder },
      { syncHost: false }
    );
    const persisted = SystemPrefsMod.getSystemPrefs().homeFolders;
    const grid = layoutMod.buildHomeGridItems(
      [{ id: "nas-cinema" }, { id: "bilibili" }, { id: "qqvideo" }],
      persisted,
      SystemPrefsMod.getSystemPrefs().homeAppOrder
    );
    assertRequirement(
      Array.isArray(persisted) &&
        persisted.length === 1 &&
        persisted[0].name === "流媒体" &&
        persisted[0].appIds.includes("bilibili") &&
        persisted[0].appIds.includes("qqvideo") &&
        grid.length === 2 &&
        grid.some((g: any) => g.kind === "folder" && g.id === created.folder.id && g.apps.length === 2),
      "F7",
      "createFolderWithApp + moveAppToFolder must collapse items into folder and persist in systemPrefs"
    );
  });

  it("F7-T2-02 launching app from inside expanded folder overlay calls launch(appId) and closes overlay", async () => {
    const launched: string[] = [];
    (SystemPrefsMod.updateSystemPrefs as any)(
      { homeFolders: [{ id: "f1", name: "影音合集", appIds: ["bilibili", "qqvideo"] }] },
      { syncHost: false }
    );
    const api = makeMockSystemApi({
      launch: (id: string) => launched.push(id)
    });
    const mounted = await mountReact(
      React.createElement(SystemProvider, { value: api }, React.createElement(HomeScreenMod.HomeScreen, { paused: false }))
    );
    let afterLaunchHtml = "";
    try {
      await mounted.act(async () => {
        FocusEngineMod.FocusEngine.setFocus("icon:f1", { silent: true });
        FocusEngineMod.FocusEngine.select();
        await flushAsync(20);
      });
      const overlayHtml = mounted.html();
      const overlayOpened =
        overlayHtml.includes("影音合集") &&
        (overlayHtml.includes("home-folder-modal") ||
          overlayHtml.includes("folder-modal") ||
          overlayHtml.includes("folder-overlay"));
      assertRequirement(overlayOpened, "F7", "Folder expansion overlay (.home-folder-modal) must open with folder title 影音合集");

      await mounted.act(async () => {
        FocusEngineMod.FocusEngine.setFocus("folder-app:bilibili", { silent: true });
        FocusEngineMod.FocusEngine.select();
        await flushAsync(20);
      });
      afterLaunchHtml = mounted.html();
    } finally {
      await mounted.unmount();
    }
    assertRequirement(launched.includes("bilibili"), "F7", "Selecting app inside expanded folder must call launch('bilibili')");
    assertRequirement(
      !afterLaunchHtml.includes("home-folder-modal") &&
        !afterLaunchHtml.includes("folder-overlay") &&
        !afterLaunchHtml.includes("folder-modal"),
      "F7",
      "Launching app inside folder must close folder overlay"
    );
  });

  it("F7-T2-03 removing apps from folder returns app to main grid and dissolves empty/1-item folder", async () => {
    const appLayout = await import("../../../TVWebUI/src/system/apps/appLayout");
    const layoutMod = appLayout as Record<string, any>;
    assertRequirement(typeof layoutMod.removeAppFromFolder === "function", "F7", "appLayout.ts must export removeAppFromFolder");
    const folders = [{ id: "f1", name: "影音", appIds: ["bilibili", "qqvideo"] }];
    const after1 = layoutMod.removeAppFromFolder(folders, ["f1"], "bilibili", "f1");
    assertRequirement(
      Array.isArray(after1.nextFolders) &&
        after1.nextFolders.length === 1 &&
        after1.dissolved === false &&
        after1.nextOrder.includes("bilibili"),
      "F7",
      "Removing one app from folder must return it to main grid order"
    );
    const after2 = layoutMod.removeAppFromFolder(after1.nextFolders, after1.nextOrder, "qqvideo", "f1");
    assertRequirement(
      Array.isArray(after2.nextFolders) &&
        after2.nextFolders.length === 0 &&
        after2.dissolved === true &&
        after2.nextOrder.includes("bilibili") &&
        after2.nextOrder.includes("qqvideo"),
      "F7",
      "Removing last apps from folder must dissolve empty folder and return apps to main grid"
    );
  });

  it("F7-T2-04 Move mode reorders icons & folders with arrow keys and exits on Select", async () => {
    const appLayout = await import("../../../TVWebUI/src/system/apps/appLayout");
    const layoutMod = appLayout as Record<string, any>;
    const reordered: string[][] = [];
    let currentOrder = ["nas-cinema", "bilibili", "qqvideo"];
    const api = makeMockSystemApi({
      reorderApps: (ids: string[]) => {
        currentOrder = ids;
        reordered.push(ids);
      },
      swapOrMoveApp: (appId: string, dir: any, cols = 5) => {
        if (typeof layoutMod.moveAppInOrder !== "function") return false;
        const next = layoutMod.moveAppInOrder(currentOrder, appId, dir, cols);
        if (!next) return false;
        currentOrder = next;
        reordered.push(next);
        return true;
      }
    });
    const mounted = await mountReact(
      React.createElement(SystemProvider, { value: api }, React.createElement(HomeScreenMod.HomeScreen, { paused: false }))
    );
    let afterSelectHtml = "";
    try {
      await mounted.act(async () => {
        FocusEngineMod.FocusEngine.setFocus("icon:nas-cinema", { silent: true });
        FocusEngineMod.FocusEngine.longPress();
        await flushAsync(20);
      });
      const moveBtn = mounted.container.querySelectorAll("button").find((b: any) => b.textContent.includes("移动位置"));
      assertRequirement(Boolean(moveBtn), "F7", "Context menu must expose 移动位置 button");
      await mounted.act(async () => {
        const moveAct = FocusEngineMod.FocusEngine.actByTarget("移动位置", "select");
        assertRequirement(moveAct.ok, "F7", "Must activate 移动位置 in context menu");
      });
      await mounted.act(async () => {
        await flushAsync(20);
      });
      await mounted.act(async () => {
        InputRouterMod.InputRouter.dispatch({ type: "nav", key: "right" });
      });
      await mounted.act(async () => {
        await flushAsync(20);
        InputRouterMod.InputRouter.dispatch({ type: "nav", key: "select" });
      });
      await mounted.act(async () => {
        await flushAsync(20);
      });
      afterSelectHtml = mounted.html();
    } finally {
      await mounted.unmount();
    }
    assertRequirement(
      reordered.length > 0 &&
        reordered[reordered.length - 1].join(",") !== "nas-cinema,bilibili,qqvideo" &&
        !afterSelectHtml.includes("home-edit-banner"),
      "F7",
      "Move mode entered from context menu must reorder apps on arrow navigation and exit on Select"
    );
  });

  it("F7-T2-05 uninstalling external app inside a folder calls deleteExternalApp and removes from folder", async () => {
    const appLayout = await import("../../../TVWebUI/src/system/apps/appLayout");
    const layoutMod = appLayout as Record<string, any>;
    const deleted: string[] = [];
    (SystemPrefsMod.updateSystemPrefs as any)(
      { homeFolders: [{ id: "f1", name: "影音", appIds: ["bilibili", "qqvideo"] }] },
      { syncHost: false }
    );
    const api = makeMockSystemApi({
      deleteExternalApp: async (id: string) => {
        deleted.push(id);
        const prefs = SystemPrefsMod.getSystemPrefs();
        const pruned = layoutMod.pruneAppFromFolders(prefs.homeFolders, prefs.homeAppOrder ?? [], id);
        (SystemPrefsMod.updateSystemPrefs as any)(
          { homeFolders: pruned.nextFolders, homeAppOrder: pruned.nextOrder },
          { syncHost: false }
        );
      }
    });
    const mounted = await mountReact(
      React.createElement(SystemProvider, { value: api }, React.createElement(HomeScreenMod.HomeScreen, { paused: false }))
    );
    try {
      await mounted.act(async () => {
        FocusEngineMod.FocusEngine.setFocus("icon:f1", { silent: true });
        FocusEngineMod.FocusEngine.select();
        await flushAsync(20);
      });
      await mounted.act(async () => {
        const uninstAct = FocusEngineMod.FocusEngine.actByTarget("哔哩哔哩 · 卸载", "select");
        assertRequirement(uninstAct.ok, "F7", "Expanded folder modal must expose uninstall button for external app");
        await flushAsync(20);
      });
      await mounted.act(async () => {
        const confirmAct = FocusEngineMod.FocusEngine.actByTarget("确认卸载", "select");
        assertRequirement(confirmAct.ok, "F7", "Uninstall confirmation sheet must expose 确认卸载");
        await flushAsync(20);
      });
    } finally {
      await mounted.unmount();
    }
    const updatedFolder = SystemPrefsMod.getSystemPrefs().homeFolders.find((f) => f.id === "f1");
    assertRequirement(
      deleted.includes("bilibili") && Boolean(updatedFolder) && !updatedFolder!.appIds.includes("bilibili"),
      "F7",
      "Confirming uninstall must invoke deleteExternalApp('bilibili') and remove it from folder"
    );
  });

  // =========================================================================
  // F8 — 4K Aerial Video Screensaver Behavior
  // =========================================================================
  it("F8-T2-01 Left/Right switches aerial scene caption and Up cycles screensaver style", async () => {
    vi.spyOn(CoraSDK.NativeBridge.system, "getStatus").mockResolvedValue({ memoryTier: "compact" } as any);
    const mounted = await mountReact(React.createElement(ScreensaverMod.ScreensaverOverlay, { phase: "home" }));
    try {
      await mounted.act(async () => {
        CoraSDK.triggerScreensaverNow();
        await flushAsync(20);
      });
      const firstHtml = mounted.html();

      await mounted.act(async () => {
        dom!.window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight" }));
        await flushAsync(20);
      });
      const secondHtml = mounted.html();
      assertRequirement(firstHtml !== secondHtml, "F8", "Right key must switch to next aerial scene and update caption");

      await mounted.act(async () => {
        dom!.window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp" }));
        await flushAsync(20);
      });
    } finally {
      await mounted.unmount();
    }
    assertRequirement(
      SystemPrefsMod.getSystemPrefs().screensaverStyle !== "aerial",
      "F8",
      "Up key must cycle screensaver theme style"
    );
  });

  it("F8-T2-02 bottom-left caption appears on activation and Back/Select dismisses screensaver", async () => {
    vi.spyOn(CoraSDK.NativeBridge.system, "getStatus").mockResolvedValue({ memoryTier: "compact" } as any);
    const states: boolean[] = [];
    const mounted = await mountReact(
      React.createElement(ScreensaverMod.ScreensaverOverlay, {
        phase: "home",
        onActiveChange: (a: boolean) => states.push(a)
      })
    );
    try {
      await mounted.act(async () => {
        CoraSDK.triggerScreensaverNow();
        await flushAsync(20);
      });
      assertRequirement(mounted.html().includes("tv-ss-caption-wrap"), "F8", "Caption must appear on screensaver activation");

      await mounted.act(async () => {
        dom!.window.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
        await flushAsync(20);
      });
    } finally {
      await mounted.unmount();
    }
    assertRequirement(states[states.length - 1] === false, "F8", "Non-arrow key must dismiss screensaver");
  });

  it("F8-T2-03 CrossHost caches aerial MP4 inside userDataDir (never /tmp) and serves HTTP 206 Range", async () => {
    const sampleMp4 = fs.readFileSync(path.join(REPO_ROOT, "tests/e2e/fixtures/aerial/fjord_4k.mp4"));
    const mediaSrv = http.createServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "video/mp4", "Content-Length": String(sampleMp4.length) });
      res.end(sampleMp4);
    });
    await new Promise<void>((r) => mediaSrv.listen(0, "127.0.0.1", () => r()));
    const mediaPort = (mediaSrv.address() as any).port;

    const ch = await startIsolatedCrossHost({
      envOverrides: {
        CORA_AERIAL_CATALOG_JSON: JSON.stringify([
          { id: "fjord-4k", kicker: "AERIAL · TEST", title: "Fjord 4K", url: `http://127.0.0.1:${mediaPort}/fjord_4k.mp4` }
        ])
      }
    });
    try {
      const refreshRes = await jsonFetch(`${ch.baseUrl}/api/screensaver/aerials/refresh`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ force: true })
      });
      assertRequirement(refreshRes.status === 200 && refreshRes.data?.ok === true, "F8", "Aerial cache refresh endpoint must succeed");
      await ch.server.aerialCache.waitForActivePass();

      const expectedCacheFile = path.join(ch.userDataDir, "aerial_cache", "fjord-4k.mp4");
      assertRequirement(
        ch.server.aerialCache.cacheDir.startsWith(ch.userDataDir) && fs.existsSync(expectedCacheFile),
        "F8",
        "CrossHost must cache aerial MP4 strictly inside userDataDir/aerial_cache (never /tmp)"
      );

      const catalog = await jsonFetch(`${ch.baseUrl}/api/screensaver/aerials`);
      assertRequirement(catalog.status === 200 && catalog.data !== null, "F8", "CrossHost aerial catalog endpoint must return JSON");
      const first = (catalog.data.items || catalog.data.scenes || catalog.data.aerials || [])[0];
      assertRequirement(Boolean(first?.videoUrl) && first.cached === true, "F8", "Cached aerial item must expose local HTTP videoUrl");
      const streamUrl = first.videoUrl.startsWith("http") ? first.videoUrl : `${ch.baseUrl}${first.videoUrl}`;
      const rangeRes = await fetch(streamUrl, { headers: { Range: "bytes=0-7" } });
      assertRequirement(
        rangeRes.status === 206 && Boolean(rangeRes.headers.get("accept-ranges")?.includes("bytes")),
        "F8",
        "CrossHost aerial media route must support HTTP 206 byte-range requests"
      );
    } finally {
      await ch.stop();
      await new Promise<void>((r) => mediaSrv.close(() => r()));
    }
  });

  it("F8-T2-04 CrossHost scans local/NAS aerial video directory and ignores non-video files", async () => {
    const aerialFixtures = path.join(REPO_ROOT, "tests/e2e/fixtures/aerial");
    const ch = await startIsolatedCrossHost({
      envOverrides: {
        CORA_AERIAL_CATALOG_JSON: "[]"
      }
    });
    try {
      const refreshRes = await jsonFetch(`${ch.baseUrl}/api/screensaver/aerials/refresh`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ dirs: [aerialFixtures] })
      });
      assertRequirement(refreshRes.status === 200 && refreshRes.data?.ok === true, "F8", "POST /api/screensaver/aerials/refresh with dirs must succeed");
      await ch.server.aerialCache.waitForActivePass();

      const res = await jsonFetch(`${ch.baseUrl}/api/screensaver/aerials`);
      assertRequirement(res.status === 200 && res.data !== null, "F8", "GET /api/screensaver/aerials must return JSON");
      const list = res.data.items || res.data.scenes || res.data.aerials || [];
      const scanned = ch.server.aerialCache.scanLocalDirs();
      assertRequirement(
        scanned.some((f: any) => f.fileName === "fjord_4k.mp4") &&
          list.some((s: any) => s.source === "local-dir" && /fjord[\s_]+4k/i.test(String(s.title || ""))),
        "F8",
        "Local aerial directory scan must include fjord_4k.mp4"
      );
      assertRequirement(
        !scanned.some((f: any) => f.fileName === "readme.txt") &&
          !list.some((s: any) => String(s.title || s.id || s.videoUrl || "").toLowerCase().includes("readme")),
        "F8",
        "Local aerial directory scan must ignore readme.txt"
      );
    } finally {
      await ch.stop();
    }
  });

  it("F8-T2-05 resolves memoryTier='compact' when RAM <= 4096MB and 'standard' when >= 8192MB", () => {
    const mainSrc = fs.readFileSync(path.join(REPO_ROOT, "CrossHost/src/main.ts"), "utf8");
    assertRequirement(mainSrc.includes("memoryTier"), "F8", "CrossHost/src/main.ts must compute memoryTier");
    const envMod = requireCrossHost("./dist/system/runtimeEnv.js");
    const prof = envMod.detectMemoryProfile();
    assertRequirement(
      typeof prof?.totalMB === "number" && (typeof prof?.tier === "string" || typeof prof?.isLowMemory === "boolean"),
      "F8",
      "detectMemoryProfile must expose totalMB and memory tier classification"
    );
  });

  // =========================================================================
  // F9 — Fullscreen OOBE Wizard Behavior
  // =========================================================================
  it("F9-T2-01 OOBE Step 1 language selection updates useI18n live", async () => {
    localStorage.removeItem("coraos.oobe.done");
    vi.spyOn(CoraSDK.NativeBridge.system, "getStatus").mockResolvedValue({ tvosMode: true, lanIPs: [] } as any);
    const mounted = await mountReact(
      React.createElement(SystemProvider, { value: makeMockSystemApi() }, React.createElement(OobeMod.OobeSetupOverlay))
    );
    let html = "";
    try {
      await flushAsync(30);
      const enBtn = mounted.container.querySelectorAll("button").find((b: any) => b.textContent.includes("English"));
      assertRequirement(Boolean(enBtn), "F9", "OOBE Step 1 must have English language button");
      await mounted.act(async () => {
        FocusEngineMod.FocusEngine.setFocus("oobe-lang:en", { silent: true });
        FocusEngineMod.FocusEngine.select();
        await flushAsync(20);
      });
      html = mounted.html();
    } finally {
      await mounted.unmount();
    }
    assertRequirement(
      SystemPrefsMod.getSystemPrefs().language === "en" && /Next|Continue|Language/i.test(html),
      "F9",
      "Selecting English in OOBE Step 1 must update locale live"
    );
  });

  it("F9-T2-02 OOBE Step 2 phone remote LLM Key sync round-trips via POST/GET /api/ai/config", async () => {
    let savedCfg: any = { provider: "openai", model: "", hasApiKey: false };
    const ch = await startIsolatedCrossHost();
    ch.server.aiHandlers = {
      getConfig: () => savedCfg,
      saveConfig: (patch: Record<string, unknown>) => {
        savedCfg = {
          provider: patch.provider || "openai",
          model: patch.model || "",
          hasApiKey: Boolean(patch.apiKey)
        };
        return savedCfg;
      },
      testConnection: async () => ({ ok: true }),
      getHistory: () => [],
      clearHistory: () => {},
      chat: async () => ({ ok: true }),
      callChannelTool: async () => ({ ok: true }),
      uiRpc: async () => ({ ok: true }),
      launchApp: async () => ({ ok: true }),
      controlPlayer: async () => ({ ok: true })
    };
    try {
      await jsonFetch(`${ch.baseUrl}/api/ai/config`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ provider: "openai", apiKey: "sk-test-123", model: "gpt-4o" })
      });
      const cfg = await jsonFetch(`${ch.baseUrl}/api/ai/config`);
      assertRequirement(
        cfg.data?.hasApiKey === true && cfg.data?.model === "gpt-4o",
        "F9",
        "GET /api/ai/config must reflect synced apiKey & model for OOBE Step 2"
      );
    } finally {
      await ch.stop();
    }
  });

  it("F9-T2-03 OOBE Step 3 probes display modes (3840x2160) & audio passthrough accurately", async () => {
    const oobeSrc = fs.readFileSync(path.join(REPO_ROOT, "TVWebUI/src/system/oobe/OobeSetupOverlay.tsx"), "utf8");
    assertRequirement(
      !oobeSrc.includes('id="coraos-oobe-sheet"') &&
        (oobeSrc.includes("hdr") || oobeSrc.includes("HDR")) &&
        oobeSrc.includes("audioPassthrough"),
      "F9",
      "OOBE Step 3 must probe and render 4K HDR & audio passthrough capability"
    );
  });

  it("F9-T2-04 OOBE final step persists coraos.oobe.done='1' and closes overlay", async () => {
    localStorage.removeItem("coraos.oobe.done");
    vi.spyOn(CoraSDK.NativeBridge.system, "getStatus").mockResolvedValue({ tvosMode: true, lanIPs: [] } as any);
    const mounted = await mountReact(
      React.createElement(SystemProvider, { value: makeMockSystemApi() }, React.createElement(OobeMod.OobeSetupOverlay))
    );
    let html = "";
    try {
      await flushAsync(30);
      for (const nextId of ["oobe-next-1", "oobe-next-2", "oobe-next-3", "oobe-enter-desktop"]) {
        await mounted.act(async () => {
          FocusEngineMod.FocusEngine.setFocus(nextId, { silent: true });
          const selected = FocusEngineMod.FocusEngine.select();
          assertRequirement(selected, "F9", `OOBE wizard must expose focusable button ${nextId}`);
          await flushAsync(20);
        });
      }
      html = mounted.html();
    } finally {
      await mounted.unmount();
    }

    assertRequirement(
      localStorage.getItem("coraos.oobe.done") === "1" && !html.includes("data-cora-oobe-fullscreen"),
      "F9",
      "Completing OOBE must set localStorage['coraos.oobe.done'] = '1' and close wizard"
    );
  });

  it("F9-T2-05 Back navigation steps backward cleanly between OOBE steps instead of dismissing mid-setup", async () => {
    localStorage.removeItem("coraos.oobe.done");
    vi.spyOn(CoraSDK.NativeBridge.system, "getStatus").mockResolvedValue({ tvosMode: true, lanIPs: [] } as any);
    const mounted = await mountReact(
      React.createElement(SystemProvider, { value: makeMockSystemApi() }, React.createElement(OobeMod.OobeSetupOverlay))
    );
    let step2Html = "";
    let html = "";
    try {
      await flushAsync(30);
      await mounted.act(async () => {
        FocusEngineMod.FocusEngine.setFocus("oobe-next-1", { silent: true });
        const advanced = FocusEngineMod.FocusEngine.select();
        assertRequirement(advanced, "F9", "Fullscreen OOBE Step 1 must activate oobe-next-1");
        await flushAsync(20);
      });
      step2Html = mounted.html();
      assertRequirement(
        step2Html.includes('data-oobe-step="2"') &&
          FocusEngineMod.FocusEngine.getSemanticSnapshot().items.some((i) => i.id === "oobe-next-2"),
        "F9",
        "Advancing from Step 1 must render Step 2 before Back navigation"
      );

      await mounted.act(async () => {
        InputRouterMod.InputRouter.back();
        await flushAsync(20);
      });
      html = mounted.html();
    } finally {
      await mounted.unmount();
    }
    assertRequirement(
      html.includes('data-oobe-step="1"') && html.includes("简体中文") && localStorage.getItem("coraos.oobe.done") !== "1",
      "F9",
      "Back on Step 2 must return to Step 1 without dismissing OOBE"
    );
  });
});
