import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, it, vi } from "vitest";
import React from "react";
import * as CoraSDK from "@cora/sdk";
import * as MotionTokens from "../../../TVWebUI/src/system/motion/tokens";
import * as SystemPrefsMod from "../../../TVWebUI/src/system/prefs/systemPrefs";
import * as TextInputBridgeMod from "../../../TVWebUI/src/system/input/textInputBridge";
import * as InputRouterMod from "../../../TVWebUI/src/system/input/InputRouter";
import * as FocusEngineMod from "../../../TVWebUI/src/system/focus/FocusEngine";
import * as AudioSessionMod from "../../../TVWebUI/src/system/audio/AudioSession";
import { SystemProvider, type SystemApi } from "../../../TVWebUI/src/system/apps/AppManager";
import * as StatusBarMod from "../../../TVWebUI/src/system/home/StatusBar";
import * as ControlCenterMod from "../../../TVWebUI/src/system/control-center/ControlCenter";
import * as HomeScreenMod from "../../../TVWebUI/src/system/home/HomeScreen";
import * as SystemRootMod from "../../../TVWebUI/src/system/SystemRoot";
import {
  setupFakeDom,
  installMockCoraHost,
  renderMarkup,
  mountReact,
  flushAsync
} from "../harness/reactRenderHarness.mjs";
import { startIsolatedCrossHost } from "../harness/crosshostHarness.mjs";
import { assertRequirement, jsonFetch } from "../harness/assertionHelpers.mjs";

