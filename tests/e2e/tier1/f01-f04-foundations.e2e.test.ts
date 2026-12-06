import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, it } from "vitest";
import React from "react";
import * as CoraSDK from "@cora/sdk";
import * as MotionTokens from "../../../TVWebUI/src/system/motion/tokens";
import * as SystemPrefsMod from "../../../TVWebUI/src/system/prefs/systemPrefs";
import * as TextInputBridgeMod from "../../../TVWebUI/src/system/input/textInputBridge";
import * as NasStoreMod from "../../../TVWebUI/src/system-apps/nas-cinema/store";
import { SystemProvider, type SystemApi } from "../../../TVWebUI/src/system/apps/AppManager";
import * as StatusBarMod from "../../../TVWebUI/src/system/home/StatusBar";
import * as ControlCenterMod from "../../../TVWebUI/src/system/control-center/ControlCenter";
import * as OskMod from "../../../TVWebUI/src/system/input/TVOnScreenKeyboard";
import * as OobeMod from "../../../TVWebUI/src/system/oobe/OobeSetupOverlay";
import * as HomeScreenMod from "../../../TVWebUI/src/system/home/HomeScreen";
import {
  setupFakeDom,
  installMockCoraHost,
  renderMarkup
} from "../harness/reactRenderHarness.mjs";
import { assertRequirement } from "../harness/assertionHelpers.mjs";

const REPO_ROOT = path.resolve(__dirname, "../../..");
const TVWEBUI_SRC = path.join(REPO_ROOT, "TVWebUI", "src");
const TVWEBUI_DIST = path.join(REPO_ROOT, "TVWebUI", "dist");
const CROSSHOST_SRC = path.join(REPO_ROOT, "CrossHost", "src");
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

function collectFiles(dir: string, exts: string[]): string[] {
  const out: string[] = [];
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) out.push(...collectFiles(p, exts));
    else if (exts.some((e) => ent.name.endsWith(e))) out.push(p);
  }
  return out;
}

