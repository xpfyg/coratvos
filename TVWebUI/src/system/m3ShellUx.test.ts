import React, { act, useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("motion/react", () => {
  const MotionPass = (tag: string) =>
    React.forwardRef<HTMLElement, Record<string, unknown>>(({ children, initial: _i, animate: _a, exit: _e, transition: _t, layout: _l, whileHover: _wh, whileTap: _wt, ...rest }, ref) =>
      React.createElement(tag, { ...rest, ref }, children as React.ReactNode)
    );
  return {
    AnimatePresence: ({ children }: { children?: React.ReactNode }) => React.createElement(React.Fragment, null, children),
    MotionConfig: ({ children }: { children?: React.ReactNode }) => React.createElement(React.Fragment, null, children),
    MotionGlobalConfig: { skipAnimations: true },
    motion: {
      div: MotionPass("div"),
      aside: MotionPass("aside"),
      section: MotionPass("section"),
      span: MotionPass("span")
    }
  };
});
import {
  buildHomeGridItems,
  createFolderWithApp,
  dissolveFolder,
  moveAppToFolder,
  pruneAppFromFolders,
  removeAppFromFolder,
  renameFolder
} from "./apps/appLayout";
import type { AppManifest } from "./apps/types";
import { NativeBridge } from "./bridge/nativeBridge";
import { ControlCenter } from "./control-center/ControlCenter";
import { AppSwitcher } from "./apps/AppSwitcher";
import { CoraAgentHUD } from "./ai/CoraAgentHUD";
import { FocusEngine } from "./focus/FocusEngine";
import { VolumeHUD } from "./hud/VolumeHUD";
import { InputRouter, installKeyboard } from "./input/InputRouter";
import { OobeSetupOverlay } from "./oobe/OobeSetupOverlay";
import { normalizeSystemPrefs, updateSystemPrefs } from "./prefs/systemPrefs";
import { SystemProvider, useSystemState, type SystemApi } from "./apps/AppManager";
import { InstalledAppStage } from "./apps/InstalledAppStage";
import { HomeScreen } from "./home/HomeScreen";
import { Sheet } from "../sdk/components";
import { TVPlayerViewController } from "../sdk/video";
import { systemApps } from "../appCatalog";

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    }
  };
}

class FakeNode {
  nodeType: number;
  nodeValue = "";
  parentNode: FakeNode | null = null;
  childNodes: FakeNode[] = [];
  ownerDocument: unknown = null;
  constructor(nodeType: number) {
    this.nodeType = nodeType;
  }
  get nodeName(): string {
    return this.nodeType === 3 ? "#text" : this.nodeType === 8 ? "#comment" : "#node";
  }
  contains(target: FakeNode | null): boolean {
    if (!target) return false;
    if (target === this) return true;
    return this.childNodes.some((c) => c.contains(target));
  }
  get parentElement(): FakeElement | null {
    return this.parentNode instanceof FakeElement ? this.parentNode : null;
  }
  appendChild(child: FakeNode): FakeNode {
    if (child.nodeType === 11) {
      for (const c of [...child.childNodes]) this.appendChild(c);
      return child;
    }
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }
  insertBefore(child: FakeNode, ref: FakeNode | null): FakeNode {
    if (child.nodeType === 11) {
      for (const c of [...child.childNodes]) this.insertBefore(c, ref);
      return child;
    }
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    const idx = ref ? this.childNodes.indexOf(ref) : -1;
    if (idx >= 0) this.childNodes.splice(idx, 0, child);
    else this.childNodes.push(child);
    return child;
  }
  removeChild(child: FakeNode): FakeNode {
    const idx = this.childNodes.indexOf(child);
    if (idx >= 0) this.childNodes.splice(idx, 1);
    child.parentNode = null;
    return child;
  }
  get firstChild(): FakeNode | null {
    return this.childNodes[0] ?? null;
  }
  get nextSibling(): FakeNode | null {
    if (!this.parentNode) return null;
    const idx = this.parentNode.childNodes.indexOf(this);
    return idx >= 0 ? (this.parentNode.childNodes[idx + 1] ?? null) : null;
  }
  get textContent(): string {
    if (this.nodeType === 3) return this.nodeValue;
    return this.childNodes.map((c) => c.textContent).join("");
  }
  set textContent(val: string) {
    this.childNodes = [];
    if (val) {
      const txt = new FakeText(val);
      txt.parentNode = this;
      this.childNodes.push(txt);
    }
  }
}

class FakeText extends FakeNode {
  constructor(val: string) {
    super(3);
    this.nodeValue = val;
  }
  override get textContent(): string {
    return this.nodeValue;
  }
  override set textContent(val: string) {
    this.nodeValue = val;
  }
}

class FakeComment extends FakeNode {
  constructor(val: string) {
    super(8);
    this.nodeValue = val;
  }
}

class FakeFragment extends FakeNode {
  constructor() {
    super(11);
  }
}

class FakeElement extends FakeNode {
  tagName: string;
  id = "";
  className = "";
  dataset: Record<string, string> = {};
  style: Record<string, string> & {
    setProperty: (k: string, v: string) => void;
    removeProperty: (k: string) => void;
    getPropertyValue: (k: string) => string;
  };
  attrs = new Map<string, string>();
  listeners = new Map<string, Array<(ev: unknown) => void>>();
  value = "";
  disabled = false;
  readOnly = false;
  isContentEditable = false;

  constructor(tag: string) {
    super(1);
    this.tagName = tag.toUpperCase();
    const rawStyle: Record<string, string> = {};
    this.style = new Proxy(rawStyle, {
      get(target, prop: string) {
        if (prop === "setProperty") return (k: string, v: string) => { target[k] = v; };
        if (prop === "removeProperty") return (k: string) => { delete target[k]; };
        if (prop === "getPropertyValue") return (k: string) => target[k] ?? "";
        return target[prop] ?? "";
      },
      set(target, prop: string, val: string) {
        target[prop] = val;
        return true;
      }
    }) as FakeElement["style"];
  }
  get attributes(): Array<{ name: string; value: string }> {
    return Array.from(this.attrs.entries()).map(([name, value]) => ({ name, value }));
  }
  get children(): FakeElement[] {
    return this.childNodes.filter((c): c is FakeElement => c instanceof FakeElement);
  }
  setAttribute(name: string, val: string) {
    this.attrs.set(name, String(val));
    if (name === "id") this.id = String(val);
    if (name === "class") this.className = String(val);
  }
  get classList() {
    const getSet = () => new Set(this.className.split(/\s+/).filter(Boolean));
    return {
      add: (...cls: string[]) => {
        const s = getSet();
        cls.forEach((c) => s.add(c));
        this.className = Array.from(s).join(" ");
      },
      remove: (...cls: string[]) => {
        const s = getSet();
        cls.forEach((c) => s.delete(c));
        this.className = Array.from(s).join(" ");
      },
      toggle: (c: string, force?: boolean) => {
        const s = getSet();
        const next = force !== undefined ? force : !s.has(c);
        if (next) s.add(c);
        else s.delete(c);
        this.className = Array.from(s).join(" ");
        return next;
      },
      contains: (c: string) => getSet().has(c)
    };
  }
  scrollTo() {}
  getAttributeNames(): string[] {
    return Array.from(this.attrs.keys());
  }
  getAttribute(name: string): string | null {
    if (name === "id" && this.id) return this.id;
    if (name === "class" && this.className) return this.className;
    return this.attrs.get(name) ?? null;
  }
  removeAttribute(name: string) {
    this.attrs.delete(name);
    if (name === "id") this.id = "";
    if (name === "class") this.className = "";
  }
  addEventListener(type: string, fn: (ev: unknown) => void) {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }
  removeEventListener(type: string, fn: (ev: unknown) => void) {
    const list = this.listeners.get(type) ?? [];
    this.listeners.set(
      type,
      list.filter((f) => f !== fn)
    );
  }
  dispatchEvent(ev: { type: string; target?: unknown }) {
    ev.target = ev.target ?? this;
    for (const fn of this.listeners.get(ev.type) ?? []) fn(ev);
    return true;
  }
  getBoundingClientRect() {
    return { left: 100, top: 100, right: 420, bottom: 292, width: 320, height: 192, x: 100, y: 100, toJSON: () => {} };
  }
  focus() {}
  blur() {}
  animate() {
    let onfinishCb: (() => void) | null = null;
    const finishListeners: Array<() => void> = [];
    const finished = new Promise<void>((resolve) => {
      setTimeout(() => {
        onfinishCb?.();
        for (const fn of finishListeners) fn();
        resolve();
      }, 16);
    });
    return {
      cancel: () => {},
      finish: () => {},
      play: () => {},
      pause: () => {},
      get onfinish() {
        return onfinishCb;
      },
      set onfinish(fn: (() => void) | null) {
        onfinishCb = fn;
      },
      addEventListener: (t: string, fn: () => void) => {
        if (t === "finish") finishListeners.push(fn);
      },
      removeEventListener: () => {},
      finished
    };
  }
  querySelectorAll(sel: string): FakeElement[] {
    const selectors = sel.split(",").map((s) => s.trim()).filter(Boolean);
    const matchPart = (child: FakeElement, s: string): boolean => {
      if (s.startsWith(".")) {
        const needed = s.split(".").filter(Boolean);
        const have = child.className.split(/\s+/).filter(Boolean);
        return needed.every((c) => have.includes(c));
      }
      if (s.startsWith("#")) return child.id === s.slice(1);
      if (s.startsWith("[") && s.endsWith("]")) {
        const inner = s.slice(1, -1);
        const eq = inner.indexOf("=");
        if (eq < 0) return child.getAttribute(inner) !== null;
        const k = inner.slice(0, eq);
        const v = inner.slice(eq + 1).replace(/^"|"$/g, "");
        return child.getAttribute(k) === v;
      }
      return child.tagName.toLowerCase() === s.toLowerCase();
    };
    const out: FakeElement[] = [];
    const walk = (node: FakeNode) => {
      for (const child of node.childNodes) {
        if (child instanceof FakeElement) {
          if (selectors.some((s) => matchPart(child, s))) out.push(child);
          walk(child);
        }
      }
    };
    walk(this);
    return out;
  }
  querySelector(sel: string): FakeElement | null {
    return this.querySelectorAll(sel)[0] ?? null;
  }
}