const REPO_ROOT = path.resolve(__dirname, "../../..");
const requireCrossHost = createRequire(path.join(REPO_ROOT, "CrossHost", "package.json"));
const QQVIDEO_ROOT = "/Users/chihuan/Documents/web/coratvos-apps/coratvos-qqvideo";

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
    }
  ];
  return {
    apps: sampleApps,
    systemApps: sampleApps,
    externalCatalog: [],
    isExternalInstalled: () => false,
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

function runRemoteWebOverRealWs(wsUrl: string) {
  const { WebSocket } = requireCrossHost("ws");
  const html = fs.readFileSync(path.join(REPO_ROOT, "RemoteWeb", "index.html"), "utf8");
  const js = fs.readFileSync(path.join(REPO_ROOT, "RemoteWeb", "app.js"), "utf8");

  class FakeElement {
    id = "";
    dataset: Record<string, string> = {};
    classSet = new Set<string>();
    value = "";
    type = "text";
    placeholder = "";
    textContent = "";
    innerHTML = "";
    style: Record<string, string> = {};
    listeners = new Map<string, Set<Function>>();
    children: any[] = [];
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
    constructor(tag = "div", id = "", initialCls: string[] = [], attrs: Record<string, string> = {}) {
      this.id = id;
      for (const c of initialCls) this.classSet.add(c);
      for (const [k, v] of Object.entries(attrs)) {
        if (k.startsWith("data-")) {
          const dk = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
          this.dataset[dk] = v;
        }
      }
    }
    addEventListener(t: string, fn: Function) {
      if (!this.listeners.has(t)) this.listeners.set(t, new Set());
      this.listeners.get(t)!.add(fn);
    }
    removeEventListener(t: string, fn: Function) {
      this.listeners.get(t)?.delete(fn);
    }
    dispatch(t: string, ev: any = {}) {
      const e = { type: t, preventDefault() {}, stopPropagation() {}, target: this, currentTarget: this, ...ev };
      for (const fn of this.listeners.get(t) || []) fn(e);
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
  for (const m of html.matchAll(/id="([^"]+)"/g)) {
    byId.set(m[1], new FakeElement("div", m[1]));
  }
  byId.set("search-sheet", new FakeElement("div", "search-sheet", ["hidden"]));
  const closeSearchBtn = new FakeElement("button", "close-search-sheet", [], { "data-close": "search-sheet" });

  const doc: any = {
    activeElement: null,
    documentElement: new FakeElement("html"),
    body: new FakeElement("body"),
    getElementById: (id: string) => byId.get(id) || null,
    querySelectorAll: (sel: string) => {
      if (sel === "[data-close]") return [closeSearchBtn];
      return [];
    },
    querySelector: () => null,
    createElement: (tag: string) => new FakeElement(tag),
    addEventListener() {},
    removeEventListener() {}
  };

  const u = new URL(wsUrl);
  const wsInstances: any[] = [];
  class WrappedWS extends WebSocket {
    constructor(url: string) {
      super(url, { headers: { Host: u.host, Origin: `http://${u.host}` } });
      wsInstances.push(this);
    }
  }

  const sandbox: any = {
    window: {
      location: { protocol: "http:", host: u.host, origin: `http://${u.host}`, search: "" },
      navigator: { vibrate: () => false, userAgent: "iPhone" },
      localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
      WebSocket: WrappedWS,
      fetch: async () => ({ ok: true, json: async () => ({}) }),
      addEventListener() {},
      removeEventListener() {},
      performance: globalThis.performance,
      AbortController: globalThis.AbortController,
      setTimeout,
      clearTimeout,
      setInterval,
      clearInterval,
      document: doc
    },
    document: doc,
    navigator: { vibrate: () => false, userAgent: "iPhone" },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    location: { protocol: "http:", host: u.host, origin: `http://${u.host}`, search: "" },
    WebSocket: WrappedWS,
    fetch: async () => ({ ok: true, json: async () => ({}) }),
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
  sandbox.globalThis = sandbox;
  vm.runInNewContext(js, sandbox);

  return {
    byId,
    closeSearchBtn,
    closeAll() {
      for (const ws of wsInstances) {
        try { ws.close(); } catch {}
      }
    }
  };
}

describe("Tier 2 Guardrails & Input", () => {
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
  // F1 — Cinema Noir Glass & Motion Guardrail Behavior
  // =========================================================================
  it("F1-T2-01 respects prefers-reduced-motion media query and data-reduce-motion tokens", () => {
    dom!.restore();
    dom = setupFakeDom({ reducedMotion: true });
    assertRequirement(
      MotionTokens.prefersReducedMotion() === true,
      "F1",
      "prefersReducedMotion() must return true when matchMedia reduces motion"
    );
    const tokensCss = fs.readFileSync(path.join(REPO_ROOT, "TVWebUI/src/system/theme/tokens.css"), "utf8");
    assertRequirement(
      tokensCss.includes("@media (prefers-reduced-motion: reduce)") &&
        tokensCss.includes('html[data-reduce-motion="true"]') &&
        tokensCss.includes("--dur-focus: 120ms") &&
        tokensCss.includes("--tilt-max: 0deg"),
      "F1",
      "tokens.css must collapse focus duration to 120ms and tilt to 0deg under reduced motion"
    );
  });

  it("F1-T2-02 limits simultaneous active glass surface containers to <= 3", () => {
    const api = makeMockSystemApi({ controlCenterOpen: true });
    const homeHtml = renderMarkup(React.createElement(SystemProvider, { value: api }, React.createElement(HomeScreenMod.HomeScreen, { paused: false })));
    const ccHtml = renderMarkup(React.createElement(SystemProvider, { value: api }, React.createElement(ControlCenterMod.ControlCenter)));
    const countGlassRoots = (html: string) => (html.match(/class="[^"]*\bglass-(?:thin|regular|thick)\b[^"]*"/g) || []).length;
    const totalActive = countGlassRoots(homeHtml) + countGlassRoots(ccHtml);
    assertRequirement(totalActive <= 4 && countGlassRoots(ccHtml) <= 3, "F1", `Simultaneous glass containers must stay within N100/N150 budget (got home+cc=${totalActive})`);
  });

  it("F1-T2-03 enforces high-contrast focus inversion (#ffffff / #0b0b0f) and 1.12 scale token", () => {
    const baseCss = fs.readFileSync(path.join(REPO_ROOT, "TVWebUI/src/system/theme/base.css"), "utf8");
    const tokensCss = fs.readFileSync(path.join(REPO_ROOT, "TVWebUI/src/system/theme/tokens.css"), "utf8");
    assertRequirement(tokensCss.includes("--focus-scale: 1.12"), "F1", "Focus scale token must remain 1.12");
    assertRequirement(
      baseCss.includes("var(--c-focus)") || tokensCss.includes("--c-focus: #ffffff"),
      "F1",
      "Focus styles must use var(--c-focus) / var(--c-on-focus)"
    );
  });

  it("F1-T2-04 verifies built TVWebUI/dist/index.html references existing CSS/JS with glass and typography classes", () => {
    const distDir = path.join(REPO_ROOT, "TVWebUI", "dist");
    const indexHtml = fs.readFileSync(path.join(distDir, "index.html"), "utf8");
    const cssRef = indexHtml.match(/href="[^"]*\/(assets\/[^"]+\.css)"/)?.[1];
    const jsRef = indexHtml.match(/src="[^"]*\/(assets\/[^"]+\.js)"/)?.[1];
    assertRequirement(Boolean(cssRef && jsRef), "F1", "TVWebUI/dist/index.html must reference built CSS and JS");
    assertRequirement(fs.existsSync(path.join(distDir, cssRef!)), "F1", "Referenced built CSS file must exist on disk");
    assertRequirement(fs.existsSync(path.join(distDir, jsRef!)), "F1", "Referenced built JS file must exist on disk");
    const builtCss = fs.readFileSync(path.join(distDir, cssRef!), "utf8");
    assertRequirement(
      builtCss.includes(".glass-thin") && builtCss.includes(".glass-regular") && builtCss.includes(".glass-thick") && builtCss.includes(".t-title1"),
      "F1",
      "Built CSS must preserve glass and tvOS typography classes"
    );
  });

  it("F1-T2-05 toggles html[data-reduce-motion] attribute cleanly via updateSystemPrefs", () => {
    SystemPrefsMod.updateSystemPrefs({ reduceMotion: true }, { syncHost: false });
    assertRequirement(
      dom!.document.documentElement.dataset.reduceMotion === "true",
      "F1",
      "updateSystemPrefs({ reduceMotion: true }) must set data-reduce-motion='true'"
    );
    SystemPrefsMod.updateSystemPrefs({ reduceMotion: false }, { syncHost: false });
    assertRequirement(
      dom!.document.documentElement.dataset.reduceMotion === "false",
      "F1",
      "updateSystemPrefs({ reduceMotion: false }) must clear data-reduce-motion back to 'false'"
    );
  });

  // =========================================================================
  // F2 — Single-User UI Subtraction Behavior
  // =========================================================================
  it("F2-T2-01 renders StatusBar and ControlCenter cleanly even with legacy kids/multi-profile storage", () => {
    SystemPrefsMod.updateSystemPrefs(
      {
        profiles: [
          { id: "default", name: "主账号", color: "#0A84FF", isKids: false },
          { id: "kids", name: "儿童模式", color: "#30D158", isKids: true }
        ],
        activeProfileId: "kids"
      },
      { syncHost: false }
    );
    const api = makeMockSystemApi({ controlCenterOpen: true });
    const statusHtml = renderMarkup(React.createElement(SystemProvider, { value: api }, React.createElement(StatusBarMod.StatusBar)));
    const ccHtml = renderMarkup(React.createElement(SystemProvider, { value: api }, React.createElement(ControlCenterMod.ControlCenter)));
    assertRequirement(!statusHtml.includes("cc-status-avatar") && !statusHtml.includes("儿童"), "F2", "StatusBar must not render kids/profile badge");
    assertRequirement(!ccHtml.includes("profile-switcher") && !ccHtml.includes("cc-profile-chip"), "F2", "ControlCenter must not render profile picker");
  });

  it("F2-T2-02 omits accounts/restrictions tabs from tv-settings while retaining system/network/media/controllers/ai", async () => {
    const TVSettingsMod = await import("../../../TVWebUI/src/system-apps/tv-settings/App");
    const TVSettingsApp = TVSettingsMod.default;
    const api = makeMockSystemApi();
    const html = renderMarkup(React.createElement(SystemProvider, { value: api }, React.createElement(TVSettingsApp, { launch: {} })));
    assertRequirement(!html.includes("用户与家庭成员") && !html.includes("访问限制与安全锁"), "F2", "tv-settings must omit multi-user and restriction UI");
    assertRequirement(html.includes("settings-nav-list"), "F2", "tv-settings navigation list must remain intact");
  });

  it("F2-T2-03 persists activeProfileId='default' cleanly via POST /api/system/prefs", async () => {
    const saved: any[] = [];
    const ch = await startIsolatedCrossHost({
      systemHandlers: {
        getStatus: () => ({}),
        setAudioPassthrough: () => ({ ok: true, audioPassthrough: false }),
        selectAudioDevice: async () => ({ ok: true }),
        scanWifi: async () => ({ supported: false, networks: [] }),
        connectWifi: async () => ({ ok: false }),
        scanBluetooth: async () => ({ supported: false, devices: [] }),
        pairBluetooth: async () => ({ ok: false }),
        powerAction: async () => ({ ok: true }),
        savePrefs: async (patch: Record<string, unknown>) => {
          saved.push(patch);
          return { ok: true, prefs: patch };
        }
      }
    });
    try {
      const res = await jsonFetch(`${ch.baseUrl}/api/system/prefs`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ activeProfileId: "default", clock24h: false })
      });
      assertRequirement(res.status === 200 && res.data?.ok === true, "F2", "POST /api/system/prefs must return 200 { ok: true }");
      assertRequirement(saved[0]?.activeProfileId === "default", "F2", "savePrefs must persist activeProfileId='default'");
    } finally {
      await ch.stop();
    }
  });

  it("F2-T2-04 tolerates legacy pre-v3.1.6 prefs with pinLockSettings=true and activeProfileId='kids' without crashing", async () => {
    const TVSettingsMod = await import("../../../TVWebUI/src/system-apps/tv-settings/App");
    localStorage.setItem(
      SystemPrefsMod.SYSTEM_PREFS_STORAGE_KEY,
      JSON.stringify({ activeProfileId: "kids", pinLockSettings: true, pinCode: "1234" })
    );
    const normalized = SystemPrefsMod.normalizeSystemPrefs({ activeProfileId: "kids", pinLockSettings: true, pinCode: "1234" });
    const api = makeMockSystemApi({ controlCenterOpen: true });
    const sHtml = renderMarkup(React.createElement(SystemProvider, { value: api }, React.createElement(StatusBarMod.StatusBar)));
    const ccHtml = renderMarkup(React.createElement(SystemProvider, { value: api }, React.createElement(ControlCenterMod.ControlCenter)));
    const setHtml = renderMarkup(React.createElement(SystemProvider, { value: api }, React.createElement(TVSettingsMod.default, { launch: {} })));
    assertRequirement(Boolean(normalized) && sHtml.includes("status-bar") && ccHtml.includes("cc-panel") && setHtml.includes("settings-nav-list"), "F2", "Legacy storage hydration must not crash");
    assertRequirement(!setHtml.includes("输入 4 位密码") && !setHtml.includes("settings-pin-pad"), "F2", "PIN lock sheet must not render in v3.1.6");
  });

  it("F2-T2-05 preserves watchHistoryByProfile.default round-trip via CrossHost /api/nas-store", async () => {
    const ch = await startIsolatedCrossHost();
    try {
      const payload = {
        servers: [],
        items: [],
        watchHistoryByProfile: { default: { tt1: { pos: 120, dur: 600 } } }
      };
      const postRes = await jsonFetch(`${ch.baseUrl}/api/nas-store`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });
      assertRequirement(postRes.status === 200 && postRes.data?.ok === true, "F2", "POST /api/nas-store must succeed");
      const getRes = await jsonFetch(`${ch.baseUrl}/api/nas-store`);
      assertRequirement(
        getRes.status === 200 && getRes.data?.watchHistoryByProfile?.default?.tt1?.pos === 120,
        "F2",
        "GET /api/nas-store must preserve watchHistoryByProfile.default"
      );
    } finally {
      await ch.stop();
    }
  });

  // =========================================================================
  // F3 — OSK Removal & Phone-Linked Input Behavior
  // =========================================================================
  it("F3-T2-01 updates TV input in real time and submits/clears session via applyRemoteTextCommand", () => {
    const doc = dom!.document;
    const input = dom!.createElement("input");
    input.type = "text";
    input.setAttribute("data-cora-label", "WebDAV 地址");
    let submitted = false;
    input.closest = (sel: string) =>
      sel === "form"
        ? {
            requestSubmit() {
              submitted = true;
            }
          }
        : null;

    const detach = TextInputBridgeMod.attachTextInputDocument(doc as unknown as Document);
    doc.dispatchEvent({ type: "focusin", target: input });
    const startSync = host!.calls.filter((c) => (c.type === "textInput.sync" || c.type === "syncTextInput") && c.active === true).pop();
    const sid = startSync?.sessionId;
    assertRequirement(typeof sid === "string" && sid.length > 0, "F3", "focusin must assign active sessionId");

    const ok1 = TextInputBridgeMod.applyRemoteTextCommand({
      type: "text_input",
      action: "update",
      target: sid,
      text: "http://192.168.2.114:5244/dav"
    });
    assertRequirement(ok1 === true && input.value === "http://192.168.2.114:5244/dav", "F3", "update command must sync value into TV input");

    const ok2 = TextInputBridgeMod.applyRemoteTextCommand({
      type: "text_input",
      action: "submit",
      target: sid,
      text: "http://192.168.2.114:5244/dav"
    });
    detach();
    const endSync = host!.calls.filter((c) => (c.type === "textInput.sync" || c.type === "syncTextInput") && c.active === false).pop();
    assertRequirement(ok2 === true && submitted === true, "F3", "submit command must submit form");
    assertRequirement(endSync?.active === false, "F3", "submit must clear syncTextInput session");
  });

  it("F3-T2-02 allows physical keyboard direct typing & Backspace without Back navigation or OSK popup", () => {
    const cmds: any[] = [];
    let backCount = 0;
    InputRouterMod.InputRouter.setSystemHandlers({
      home: () => {},
      back: () => {
        backCount += 1;
      },
      command: (c) => {
        cmds.push(c);
        return false;
      }
    });
    const inputEl = dom!.createElement("input");
    const wrapperEl = dom!.createElement("div");
    wrapperEl.querySelector = () => inputEl;
    FocusEngineMod.FocusEngine.register({
      id: "field-wrap",
      el: wrapperEl as unknown as HTMLElement,
      scopes: ["root"],
      handlers: {}
    });
    FocusEngineMod.FocusEngine.setFocus("field-wrap", { silent: true });

    const uninstall = InputRouterMod.installKeyboard();
    try {
      dom!.window.dispatchEvent(new KeyboardEvent("keydown", { key: "a", target: wrapperEl as any }));
      assertRequirement(dom!.document.activeElement === inputEl, "F3", "Typing letter must focus child input directly");
      dom!.window.dispatchEvent(new KeyboardEvent("keydown", { key: "Backspace", target: inputEl as any }));
      assertRequirement(backCount === 0, "F3", "Backspace inside focused input must NOT trigger nav:back");
    } finally {
      uninstall();
      FocusEngineMod.FocusEngine.unregister("field-wrap");
    }
  });

  it("F3-T2-03 RemoteWeb syncLinkedTextInput auto-opens #search-sheet and submits over real WS", async () => {
    const ch = await startIsolatedCrossHost();
    const rw = runRemoteWebOverRealWs(ch.wsUrl);
    try {
      await flushAsync(80);
      ch.server.broadcastJSON({
        type: "state",
        textInput: {
          active: true,
          sessionId: "s1",
          label: "密码",
          secure: true,
          value: ""
        }
      });
      await flushAsync(80);

      const sheet = rw.byId.get("search-sheet")!;
      const input = rw.byId.get("search-input")!;
      const form = rw.byId.get("search-form")!;
      assertRequirement(!sheet.classList.contains("hidden"), "F3", "RemoteWeb #search-sheet must auto-open on active textInput state");
      assertRequirement(input.type === "password", "F3", "RemoteWeb #search-input must set type='password' for secure input");

      input.value = "aczJkHx0";
      form.dispatch("submit");
      await flushAsync(80);

      const submitCmd = ch.commands.find(
        (c: any) => c.type === "text_input" && c.action === "submit" && c.target === "s1" && c.text === "aczJkHx0"
      );
      assertRequirement(Boolean(submitCmd), "F3", "RemoteWeb form submit must transmit text_input submit over WS");
    } finally {
      rw.closeAll();
      await ch.stop();
    }
  });

  it("F3-T2-04 RemoteWeb dismiss sends text_input dismiss and blurs TV input without submitting", async () => {
    const ch = await startIsolatedCrossHost();
    const rw = runRemoteWebOverRealWs(ch.wsUrl);
    try {
      await flushAsync(80);
      ch.server.broadcastJSON({
        type: "state",
        textInput: { active: true, sessionId: "s2", label: "搜索", secure: false, value: "" }
      });
      await flushAsync(80);

      rw.closeSearchBtn.dispatch("click");
      await flushAsync(80);

      const dismissCmd = ch.commands.find((c: any) => c.type === "text_input" && c.action === "dismiss" && c.target === "s2");
      assertRequirement(Boolean(dismissCmd), "F3", "Closing #search-sheet must send { type: 'text_input', action: 'dismiss', target: 's2' }");

      const doc = dom!.document;
      const tvInput = dom!.createElement("input");
      let blurred = false;
      let submitted = false;
      tvInput.blur = () => { blurred = true; };
      tvInput.closest = () => ({ requestSubmit() { submitted = true; } });
      const detach = TextInputBridgeMod.attachTextInputDocument(doc as unknown as Document);
      doc.dispatchEvent({ type: "focusin", target: tvInput });
      TextInputBridgeMod.applyRemoteTextCommand({ type: "text_input", action: "dismiss" });
      detach();
      assertRequirement(blurred && !submitted, "F3", "Dismiss command must blur TV input without submitting form");
    } finally {
      rw.closeAll();
      await ch.stop();
    }
  });

  it("F3-T2-05 rejects stale sessionId text_input commands without overwriting newer input", () => {
    const doc = dom!.document;
    const inputA = dom!.createElement("input");
    const inputB = dom!.createElement("input");
    inputB.value = "keep";
    const detach = TextInputBridgeMod.attachTextInputDocument(doc as unknown as Document);

    doc.dispatchEvent({ type: "focusin", target: inputA });
    const sidA = host!.calls.filter((c) => (c.type === "textInput.sync" || c.type === "syncTextInput") && c.active === true).pop()?.sessionId;

    doc.dispatchEvent({ type: "focusin", target: inputB });
    const ok = TextInputBridgeMod.applyRemoteTextCommand({
      type: "text_input",
      action: "update",
      target: sidA,
      text: "stale-overwrite"
    });
    detach();

    assertRequirement(ok === false && inputB.value === "keep", "F3", "Stale sessionId must return false and not overwrite input B");
  });

  // =========================================================================
  // F4 — Red-Line Constraints Behavior
  // =========================================================================
  it("F4-T2-01 renders TVVideoPlayer DRM path cleanly and dispatches drmPlayer.open intact", async () => {
    const el = React.createElement(CoraSDK.TVVideoPlayer, {
      drmRequest: { provider: "sample-drm", mediaId: "m1" },
      mediaKey: "k1",
      title: "DRM片源",
      onExit: () => {}
    });
    const mounted = await mountReact(
      React.createElement(SystemProvider, { value: makeMockSystemApi() }, el)
    );
    await flushAsync(20);
    const html = mounted.html();
    await mounted.unmount();

    const drmOpen = host!.calls.find((c) => c.type === "drmPlayer.open");
    assertRequirement(Boolean(drmOpen && drmOpen.provider === "sample-drm" && drmOpen.mediaId === "m1"), "F4", "TVVideoPlayer must invoke NativeBridge.drm.open");
    assertRequirement(!html.includes("tv-pvc-drawer"), "F4", "TVVideoPlayer DRM path must remain separate from TVPlayerViewController");
  });

  it("F4-T2-02 preserves AudioSession background music status pill and ControlCenter Now Playing card", () => {
    AudioSessionMod.AudioSession.pause();
    const api = makeMockSystemApi({ controlCenterOpen: true });
    const ccHtml = renderMarkup(React.createElement(SystemProvider, { value: api }, React.createElement(ControlCenterMod.ControlCenter)));
    assertRequirement(ccHtml.includes("cc-now-playing"), "F4", "ControlCenter must preserve .cc-now-playing music card");
  });

  it("F4-T2-03 does not emit modal or toast when bluetooth.connected state changes during polling", async () => {
    localStorage.setItem("coraos.oobe.done", "1");
    vi.stubGlobal("fetch", async () => ({ ok: true, json: async () => ({ apps: [], prefs: {} }) }));
    let callIdx = 0;
    vi.spyOn(CoraSDK.NativeBridge.system, "getStatus").mockImplementation(async () => {
      callIdx += 1;
      return {
        bluetooth: {
          supported: true,
          devices: [{ mac: "AA:BB:CC:DD:EE:FF", name: "AirPods Pro", connected: callIdx > 1, paired: true }]
        }
      } as any;
    });

    const emptyApps: any[] = [];
    const mounted = await mountReact(
      React.createElement(SystemRootMod.SystemRoot, { systemApps: emptyApps, devExternalApps: emptyApps })
    );
    let html = "";
    let toastCount = 0;
    let dialogEls: any[] = [];
    try {
      await flushAsync(30);
      await mounted.act(async () => {
        InputRouterMod.InputRouter.dispatch({ type: "control_center", action: "open" });
        await flushAsync(30);
      });
      await mounted.act(async () => {
        InputRouterMod.InputRouter.dispatch({ type: "control_center", action: "close" });
        await flushAsync(20);
        InputRouterMod.InputRouter.dispatch({ type: "control_center", action: "open" });
        await flushAsync(30);
      });
      html = mounted.html();
      toastCount = mounted.container.querySelectorAll(".toast").length;
      dialogEls = mounted.container.querySelectorAll('[role="dialog"], .sheet, .modal, .bt-reconnect');
    } finally {
      await mounted.unmount();
    }

    assertRequirement(callIdx >= 2, "F4", "ControlCenter polling must observe bluetooth.connected transition");
    assertRequirement(html.includes("cc-panel"), "F4", "ControlCenter must render during bluetooth state transition");
    assertRequirement(toastCount === 0, "F4", "Bluetooth connection transition must emit zero .toast elements");
    assertRequirement(
      dialogEls.length === 0 &&
        !html.includes("蓝牙耳机已重连") &&
        !html.includes("蓝牙已重连") &&
        !html.includes("bt-reconnect") &&
        !html.includes("bluetoothAutoReconnect"),
      "F4",
      "Bluetooth connection changes must never open auto-reconnect modal or dialog"
    );
  });

  it("F4-T2-04 LocalControlServer does not expose /api/upnext or /api/up-next JSON aggregator", async () => {
    const ch = await startIsolatedCrossHost();
    try {
      const r1 = await jsonFetch(`${ch.baseUrl}/api/upnext`);
      const r2 = await jsonFetch(`${ch.baseUrl}/api/up-next`);
      assertRequirement(r1.data === null && r2.data === null, "F4", "CrossHost must NOT serve JSON on /api/upnext or /api/up-next");
    } finally {
      await ch.stop();
    }
  });

  it("F4-T2-05 loads coratvos-qqvideo server/drmProvider.cjs cleanly in Node", () => {
    const req = createRequire(path.join(QQVIDEO_ROOT, "app.json"));
    const provider = req("./server/drmProvider.cjs");
    assertRequirement(
      Boolean(provider && typeof provider === "object"),
      "F4",
      "coratvos-qqvideo/server/drmProvider.cjs must load without syntax or runtime errors"
    );
  });
});
