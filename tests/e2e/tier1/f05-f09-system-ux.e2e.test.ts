import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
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
import { SystemProvider, type SystemApi } from "../../../TVWebUI/src/system/apps/AppManager";
import * as ControlCenterMod from "../../../TVWebUI/src/system/control-center/ControlCenter";
import * as InputRouterMod from "../../../TVWebUI/src/system/input/InputRouter";
import * as FocusEngineMod from "../../../TVWebUI/src/system/focus/FocusEngine";
import * as AppLayoutMod from "../../../TVWebUI/src/system/apps/appLayout";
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
import { feedCecLines } from "../harness/fakeCec.mjs";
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
      id: "tv-settings",
      tier: "system" as const,
      category: "系统",
      kind: "react" as const,
      name: "系统设置",
      description: "Settings",
      tint: "#333",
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

function runRemoteWebHarness() {
  const html = fs.readFileSync(path.join(REPO_ROOT, "RemoteWeb", "index.html"), "utf8");
  const js = fs.readFileSync(path.join(REPO_ROOT, "RemoteWeb", "app.js"), "utf8");

  const sentCommands: any[] = [];
  const wsInstances: any[] = [];

  class FakeElement {
    id = "";
    dataset: Record<string, string> = {};
    private classSet = new Set<string>();
    classList = {
      add: (...cs: string[]) => cs.forEach((c) => this.classSet.add(c)),
      remove: (...cs: string[]) => cs.forEach((c) => this.classSet.delete(c)),
      toggle: (c: string, force?: boolean) => {
        if (force === undefined) {
          if (this.classSet.has(c)) {
            this.classSet.delete(c);
            return false;
          }
          this.classSet.add(c);
          return true;
        }
        if (force) this.classSet.add(c);
        else this.classSet.delete(c);
        return Boolean(force);
      },
      contains: (c: string) => this.classSet.has(c)
    };
    value = "";
    type = "text";
    placeholder = "";
    textContent = "";
    innerHTML = "";
    style: Record<string, string> = {};
    listeners = new Map<string, Set<Function>>();
    children: any[] = [];
    parentElement: any = null;
    constructor(tag = "div", id = "", attrs: Record<string, string> = {}) {
      this.id = id;
      for (const [k, v] of Object.entries(attrs)) {
        if (k.startsWith("data-")) {
          const dk = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
          this.dataset[dk] = v;
        }
      }
    }
    addEventListener(type: string, fn: Function) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type)!.add(fn);
    }
    removeEventListener(type: string, fn: Function) {
      this.listeners.get(type)?.delete(fn);
    }
    dispatch(type: string, ev: any = {}) {
      const e = { type, preventDefault() {}, stopPropagation() {}, target: this, currentTarget: this, ...ev };
      for (const fn of this.listeners.get(type) || []) fn(e);
    }
    setAttribute() {}
    getAttribute() { return null; }
    focus() { doc.activeElement = this; }
    blur() { if (doc.activeElement === this) doc.activeElement = null; }
    querySelectorAll() { return []; }
    querySelector() { return null; }
    closest() { return null; }
    appendChild(c: any) { this.children.push(c); return c; }
    getBoundingClientRect() { return { left: 0, top: 0, width: 200, height: 200 }; }
  }

  const byId = new Map<string, FakeElement>();
  const dataCmdButtons: FakeElement[] = [];

  for (const m of html.matchAll(/id="([^"]+)"/g)) {
    byId.set(m[1], new FakeElement("div", m[1]));
  }
  for (const m of html.matchAll(/data-cmd="([^"]+)"/g)) {
    const el = new FakeElement("button", "", { "data-cmd": m[1] });
    dataCmdButtons.push(el);
  }
  for (const id of ["search-sheet", "search-input", "search-sheet-title", "btn-search-submit", "btn-type-mac", "btn-open-url", "search-form"]) {
    if (!byId.has(id)) byId.set(id, new FakeElement("div", id));
  }

  const doc: any = {
    activeElement: null,
    documentElement: new FakeElement("html"),
    body: new FakeElement("body"),
    getElementById(id: string) {
      return byId.get(id) || null;
    },
    querySelectorAll(sel: string) {
      if (sel === "[data-cmd]") return dataCmdButtons;
      return [];
    },
    querySelector() { return null; },
    createElement(tag: string) { return new FakeElement(tag); },
    addEventListener() {},
    removeEventListener() {}
  };

  class MockWS {
    static OPEN = 1;
    readyState = 1;
    listeners = new Map<string, Set<Function>>();
    onopen: Function | null = null;
    onmessage: Function | null = null;
    onclose: Function | null = null;
    onerror: Function | null = null;
    constructor(public url: string) {
      wsInstances.push(this);
      setTimeout(() => {
        this.onopen?.({});
        for (const fn of this.listeners.get("open") || []) fn({});
      }, 0);
    }
    addEventListener(t: string, fn: Function) {
      if (!this.listeners.has(t)) this.listeners.set(t, new Set());
      this.listeners.get(t)!.add(fn);
    }
    send(raw: string) {
      sentCommands.push(JSON.parse(raw));
    }
    close() { this.readyState = 3; }
    receive(payload: unknown) {
      const ev = { data: JSON.stringify(payload) };
      this.onmessage?.(ev);
      for (const fn of this.listeners.get("message") || []) fn(ev);
    }
  }

  const win: any = {
    location: { protocol: "http:", host: "127.0.0.1:19999", origin: "http://127.0.0.1:19999", search: "" },
    navigator: { vibrate: () => false, userAgent: "iPhone" },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    WebSocket: MockWS,
    fetch: async () => ({ ok: true, json: async () => ({}) }),
    addEventListener() {},
    removeEventListener() {},
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    document: doc
  };

  const sandbox: any = {
    window: win,
    document: doc,
    navigator: win.navigator,
    localStorage: win.localStorage,
    location: win.location,
    WebSocket: MockWS,
    fetch: win.fetch,
    URL,
    URLSearchParams,
    AbortController: globalThis.AbortController,
    performance: globalThis.performance,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    console,
    Date,
    Math,
    JSON
  };
  sandbox.window.performance = globalThis.performance;
  sandbox.window.AbortController = globalThis.AbortController;
  sandbox.globalThis = sandbox;
  vm.runInNewContext(js, sandbox);

  return { sentCommands, dataCmdButtons, byId, wsInstances };
}