describe("Tier 1 Foundations", () => {
  let dom: ReturnType<typeof setupFakeDom> | null = null;
  let host: ReturnType<typeof installMockCoraHost> | null = null;

  beforeEach(() => {
    dom = setupFakeDom();
    host = installMockCoraHost();
  });

  afterEach(() => {
    host?.cleanup();
    dom?.restore();
    host = null;
    dom = null;
  });

  // =========================================================================
  // F1 — Cinema Noir Glass & Motion Guardrail
  // =========================================================================
  it("F1-T1-01 preserves Cinema Noir Glass CSS design tokens in tokens.css and built CSS", () => {
    const tokensCss = fs.readFileSync(path.join(TVWEBUI_SRC, "system/theme/tokens.css"), "utf8");
    assertRequirement(tokensCss.includes("--c-canvas: #050507"), "F1", "tokens.css must define --c-canvas: #050507");
    assertRequirement(tokensCss.includes("--c-focus: #ffffff"), "F1", "tokens.css must define --c-focus: #ffffff");
    assertRequirement(tokensCss.includes("--c-on-focus: #0b0b0f"), "F1", "tokens.css must define --c-on-focus: #0b0b0f");
    assertRequirement(
      tokensCss.includes("--u: min(calc(100vw / 1920), calc(100vh / 1080))"),
      "F1",
      "tokens.css must define 1920x1080 proportional --u"
    );
    assertRequirement(tokensCss.includes("--fs-footnote: calc(23 * var(--u))"), "F1", "tokens.css must keep --fs-footnote >= 23u");
    assertRequirement(
      tokensCss.includes("--glass-thin-blur") &&
        tokensCss.includes("--glass-regular-blur") &&
        tokensCss.includes("--glass-thick-blur"),
      "F1",
      "tokens.css must define thin/regular/thick glass blur tokens"
    );

    const distAssetsDir = path.join(TVWEBUI_DIST, "assets");
    const cssFiles = collectFiles(distAssetsDir, [".css"]);
    assertRequirement(cssFiles.length > 0, "F1", "TVWebUI/dist/assets/*.css must exist");
    const builtCss = cssFiles.map((f) => fs.readFileSync(f, "utf8")).join("\n");
    assertRequirement(builtCss.includes("#050507"), "F1", "Built CSS bundle must preserve canvas color #050507");
  });

  it("F1-T1-02 preserves spring, ease, and launchTiming motion token contracts", () => {
    const { spring, ease, launchTiming } = MotionTokens as Record<string, any>;
    assertRequirement(spring?.focus?.stiffness === 420 && spring?.focus?.damping === 30 && spring?.focus?.mass === 0.9, "F1", "spring.focus must match (420, 30, 0.9)");
    assertRequirement(spring?.move?.stiffness === 300 && spring?.move?.damping === 34, "F1", "spring.move must match (300, 34)");
    assertRequirement(spring?.sheet?.stiffness === 260 && spring?.sheet?.damping === 30, "F1", "spring.sheet must match (260, 30)");
    assertRequirement(launchTiming?.open?.duration === 0.56, "F1", "launchTiming.open.duration must equal 0.56");
    assertRequirement(launchTiming?.close?.duration === 0.46, "F1", "launchTiming.close.duration must equal 0.46");
    assertRequirement(
      Array.isArray(ease?.out) && ease.out.join(",") === "0.32,0.72,0,1",
      "F1",
      "ease.out must equal [0.32, 0.72, 0, 1]"
    );
  });

  it("F1-T1-03 forbids Liquid Glass feDisplacementMap and poster backdrop-filter blur > 32px", () => {
    const cssFiles = [
      ...collectFiles(TVWEBUI_SRC, [".css"]),
      ...collectFiles(path.join(TVWEBUI_DIST, "assets"), [".css"])
    ];
    for (const file of cssFiles) {
      const css = fs.readFileSync(file, "utf8");
      const base = path.basename(file);
      assertRequirement(!/feDisplacementMap/i.test(css), "F1", `Liquid Glass feDisplacementMap forbidden in ${base}`);
      assertRequirement(
        !/\.(?:poster|poster-card|media-card)\s*\{[^}]*backdrop-filter\s*:/i.test(css),
        "F1",
        `Poster cards must not use backdrop-filter in ${base}`
      );
      if (base !== "app-switcher.css" && !file.includes(`${path.sep}dist${path.sep}`)) {
        const blurMatches = css.matchAll(/blur\(\s*(\d+(?:\.\d+)?)px\s*\)/g);
        for (const m of blurMatches) {
          const px = Number(m[1]);
          assertRequirement(px <= 32, "F1", `Blur radius ${px}px exceeds 32px N100/N150 budget in ${base}`);
        }
      }
    }
    const tokensCss = fs.readFileSync(path.join(TVWEBUI_SRC, "system/theme/tokens.css"), "utf8");
    for (const m of tokensCss.matchAll(/--glass-(?:thin|regular|thick)-blur:\s*blur\((\d+)px\)/g)) {
      assertRequirement(Number(m[1]) <= 32, "F1", `Glass token blur ${m[1]}px exceeds 32px N100/N150 budget`);
    }
  });

  it("F1-T1-04 avoids linear timing on positional/scale focus/drawer transitions", () => {
    const cssFiles = [
      ...collectFiles(path.join(TVWEBUI_SRC, "system/home"), [".css"]),
      ...collectFiles(path.join(TVWEBUI_SRC, "system/control-center"), [".css"]),
      ...collectFiles(path.join(TVWEBUI_SRC, "system/theme"), [".css"]),
      ...collectFiles(path.join(TVWEBUI_SRC, "sdk"), [".css"])
    ];
    for (const file of cssFiles) {
      const css = fs.readFileSync(file, "utf8");
      const hasDisallowedLinear = /(?:transform|translate|scale|left|top|right|bottom)\s+[\d.]+m?s\s+linear/i.test(css);
      assertRequirement(!hasDisallowedLinear, "F1", `Positional/scale transition must not use linear timing in ${path.basename(file)}`);
    }
  });

  it("F1-T1-05 renders StatusBar, ControlCenter, HomeScreen, and OobeSetupOverlay without raw UI emojis", () => {
    const emojiRe = /[\u{1F300}-\u{1FAFF}]/u;
    const StatusBar = StatusBarMod.StatusBar;
    const ControlCenter = ControlCenterMod.ControlCenter;
    const HomeScreen = HomeScreenMod.HomeScreen;
    const OobeSetupOverlay = OobeMod.OobeSetupOverlay;

    const api = makeMockSystemApi({ controlCenterOpen: true });
    const statusHtml = renderMarkup(React.createElement(SystemProvider, { value: api }, React.createElement(StatusBar)));
    const ccHtml = renderMarkup(React.createElement(SystemProvider, { value: api }, React.createElement(ControlCenter)));
    const homeHtml = renderMarkup(React.createElement(SystemProvider, { value: api }, React.createElement(HomeScreen, { paused: false })));
    const oobeHtml = renderMarkup(React.createElement(SystemProvider, { value: api }, React.createElement(OobeSetupOverlay)));

    for (const [label, html] of [
      ["StatusBar", statusHtml],
      ["ControlCenter", ccHtml],
      ["HomeScreen", homeHtml],
      ["OobeSetupOverlay", oobeHtml]
    ]) {
      assertRequirement(!emojiRe.test(html), "F1", `${label} must not render raw UI emoji glyphs`);
    }
  });

  // =========================================================================
  // F2 — Single-User UI Subtraction
  // =========================================================================
  it("F2-T1-01 removes multi-user avatar and kids badge from StatusBar while retaining status pill and clock", () => {
    const StatusBar = StatusBarMod.StatusBar;
    const api = makeMockSystemApi();
    const html = renderMarkup(React.createElement(SystemProvider, { value: api }, React.createElement(StatusBar)));
    assertRequirement(!html.includes("cc-status-avatar"), "F2", "StatusBar must remove .cc-status-avatar multi-user UI");
    assertRequirement(!html.includes("儿童"), "F2", "StatusBar must not render kids mode badge");
    assertRequirement(html.includes("cc-status-pill") && html.includes("status-clock"), "F2", "StatusBar must retain .cc-status-pill and .status-clock");
  });

  it("F2-T1-02 removes profile switcher and PinPadSheet from ControlCenter", () => {
    const ControlCenter = ControlCenterMod.ControlCenter;
    SystemPrefsMod.updateSystemPrefs(
      {
        profiles: [
          { id: "default", name: "主账号", color: "#0A84FF", isKids: false },
          { id: "kids", name: "儿童模式", color: "#30D158", isKids: true }
        ],
        activeProfileId: "default"
      },
      { syncHost: false }
    );
    const api = makeMockSystemApi({ controlCenterOpen: true });
    const html = renderMarkup(React.createElement(SystemProvider, { value: api }, React.createElement(ControlCenter)));
    assertRequirement(!html.includes("cc-profile-chip"), "F2", "ControlCenter must remove .cc-profile-chip");
    assertRequirement(!html.includes("profile-switcher"), "F2", "ControlCenter must remove profile-switcher sheet");
    assertRequirement(!html.includes("profile-exit-kids-pin"), "F2", "ControlCenter must remove PinPadSheet");
  });

  it("F2-T1-03 removes multi-user and PIN lock sections from tv-settings", async () => {
    const TVSettingsMod = await import("../../../TVWebUI/src/system-apps/tv-settings/App");
    const TVSettingsApp = TVSettingsMod.default;
    const api = makeMockSystemApi();
    const html = renderMarkup(
      React.createElement(SystemProvider, { value: api }, React.createElement(TVSettingsApp, { launch: { params: { tab: "system" } } }))
    );
    assertRequirement(!html.includes("用户与家庭成员"), "F2", "tv-settings must remove 用户与家庭成员 section");
    assertRequirement(!html.includes("访问限制与安全锁"), "F2", "tv-settings must remove 访问限制与安全锁 section");
    assertRequirement(!html.includes("settings-profile-dot"), "F2", "tv-settings must remove .settings-profile-dot");
    assertRequirement(!html.includes("add-profile-sheet") && !html.includes("settings-pin-pad"), "F2", "tv-settings must remove add-profile & pin-pad sheets");
  });

  it("F2-T1-04 preserves activeProfileId='default' and profiles compatibility in systemPrefs", () => {
    const prefs = SystemPrefsMod.getSystemPrefs();
    const active = SystemPrefsMod.getActiveProfile(prefs);
    assertRequirement(prefs.activeProfileId === "default", "F2", "systemPrefs must keep activeProfileId === 'default'");
    assertRequirement(Array.isArray(prefs.profiles) && prefs.profiles[0]?.id === "default", "F2", "systemPrefs.profiles[0].id must be 'default'");
    assertRequirement(active.id === "default", "F2", "getActiveProfile() must return 'default' profile");
  });

  it("F2-T1-05 preserves watchHistoryByProfile.default schema in nas-cinema store", () => {
    localStorage.setItem(
      NasStoreMod.STORAGE_KEY,
      JSON.stringify({
        servers: [],
        items: [],
        watchHistory: { m1: { pos: 120, dur: 300 } },
        watchHistoryByProfile: { default: { m1: { pos: 120, dur: 300 } } }
      })
    );
    const loaded = NasStoreMod.loadLocalStore();
    assertRequirement(
      loaded.watchHistoryByProfile?.default?.m1?.pos === 120,
      "F2",
      "nas-cinema store must preserve watchHistoryByProfile.default"
    );
  });

  // =========================================================================
  // F3 — OSK Removal & Phone-Linked Input
  // =========================================================================
  it("F3-T1-01 never renders 4x10 TVOnScreenKeyboard panel even when data-cora-open-osk='1' is triggered", () => {
    const doc = dom!.document;
    const input = dom!.createElement("input");
    input.type = "text";
    input.setAttribute("data-cora-open-osk", "1");
    input.setAttribute("data-cora-label", "服务器地址");

    const detach = TextInputBridgeMod.attachTextInputDocument(doc as unknown as Document);
    doc.dispatchEvent({ type: "focusin", target: input });

    const TVOnScreenKeyboard = OskMod.TVOnScreenKeyboard;
    const api = makeMockSystemApi();
    const html = renderMarkup(React.createElement(SystemProvider, { value: api }, React.createElement(TVOnScreenKeyboard)));

    detach();
    assertRequirement(!html.includes("data-cora-osk-root"), "F3", "TVOnScreenKeyboard must not render [data-cora-osk-root]");
    assertRequirement(!html.includes("tv-osk-panel"), "F3", "TVOnScreenKeyboard must not render .tv-osk-panel");
    assertRequirement(!html.includes("tv-osk-rows") && !html.includes("tv-osk-key"), "F3", "TVOnScreenKeyboard must not render 4x10 key grid");
  });

  it("F3-T1-02 renders TVTextField with data-cora-label and without opening 4x10 OSK markup", () => {
    const TVTextField = CoraSDK.TVTextField;
    assertRequirement(typeof TVTextField === "function", "F3", "@cora/sdk must export TVTextField");
    const html = renderMarkup(
      React.createElement(TVTextField, {
        label: "服务器地址",
        value: "",
        onChange: () => {}
      })
    );
    assertRequirement(html.includes('data-cora-label="服务器地址"'), "F3", "TVTextField input must expose data-cora-label");
    assertRequirement(!html.includes("tv-osk-panel"), "F3", "TVTextField must not embed OSK panel");
  });

  it("F3-T1-03 renders non-occluding lightweight corner hint pill when text input is focused", () => {
    const doc = dom!.document;
    const input = dom!.createElement("input");
    input.type = "text";
    input.setAttribute("data-cora-label", "搜索片名");
    const detach = TextInputBridgeMod.attachTextInputDocument(doc as unknown as Document);
    doc.dispatchEvent({ type: "focusin", target: input });

    const TVOnScreenKeyboard = OskMod.TVOnScreenKeyboard;
    const api = makeMockSystemApi();
    const html = renderMarkup(React.createElement(SystemProvider, { value: api }, React.createElement(TVOnScreenKeyboard)));
    detach();

    assertRequirement(!html.includes("tv-osk-panel"), "F3", "4x10 OSK panel must remain removed");
    assertRequirement(
      html.includes("tv-input-hint") || html.includes("data-cora-input-hint") || html.includes("手机") || html.includes("键盘"),
      "F3",
      "A non-occluding corner hint pill must render while text input is focused"
    );
  });

  it("F3-T1-04 verifies RemoteWeb/index.html contains #search-sheet phone linked input elements", () => {
    const html = fs.readFileSync(path.join(REPO_ROOT, "RemoteWeb", "index.html"), "utf8");
    for (const id of ["search-sheet", "search-input", "search-sheet-title", "btn-search-submit", "search-form"]) {
      assertRequirement(html.includes(`id="${id}"`), "F3", `RemoteWeb/index.html must include #${id}`);
    }
  });

  it("F3-T1-05 emits structured syncTextInput snapshot with secure=true for password inputs", () => {
    const doc = dom!.document;
    const input = dom!.createElement("input");
    input.type = "password";
    input.placeholder = "输入密码";
    input.value = "secret";
    input.setAttribute("data-cora-label", "WebDAV 密码");

    const detach = TextInputBridgeMod.attachTextInputDocument(doc as unknown as Document);
    doc.dispatchEvent({ type: "focusin", target: input });
    detach();

    const syncCalls = host!.calls.filter((c) => (c.type === "textInput.sync" || c.type === "syncTextInput") && c.active === true);
    assertRequirement(syncCalls.length > 0, "F3", "Focusing password input must call NativeBridge.syncTextInput(active: true)");
    const last = syncCalls[syncCalls.length - 1];
    assertRequirement(typeof last.sessionId === "string" && last.sessionId.length > 0, "F3", "syncTextInput must provide non-empty sessionId");
    assertRequirement(last.secure === true, "F3", "syncTextInput must mark password inputs with secure: true");
    assertRequirement(last.label === "WebDAV 密码", "F3", "syncTextInput must include input label");
  });

  // =========================================================================
  // F4 — Red-Line Constraints
  // =========================================================================
  it("F4-T1-01 enforces zero cross-app Up Next aggregation endpoints or components", () => {
    const srcFiles = [
      ...collectFiles(TVWEBUI_SRC, [".ts", ".tsx"]),
      ...collectFiles(CROSSHOST_SRC, [".ts"])
    ];
    for (const f of srcFiles) {
      const text = fs.readFileSync(f, "utf8");
      assertRequirement(!/\/api\/up-?next\b/i.test(text), "F4", `Cross-app Up Next route forbidden in ${path.basename(f)}`);
      assertRequirement(!/\b(?:GlobalUpNext|CrossAppUpNext)\b/.test(text), "F4", `GlobalUpNext component forbidden in ${path.basename(f)}`);
    }
  });

  it("F4-T1-02 enforces zero global video Picture-in-Picture overlays or APIs", () => {
    const srcFiles = [
      ...collectFiles(TVWEBUI_SRC, [".ts", ".tsx"]),
      ...collectFiles(CROSSHOST_SRC, [".ts"])
    ];
    for (const f of srcFiles) {
      const text = fs.readFileSync(f, "utf8");
      assertRequirement(
        !/\b(?:PictureInPictureOverlay|enterVideoPiP|globalVideoPip|videoPip)\b/i.test(text),
        "F4",
        `Global video PiP forbidden in ${path.basename(f)}`
      );
    }
  });

  it("F4-T1-03 enforces zero Bluetooth auto-reconnect modal or popup prompts", () => {
    const srcFiles = [
      ...collectFiles(TVWEBUI_SRC, [".ts", ".tsx"]),
      ...collectFiles(CROSSHOST_SRC, [".ts"])
    ];
    for (const f of srcFiles) {
      const text = fs.readFileSync(f, "utf8");
      assertRequirement(
        !/\b(?:btReconnectModal|bluetoothAutoReconnect)\b|蓝牙耳机已重连/i.test(text),
        "F4",
        `Bluetooth auto-reconnect popup forbidden in ${path.basename(f)}`
      );
    }
  });

  it("F4-T1-04 keeps coratvos-qqvideo manifest, drmProvider.cjs, and TVVideoPlayer bundle intact", () => {
    const appJsonPath = path.join(QQVIDEO_ROOT, "app.json");
    assertRequirement(fs.existsSync(appJsonPath), "F4", "coratvos-qqvideo/app.json must exist");
    const appJson = JSON.parse(fs.readFileSync(appJsonPath, "utf8"));
    assertRequirement(appJson.runtime === "cora-react", "F4", "coratvos-qqvideo runtime must remain cora-react");
    assertRequirement(appJson.drmProvider === "server/drmProvider.cjs", "F4", "coratvos-qqvideo drmProvider must remain server/drmProvider.cjs");
    assertRequirement(fs.existsSync(path.join(QQVIDEO_ROOT, "server/drmProvider.cjs")), "F4", "coratvos-qqvideo drmProvider.cjs must exist");
    const bundlePath = path.join(QQVIDEO_ROOT, "dist/bundle.js");
    assertRequirement(fs.existsSync(bundlePath), "F4", "coratvos-qqvideo/dist/bundle.js must exist");
    const bundle = fs.readFileSync(bundlePath, "utf8");
    assertRequirement(bundle.includes("TVVideoPlayer"), "F4", "coratvos-qqvideo bundle must continue using TVVideoPlayer");
  });

  it("F4-T1-05 preserves @cora/sdk TVVideoPlayer and NativeBridge.drm backward compatibility", () => {
    const sdk = CoraSDK as Record<string, any>;
    assertRequirement(typeof sdk.TVVideoPlayer === "function", "F4", "@cora/sdk must keep TVVideoPlayer exported");
    assertRequirement(typeof sdk.usePlaybackProgress === "function", "F4", "@cora/sdk must keep usePlaybackProgress exported");
    assertRequirement(typeof sdk.createProgressTracker === "function", "F4", "@cora/sdk must keep createProgressTracker exported");
    assertRequirement(typeof sdk.useDrmAuth === "function", "F4", "@cora/sdk must keep useDrmAuth exported");
    assertRequirement(typeof sdk.acquireUnderlaySurface === "function", "F4", "@cora/sdk must keep acquireUnderlaySurface exported");
    assertRequirement(typeof sdk.releaseUnderlaySurface === "function", "F4", "@cora/sdk must keep releaseUnderlaySurface exported");

    const drm = sdk.NativeBridge?.drm;
    for (const m of ["open", "togglePlay", "seek", "seekDelta", "setRate", "setQuality", "stop", "onTick"]) {
      assertRequirement(typeof drm?.[m] === "function", "F4", `NativeBridge.drm.${m} must remain exported`);
    }
  });
});
