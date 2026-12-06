import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("motion/react", () => {
  const MotionPass = (tag: string) =>
    React.forwardRef<HTMLElement, Record<string, unknown>>(
      ({ children, initial: _i, animate: _a, exit: _e, transition: _t, layout: _l, ...rest }, ref) =>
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

import { SystemProvider, useSystemState } from "./apps/AppManager";
import type { AppManifest } from "./apps/types";
import { NativeBridge } from "./bridge/nativeBridge";
import { CastingPlayerOverlay } from "./casting/CastingPlayerOverlay";
import { InputRouter } from "./input/InputRouter";
import { normalizeSystemPrefs, updateSystemPrefs } from "./prefs/systemPrefs";
import { ScreensaverOverlay } from "./screensaver/ScreensaverOverlay";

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
  captureListeners = new Map<string, Array<(ev: unknown) => void>>();
  src = "";
  poster = "";
  autoplay = false;
  loop = false;
  muted = false;
  playsInline = false;
  paused = false;
  currentTime = 0;
  duration = 120;
  playbackRate = 1;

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
  get children(): FakeElement[] {
    return this.childNodes.filter((c): c is FakeElement => c instanceof FakeElement);
  }
  setAttribute(name: string, val: string) {
    this.attrs.set(name, String(val));
    if (name === "id") this.id = String(val);
    if (name === "class") this.className = String(val);
    if (name === "src") this.src = String(val);
    if (name === "poster") this.poster = String(val);
  }
  getAttribute(name: string): string | null {
    if (name === "id" && this.id) return this.id;
    if (name === "class" && this.className) return this.className;
    if (name === "src" && this.src) return this.src;
    if (name === "poster" && this.poster) return this.poster;
    return this.attrs.get(name) ?? null;
  }
  removeAttribute(name: string) {
    this.attrs.delete(name);
    if (name === "src") this.src = "";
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
  addEventListener(type: string, fn: (ev: unknown) => void, options?: boolean | { capture?: boolean }) {
    const isCapture = options === true || (typeof options === "object" && Boolean(options?.capture));
    const map = isCapture ? this.captureListeners : this.listeners;
    const list = map.get(type) ?? [];
    list.push(fn);
    map.set(type, list);
  }
  removeEventListener(type: string, fn: (ev: unknown) => void, options?: boolean | { capture?: boolean }) {
    const isCapture = options === true || (typeof options === "object" && Boolean(options?.capture));
    const map = isCapture ? this.captureListeners : this.listeners;
    const list = map.get(type) ?? [];
    map.set(
      type,
      list.filter((f) => f !== fn)
    );
  }
  dispatchEvent(ev: { type: string; target?: unknown }) {
    ev.target = ev.target ?? this;
    const ancestors: FakeElement[] = [];
    let cur = this.parentElement;
    while (cur) {
      ancestors.unshift(cur);
      cur = cur.parentElement;
    }
    for (const anc of ancestors) {
      for (const fn of [...(anc.captureListeners.get(ev.type) ?? [])]) fn(ev);
    }
    for (const fn of [...(this.captureListeners.get(ev.type) ?? [])]) fn(ev);
    for (const fn of [...(this.listeners.get(ev.type) ?? [])]) fn(ev);
    return true;
  }
  getBoundingClientRect() {
    return { left: 0, top: 0, right: 1920, bottom: 1080, width: 1920, height: 1080, x: 0, y: 0, toJSON: () => {} };
  }
  focus() {}
  blur() {}
  play() {
    this.paused = false;
    this.dispatchEvent({ type: "play" });
    return Promise.resolve();
  }
  pause() {
    this.paused = true;
    this.dispatchEvent({ type: "pause" });
  }
  load() {}
  querySelectorAll(sel: string): FakeElement[] {
    const selectors = sel.split(",").map((s) => s.trim()).filter(Boolean);
    const matchPart = (child: FakeElement, s: string): boolean => {
      if (s.startsWith("#")) return child.id === s.slice(1);
      if (s.includes(".")) {
        const [tagPart, ...clsParts] = s.split(".");
        if (tagPart && child.tagName.toLowerCase() !== tagPart.toLowerCase()) return false;
        const have = child.className.split(/\s+/).filter(Boolean);
        return clsParts.filter(Boolean).every((c) => have.includes(c));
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
    createTextNode: (v: string) => {
      const t = new FakeText(v);
      t.ownerDocument = fakeDoc;
      return t;
    },
    createComment: (v: string) => {
      const c = new FakeComment(v);
      c.ownerDocument = fakeDoc;
      return c;
    },
    createDocumentFragment: () => {
      const f = new FakeFragment();
      f.ownerDocument = fakeDoc;
      return f;
    },
    querySelector: (s: string) => docEl.querySelector(s),
    querySelectorAll: (s: string) => docEl.querySelectorAll(s),
    getElementById: (id: string) => docEl.querySelector(`#${id}`),
    addEventListener: () => {},
    removeEventListener: () => {}
  };
  docEl.appendChild(headEl);
  docEl.appendChild(bodyEl);
  docEl.ownerDocument = fakeDoc;
  headEl.ownerDocument = fakeDoc;
  bodyEl.ownerDocument = fakeDoc;
  container.ownerDocument = fakeDoc;

  const fakeWin = {
    document: fakeDoc,
    location: { origin: "http://127.0.0.1:8765", search: "" },
    innerWidth: 1920,
    innerHeight: 1080,
    HTMLIFrameElement: class FakeHTMLIFrameElement extends FakeElement {},
    HTMLInputElement: class FakeHTMLInputElement extends FakeElement {},
    HTMLTextAreaElement: class FakeHTMLTextAreaElement extends FakeElement {},
    SVGElement: FakeElement,
    setInterval: globalThis.setInterval.bind(globalThis),
    clearInterval: globalThis.clearInterval.bind(globalThis),
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    requestAnimationFrame: (cb: (ts: number) => void) => setTimeout(() => cb(performance.now()), 16),
    cancelAnimationFrame: (id: number) => clearTimeout(id as unknown as ReturnType<typeof setTimeout>),
    addEventListener: (type: string, fn: (ev: unknown) => void) => {
      const list = winListeners.get(type) ?? [];
      list.push(fn);
      winListeners.set(type, list);
    },
    removeEventListener: (type: string, fn: (ev: unknown) => void) => {
      const list = winListeners.get(type) ?? [];
      winListeners.set(type, list.filter((f) => f !== fn));
    },
    dispatchEvent: (ev: { type: string }) => {
      for (const fn of [...(winListeners.get(ev.type) ?? [])]) fn(ev);
      return true;
    },
    matchMedia: () => ({ matches: false })
  };
  fakeDoc.defaultView = fakeWin;

  Object.defineProperty(globalThis, "localStorage", { value: createMemoryStorage(), configurable: true });
  Object.defineProperty(globalThis, "window", { value: fakeWin, configurable: true });
  Object.defineProperty(globalThis, "document", { value: fakeDoc, configurable: true });
  Object.defineProperty(globalThis, "HTMLElement", { value: FakeElement, configurable: true });
  Object.defineProperty(globalThis, "SVGElement", { value: FakeElement, configurable: true });
  Object.defineProperty(globalThis, "Element", { value: FakeElement, configurable: true });
  Object.defineProperty(globalThis, "Node", { value: FakeNode, configurable: true });
  Object.defineProperty(globalThis, "navigator", {
    value: { platform: "MacIntel", onLine: true },
    configurable: true
  });

  return { container, docEl, fakeWin };
}

describe("M4 F8 4K Aerial Screensaver & F10 DLNA CastingPlayerOverlay", () => {
  const roots: Array<ReturnType<typeof createRoot>> = [];

  beforeEach(() => {
    vi.spyOn(NativeBridge, "sound").mockImplementation(() => {});
    vi.spyOn(NativeBridge, "syncRemoteState").mockImplementation(() => {});
  });

  afterEach(() => {
    for (const r of roots.splice(0)) {
      act(() => r.unmount());
    }
    vi.restoreAllMocks();
    vi.useRealTimers();
    delete (globalThis as Record<string, unknown>).window;
    delete (globalThis as Record<string, unknown>).document;
    delete (globalThis as Record<string, unknown>).navigator;
  });

  it("normalizes F8 aerialVideoDirs and F10 casting prefs cleanly", () => {
    const prefs = normalizeSystemPrefs({
      aerialVideoDirs: [" /mnt/nas/4k ", "/mnt/nas/4k", ""],
      dlnaEnabled: false,
      airplayEnabled: true,
      castingName: "  客厅电视  "
    });
    expect(prefs.aerialVideoDirs).toEqual(["/mnt/nas/4k"]);
    expect(prefs.dlnaEnabled).toBe(false);
    expect(prefs.airplayEnabled).toBe(true);
    expect(prefs.castingName).toBe("客厅电视");
  });

  it("never renders <video> on compact memoryTier and renders SVG illustration fallback", async () => {
    const { container } = setupFakeDom();
    updateSystemPrefs({ screensaverStyle: "aerial" }, { syncHost: false });

    vi.spyOn(NativeBridge.system, "getStatus").mockResolvedValue({
      platform: "linux",
      arch: "x64",
      hostname: "coraos",
      serverURL: "http://127.0.0.1:8765",
      tvosMode: true,
      memoryTier: "compact",
      connectedClients: 0,
      players: [],
      mpvAvailable: true,
      mpvVersion: null,
      ffmpegAvailable: true,
      hdrEnabled: false,
      audioPassthrough: false,
      audioDevices: [],
      wifi: { supported: false, connectedSsid: null, networks: [] },
      bluetooth: { supported: false, devices: [] },
      cecSupported: false
    });
    vi.spyOn(NativeBridge.screensaver, "getAerials").mockResolvedValue({
      ok: true,
      memoryTier: "compact",
      networkOnline: true,
      lowBandwidthHint: false,
      cachingActive: false,
      dirs: [],
      cachedCount: 0,
      items: [
        {
          id: "iceland-fjord",
          kicker: "AERIAL",
          title: "Iceland",
          subtitle: "4K",
          source: "remote",
          url: "https://example.com/a.mp4",
          videoUrl: "https://example.com/a.mp4",
          mime: "video/mp4",
          ready: false,
          cached: false,
          sizeBytes: 0
        }
      ],
      stats: { cachedCount: 0, cachedBytes: 0, localCount: 0, maxCacheBytes: 0, diskFreeBytes: null }
    });

    const root = createRoot(container as unknown as HTMLElement);
    roots.push(root);

    await act(async () => {
      root.render(React.createElement(ScreensaverOverlay, { phase: "home", initialActive: true }));
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(container.querySelectorAll("video").length).toBe(0);
    expect(container.querySelectorAll("img.tv-ss-backdrop-media").length).toBe(1);
    expect(container.textContent).toContain("4GB");
  });

  it("renders <video> for cached 4K aerials on standard tier, falls back to SVG on error, and switches scenes on ArrowRight", async () => {
    const { container } = setupFakeDom();
    updateSystemPrefs({ screensaverStyle: "aerial" }, { syncHost: false });

    vi.spyOn(NativeBridge.system, "getStatus").mockResolvedValue({
      platform: "darwin",
      arch: "arm64",
      hostname: "mac",
      serverURL: "http://127.0.0.1:8765",
      tvosMode: false,
      memoryTier: "standard",
      connectedClients: 0,
      players: [],
      mpvAvailable: true,
      mpvVersion: null,
      ffmpegAvailable: true,
      hdrEnabled: false,
      audioPassthrough: false,
      audioDevices: [],
      wifi: { supported: false, connectedSsid: null, networks: [] },
      bluetooth: { supported: false, devices: [] },
      cecSupported: false
    });
    vi.spyOn(NativeBridge.screensaver, "getAerials").mockResolvedValue({
      ok: true,
      memoryTier: "standard",
      networkOnline: true,
      lowBandwidthHint: false,
      cachingActive: false,
      dirs: ["/Volumes/NAS/Aerials"],
      cachedCount: 1,
      items: [
        {
          id: "iceland-fjord",
          kicker: "AERIAL · ICELAND",
          title: "Iceland",
          subtitle: "4K",
          source: "builtin-cache",
          url: "/api/screensaver/video?id=iceland-fjord",
          videoUrl: "/api/screensaver/video?id=iceland-fjord",
          mime: "video/mp4",
          ready: true,
          cached: true,
          sizeBytes: 102400
        },
        {
          id: "dolomites-dawn",
          kicker: "AERIAL · ITALY",
          title: "Dolomites",
          subtitle: "4K",
          source: "remote",
          url: "https://example.com/dolomites.mp4",
          videoUrl: "https://example.com/dolomites.mp4",
          mime: "video/mp4",
          ready: false,
          cached: false,
          sizeBytes: 0
        }
      ],
      stats: { cachedCount: 1, cachedBytes: 102400, localCount: 0, maxCacheBytes: 1000000, diskFreeBytes: 5000000 }
    });

    const root = createRoot(container as unknown as HTMLElement);
    roots.push(root);

    await act(async () => {
      root.render(React.createElement(ScreensaverOverlay, { phase: "home", initialActive: true }));
    });
    await act(async () => {
      await Promise.resolve();
    });

    const videoEl = container.querySelector("video.tv-ss-backdrop-video");
    expect(videoEl).not.toBeNull();
    expect(videoEl?.getAttribute("src")).toBe("/api/screensaver/video?id=iceland-fjord");

    // Simulate video error -> fallback to SVG illustration
    await act(async () => {
      videoEl?.dispatchEvent({ type: "error" });
    });
    expect(container.querySelectorAll("video").length).toBe(0);
    expect(container.querySelectorAll("img.tv-ss-backdrop-media").length).toBe(1);

    // ArrowRight switches to scene 2 (dolomites-dawn)
    await act(async () => {
      globalThis.window.dispatchEvent({
        type: "keydown",
        key: "ArrowRight",
        preventDefault: () => {},
        stopPropagation: () => {}
      } as unknown as Event);
    });
    const videoEl2 = container.querySelector("video.tv-ss-backdrop-video");
    expect(videoEl2?.getAttribute("src")).toBe("https://example.com/dolomites.mp4");

    // suppressed={true} dismisses active screensaver
    await act(async () => {
      root.render(React.createElement(ScreensaverOverlay, { phase: "home", initialActive: true, suppressed: true }));
    });
    expect(container.querySelector(".tv-screensaver")).toBeNull();
  });

  it("mounts TVPlayerViewController on cast:open, calls onCastStart, and reports STOPPED on Back", async () => {
    const { container } = setupFakeDom();
    const castStarts: number[] = [];
    const castActiveStates: boolean[] = [];
    const reportedStates: Array<Record<string, unknown>> = [];
    const remoteListeners = new Set<(cmd: unknown) => void>();

    vi.spyOn(NativeBridge, "onRemoteCommand").mockImplementation((fn) => {
      remoteListeners.add(fn as (cmd: unknown) => void);
      return () => remoteListeners.delete(fn as (cmd: unknown) => void);
    });
    vi.spyOn(NativeBridge.casting, "reportDlnaState").mockImplementation(async (payload) => {
      reportedStates.push(payload as unknown as Record<string, unknown>);
      return { ok: true };
    });

    const root = createRoot(container as unknown as HTMLElement);
    roots.push(root);

    await act(async () => {
      root.render(
        React.createElement(CastingPlayerOverlay, {
          phase: "home",
          onCastStart: () => castStarts.push(Date.now()),
          onCastActiveChange: (active) => castActiveStates.push(active)
        })
      );
    });

    expect(container.querySelector(".cora-casting-overlay")).toBeNull();

    // Dispatch cast:open from CrossHost
    await act(async () => {
      for (const fn of remoteListeners) {
        fn({
          type: "cast",
          action: "open",
          sessionId: "dlna_sess_1",
          url: "http://192.168.1.20/cast.mp4",
          title: "Cast Movie",
          stringValue: "Bilibili Cast"
        });
      }
    });

    expect(castStarts.length).toBe(1);
    expect(castActiveStates.at(-1)).toBe(true);
    const overlay = container.querySelector(".cora-casting-overlay");
    expect(overlay).not.toBeNull();
    expect(overlay?.textContent).toContain("Cast Movie");
    expect(overlay?.textContent).toContain("DLNA");

    // Press Back -> exits CastingPlayerOverlay and reports STOPPED
    await act(async () => {
      InputRouter.back();
    });

    expect(container.querySelector(".cora-casting-overlay")).toBeNull();
    expect(castActiveStates.at(-1)).toBe(false);
    expect(reportedStates).toContainEqual({
      sessionId: "dlna_sess_1",
      state: "STOPPED",
      reason: "user_back"
    });
  });

  it("resumes browser-mode <video> cleanly on cast:pause -> cast:play (!isNativeHost)", async () => {
    const { container } = setupFakeDom();
    const remoteListeners = new Set<(cmd: unknown) => void>();

    vi.spyOn(NativeBridge, "onRemoteCommand").mockImplementation((fn) => {
      remoteListeners.add(fn as (cmd: unknown) => void);
      return () => remoteListeners.delete(fn as (cmd: unknown) => void);
    });
    vi.spyOn(NativeBridge.casting, "reportDlnaState").mockResolvedValue({ ok: true });

    const root = createRoot(container as unknown as HTMLElement);
    roots.push(root);

    await act(async () => {
      root.render(React.createElement(CastingPlayerOverlay, { phase: "home" }));
    });

    await act(async () => {
      for (const fn of remoteListeners) {
        fn({
          type: "cast",
          action: "open",
          sessionId: "dlna_browser_1",
          url: "http://192.168.1.20/browser-cast.mp4",
          title: "Browser Cast"
        });
      }
    });

    const videoEl = container.querySelector("video") as unknown as FakeElement | null;
    expect(videoEl).not.toBeNull();
    expect(videoEl?.paused).toBe(false);

    // cast:pause -> pauses <video>
    await act(async () => {
      for (const fn of remoteListeners) {
        fn({ type: "cast", action: "pause", sessionId: "dlna_browser_1" });
      }
    });
    expect(videoEl?.paused).toBe(true);

    // cast:play -> resumes <video> (was deadlocked before fix)
    await act(async () => {
      for (const fn of remoteListeners) {
        fn({ type: "cast", action: "play", sessionId: "dlna_browser_1" });
      }
    });
    expect(videoEl?.paused).toBe(false);

    // Second cast:pause still works cleanly
    await act(async () => {
      for (const fn of remoteListeners) {
        fn({ type: "cast", action: "pause", sessionId: "dlna_browser_1" });
      }
    });
    expect(videoEl?.paused).toBe(true);
  });

  it("preserves nas.play remote state when cast:open exits an open app and during mid-cast URI switch, restoring launcher on exit", async () => {
    const { container, docEl } = setupFakeDom();
    const remoteListeners = new Set<(cmd: unknown) => void>();
    const syncCalls: Array<Record<string, unknown>> = [];

    (NativeBridge.syncRemoteState as unknown as ReturnType<typeof vi.fn>).mockImplementation((params: Record<string, unknown>) => {
      syncCalls.push(params);
    });
    vi.spyOn(NativeBridge, "onRemoteCommand").mockImplementation((fn) => {
      remoteListeners.add(fn as (cmd: unknown) => void);
      return () => remoteListeners.delete(fn as (cmd: unknown) => void);
    });
    vi.spyOn(NativeBridge.apps, "listInstalled").mockResolvedValue([]);
    vi.spyOn(NativeBridge.casting, "reportDlnaState").mockResolvedValue({ ok: true });

    const dummyApps: AppManifest[] = [
      {
        id: "tv-settings",
        tier: "system",
        category: "系统",
        kind: "react",
        name: "设置",
        description: "系统设置",
        tint: "#0A84FF",
        icon: { layers: [] },
        entry: async () => ({ default: () => React.createElement("div", null, "Settings") })
      }
    ];
    const emptyExternalApps: AppManifest[] = [];

    const apiBox: { current: ReturnType<typeof useSystemState> | null } = { current: null };
    const Harness: React.FC = () => {
      const [castingActive, setCastingActive] = React.useState(false);
      const sys = useSystemState(dummyApps, emptyExternalApps, { suppressLauncherRemoteSync: castingActive });
      apiBox.current = sys;

      // Mirror AppHost close/launch settlement transitions
      React.useEffect(() => {
        if (sys.session.phase === "launching") {
          sys.onLaunchSettled();
        } else if (sys.session.phase === "closing") {
          const id = window.setTimeout(() => sys.onCloseSettled(), 25);
          return () => window.clearTimeout(id);
        }
      }, [sys.session.phase, sys.onLaunchSettled, sys.onCloseSettled]);

      return (
        <SystemProvider value={sys.api}>
          <CastingPlayerOverlay
            phase={sys.session.phase}
            onCastStart={() => {
              if (sys.session.phase !== "home") sys.api.exit();
            }}
            onCastActiveChange={setCastingActive}
          />
        </SystemProvider>
      );
    };

    const root = createRoot(container as unknown as HTMLElement);
    roots.push(root);

    await act(async () => {
      root.render(React.createElement(Harness));
    });
    await act(async () => {
      await Promise.resolve();
    });

    // 1. Open tv-settings -> phase === "open"
    await act(async () => {
      apiBox.current?.api.launch("tv-settings");
    });
    expect(apiBox.current?.session.phase).toBe("open");
    syncCalls.length = 0;

    // 2. cast:open arrives while app is open -> triggers AppManager.exit() (closing -> home)
    await act(async () => {
      for (const fn of remoteListeners) {
        fn({
          type: "cast",
          action: "open",
          sessionId: "dlna_a",
          url: "http://192.168.1.20/a.mp4",
          title: "Movie A"
        });
      }
    });
    expect(docEl.dataset.coraCastingActive).toBe("1");

    // Wait for async AppHost close settlement to transition phase -> "home"
    await act(async () => {
      await new Promise((r) => setTimeout(r, 60));
    });
    expect(apiBox.current?.session.phase).toBe("home");

    // Verify AppManager did NOT overwrite nas.play with launcher!
    expect(syncCalls.some((c) => c.scene === "launcher")).toBe(false);
    expect(syncCalls.at(-1)?.scene).toBe("nas.play");
    expect(syncCalls.at(-1)?.activeAppName).toBe("Movie A");

    // 3. Mid-cast URI switch (dlna_a -> dlna_b)
    syncCalls.length = 0;
    await act(async () => {
      for (const fn of remoteListeners) {
        fn({
          type: "cast",
          action: "open",
          sessionId: "dlna_b",
          url: "http://192.168.1.20/b.mp4",
          title: "Movie B"
        });
      }
    });
    expect(syncCalls.some((c) => c.scene === "launcher")).toBe(false);
    expect(syncCalls.at(-1)?.scene).toBe("nas.play");
    expect(syncCalls.at(-1)?.activeAppName).toBe("Movie B");

    // 4. Exit casting via Back -> clears dataset flag and restores launcher remote state
    syncCalls.length = 0;
    await act(async () => {
      InputRouter.back();
    });
    expect(docEl.dataset.coraCastingActive).toBeUndefined();
    expect(syncCalls.at(-1)).toEqual({
      scene: "launcher",
      activeAppName: "CoraOS",
      activeGameId: null,
      player: {}
    });
  });
});