describe("Tier 1 System UX", () => {
  let dom: ReturnType<typeof setupFakeDom> | null = null;
  let host: ReturnType<typeof installMockCoraHost> | null = null;

  beforeEach(() => {
    dom = setupFakeDom();
    host = installMockCoraHost();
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
  // F5 — Control Center Audio Output Switcher
  // =========================================================================
  it("F5-T1-01 renders audio output selector section in ControlCenter alongside Bento tiles", async () => {
    vi.spyOn(CoraSDK.NativeBridge.system, "getStatus").mockResolvedValue({
      audioDevices: [
        { id: "auto", name: "默认", active: true },
        { id: "alsa/hdmi:0", name: "HDMI AVR", active: false }
      ],
      volume: 50,
      isMuted: false
    } as any);

    const api = makeMockSystemApi({ controlCenterOpen: true });
    const mounted = await mountReact(
      React.createElement(SystemProvider, { value: api }, React.createElement(ControlCenterMod.ControlCenter))
    );
    await flushAsync(20);
    const html = mounted.html();
    await mounted.unmount();

    assertRequirement(
      html.includes("cc-bento") && (html.includes("音频输出") || html.includes("cc-audio") || html.includes("HDMI AVR")),
      "F5",
      "ControlCenter must render audio output selector alongside Bento tiles"
    );
  });

  it("F5-T1-02 renders HDMI, AVR, and Bluetooth audio device labels without raw emojis", async () => {
    vi.spyOn(CoraSDK.NativeBridge.system, "getStatus").mockResolvedValue({
      audioDevices: [
        { id: "alsa/hdmi:0", name: "HDMI TV", active: false },
        { id: "coreaudio/AVR", name: "Denon AVR", active: true },
        { id: "bt/AirPods", name: "AirPods Pro", active: false }
      ],
      volume: 45,
      isMuted: false
    } as any);

    const StatefulControlCenter: React.FC = () => {
      const [open, setOpen] = React.useState(true);
      const api = React.useMemo(
        () => makeMockSystemApi({ controlCenterOpen: open, setControlCenterOpen: setOpen }),
        [open]
      );
      return React.createElement(SystemProvider, { value: api }, React.createElement(ControlCenterMod.ControlCenter));
    };

    const mounted = await mountReact(React.createElement(StatefulControlCenter));
    try {
      await mounted.act(async () => {
        await flushAsync(20);
      });
      const tileHtml = mounted.html();
      assertRequirement(
        tileHtml.includes("cc-tile") && tileHtml.includes("Denon AVR"),
        "F5",
        "ControlCenter audio tile must display active device name (Denon AVR)"
      );

      await mounted.act(async () => {
        FocusEngineMod.FocusEngine.setFocus("cc-tile-audio-output", { silent: true });
        FocusEngineMod.FocusEngine.select();
        await flushAsync(20);
      });
      const html = mounted.html();

      assertRequirement(
        html.includes("tv-sheet") &&
          html.includes("HDMI TV") &&
          html.includes("Denon AVR") &&
          html.includes("AirPods Pro"),
        "F5",
        "ControlCenter audio sheet must display HDMI, AVR, and Bluetooth audio device names"
      );
      assertRequirement(!/[\u{1F300}-\u{1FAFF}]/u.test(html), "F5", "Audio output list must not contain raw emoji icons");
    } finally {
      await mounted.unmount();
    }
  });

  it("F5-T1-03 CrossHost POST /api/system/audio-device delegates selected id cleanly", async () => {
    const selected: string[] = [];
    const ch = await startIsolatedCrossHost({
      systemHandlers: {
        getStatus: () => ({}),
        setAudioPassthrough: () => ({ ok: true, audioPassthrough: false }),
        selectAudioDevice: async (id: string) => {
          selected.push(id);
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
      const res = await jsonFetch(`${ch.baseUrl}/api/system/audio-device`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: "alsa/hdmi:CARD=PCH,DEV=0" })
      });
      assertRequirement(res.status === 200 && res.data?.ok === true, "F5", "POST /api/system/audio-device must return 200 { ok: true }");
      assertRequirement(selected[0] === "alsa/hdmi:CARD=PCH,DEV=0", "F5", "selectAudioDevice handler must receive exact device id");
    } finally {
      await ch.stop();
    }
  });

  it("F5-T1-04 NativeBridge.system.selectAudioDevice posts JSON { id } to /api/system/audio-device", async () => {
    const sys = CoraSDK.NativeBridge?.system as Record<string, any>;
    assertRequirement(typeof sys?.selectAudioDevice === "function", "F5", "NativeBridge.system.selectAudioDevice must be exported");
    const fetchSpy = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ ok: true })
    });
    vi.stubGlobal("fetch", fetchSpy);

    const res = await sys.selectAudioDevice("coreaudio/AirPods");
    assertRequirement(res?.ok === true, "F5", "NativeBridge.system.selectAudioDevice must resolve { ok: true }");
    assertRequirement(
      fetchSpy.mock.calls.some(([url, init]) =>
        String(url).includes("/api/system/audio-device") &&
        init?.method === "POST" &&
        String(init?.body).includes("coreaudio/AirPods")
      ),
      "F5",
      "selectAudioDevice must POST { id } to /api/system/audio-device"
    );
  });

  it("F5-T1-05 ControlCenter renders gracefully with empty audioDevices list", async () => {
    vi.spyOn(CoraSDK.NativeBridge.system, "getStatus").mockResolvedValue({
      audioDevices: [],
      volume: 50,
      isMuted: false
    } as any);

    const api = makeMockSystemApi({ controlCenterOpen: true });
    const mounted = await mountReact(
      React.createElement(SystemProvider, { value: api }, React.createElement(ControlCenterMod.ControlCenter))
    );
    await flushAsync(20);
    const html = mounted.html();
    await mounted.unmount();

    assertRequirement(html.includes("cc-panel"), "F5", "ControlCenter must render cleanly when audioDevices is empty");
  });

  // =========================================================================
  // F6 — Unified Gestures & Right-Edge Volume HUD
  // =========================================================================
  it("F6-T1-01 RemoteWeb maps Home short-tap=home, double-tap=multitask, long-press=control_center", () => {
    vi.useFakeTimers();
    const { sentCommands, dataCmdButtons } = runRemoteWebHarness();
    const homeBtn = dataCmdButtons.find((b) => b.dataset.cmd === "home");
    assertRequirement(Boolean(homeBtn), "F6", "RemoteWeb must expose [data-cmd='home']");

    // Long press (>= 500ms) -> control_center
    homeBtn!.dispatch("pointerdown");
    vi.advanceTimersByTime(520);
    homeBtn!.dispatch("pointerup");
    homeBtn!.dispatch("click");
    assertRequirement(
      sentCommands.some((c) => c.type === "control_center"),
      "F6",
      "RemoteWeb long-press Home must send { type: 'control_center' } (not multitask)"
    );

    sentCommands.length = 0;
    // Short tap -> home; rapid second tap (<380ms) -> multitask
    homeBtn!.dispatch("click");
    assertRequirement(sentCommands[0]?.type === "home", "F6", "RemoteWeb single-tap Home must send { type: 'home' }");
    vi.advanceTimersByTime(150);
    homeBtn!.dispatch("click");
    assertRequirement(
      sentCommands[1]?.type === "multitask" && sentCommands[1]?.action === "toggle",
      "F6",
      "RemoteWeb double-tap Home (<380ms) must send { type: 'multitask', action: 'toggle' }"
    );
  });

  it("F6-T1-02 RemoteWeb maps Back long-press to home:force_quit and short click to nav:back", () => {
    vi.useFakeTimers();
    const { sentCommands, dataCmdButtons } = runRemoteWebHarness();
    const backBtn = dataCmdButtons.find((b) => b.dataset.cmd === "back");
    assertRequirement(Boolean(backBtn), "F6", "RemoteWeb must expose [data-cmd='back']");

    backBtn!.dispatch("click");
    assertRequirement(
      sentCommands[0]?.type === "nav" && sentCommands[0]?.key === "back",
      "F6",
      "RemoteWeb short Back click must send { type: 'nav', key: 'back' }"
    );

    sentCommands.length = 0;
    backBtn!.dispatch("pointerdown");
    vi.advanceTimersByTime(520);
    backBtn!.dispatch("pointerup");
    backBtn!.dispatch("click");
    assertRequirement(
      sentCommands[0]?.type === "home" && sentCommands[0]?.action === "force_quit",
      "F6",
      "RemoteWeb long-press Back (>=500ms) must send { type: 'home', action: 'force_quit' }"
    );
  });

  it("F6-T1-03 CecBridge parses root menu, home, volume up/down, mute, and exit lines", () => {
    const { CecBridge } = requireCrossHost("./dist/system/cecBridge.js");
    const cec = new CecBridge();
    const emitted: any[] = [];
    cec.onCommand = (cmd: any) => emitted.push(cmd);

    feedCecLines(cec, [
      "key pressed: root menu",
      "key released: root menu (duration:650)",
      "key pressed: setup menu",
      "key pressed: home",
      "key pressed: volume up",
      "key pressed: volume down",
      "key pressed: mute",
      "key pressed: exit"
    ]);

    assertRequirement(
      emitted.some((c) => c.type === "control_center"),
      "F6",
      "CecBridge must map long 'root menu' / 'setup menu' to control_center command"
    );
    assertRequirement(
      emitted.some((c) => c.type === "home"),
      "F6",
      "CecBridge must map 'home' to home command"
    );
    assertRequirement(
      emitted.some((c) => c.type === "audio" && c.action === "volume_up") &&
        emitted.some((c) => c.type === "audio" && c.action === "volume_down") &&
        emitted.some((c) => c.type === "audio" && c.action === "mute"),
      "F6",
      "CecBridge must map volume up/down/mute to audio commands"
    );
    assertRequirement(
      emitted.some((c) => c.type === "nav" && c.key === "back"),
      "F6",
      "CecBridge must map exit to nav:back"
    );
  });

  it("F6-T1-04 InputRouter handles Escape short/long, shortcut keys, and Home key short/double/long", () => {
    vi.useFakeTimers();
    const cmds: any[] = [];
    let homeCalls = 0;
    let backCalls = 0;
    InputRouterMod.InputRouter.setSystemHandlers({
      home: () => {
        homeCalls += 1;
      },
      back: () => {
        backCalls += 1;
      },
      command: (cmd) => {
        cmds.push(cmd);
        return false;
      }
    });
    const uninstall = InputRouterMod.installKeyboard();
    try {
      const fire = (type: "keydown" | "keyup", key: string) => {
        dom!.window.dispatchEvent(new KeyboardEvent(type, { key }));
      };
      fire("keydown", "F8");
      fire("keydown", "F9");
      fire("keydown", "Escape");
      vi.advanceTimersByTime(100);
      fire("keyup", "Escape");
      fire("keydown", "Escape");
      vi.advanceTimersByTime(620);
      fire("keyup", "Escape");

      assertRequirement(cmds.some((c) => c.type === "control_center" && c.action === "toggle"), "F6", "F8 must toggle control_center");
      assertRequirement(cmds.some((c) => c.type === "multitask" && c.action === "toggle"), "F6", "F9 must toggle multitask");
      assertRequirement(backCalls >= 1, "F6", "Short Escape must trigger nav:back");
      assertRequirement(cmds.some((c) => c.type === "home" && c.action === "force_quit"), "F6", "Long Escape >=580ms must dispatch home:force_quit");

      cmds.length = 0;
      homeCalls = 0;
      fire("keydown", "Home");
      vi.advanceTimersByTime(100);
      fire("keyup", "Home");
      assertRequirement(
        homeCalls >= 1 || cmds.some((c) => c.type === "home"),
        "F6",
        "Home key short press must dispatch home"
      );
    } finally {
      uninstall();
    }
  });

  it("F6-T1-05 renders right-edge thin glass vertical Volume HUD without emoji when volume changes", async () => {
    vi.stubGlobal("fetch", async () => ({ ok: true, json: async () => ({ apps: [], prefs: {} }) }));
    const emptyApps: any[] = [];
    const mounted = await mountReact(
      React.createElement(SystemRootMod.SystemRoot, { systemApps: emptyApps, devExternalApps: emptyApps })
    );
    let html = "";
    try {
      await mounted.act(async () => {
        host!.emit("remote", { type: "audio", action: "volume_up", value: 65 });
        await flushAsync(20);
      });
      html = mounted.html();
    } finally {
      await mounted.unmount();
    }

    assertRequirement(
      html.includes("volume-hud") || html.includes("data-cora-volume-hud"),
      "F6",
      "Volume event must render right-edge Volume HUD (.volume-hud / [data-cora-volume-hud])"
    );
    assertRequirement(
      html.includes("glass-thin") || html.includes("glass-regular"),
      "F6",
      "Volume HUD must use Cinema Noir glass surface (.glass-thin or .glass-regular)"
    );
  });

  // =========================================================================
  // F7 — HomeScreen Folders & Long-Press Menu
  // =========================================================================
  it("F7-T1-01 preserves flat homeAppOrder compatibility while exporting folder helpers in appLayout.ts", () => {
    const layout = AppLayoutMod as Record<string, any>;
    const items = [{ id: "a" }, { id: "b" }, { id: "c" }];
    const ordered = layout.applyCustomAppOrder(items, ["c", "a"]);
    assertRequirement(
      ordered.map((x: any) => x.id).join(",") === "c,a,b",
      "F7",
      "applyCustomAppOrder must preserve flat order compatibility"
    );
    assertRequirement(
      typeof (layout.createFolder || layout.createFolderWithApp) === "function",
      "F7",
      "appLayout.ts must export createFolder / createFolderWithApp"
    );
    assertRequirement(typeof layout.moveAppToFolder === "function", "F7", "appLayout.ts must export moveAppToFolder");
    assertRequirement(typeof layout.removeAppFromFolder === "function", "F7", "appLayout.ts must export removeAppFromFolder");
  });

  it("F7-T1-02 renders long-press glass context menu on HomeScreen AppIcon with Move, Folder, and Uninstall options", async () => {
    const api = makeMockSystemApi();
    const mounted = await mountReact(
      React.createElement(SystemProvider, { value: api }, React.createElement(HomeScreenMod.HomeScreen, { paused: false }))
    );
    await mounted.act(async () => {
      FocusEngineMod.FocusEngine.setFocus("icon:bilibili", { silent: true });
      FocusEngineMod.FocusEngine.longPress();
      await flushAsync(20);
    });
    const html = mounted.html();
    await mounted.unmount();

    assertRequirement(html.includes("移动位置"), "F7", "Long-press context menu must include 移动位置");
    assertRequirement(
      html.includes("新建文件夹") || html.includes("移入文件夹"),
      "F7",
      "Long-press context menu must include 新建文件夹 / 移入文件夹"
    );
    assertRequirement(html.includes("卸载"), "F7", "Long-press context menu on external app must include 卸载");
  });

  it("F7-T1-03 renders 5:3 folder thumbnail grid preview for folders on HomeScreen", async () => {
    const SystemPrefs = await import("../../../TVWebUI/src/system/prefs/systemPrefs");
    (SystemPrefs.updateSystemPrefs as any)(
      {
        homeFolders: [{ id: "f-media", name: "影音", appIds: ["bilibili", "qqvideo", "nas-cinema", "tv-settings"] }]
      },
      { syncHost: false }
    );
    const api = makeMockSystemApi();
    const mounted = await mountReact(
      React.createElement(SystemProvider, { value: api }, React.createElement(HomeScreenMod.HomeScreen, { paused: false }))
    );
    await flushAsync(20);
    const html = mounted.html();
    await mounted.unmount();

    assertRequirement(
      (html.includes("folder") || html.includes("app-folder")) &&
        html.includes("app-icon") &&
        (html.includes("folder-grid") || html.includes("folder-preview")),
      "F7",
      "HomeScreen must render 5:3 folder card with mini-grid member preview"
    );
  });

  it("F7-T1-04 renders folder glass expansion overlay when opening a folder item", async () => {
    const SystemPrefs = await import("../../../TVWebUI/src/system/prefs/systemPrefs");
    (SystemPrefs.updateSystemPrefs as any)(
      {
        homeFolders: [{ id: "f-media", name: "影音合集", appIds: ["bilibili", "qqvideo"] }]
      },
      { syncHost: false }
    );
    const api = makeMockSystemApi();
    const mounted = await mountReact(
      React.createElement(SystemProvider, { value: api }, React.createElement(HomeScreenMod.HomeScreen, { paused: false }))
    );
    await mounted.act(async () => {
      FocusEngineMod.FocusEngine.setFocus("icon:f-media", { silent: true });
      FocusEngineMod.FocusEngine.select();
      await flushAsync(20);
    });
    const html = mounted.html();
    await mounted.unmount();

    assertRequirement(
      html.includes("影音合集") && (html.includes("folder-overlay") || html.includes("folder-modal")),
      "F7",
      "Opening a folder must render glass expansion overlay with folder title"
    );
  });

  it("F7-T1-05 prevents uninstalling system apps in HomeScreen long-press context menu", async () => {
    const deleteSpy = vi.fn(async () => {});
    const api = makeMockSystemApi({ deleteExternalApp: deleteSpy });
    const mounted = await mountReact(
      React.createElement(SystemProvider, { value: api }, React.createElement(HomeScreenMod.HomeScreen, { paused: false }))
    );
    await mounted.act(async () => {
      FocusEngineMod.FocusEngine.setFocus("icon:nas-cinema", { silent: true });
      FocusEngineMod.FocusEngine.longPress();
      await flushAsync(20);
    });
    const html = mounted.html();
    await mounted.unmount();

    assertRequirement(html.includes("移动位置"), "F7", "System app context menu should still render");
    assertRequirement(
      !html.includes(">卸载<") || html.includes("disabled"),
      "F7",
      "System app context menu must omit or disable 卸载"
    );
    assertRequirement(deleteSpy.mock.calls.length === 0, "F7", "deleteExternalApp must not be invoked for system app");
  });

  // =========================================================================
  // F8 — 4K Aerial Video Screensaver
  // =========================================================================
  it("F8-T1-01 CrossHost status handler contract exposes memoryTier ('standard' | 'compact')", () => {
    const mainTs = fs.readFileSync(path.join(REPO_ROOT, "CrossHost", "src", "main.ts"), "utf8");
    assertRequirement(
      mainTs.includes("memoryTier"),
      "F8",
      "CrossHost/src/main.ts getStatus() must expose memoryTier: 'standard' | 'compact'"
    );
  });

  it("F8-T1-02 CrossHost exposes aerial screensaver catalog JSON endpoint", async () => {
    const ch = await startIsolatedCrossHost();
    try {
      const r1 = await jsonFetch(`${ch.baseUrl}/api/system/aerials`);
      const r2 = r1.data ? r1 : await jsonFetch(`${ch.baseUrl}/api/screensaver/aerials`);
      assertRequirement(
        r2.status === 200 && r2.data !== null && Array.isArray(r2.data.scenes || r2.data.aerials || r2.data.items),
        "F8",
        "CrossHost must expose GET /api/system/aerials (or /api/screensaver/aerials) returning JSON scene list"
      );
    } finally {
      await ch.stop();
    }
  });

  it("F8-T1-03 ScreensaverOverlay renders <video> in standard memoryTier with bottom-left caption", async () => {
    vi.spyOn(CoraSDK.NativeBridge.system, "getStatus").mockResolvedValue({
      memoryTier: "standard"
    } as any);
    vi.stubGlobal("fetch", async (url: string) => {
      if (String(url).includes("aerial")) {
        return {
          ok: true,
          json: async () => ({
            ok: true,
            memoryTier: "standard",
            networkOnline: true,
            lowBandwidthHint: false,
            items: [
              { id: "iceland", kicker: "AERIAL · ICELAND", title: "冰岛峡湾", videoUrl: "http://127.0.0.1:9999/aerial.mp4", cached: true }
            ]
          })
        };
      }
      return { ok: true, json: async () => ({}) };
    });

    const mounted = await mountReact(
      React.createElement(ScreensaverMod.ScreensaverOverlay, { phase: "home" })
    );
    await mounted.act(async () => {
      CoraSDK.triggerScreensaverNow();
      await flushAsync(30);
    });
    const html = mounted.html();
    await mounted.unmount();

    assertRequirement(html.includes("<video"), "F8", "Standard mode ScreensaverOverlay must render <video> element");
    assertRequirement(html.includes("tv-ss-caption-wrap"), "F8", "ScreensaverOverlay must render bottom-left caption");
  });

  it("F8-T1-04 ScreensaverOverlay falls back to illustration with zero <video> in compact (<=4GB) tier", async () => {
    vi.spyOn(CoraSDK.NativeBridge.system, "getStatus").mockResolvedValue({
      memoryTier: "compact"
    } as any);

    const mounted = await mountReact(
      React.createElement(ScreensaverMod.ScreensaverOverlay, { phase: "home" })
    );
    await mounted.act(async () => {
      CoraSDK.triggerScreensaverNow();
      await flushAsync(30);
    });
    const html = mounted.html();
    await mounted.unmount();

    assertRequirement(!html.includes("<video"), "F8", "Compact memoryTier must NOT mount <video> element");
    assertRequirement(html.includes("<img") || html.includes("tv-ss-backdrop"), "F8", "Compact memoryTier must render lightweight illustration fallback");
  });

  it("F8-T1-05 ScreensaverOverlay gracefully falls back to illustration on video error/weak network", async () => {
    vi.spyOn(CoraSDK.NativeBridge.system, "getStatus").mockResolvedValue({
      memoryTier: "standard"
    } as any);

    const mounted = await mountReact(
      React.createElement(ScreensaverMod.ScreensaverOverlay, { phase: "home" })
    );
    await mounted.act(async () => {
      CoraSDK.triggerScreensaverNow();
      await flushAsync(30);
    });
    const videoEl = mounted.container.querySelector("video");
    if (videoEl) {
      await mounted.act(async () => {
        videoEl.dispatchEvent({ type: "error" });
        await flushAsync(20);
      });
    }
    const html = mounted.html();
    await mounted.unmount();

    assertRequirement(
      html.includes("tv-screensaver") && !html.includes("<video"),
      "F8",
      "ScreensaverOverlay must fall back to illustration without <video> when video errors"
    );
  });

  // =========================================================================
  // F9 — Fullscreen OOBE Wizard
  // =========================================================================
  it("F9-T1-01 OobeSetupOverlay renders fullscreen wizard container instead of small coraos-oobe-sheet", async () => {
    localStorage.removeItem("coraos.oobe.done");
    vi.spyOn(CoraSDK.NativeBridge.system, "getStatus").mockResolvedValue({
      tvosMode: true,
      lanIPs: [],
      hostname: "CoraOS"
    } as any);

    const api = makeMockSystemApi();
    const mounted = await mountReact(
      React.createElement(SystemProvider, { value: api }, React.createElement(OobeMod.OobeSetupOverlay))
    );
    await flushAsync(30);
    const html = mounted.html();
    await mounted.unmount();

    assertRequirement(
      html.includes("data-cora-oobe-fullscreen") || html.includes("oobe-fullscreen"),
      "F9",
      "OobeSetupOverlay must render fullscreen container"
    );
    assertRequirement(!html.includes("coraos-oobe-sheet"), "F9", "Legacy small coraos-oobe-sheet must be removed");
  });

  it("F9-T1-02 OOBE Step 1 displays language selector options (简体中文, 繁體中文, English, 日本語)", async () => {
    localStorage.removeItem("coraos.oobe.done");
    vi.spyOn(CoraSDK.NativeBridge.system, "getStatus").mockResolvedValue({
      tvosMode: true,
      lanIPs: []
    } as any);

    const api = makeMockSystemApi();
    const mounted = await mountReact(
      React.createElement(SystemProvider, { value: api }, React.createElement(OobeMod.OobeSetupOverlay))
    );
    await flushAsync(30);
    const html = mounted.html();
    await mounted.unmount();

    assertRequirement(
      html.includes("简体中文") && html.includes("繁體中文") && html.includes("English") && html.includes("日本語"),
      "F9",
      "OOBE Step 1 must display all 4 language choices"
    );
  });

  it("F9-T1-03 OOBE Step 2 renders Phone QR hotspot Wi-Fi & LLM Key sync section", async () => {
    localStorage.removeItem("coraos.oobe.done");
    vi.spyOn(CoraSDK.NativeBridge.system, "getStatus").mockResolvedValue({
      tvosMode: true,
      lanIPs: [],
      apHotspot: {
        active: true,
        ssid: "CoraOS-Setup-1234",
        password: "pass1234",
        portalUrl: "http://10.42.0.1:8765/?p=1"
      }
    } as any);

    const api = makeMockSystemApi();
    const mounted = await mountReact(
      React.createElement(SystemProvider, { value: api }, React.createElement(OobeMod.OobeSetupOverlay))
    );
    try {
      await mounted.act(async () => {
        await flushAsync(40);
      });
      // Advance from Step 1 to Step 2
      await mounted.act(async () => {
        FocusEngineMod.FocusEngine.setFocus("oobe-next-1", { silent: true });
        FocusEngineMod.FocusEngine.select();
      });
      await mounted.act(async () => {
        await flushAsync(40);
      });
      const html = mounted.html();

      assertRequirement(
        html.includes("CoraOS-Setup-1234") && html.includes("<svg"),
        "F9",
        "OOBE Step 2 must render hotspot SSID/QR SVG and phone sync step"
      );
    } finally {
      await mounted.unmount();
    }
  });

  it("F9-T1-04 OOBE Step 3 renders 4K HDR & Audio Passthrough auto-detect summary safely", async () => {
    localStorage.removeItem("coraos.oobe.done");
    vi.spyOn(CoraSDK.NativeBridge.system, "getStatus").mockResolvedValue({
      tvosMode: true,
      lanIPs: [],
      hdrSupported: true,
      hdrEnabled: true,
      mpvAvailable: true,
      audioPassthrough: true,
      audioPassthroughSupported: true
    } as any);

    const api = makeMockSystemApi();
    const mounted = await mountReact(
      React.createElement(SystemProvider, { value: api }, React.createElement(OobeMod.OobeSetupOverlay))
    );
    await flushAsync(30);
    const oobeSrc = fs.readFileSync(path.join(REPO_ROOT, "TVWebUI/src/system/oobe/OobeSetupOverlay.tsx"), "utf8");
    await mounted.unmount();

    assertRequirement(
      (oobeSrc.includes("hdr") || oobeSrc.includes("HDR")) && oobeSrc.includes("audioPassthrough"),
      "F9",
      "OOBE Step 3 must probe and display 4K HDR and audio passthrough readiness"
    );
  });

  it("F9-T1-05 OobeSetupOverlay returns empty when coraos.oobe.done='1'", async () => {
    localStorage.setItem("coraos.oobe.done", "1");
    vi.spyOn(CoraSDK.NativeBridge.system, "getStatus").mockResolvedValue({
      tvosMode: true,
      lanIPs: []
    } as any);

    const api = makeMockSystemApi();
    const mounted = await mountReact(
      React.createElement(SystemProvider, { value: api }, React.createElement(OobeMod.OobeSetupOverlay))
    );
    await flushAsync(30);
    const html = mounted.html();
    await mounted.unmount();

    assertRequirement(html === "<div></div>", "F9", "OobeSetupOverlay must not render when coraos.oobe.done === '1'");
  });
});