function setupFakeDom() {
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  const winListeners = new Map<string, Array<(ev: unknown) => void>>();
  const docEl = new FakeElement("html");
  const headEl = new FakeElement("head");
  const bodyEl = new FakeElement("body");
  const container = new FakeElement("div");
  bodyEl.appendChild(container);
  docEl.appendChild(headEl);
  docEl.appendChild(bodyEl);

  const fakeDoc: Record<string, unknown> = {
    nodeType: 9,
    documentElement: docEl,
    head: headEl,
    body: bodyEl,
    activeElement: bodyEl,
    createElement: (tag: string) => {
      const el = new FakeElement(tag);
      el.ownerDocument = fakeDoc;
      return el;
    },
    createElementNS: (_ns: string, tag: string) => {
      const el = new FakeElement(tag);
      el.ownerDocument = fakeDoc;
      return el;
    },
    createTextNode: (val: string) => {
      const t = new FakeText(val);
      t.ownerDocument = fakeDoc;
      return t;
    },
    createComment: (val: string) => {
      const c = new FakeComment(val);
      c.ownerDocument = fakeDoc;
      return c;
    },
    createDocumentFragment: () => {
      const f = new FakeFragment();
      f.ownerDocument = fakeDoc;
      return f;
    },
    getElementById: (id: string) => docEl.querySelector(`#${id}`),
    querySelector: (sel: string) => docEl.querySelector(sel),
    querySelectorAll: (sel: string) => docEl.querySelectorAll(sel),
    addEventListener: () => {},
    removeEventListener: () => {}
  };
  docEl.ownerDocument = fakeDoc;
  headEl.ownerDocument = fakeDoc;
  bodyEl.ownerDocument = fakeDoc;
  container.ownerDocument = fakeDoc;

  const fakeWin = {
    location: { origin: "http://127.0.0.1:8765", search: "" },
    innerWidth: 1920,
    innerHeight: 1080,
    document: fakeDoc,
    navigator: { userAgent: "node-vitest" },
    HTMLIFrameElement: class FakeHTMLIFrameElement extends FakeElement {},
    setTimeout: (...args: Parameters<typeof setTimeout>) => setTimeout(...args),
    clearTimeout: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
    setInterval: (...args: Parameters<typeof setInterval>) => setInterval(...args),
    clearInterval: (id: ReturnType<typeof setInterval>) => clearInterval(id),
    requestAnimationFrame: (cb: (ts: number) => void) => setTimeout(() => cb(performance.now()), 16),
    cancelAnimationFrame: (id: number) => clearTimeout(id as unknown as ReturnType<typeof setTimeout>),
    matchMedia: () => ({ matches: false }),
    addEventListener: (type: string, fn: (ev: unknown) => void) => {
      const list = winListeners.get(type) ?? [];
      list.push(fn);
      winListeners.set(type, list);
    },
    removeEventListener: (type: string, fn: (ev: unknown) => void) => {
      const list = winListeners.get(type) ?? [];
      winListeners.set(
        type,
        list.filter((f) => f !== fn)
      );
    },
    emitKey: (type: "keydown" | "keyup", init: Record<string, unknown>) => {
      const ev = {
        key: "",
        code: "",
        keyCode: 0,
        repeat: false,
        metaKey: false,
        ctrlKey: false,
        shiftKey: false,
        altKey: false,
        target: bodyEl,
        preventDefault: vi.fn(),
        stopPropagation: vi.fn(),
        ...init
      };
      for (const fn of [...(winListeners.get(type) ?? [])]) {
        fn(ev);
      }
      return ev;
    },
    emitWindowEvent: (type: string) => {
      const ev = { type, target: fakeWin };
      for (const fn of [...(winListeners.get(type) ?? [])]) {
        fn(ev);
      }
    }
  };

  (globalThis as Record<string, unknown>).window = fakeWin;
  (globalThis as Record<string, unknown>).document = fakeDoc;
  (globalThis as Record<string, unknown>).Node = FakeNode;
  (globalThis as Record<string, unknown>).Element = FakeElement;
  (globalThis as Record<string, unknown>).HTMLElement = FakeElement;
  (globalThis as Record<string, unknown>).SVGElement = FakeElement;
  (globalThis as Record<string, unknown>).HTMLIFrameElement = fakeWin.HTMLIFrameElement;
  (globalThis as Record<string, unknown>).MutationObserver = class {
    observe() {}
    disconnect() {}
    takeRecords() {
      return [];
    }
  };
  (globalThis as Record<string, unknown>).ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  (globalThis as Record<string, unknown>).requestAnimationFrame = fakeWin.requestAnimationFrame;
  (globalThis as Record<string, unknown>).cancelAnimationFrame = fakeWin.cancelAnimationFrame;
  (globalThis as Record<string, unknown>).getComputedStyle = () => ({
    overflowX: "visible",
    overflowY: "visible",
    getPropertyValue: () => ""
  });

  return { container, fakeWin, fakeDoc };
}

function makeTestSystemApi(overrides: Partial<SystemApi> = {}): SystemApi {
  return {
    apps: systemApps,
    systemApps,
    externalCatalog: [],
    isExternalInstalled: () => false,
    installExternalApp: vi.fn(),
    uninstallExternalApp: vi.fn(),
    deleteExternalApp: vi.fn(async () => {}),
    reorderApps: vi.fn(),
    resetAppOrder: vi.fn(),
    swapOrMoveApp: () => false,
    phase: "home",
    activeApp: null,
    recentEntries: [],
    switcherOpen: false,
    setSwitcherOpen: vi.fn(),
    controlCenterOpen: false,
    setControlCenterOpen: vi.fn(),
    toggleControlCenter: vi.fn(),
    aiOpen: false,
    setAiOpen: vi.fn(),
    toggleAi: vi.fn(),
    refreshApps: async () => systemApps,
    launch: vi.fn(),
    exit: vi.fn(),
    quitApp: vi.fn(),
    quitAllApps: vi.fn(),
    evictUnderMemoryPressure: vi.fn(),
    toast: vi.fn(),
    registerIcon: vi.fn(),
    ...overrides
  };
}

