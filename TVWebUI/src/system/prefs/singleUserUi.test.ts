import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const { mockSystemApi, origWindow, origSvgElement } = vi.hoisted(() => {
  const origWindow = (globalThis as Record<string, unknown>).window;
  const origSvgElement = (globalThis as Record<string, unknown>).SVGElement;
  if (typeof origSvgElement === "undefined") {
    (globalThis as Record<string, unknown>).SVGElement = class SVGElement {};
  }
  (globalThis as Record<string, unknown>).window = {
    location: { origin: "http://127.0.0.1:8765" },
    innerWidth: 1920,
    innerHeight: 1080,
    setInterval: globalThis.setInterval.bind(globalThis),
    clearInterval: globalThis.clearInterval.bind(globalThis),
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    matchMedia: () => ({ matches: false })
  };

  const mockSystemApi = {
    apps: [],
    systemApps: [],
    externalCatalog: [],
    isExternalInstalled: () => false,
    installExternalApp: vi.fn(),
    uninstallExternalApp: vi.fn(),
    deleteExternalApp: vi.fn(async () => {}),
    reorderApps: vi.fn(),
    resetAppOrder: vi.fn(),
    swapOrMoveApp: () => false,
    phase: "home" as const,
    activeApp: null,
    recentEntries: [],
    switcherOpen: false,
    setSwitcherOpen: vi.fn(),
    controlCenterOpen: true,
    setControlCenterOpen: vi.fn(),
    toggleControlCenter: vi.fn(),
    aiOpen: false,
    setAiOpen: vi.fn(),
    toggleAi: vi.fn(),
    refreshApps: async () => [],
    launch: vi.fn(),
    exit: vi.fn(),
    quitApp: vi.fn(),
    quitAllApps: vi.fn(),
    evictUnderMemoryPressure: vi.fn(),
    toast: vi.fn(),
    registerIcon: vi.fn()
  };

  return { mockSystemApi, origWindow, origSvgElement };
});

vi.mock("../apps/AppManager", () => ({
  useSystem: () => mockSystemApi
}));

import { StatusBar } from "../home/StatusBar";
import { ControlCenter } from "../control-center/ControlCenter";
import { TVSettingsApp } from "../../system-apps/tv-settings/App";
import { DEFAULT_SYSTEM_PREFS, getActiveProfile, normalizeSystemPrefs } from "./systemPrefs";
import { getProfileWatchHistory } from "../../system-apps/nas-cinema/store";

describe("R1 single-user UI subtraction & schema compatibility", () => {
  beforeAll(() => {
    if (typeof (globalThis as Record<string, unknown>).localStorage === "undefined") {
      const store = new Map<string, string>();
      Object.defineProperty(globalThis, "localStorage", {
        configurable: true,
        value: {
          getItem: (k: string) => store.get(k) ?? null,
          setItem: (k: string, v: string) => store.set(k, String(v)),
          removeItem: (k: string) => store.delete(k),
          clear: () => store.clear()
        }
      });
    }
  });

  afterAll(() => {
    (globalThis as Record<string, unknown>).window = origWindow;
    (globalThis as Record<string, unknown>).SVGElement = origSvgElement;
  });

  it("renders StatusBar without multi-user avatar pill", () => {
    const html = renderToStaticMarkup(React.createElement(StatusBar));
    expect(html).toContain("cc-status-pill");
    expect(html).toContain("status-clock");
    expect(html).not.toContain("cc-status-avatar");
  });

  it("renders ControlCenter without profile chip, profile switcher sheet, or child-lock PIN pad", () => {
    const html = renderToStaticMarkup(React.createElement(ControlCenter));
    expect(html).toContain("cc-head-title");
    expect(html).toContain("cc-clock-block");
    expect(html).toContain('data-focus-group="cc-bento"');
    expect(html).not.toContain("cc-profile-chip");
    expect(html).not.toContain("cc-profile-dot");
    expect(html).not.toContain("profile-switcher");
    expect(html).not.toContain("profile-exit-kids-pin");
    expect(html).not.toContain("pin-pad-wrap");
  });

  it("renders TVSettingsApp system tab without multi-user or child-lock configuration UI", () => {
    const html = renderToStaticMarkup(
      React.createElement(TVSettingsApp, {
        launch: { params: { tab: "system" } }
      })
    );
    expect(html).toContain("settings-sidebar-footer");
    expect(html).toContain("settings-host-dot");
    expect(html).not.toContain("settings-profile-dot");
    expect(html).not.toContain("用户与家庭成员");
    expect(html).not.toContain("访问限制与安全锁");
    expect(html).not.toContain("add-profile-sheet");
    expect(html).not.toContain("settings-pin-pad");
  });

  it("preserves underlying default profile and watchHistoryByProfile.default schema", () => {
    expect(DEFAULT_SYSTEM_PREFS.activeProfileId).toBe("default");
    expect(normalizeSystemPrefs({}).activeProfileId).toBe("default");
    expect(getActiveProfile(DEFAULT_SYSTEM_PREFS).id).toBe("default");

    const history = getProfileWatchHistory(
      {
        watchHistory: { m1: { pos: 30, dur: 120 } },
        watchHistoryByProfile: { default: { m1: { pos: 60, dur: 120 } } }
      },
      "default"
    );
    expect(history).toEqual({ m1: { pos: 60, dur: 120 } });
  });
});