describe("M3 Shell UX & OOBE (F5, F6, F7, F9 + M2 Regression)", () => {
  let root: ReturnType<typeof createRoot> | null = null;
  const origWindow = (globalThis as Record<string, unknown>).window;
  const origDocument = (globalThis as Record<string, unknown>).document;
  const origNode = (globalThis as Record<string, unknown>).Node;
  const origElement = (globalThis as Record<string, unknown>).Element;
  const origHTMLElement = (globalThis as Record<string, unknown>).HTMLElement;
  const origSVGElement = (globalThis as Record<string, unknown>).SVGElement;
  const origHTMLIFrameElement = (globalThis as Record<string, unknown>).HTMLIFrameElement;

  beforeEach(() => {
    Object.defineProperty(globalThis, "localStorage", {
      value: createMemoryStorage(),
      configurable: true
    });
    delete (globalThis as Record<string, unknown>).document;
    updateSystemPrefs({ homeFolders: [], homeAppOrder: [], oobeCompleted: false, language: "zh-CN" }, { syncHost: false });
    vi.spyOn(NativeBridge, "sound").mockImplementation(() => {});
  });

  afterEach(async () => {
    if (root) {
      try {
        await act(async () => {
          root!.unmount();
        });
      } catch {
        /* ignore unmount error if render aborted */
      }
      root = null;
    }
    if (vi.isFakeTimers()) {
      vi.advanceTimersByTime(50);
    } else {
      await new Promise((r) => setTimeout(r, 25));
    }
    vi.restoreAllMocks();
    vi.useRealTimers();
    (globalThis as Record<string, unknown>).window = origWindow;
    (globalThis as Record<string, unknown>).document = origDocument;
    (globalThis as Record<string, unknown>).Node = origNode;
    (globalThis as Record<string, unknown>).Element = origElement;
    (globalThis as Record<string, unknown>).HTMLElement = origHTMLElement;
    (globalThis as Record<string, unknown>).SVGElement = origSVGElement;
    (globalThis as Record<string, unknown>).HTMLIFrameElement = origHTMLIFrameElement;
  });

  it("F6: InputRouter maps HID Volume & Home keys and preserves Enter/Space/ArrowRight keyup propagation for M2 2x hold", async () => {
    const { fakeWin } = setupFakeDom();
    const setVolSpy = vi.spyOn(NativeBridge.system, "setVolume").mockResolvedValue({ ok: true, volume: 56, isMuted: false });
    const dispatched: Array<{ type: string; action?: string }> = [];
    const offCmd = InputRouter.pushCommandHandler((cmd) => {
      dispatched.push({ type: cmd.type, action: cmd.action });
      return true;
    });

    vi.useFakeTimers();
    const uninstall = installKeyboard();

    // HID Volume Up / Down / Mute
    fakeWin.emitKey("keydown", { key: "AudioVolumeUp" });
    fakeWin.emitKey("keydown", { key: "AudioVolumeDown" });
    fakeWin.emitKey("keydown", { key: "AudioVolumeMute" });
    expect(setVolSpy).toHaveBeenNthCalledWith(1, { delta: 6 });
    expect(setVolSpy).toHaveBeenNthCalledWith(2, { delta: -6 });
    expect(setVolSpy).toHaveBeenNthCalledWith(3, { toggleMute: true });

    // HID Home short tap -> { type: "home" }
    fakeWin.emitKey("keydown", { key: "Home" });
    fakeWin.emitKey("keyup", { key: "Home" });
    expect(dispatched.at(-1)).toEqual({ type: "home", action: undefined });

    // HID BrowserHome 550ms long-press -> { type: "control_center", action: "toggle" }
    fakeWin.emitKey("keydown", { key: "BrowserHome" });
    vi.advanceTimersByTime(560);
    fakeWin.emitKey("keyup", { key: "BrowserHome" });
    expect(dispatched).toContainEqual({ type: "control_center", action: "toggle" });

    // M2 2x hold regression: window keyup listeners MUST receive Enter, Space, and ArrowRight unblocked
    const seenKeyUps: string[] = [];
    const playerKeyUp = (ev: unknown) => {
      seenKeyUps.push((ev as { key: string }).key);
    };
    fakeWin.addEventListener("keyup", playerKeyUp);

    for (const k of ["Enter", " ", "ArrowRight"]) {
      fakeWin.emitKey("keydown", { key: k });
      const upEv = fakeWin.emitKey("keyup", { key: k });
      expect(upEv.stopPropagation).not.toHaveBeenCalled();
    }
    expect(seenKeyUps).toEqual(["Enter", " ", "ArrowRight"]);

    uninstall();
    offCmd();
  });

  it("F6: VolumeHUD renders on volume_hud, displays CEC passthrough badge, resets timer, and auto-dismisses after 1500ms", async () => {
    vi.useFakeTimers();
    const dom = setupFakeDom();
    const origFetch = globalThis.fetch;
    let mockVol = 62;
    globalThis.fetch = vi.fn(async () => ({
      ok: true,
      json: async () => ({ ok: true, volume: mockVol, isMuted: false })
    })) as unknown as typeof fetch;

    try {
      root = createRoot(dom.container as unknown as HTMLElement);
      await act(async () => {
        root!.render(React.createElement(VolumeHUD));
      });
      expect(dom.container.querySelector('[data-testid="volume-hud"]')).toBeNull();

      // Trigger Volume HUD via NativeBridge.system.setVolume -> emits volume_hud
      await act(async () => {
        await NativeBridge.system.setVolume({ volume: 62 });
      });
      const hud = dom.container.querySelector('[data-testid="volume-hud"]');
      expect(hud).not.toBeNull();
      expect(hud?.textContent).toContain("62%");

      // Advance 1000ms then send another update -> timer resets!
      mockVol = 68;
      await act(async () => {
        vi.advanceTimersByTime(1000);
        await NativeBridge.system.setVolume({ volume: 68 });
      });
      expect(dom.container.querySelector('[data-testid="volume-hud"]')?.textContent).toContain("68%");

      // After another 1000ms (1000ms since last update) still visible
      await act(async () => {
        vi.advanceTimersByTime(1000);
      });
      expect(dom.container.querySelector('[data-testid="volume-hud"]')).not.toBeNull();

      // After remaining 600ms (1600ms since last update) dismissed
      await act(async () => {
        vi.advanceTimersByTime(600);
      });
      await act(async () => {
        vi.advanceTimersByTime(50);
      });
      expect(dom.container.querySelector('[data-testid="volume-hud"]') === null).toBe(true);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it("F6: VolumeHUD supports direct audio remote commands (volume_down/volume_up/mute) without duplicate HUDs", async () => {
    vi.useFakeTimers();
    const dom = setupFakeDom();
    const handlers: Array<(cmd: Parameters<Parameters<typeof NativeBridge.onRemoteCommand>[0]>[0]) => void> = [];
    const origOnRemote = NativeBridge.onRemoteCommand.bind(NativeBridge);
    const spy = vi.spyOn(NativeBridge, "onRemoteCommand").mockImplementation((fn) => {
      handlers.push(fn);
      return origOnRemote(fn);
    });

    try {
      root = createRoot(dom.container as unknown as HTMLElement);
      await act(async () => {
        root!.render(React.createElement(VolumeHUD));
      });
      expect(dom.container.querySelector('[data-testid="volume-hud"]')).toBeNull();
      expect(handlers.length).toBeGreaterThan(0);

      const emit = (cmd: Parameters<Parameters<typeof NativeBridge.onRemoteCommand>[0]>[0]) => {
        for (const fn of handlers) fn(cmd);
      };

      await act(async () => {
        emit({ type: "audio", action: "volume_down", value: 45 });
      });
      const huds = dom.container.querySelectorAll('[data-testid="volume-hud"]');
      expect(huds.length).toBe(1);
      expect(huds[0].textContent).toContain("45%");

      await act(async () => {
        vi.advanceTimersByTime(800);
        emit({ type: "audio", action: "volume_up" });
      });
      expect(dom.container.querySelectorAll('[data-testid="volume-hud"]').length).toBe(1);
      expect(dom.container.querySelector('[data-testid="volume-hud"]')?.textContent).toContain("51%");

      await act(async () => {
        emit({ type: "audio", action: "mute" });
      });
      expect(dom.container.querySelector('[data-testid="volume-hud"]')?.className).toContain("is-muted");

      await act(async () => {
        vi.advanceTimersByTime(1600);
      });
      expect(dom.container.querySelector('[data-testid="volume-hud"]')).toBeNull();
    } finally {
      spy.mockRestore();
    }
  });

  it("F6: Home double-tap on desktop opens AppSwitcher instead of being swallowed by HomeScreen", async () => {
    const dom = setupFakeDom();
    vi.spyOn(NativeBridge.apps, "listInstalled").mockResolvedValue([]);
    const emptyExt: AppManifest[] = [];

    const apiRef: { current: SystemApi | null } = { current: null };
    const Harness: React.FC = () => {
      const { api } = useSystemState(systemApps, emptyExt);
      apiRef.current = api;
      return React.createElement(SystemProvider, {
        value: api,
        children: React.createElement(HomeScreen, { paused: false })
      });
    };

    root = createRoot(dom.container as unknown as HTMLElement);
    await act(async () => {
      root!.render(React.createElement(Harness));
    });
    expect(apiRef.current?.phase).toBe("home");
    expect(apiRef.current?.switcherOpen).toBe(false);

    await act(async () => {
      InputRouter.dispatch({ type: "home" });
      InputRouter.dispatch({ type: "home" });
    });
    expect(apiRef.current?.switcherOpen).toBe(true);
  });

  it("F5: ControlCenter renders Audio Output tile, closes CC and opens Audio Output sheet (<=3 glass layers), and switches device", async () => {
    const dom = setupFakeDom();
    const statusMock: Awaited<ReturnType<typeof NativeBridge.system.getStatus>> = {
      platform: "darwin",
      arch: "arm64",
      hostname: "livingroom-tv",
      serverURL: "http://127.0.0.1:8765",
      tvosMode: true,
      connectedClients: 0,
      players: [],
      mpvAvailable: true,
      mpvVersion: "0.39.0",
      ffmpegAvailable: true,
      hdrEnabled: true,
      audioPassthrough: false,
      volume: 45,
      isMuted: false,
      audioDevices: [
        { id: "auto", name: "Auto Default", active: false },
        { id: "coreaudio/HDMI-1", name: "Sony Bravia HDMI", active: true, isHdmi: true },
        { id: "coreaudio/AirPods", name: "AirPods Pro", active: false }
      ],
      wifi: { supported: false, connectedSsid: null, networks: [] },
      bluetooth: { supported: false, devices: [] },
      cecSupported: false
    };
    vi.spyOn(NativeBridge.system, "getStatus").mockResolvedValue(statusMock);
    const selectSpy = vi.spyOn(NativeBridge.system, "selectAudioDevice").mockResolvedValue({ ok: true });

    let ccOpen = true;
    const setControlCenterOpen = vi.fn((next: boolean) => {
      ccOpen = next;
    });
    const sysApi = makeTestSystemApi({ controlCenterOpen: true, setControlCenterOpen });

    root = createRoot(dom.container as unknown as HTMLElement);
    await act(async () => {
      root!.render(
        React.createElement(SystemProvider, {
          value: sysApi,
          children: React.createElement(ControlCenter)
        })
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    const audioTile = dom.container.querySelector(".cc-tile.is-wide");
    expect(audioTile).not.toBeNull();
    expect(audioTile?.textContent).toContain("Sony Bravia HDMI");

    // Trigger select on the Audio Output tile
    await act(async () => {
      FocusEngine.setFocus("cc-tile-audio-output");
      FocusEngine.select();
    });
    expect(setControlCenterOpen).toHaveBeenCalledWith(false);
    expect(ccOpen).toBe(false);

    // Re-render with controlCenterOpen = false so Audio Output Sheet stays within <= 3 glass layers
    await act(async () => {
      root!.render(
        React.createElement(SystemProvider, {
          value: makeTestSystemApi({ controlCenterOpen: false, setControlCenterOpen }),
          children: React.createElement(ControlCenter)
        })
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    const sheetEl = dom.container.querySelector(".tv-sheet");
    expect(sheetEl).not.toBeNull();
    expect(sheetEl?.textContent).toContain("AirPods Pro");
    expect(dom.container.querySelectorAll(".glass-thin, .glass-regular, .glass-thick").length).toBeLessThanOrEqual(3);

    // Select AirPods Pro
    await act(async () => {
      FocusEngine.actByTarget("AirPods Pro", "select");
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(selectSpy).toHaveBeenCalledWith("coreaudio/AirPods");
  });

  it("F7: appLayout & systemPrefs manage folders, preserve unknown async external appIds, and keep activeProfileId='default'", () => {
    const mockApps: AppManifest[] = [
      ...systemApps,
      { id: "bilibili", tier: "external", kind: "web", channelId: "bilibili", name: "Bilibili", tint: "#FB7299", icon: { layers: [] } },
      { id: "youtube", tier: "external", kind: "web", channelId: "youtube", name: "YouTube", tint: "#FF0000", icon: { layers: [] } }
    ];

    const c = createFolderWithApp([], mockApps.map((a) => a.id), "bilibili", "Media", "folder-1");
    expect(c.folder).toEqual({ id: "folder-1", name: "Media", appIds: ["bilibili"] });
    expect(c.nextOrder).toContain("folder-1");
    expect(c.nextOrder).not.toContain("bilibili");

    const moved = moveAppToFolder(c.nextFolders, c.nextOrder, "youtube", "folder-1");
    expect(moved.nextFolders[0].appIds).toEqual(["bilibili", "youtube"]);

    const renamed = renameFolder(moved.nextFolders, "folder-1", "Streaming");
    expect(renamed[0].name).toBe("Streaming");

    const grid = buildHomeGridItems(mockApps, renamed, moved.nextOrder);
    expect(grid.some((g) => g.kind === "folder" && g.id === "folder-1" && g.apps.length === 2)).toBe(true);
    expect(grid.some((g) => g.kind === "app" && (g.id === "bilibili" || g.id === "youtube"))).toBe(false);

    // Preserves unknown async appIds during normalizeSystemPrefs while preserving activeProfileId="default"
    const normalized = normalizeSystemPrefs({
      homeFolders: [{ id: "folder-1", name: "Streaming", appIds: ["bilibili", "not-loaded-yet-ext"] }]
    });
    expect(normalized.activeProfileId).toBe("default");
    expect(normalized.homeFolders?.[0].appIds).toEqual(["bilibili", "not-loaded-yet-ext"]);

    // Uninstall prunes app and dissolves folder when empty
    const pruned1 = pruneAppFromFolders(renamed, moved.nextOrder, "bilibili");
    expect(pruned1.nextFolders).toHaveLength(1);
    const pruned2 = pruneAppFromFolders(pruned1.nextFolders, pruned1.nextOrder, "youtube");
    expect(pruned2.nextFolders).toEqual([]);
    expect(pruned2.nextOrder).not.toContain("folder-1");

    // removeAppFromFolder & dissolveFolder
    const removed = removeAppFromFolder(renamed, moved.nextOrder, "bilibili", "folder-1");
    expect(removed.dissolved).toBe(false);
    expect(removed.nextOrder).toContain("bilibili");
    const dissolved = dissolveFolder(removed.nextFolders, removed.nextOrder, "folder-1");
    expect(dissolved.nextFolders).toEqual([]);
    expect(dissolved.nextOrder).toContain("youtube");
  });

  it("F7: HomeScreen long-press opens glass context menu, creates 5:3 FolderIcon, opens FolderModal, and Back closes cleanly", async () => {
    vi.useFakeTimers();
    const dom = setupFakeDom();
    const sysApi = makeTestSystemApi();

    root = createRoot(dom.container as unknown as HTMLElement);
    await act(async () => {
      root!.render(
        React.createElement(SystemProvider, {
          value: sysApi,
          children: React.createElement(HomeScreen, { paused: false })
        })
      );
    });

    // Long-press nas-cinema icon
    await act(async () => {
      FocusEngine.setFocus("icon:nas-cinema");
      FocusEngine.longPress();
    });
    await act(async () => {
      vi.advanceTimersByTime(400);
    });
    expect(dom.container.querySelector('[data-testid="home-context-menu"]')).not.toBeNull();
    expect(dom.container.querySelectorAll(".glass-thin, .glass-regular, .glass-thick").length).toBeLessThanOrEqual(3);

    // Click "新建文件夹" (zh-CN)
    await act(async () => {
      FocusEngine.actByTarget("新建文件夹", "select");
    });
    await act(async () => {
      vi.advanceTimersByTime(600);
    });
    expect(dom.container.querySelector('[data-testid="home-context-menu"]') === null).toBe(true);
    expect(dom.container.querySelector(".app-folder-icon") !== null).toBe(true);
    expect(dom.container.querySelectorAll(".app-folder-mini").length).toBe(1);

    // Open folder modal and verify Back closes it
    const folderId = FocusEngine.getFocused()!;
    expect(folderId.startsWith("icon:folder-")).toBe(true);
    await act(async () => {
      FocusEngine.select();
    });
    await act(async () => {
      vi.advanceTimersByTime(400);
    });
    expect(dom.container.querySelector('[data-testid="home-folder-modal"]') !== null).toBe(true);
    expect(FocusEngine.topScope).toBe("home-folder-modal");

    await act(async () => {
      InputRouter.back();
    });
    await act(async () => {
      vi.advanceTimersByTime(600);
    });
    expect(dom.container.querySelector('[data-testid="home-folder-modal"]') === null).toBe(true);
  });

  it("F9: OobeSetupOverlay renders fullscreen 4-step wizard (no #coraos-oobe-sheet), switches language live, detects 4K HDR & audio passthrough, steps back via Back, and persists completion", async () => {
    vi.useFakeTimers();
    const dom = setupFakeDom();
    vi.spyOn(NativeBridge.system, "getStatus").mockResolvedValue({
      platform: "linux",
      arch: "x64",
      systemVersion: "3.1.6",
      hostname: "CoraBox",
      serverURL: "http://192.168.2.50:8765",
      lanIPs: ["192.168.2.50"],
      tvosMode: true,
      connectedClients: 0,
      players: [],
      mpvAvailable: true,
      mpvVersion: "0.39.0",
      ffmpegAvailable: true,
      hdrSupported: true,
      hdrEnabled: true,
      audioPassthroughSupported: true,
      audioPassthrough: false,
      passthroughDetail: "ALSA / PipeWire HDMI Bitstream Ready",
      audioDevices: [{ id: "alsa/hdmi:0", name: "Denon HDMI", active: true, isHdmi: true }],
      wifi: { supported: true, connectedSsid: "Home5G", networks: [] },
      bluetooth: { supported: false, devices: [] },
      cecSupported: true
    });
    vi.spyOn(NativeBridge.system, "listDisplayModes").mockResolvedValue([
      { id: "3840x2160@60", label: "3840 × 2160 @ 60Hz", width: 3840, height: 2160, refreshHz: 60, active: true }
    ]);
    vi.spyOn(NativeBridge.ai, "getConfig").mockResolvedValue({
      provider: "openai",
      baseURL: "https://api.deepseek.com/v1",
      model: "deepseek-chat",
      systemPromptExtra: "",
      hasApiKey: true,
      maskedApiKey: "sk-***1234",
      visionMode: "auto",
      enableHostCli: true
    });

    const sysApi = makeTestSystemApi();
    root = createRoot(dom.container as unknown as HTMLElement);
    await act(async () => {
      root!.render(
        React.createElement(SystemProvider, {
          value: sysApi,
          children: React.createElement(OobeSetupOverlay, { forceOpen: true })
        })
      );
      await Promise.resolve();
    });

    const overlay = dom.container.querySelector('[data-cora-oobe-fullscreen="true"]');
    expect(overlay).not.toBeNull();
    expect(dom.container.querySelector("#coraos-oobe-sheet")).toBeNull();
    expect(overlay?.getAttribute("data-oobe-step")).toBe("1");

    // Switch language to English on Step 1 -> copy updates live
    await act(async () => {
      FocusEngine.setFocus("oobe-lang:en");
      FocusEngine.select();
    });
    expect(overlay?.textContent).toContain("Choose Your Language");

    // Step 1 -> Step 2
    await act(async () => {
      FocusEngine.setFocus("oobe-next-1");
      FocusEngine.select();
    });
    await act(async () => {
      vi.advanceTimersByTime(1000);
    });
    expect(overlay?.getAttribute("data-oobe-step")).toBe("2");
    expect(overlay?.textContent).toContain("Home5G");
    expect(overlay?.textContent).toContain("sk-***1234");

    // Step 2 -> Step 3 (4K HDR + Audio Passthrough detection)
    await act(async () => {
      FocusEngine.setFocus("oobe-next-2");
      FocusEngine.select();
    });
    await act(async () => {
      vi.advanceTimersByTime(1000);
    });
    expect(overlay?.getAttribute("data-oobe-step")).toBe("3");
    expect(overlay?.textContent).toContain("3840 × 2160 @ 60Hz");
    expect(overlay?.textContent).toContain("HDR Capable");
    expect(overlay?.textContent).toContain("Hardware Passthrough Ready");

    // Back steps cleanly from Step 3 -> Step 2, then forward Step 2 -> 3 -> 4
    await act(async () => {
      InputRouter.back();
    });
    await act(async () => {
      vi.advanceTimersByTime(1000);
    });
    expect(overlay?.getAttribute("data-oobe-step")).toBe("2");

    await act(async () => {
      FocusEngine.setFocus("oobe-next-2");
      FocusEngine.select();
    });
    await act(async () => {
      vi.advanceTimersByTime(1000);
    });
    await act(async () => {
      FocusEngine.setFocus("oobe-next-3");
      FocusEngine.select();
    });
    await act(async () => {
      vi.advanceTimersByTime(1000);
    });
    expect(overlay?.getAttribute("data-oobe-step")).toBe("4");

    // Complete OOBE -> marks coraos.oobe.done === "1" and closes
    await act(async () => {
      FocusEngine.setFocus("oobe-enter-desktop");
      FocusEngine.select();
    });
    await act(async () => {
      vi.advanceTimersByTime(1000);
    });
    expect(localStorage.getItem("coraos.oobe.done")).toBe("1");
    expect(dom.container.querySelector('[data-cora-oobe-fullscreen="true"]') === null).toBe(true);

    // Also verify SSR static markup check doesn't throw
    const ssr = renderToStaticMarkup(
      React.createElement(SystemProvider, {
        value: sysApi,
        children: React.createElement(VolumeHUD)
      })
    );
    expect(ssr).toContain("volume-hud-layer");
  });

  it("F6 regression: InputRouter resets Enter/Home/Escape hold state on window blur while preserving keyup propagation", () => {
    const { fakeWin } = setupFakeDom();
    const dispatched: Array<{ type: string; key?: string; action?: string }> = [];
    const offCmd = InputRouter.pushCommandHandler((cmd) => {
      dispatched.push({ type: cmd.type, key: cmd.key, action: cmd.action });
      return true;
    });

    vi.useFakeTimers();
    const uninstall = installKeyboard();

    // Hold Enter -> window blur before keyup -> wait 650ms (timer must be cancelled) -> normal Enter tap works
    fakeWin.emitKey("keydown", { key: "Enter" });
    fakeWin.emitWindowEvent("blur");
    vi.advanceTimersByTime(650);
    expect(dispatched).toEqual([]);
    fakeWin.emitKey("keydown", { key: "Enter" });
    const enterUp = fakeWin.emitKey("keyup", { key: "Enter" });
    expect(enterUp.stopPropagation).not.toHaveBeenCalled();
    expect(dispatched.at(-1)).toEqual({ type: "nav", key: "select", action: undefined });

    // Hold Home -> window blur -> wait 650ms -> normal Home tap works
    dispatched.length = 0;
    fakeWin.emitKey("keydown", { key: "Home" });
    fakeWin.emitWindowEvent("blur");
    vi.advanceTimersByTime(650);
    expect(dispatched).toEqual([]);
    fakeWin.emitKey("keydown", { key: "Home" });
    fakeWin.emitKey("keyup", { key: "Home" });
    expect(dispatched.at(-1)).toEqual({ type: "home", key: undefined, action: undefined });

    // Hold Escape -> window blur -> wait 650ms -> normal Escape tap works
    dispatched.length = 0;
    fakeWin.emitKey("keydown", { key: "Escape" });
    fakeWin.emitWindowEvent("blur");
    vi.advanceTimersByTime(650);
    expect(dispatched).toEqual([]);
    fakeWin.emitKey("keydown", { key: "Escape" });
    fakeWin.emitKey("keyup", { key: "Escape" });
    expect(dispatched.at(-1)).toEqual({ type: "nav", key: "back", action: undefined });

    // M2 2x hold keyup propagation still intact
    const seenUps: string[] = [];
    const listener = (ev: unknown) => seenUps.push((ev as { key: string }).key);
    fakeWin.addEventListener("keyup", listener);
    for (const k of ["Enter", " ", "ArrowRight"]) {
      fakeWin.emitKey("keydown", { key: k });
      const upEv = fakeWin.emitKey("keyup", { key: k });
      expect(upEv.stopPropagation).not.toHaveBeenCalled();
    }
    expect(seenUps).toEqual(["Enter", " ", "ArrowRight"]);

    uninstall();
    offCmd();
  });

  it("F6 regression: NativeBridge.system.setVolume preserves CEC passthrough badge on VolumeHUD", async () => {
    vi.useFakeTimers();
    const dom = setupFakeDom();
    const origFetch = globalThis.fetch;
    let mockResponse: { ok: boolean; volume: number; isMuted: boolean; passthrough?: boolean } = {
      ok: true,
      volume: 50,
      isMuted: false,
      passthrough: true
    };
    globalThis.fetch = vi.fn(async () => ({
      ok: true,
      json: async () => mockResponse
    })) as unknown as typeof fetch;

    try {
      root = createRoot(dom.container as unknown as HTMLElement);
      await act(async () => {
        root!.render(React.createElement(VolumeHUD));
      });

      // Trigger CEC passthrough volume_hud via NativeBridge.system.setVolume
      await act(async () => {
        await NativeBridge.system.setVolume({ volume: 50 });
      });
      expect(dom.container.querySelector(".volume-hud-cec")?.textContent).toBe("CEC");

      // Subsequent HID / UI setVolume with passthrough: true keeps CEC badge
      mockResponse = { ok: true, volume: 44, isMuted: false, passthrough: true };
      await act(async () => {
        await NativeBridge.system.setVolume({ delta: -6 });
      });
      expect(dom.container.querySelector('[data-testid="volume-hud"]')?.textContent).toContain("44%");
      expect(dom.container.querySelector(".volume-hud-cec")?.textContent).toBe("CEC");

      // Even if a legacy mock response omits passthrough, CEC badge is not wiped
      mockResponse = { ok: true, volume: 38, isMuted: false };
      await act(async () => {
        await NativeBridge.system.setVolume({ delta: -6 });
      });
      expect(dom.container.querySelector(".volume-hud-cec")?.textContent).toBe("CEC");

      // With isNativeHost() true and omitted passthrough, local emit does not wipe IPC CEC badge
      (dom.fakeWin as unknown as { coraHost?: { postMessage: () => void } }).coraHost = { postMessage: () => {} };
      mockResponse = { ok: true, volume: 36, isMuted: false };
      await act(async () => {
        await NativeBridge.system.setVolume({ delta: -2 });
      });
      expect(dom.container.querySelector(".volume-hud-cec")?.textContent).toBe("CEC");
      delete (dom.fakeWin as unknown as { coraHost?: unknown }).coraHost;

      // Explicit passthrough: false clears the CEC badge
      mockResponse = { ok: true, volume: 32, isMuted: false, passthrough: false };
      await act(async () => {
        await NativeBridge.system.setVolume({ delta: -6 });
      });
      expect(dom.container.querySelector(".volume-hud-cec")).toBeNull();
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it("F5/F9 regression: OobeSetupOverlay skips opening when status.prefs.oobeCompleted is true, focuses selected en on Back, and ControlCenter dismisses sheets on home", async () => {
    vi.useFakeTimers();
    const dom = setupFakeDom();
    const statusSpy = vi.spyOn(NativeBridge.system, "getStatus").mockResolvedValue({
      platform: "linux",
      arch: "x64",
      hostname: "CoraBox",
      serverURL: "http://192.168.2.50:8765",
      lanIPs: [],
      tvosMode: true,
      connectedClients: 0,
      players: [],
      mpvAvailable: true,
      mpvVersion: "0.39.0",
      ffmpegAvailable: true,
      hdrEnabled: true,
      audioPassthrough: false,
      audioDevices: [{ id: "auto", name: "Auto", active: true }],
      wifi: { supported: false, connectedSsid: null, networks: [] },
      bluetooth: { supported: false, devices: [] },
      cecSupported: false,
      prefs: { oobeCompleted: true }
    });
    vi.spyOn(NativeBridge.ai, "getConfig").mockResolvedValue({
      provider: "openai",
      baseURL: "",
      model: "gpt-4o-mini",
      systemPromptExtra: "",
      hasApiKey: false,
      maskedApiKey: "",
      visionMode: "auto",
      enableHostCli: true
    });

    const sysApi = makeTestSystemApi();
    root = createRoot(dom.container as unknown as HTMLElement);
    // 1) Cleared localStorage on already-onboarded host (prefs.oobeCompleted === true) must NOT open OOBE
    await act(async () => {
      root!.render(
        React.createElement(SystemProvider, {
          value: sysApi,
          children: React.createElement(OobeSetupOverlay)
        })
      );
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(statusSpy).toHaveBeenCalled();
    expect(dom.container.querySelector('[data-cora-oobe-fullscreen="true"]')).toBeNull();
    expect(localStorage.getItem("coraos.oobe.done")).toBe("1");

    // 2) Step 1 select 'en' -> Step 2 -> Back -> Step 1 focuses oobe-lang:en
    await act(async () => {
      root!.render(
        React.createElement(SystemProvider, {
          value: sysApi,
          children: React.createElement(OobeSetupOverlay, { forceOpen: true })
        })
      );
      await Promise.resolve();
    });
    await act(async () => {
      FocusEngine.setFocus("oobe-lang:en");
      FocusEngine.select();
    });
    await act(async () => {
      FocusEngine.setFocus("oobe-next-1");
      FocusEngine.select();
    });
    await act(async () => {
      vi.advanceTimersByTime(200);
    });
    expect(dom.container.querySelector('[data-oobe-step="2"]')).not.toBeNull();

    await act(async () => {
      InputRouter.back();
    });
    await act(async () => {
      vi.advanceTimersByTime(200);
    });
    expect(dom.container.querySelector('[data-oobe-step="1"]')).not.toBeNull();
    expect(FocusEngine.getFocused()).toBe("oobe-lang:en");

    // 3) ControlCenter Audio Output Sheet closes on { type: "home", action: "force_quit" }
    await act(async () => {
      root!.render(
        React.createElement(SystemProvider, {
          value: makeTestSystemApi({ controlCenterOpen: true }),
          children: React.createElement(ControlCenter)
        })
      );
      await Promise.resolve();
    });
    await act(async () => {
      FocusEngine.setFocus("cc-tile-audio-output");
      FocusEngine.select();
    });
    expect(dom.container.querySelector(".tv-sheet")).not.toBeNull();

    await act(async () => {
      InputRouter.dispatch({ type: "home", action: "force_quit" });
    });
    expect(dom.container.querySelector(".tv-sheet")).toBeNull();
  });

  it("F6 regression: AppSwitcher, ControlCenter, OobeSetupOverlay, and CoraAgentHUD register Back handler synchronously in useLayoutEffect on DOM commit", async () => {
    const dom = setupFakeDom();
    const systemBack = vi.fn();
    InputRouter.setSystemHandlers({ home: vi.fn(), back: systemBack, command: () => false });

    vi.spyOn(NativeBridge.lifecycle, "getSnapshot").mockResolvedValue({
      hostMemoryMB: 512,
      systemTotalMB: 4096,
      systemFreeMB: 2048,
      lowMemory: false,
      channels: []
    });
    vi.spyOn(NativeBridge.system, "getStatus").mockResolvedValue({
      platform: "linux",
      arch: "x64",
      hostname: "CoraBox",
      serverURL: "http://127.0.0.1:8765",
      lanIPs: [],
      tvosMode: true,
      connectedClients: 0,
      players: [],
      mpvAvailable: true,
      mpvVersion: "0.39.0",
      ffmpegAvailable: true,
      hdrEnabled: true,
      audioPassthrough: false,
      audioDevices: [{ id: "auto", name: "Auto", active: true }],
      wifi: { supported: false, connectedSsid: null, networks: [] },
      bluetooth: { supported: false, devices: [] },
      cecSupported: false,
      prefs: { oobeCompleted: true }
    });
    vi.spyOn(NativeBridge.ai, "getConfig").mockResolvedValue({
      provider: "openai",
      baseURL: "",
      model: "gpt-4o-mini",
      systemPromptExtra: "",
      hasApiKey: false,
      maskedApiKey: "",
      visionMode: "auto",
      enableHostCli: true
    });

    root = createRoot(dom.container as unknown as HTMLElement);

    // Helper component that fires InputRouter.back() during the SAME layout-effect commit phase
    // (before any passive useEffect has executed).
    const CommitBackProbe: React.FC<{ active: boolean; selector: string; onProbe: (foundDom: boolean) => void }> = ({
      active,
      selector,
      onProbe
    }) => {
      useLayoutEffect(() => {
        if (!active) return;
        const foundDom = dom.container.querySelector(selector) !== null;
        onProbe(foundDom);
        InputRouter.back();
      }, [active, selector, onProbe]);
      return null;
    };

    // 1) AppSwitcher synchronous commit-phase Back handling + Escape key dismissal
    const setSwitcherOpen = vi.fn();
    const switcherProbes: boolean[] = [];
    await act(async () => {
      root!.render(
        React.createElement(SystemProvider, {
          value: makeTestSystemApi({ switcherOpen: true, setSwitcherOpen }),
          children: React.createElement(React.Fragment, {
            children: [
              React.createElement(AppSwitcher, { key: "as" }),
              React.createElement(CommitBackProbe, {
                key: "probe",
                active: true,
                selector: ".app-switcher-backdrop",
                onProbe: (found) => switcherProbes.push(found)
              })
            ]
          })
        })
      );
    });
    expect(switcherProbes).toEqual([true]);
    expect(setSwitcherOpen).toHaveBeenCalledWith(false);
    expect(systemBack).not.toHaveBeenCalled();

    // Also verify Escape short-press triggers setSwitcherOpen(false) cleanly
    setSwitcherOpen.mockClear();
    const uninstallKb = installKeyboard();
    try {
      await act(async () => {
        dom.fakeWin.emitKey("keydown", { key: "Escape" });
        dom.fakeWin.emitKey("keyup", { key: "Escape" });
      });
      expect(setSwitcherOpen).toHaveBeenCalledWith(false);
    } finally {
      uninstallKb();
    }

    // 2) ControlCenter synchronous commit-phase Back handling
    const setControlCenterOpen = vi.fn();
    const ccProbes: boolean[] = [];
    await act(async () => {
      root!.render(
        React.createElement(SystemProvider, {
          value: makeTestSystemApi({ controlCenterOpen: true, setControlCenterOpen }),
          children: React.createElement(React.Fragment, {
            children: [
              React.createElement(ControlCenter, { key: "cc" }),
              React.createElement(CommitBackProbe, {
                key: "probe",
                active: true,
                selector: ".cc-backdrop",
                onProbe: (found) => ccProbes.push(found)
              })
            ]
          })
        })
      );
    });
    expect(ccProbes).toEqual([true]);
    expect(setControlCenterOpen).toHaveBeenCalledWith(false);
    expect(systemBack).not.toHaveBeenCalled();

    // 3) CoraAgentHUD synchronous commit-phase Back handling
    const onAiClose = vi.fn();
    const aiProbes: boolean[] = [];
    await act(async () => {
      root!.render(
        React.createElement(SystemProvider, {
          value: makeTestSystemApi({ aiOpen: true }),
          children: React.createElement(React.Fragment, {
            children: [
              React.createElement(CoraAgentHUD, { key: "ai", open: true, onClose: onAiClose }),
              React.createElement(CommitBackProbe, {
                key: "probe",
                active: true,
                selector: ".cora-edge",
                onProbe: (found) => aiProbes.push(found)
              })
            ]
          })
        })
      );
    });
    expect(aiProbes).toEqual([true]);
    expect(onAiClose).toHaveBeenCalledTimes(1);
    expect(systemBack).not.toHaveBeenCalled();

    // 4) OobeSetupOverlay previewMode synchronous commit-phase Back handling
    const oobeProbes: boolean[] = [];
    await act(async () => {
      root!.render(
        React.createElement(SystemProvider, {
          value: makeTestSystemApi(),
          children: React.createElement(React.Fragment, {
            children: [
              React.createElement(OobeSetupOverlay, { key: "oobe", forceOpen: true }),
              React.createElement(CommitBackProbe, {
                key: "probe",
                active: true,
                selector: '[data-cora-oobe-fullscreen="true"]',
                onProbe: (found) => oobeProbes.push(found)
              })
            ]
          })
        })
      );
    });
    expect(oobeProbes).toEqual([true]);
    expect(dom.container.querySelector('[data-cora-oobe-fullscreen="true"]')).toBeNull();
    expect(systemBack).not.toHaveBeenCalled();

    // 5) HomeScreen does not hijack Back when AppSwitcher is open on top of HomeScreen
    const switcherCloseWithHome = vi.fn();
    await act(async () => {
      root!.render(
        React.createElement(SystemProvider, {
          value: makeTestSystemApi({ switcherOpen: true, setSwitcherOpen: switcherCloseWithHome }),
          children: React.createElement(React.Fragment, {
            children: [
              React.createElement(HomeScreen, { key: "home", paused: false }),
              React.createElement(AppSwitcher, { key: "as" })
            ]
          })
        })
      );
    });
    await act(async () => {
      InputRouter.back();
    });
    expect(switcherCloseWithHome).toHaveBeenCalledWith(false);
    expect(systemBack).not.toHaveBeenCalled();
  });

  it("F5/F6/F9/F10/F12 regression: system overlays isolate nav, Back, and passthroughMode over TVPlayerViewController, GameStage passthrough, and InstalledAppStage", async () => {
    const dom = setupFakeDom();
    const hostMsgs: Array<Record<string, unknown>> = [];
    (dom.fakeWin as unknown as { coraHost?: unknown }).coraHost = {
      postMessage: (msg: Record<string, unknown>) => hostMsgs.push(msg),
      onRemote: () => () => {},
      onPlayerTick: () => () => {}
    };

    vi.spyOn(NativeBridge.system, "getStatus").mockResolvedValue({
      platform: "linux",
      arch: "x64",
      hostname: "CoraBox",
      serverURL: "http://127.0.0.1:8765",
      lanIPs: [],
      tvosMode: true,
      connectedClients: 0,
      players: [],
      mpvAvailable: true,
      mpvVersion: "0.39.0",
      ffmpegAvailable: true,
      hdrEnabled: true,
      audioPassthrough: false,
      audioDevices: [{ id: "auto", name: "Auto", active: true }],
      wifi: { supported: false, connectedSsid: null, networks: [] },
      bluetooth: { supported: false, devices: [] },
      cecSupported: false
    });
    vi.spyOn(NativeBridge.ai, "getConfig").mockResolvedValue({
      provider: "openai",
      baseURL: "",
      model: "gpt-4o-mini",
      systemPromptExtra: "",
      hasApiKey: false,
      maskedApiKey: "",
      visionMode: "auto",
      enableHostCli: true
    });

    // 1) Passthrough suspension & restoration via pushModalOverlay()
    const rawKeys: string[] = [];
    const offRaw = InputRouter.onRawKey((ev) => rawKeys.push(`${ev.type}:${ev.key}`));
    const uninstallKb = installKeyboard();
    InputRouter.setPassthroughMode(true);
    expect(InputRouter.isPassthroughMode()).toBe(true);

    const releaseModal = InputRouter.pushModalOverlay();
    expect(InputRouter.isPassthroughMode()).toBe(false);
    dom.fakeWin.emitKey("keydown", { key: "ArrowDown" });
    expect(rawKeys).toEqual([]);

    releaseModal();
    expect(InputRouter.isPassthroughMode()).toBe(true);
    dom.fakeWin.emitKey("keydown", { key: "ArrowDown" });
    expect(rawKeys).toEqual(["keydown:ArrowDown"]);
    InputRouter.setPassthroughMode(false);
    uninstallKb();
    offRaw();

    // 2) ControlCenter & CoraAgentHUD over TVPlayerViewController: no seekDelta / togglePlay / drawer leak
    const setControlCenterOpen = vi.fn();
    const setAiOpen = vi.fn();
    const playerBack = vi.fn();
    root = createRoot(dom.container as unknown as HTMLElement);
    await act(async () => {
      root!.render(
        React.createElement(SystemProvider, {
          value: makeTestSystemApi({ controlCenterOpen: true, setControlCenterOpen, setAiOpen }),
          children: React.createElement(React.Fragment, {
            children: [
              React.createElement(TVPlayerViewController, {
                key: "pvc",
                src: "http://127.0.0.1:5244/dav/demo.mp4",
                preferNativeMpv: true,
                title: "Cast Movie",
                onBack: playerBack
              }),
              React.createElement(ControlCenter, { key: "cc", castingActive: true })
            ]
          })
        })
      );
      await Promise.resolve();
    });

    hostMsgs.length = 0;
    await act(async () => {
      InputRouter.dispatch({ type: "nav", key: "right" });
      InputRouter.dispatch({ type: "nav", key: "down" });
    });
    expect(hostMsgs.filter((m) => m.type === "nativePlayer.seekDelta" || m.type === "nativePlayer.togglePlay")).toEqual([]);
    expect(dom.container.querySelector(".tv-pvc-drawer")).toBeNull();
    expect(playerBack).not.toHaveBeenCalled();

    // Pressing select on first ControlCenter tile triggers Cora AI (not player togglePlay)
    await act(async () => {
      FocusEngine.select();
    });
    expect(setAiOpen).toHaveBeenCalledWith(true);
    expect(hostMsgs.filter((m) => m.type === "nativePlayer.togglePlay")).toEqual([]);

    // CoraAgentHUD open over TVPlayerViewController: ArrowDown must NOT open player drawer
    await act(async () => {
      root!.render(
        React.createElement(SystemProvider, {
          value: makeTestSystemApi({ aiOpen: true, setAiOpen }),
          children: React.createElement(React.Fragment, {
            children: [
              React.createElement(TVPlayerViewController, {
                key: "pvc",
                src: "http://127.0.0.1:5244/dav/demo.mp4",
                preferNativeMpv: true,
                title: "Cast Movie",
                onBack: playerBack
              }),
              React.createElement(CoraAgentHUD, { key: "hud", open: true, onClose: () => setAiOpen(false) })
            ]
          })
        })
      );
      await Promise.resolve();
    });
    await act(async () => {
      InputRouter.dispatch({ type: "nav", key: "down" });
    });
    expect(dom.container.querySelector(".tv-pvc-drawer")).toBeNull();

    // 3) ControlCenter over InstalledAppStage: remote nav:back closes ControlCenter without exiting app
    const installedExit = vi.fn();
    let ccOpen = true;
    const renderInstalledWithCC = async () => {
      await act(async () => {
        root!.render(
          React.createElement(SystemProvider, {
            value: makeTestSystemApi({
              controlCenterOpen: ccOpen,
              setControlCenterOpen: (v: boolean) => {
                ccOpen = v;
              }
            }),
            children: React.createElement(React.Fragment, {
              children: [
                React.createElement(InstalledAppStage, {
                  key: "inst",
                  app: {
                    id: "ext-demo",
                    tier: "external",
                    category: "Tools",
                    kind: "installed",
                    name: "Demo Installed",
                    description: "Demo",
                    tint: "#0A84FF",
                    entryUrl: "about:blank",
                    icon: { layers: [] }
                  },
                  launch: {},
                  active: true,
                  onExit: installedExit
                }),
                React.createElement(ControlCenter, { key: "cc" })
              ]
            })
          })
        );
        await Promise.resolve();
      });
    };

    await renderInstalledWithCC();
    await act(async () => {
      InputRouter.dispatch({ type: "nav", key: "back" });
    });
    expect(ccOpen).toBe(false);
    expect(installedExit).not.toHaveBeenCalled();

    // After ControlCenter closes, remote nav:back exits InstalledAppStage cleanly
    await renderInstalledWithCC();
    await act(async () => {
      InputRouter.dispatch({ type: "nav", key: "back" });
    });
    expect(installedExit).toHaveBeenCalledTimes(1);

    // 4) Sheet open over TVPlayerViewController suppresses player nav/back until closed
    let sheetOpen = true;
    const onSheetClose = vi.fn(() => {
      sheetOpen = false;
    });
    await act(async () => {
      root!.render(
        React.createElement(SystemProvider, {
          value: makeTestSystemApi(),
          children: React.createElement(React.Fragment, {
            children: [
              React.createElement(TVPlayerViewController, {
                key: "pvc",
                src: "http://127.0.0.1:5244/dav/demo.mp4",
                preferNativeMpv: true,
                title: "Cast Movie",
                onBack: playerBack
              }),
              React.createElement(Sheet, {
                key: "sh",
                id: "test-modal-sheet",
                open: sheetOpen,
                onClose: onSheetClose,
                title: "Modal",
                children: React.createElement("div", null, "Content")
              })
            ]
          })
        })
      );
      await Promise.resolve();
    });
    await act(async () => {
      InputRouter.dispatch({ type: "nav", key: "down" });
      InputRouter.dispatch({ type: "nav", key: "back" });
    });
    expect(dom.container.querySelector(".tv-pvc-drawer")).toBeNull();
    expect(onSheetClose).toHaveBeenCalledTimes(1);
    expect(playerBack).not.toHaveBeenCalled();

    delete (dom.fakeWin as unknown as { coraHost?: unknown }).coraHost;
  });
});
