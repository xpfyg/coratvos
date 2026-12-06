import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NativeBridge, updateSystemPrefs } from "@cora/sdk";
import { FocusEngine } from "../../system/focus/FocusEngine";
import { InputRouter } from "../../system/input/InputRouter";
import { SystemProvider, type SystemApi } from "../../system/apps/AppManager";
import NASCinemaApp from "./App";
import { ArtworkImg } from "./components/ArtworkImg";
import { CapsuleNavbar } from "./components/CapsuleNavbar";
import { NasPoster } from "./components/NasPoster";
import { ServerEditorSheet } from "./components/ServerEditorSheet";
import { FilesBrowser } from "./screens/FilesBrowser";
import { Library } from "./screens/Library";
import { MediaDetail } from "./screens/MediaDetail";
import { NasPlayerScreen } from "./screens/NasPlayerScreen";
import { SearchScreen } from "./screens/SearchScreen";
import { SettingsScreen } from "./screens/SettingsScreen";
import { DEFAULT_NAS_SETTINGS, STORAGE_KEY } from "./store";
import type { NASMediaItem, WebDAVServerConfig } from "./types";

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

function matchesSimpleSelector(el: FakeElement, sel: string): boolean {
  let rem = sel;
  if (rem.startsWith("#")) {
    return el.id === rem.slice(1);
  }
  if (rem.startsWith("[") && rem.endsWith("]")) {
    const attr = rem.slice(1, -1);
    return el.attributes.has(attr);
  }
  const dotIdx = rem.indexOf(".");
  if (dotIdx > 0) {
    const tag = rem.slice(0, dotIdx);
    const clsPart = rem.slice(dotIdx + 1);
    if (el.tagName.toLowerCase() !== tag.toLowerCase()) return false;
    return clsPart.split(".").filter(Boolean).every((c) => el.classList.contains(c));
  }
  if (rem.startsWith(".")) {
    const parts = rem.slice(1).split(".").filter(Boolean);
    return parts.every((c) => el.classList.contains(c));
  }
  return el.tagName.toLowerCase() === rem.toLowerCase();
}

class FakeNode {
  parentNode: FakeNode | null = null;
  childNodes: FakeNode[] = [];
  ownerDocument: unknown = null;
  get parentElement(): FakeElement | null {
    return this.parentNode instanceof FakeElement ? this.parentNode : null;
  }
  appendChild(child: FakeNode) {
    if (child instanceof FakeFragment) {
      for (const c of [...child.childNodes]) this.appendChild(c);
      child.childNodes = [];
      return child;
    }
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }
  insertBefore(child: FakeNode, ref: FakeNode | null) {
    if (!ref) return this.appendChild(child);
    if (child instanceof FakeFragment) {
      for (const c of [...child.childNodes]) this.insertBefore(c, ref);
      child.childNodes = [];
      return child;
    }
    if (child.parentNode) child.parentNode.removeChild(child);
    const idx = this.childNodes.indexOf(ref);
    if (idx < 0) return this.appendChild(child);
    child.parentNode = this;
    this.childNodes.splice(idx, 0, child);
    return child;
  }
  removeChild(child: FakeNode) {
    const idx = this.childNodes.indexOf(child);
    if (idx >= 0) {
      this.childNodes.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }
  get textContent(): string {
    return this.childNodes.map((c) => c.textContent).join("");
  }
  set textContent(v: string) {
    this.childNodes = v ? [new FakeText(v)] : [];
  }
}

class FakeFragment extends FakeNode {}
class FakeText extends FakeNode {
  nodeType = 3;
  nodeValue: string;
  constructor(v: string) {
    super();
    this.nodeValue = v;
  }
  get textContent() {
    return this.nodeValue;
  }
  set textContent(v: string) {
    this.nodeValue = v;
  }
}
class FakeComment extends FakeNode {
  nodeType = 8;
  nodeValue: string;
  constructor(v: string) {
    super();
    this.nodeValue = v;
  }
  get textContent() {
    return "";
  }
}
class FakeElement extends FakeNode {
  nodeType = 1;
  tagName: string;
  className = "";
  id = "";
  style: Record<string, unknown> = {
    setProperty: (k: string, v: string) => {
      this.style[k] = v;
    },
    getPropertyValue: (k: string) => {
      const val = this.style[k];
      return typeof val === "string" ? val : "";
    }
  };
  attributes = new Map<string, string>();
  listeners = new Map<string, Set<(e: unknown) => void>>();
  value = "";
  disabled = false;
  type = "";
  placeholder = "";
  scrollTop = 0;
  clientHeight = 1080;

  constructor(tag: string) {
    super();
    this.tagName = tag.toUpperCase();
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
  setAttribute(k: string, v: string) {
    this.attributes.set(k, String(v));
    if (k === "class") this.className = String(v);
    if (k === "id") this.id = String(v);
  }
  getAttribute(k: string) {
    if (k === "class") return this.className;
    if (k === "id") return this.id;
    return this.attributes.get(k) ?? null;
  }
  removeAttribute(k: string) {
    this.attributes.delete(k);
  }
  addEventListener(type: string, fn: (e: unknown) => void) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)!.add(fn);
  }
  removeEventListener(type: string, fn: (e: unknown) => void) {
    this.listeners.get(type)?.delete(fn);
  }
  dispatchEvent(ev: Record<string, unknown>) {
    if (!ev.target) ev.target = this;
    let stopped = false;
    ev.stopPropagation = () => {
      stopped = true;
    };
    ev.preventDefault = () => {};
    let cur: FakeNode | null = this;
    while (cur && !stopped) {
      if (cur instanceof FakeElement) {
        ev.currentTarget = cur;
        for (const fn of cur.listeners.get(String(ev.type)) ?? []) fn(ev);
      }
      cur = cur.parentNode;
    }
    return true;
  }
  focus() {
    if (this.ownerDocument) {
      (this.ownerDocument as { activeElement: unknown }).activeElement = this;
    }
    this.dispatchEvent({ type: "focus", bubbles: true });
    this.dispatchEvent({ type: "focusin", bubbles: true });
  }
  blur() {
    this.dispatchEvent({ type: "blur", bubbles: true });
  }
  click() {
    this.dispatchEvent({ type: "click", bubbles: true });
  }
  animate() {
    return { cancel() {} };
  }
  scrollTo(opts?: { top?: number }) {
    if (opts && typeof opts.top === "number") this.scrollTop = opts.top;
  }
  getBoundingClientRect() {
    return { left: 100, top: 100, right: 300, bottom: 200, width: 200, height: 100, x: 100, y: 100 };
  }
  querySelectorAll(selector: string): FakeElement[] {
    const results: FakeElement[] = [];
    const branches = selector.split(",").map((s) => s.trim()).filter(Boolean);
    const visit = (node: FakeNode, ancestors: FakeElement[]) => {
      for (const child of node.childNodes) {
        if (child instanceof FakeElement) {
          const matched = branches.some((b) => {
            const parts = b.split(/\s+/).filter(Boolean);
            if (parts.length === 1) return matchesSimpleSelector(child, parts[0]);
            if (parts.length === 2) {
              return (
                matchesSimpleSelector(child, parts[1]) &&
                ancestors.some((anc) => matchesSimpleSelector(anc, parts[0]))
              );
            }
            return false;
          });
          if (matched) results.push(child);
          visit(child, [...ancestors, child]);
        }
      }
    };
    visit(this, []);
    return results;
  }
}

function setupFakeDom() {
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  const docListeners = new Map<string, Set<(e: unknown) => void>>();
  const winListeners = new Map<string, Set<(e: unknown) => void>>();
  const documentElement = new FakeElement("html");
  const body = new FakeElement("body");
  const head = new FakeElement("head");
  const container = new FakeElement("div");
  body.appendChild(container);

  const fakeDoc = {
    nodeType: 9,
    documentElement,
    body,
    head,
    activeElement: body,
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
    getElementById: () => null,
    querySelectorAll: (sel: string) => body.querySelectorAll(sel),
    addEventListener: (t: string, fn: (e: unknown) => void) => {
      if (!docListeners.has(t)) docListeners.set(t, new Set());
      docListeners.get(t)!.add(fn);
    },
    removeEventListener: (t: string, fn: (e: unknown) => void) => {
      docListeners.get(t)?.delete(fn);
    }
  };
  documentElement.ownerDocument = fakeDoc;
  body.ownerDocument = fakeDoc;
  head.ownerDocument = fakeDoc;
  container.ownerDocument = fakeDoc;

  class FakeHTMLIFrameElement extends FakeElement {}
  const fakeWin = {
    document: fakeDoc,
    HTMLIFrameElement: FakeHTMLIFrameElement,
    innerWidth: 1920,
    innerHeight: 1080,
    navigator: { userAgent: "node-vitest" },
    setTimeout: (...args: Parameters<typeof setTimeout>) => setTimeout(...args),
    clearTimeout: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
    setInterval: (...args: Parameters<typeof setInterval>) => setInterval(...args),
    clearInterval: (id: ReturnType<typeof setInterval>) => clearInterval(id),
    addEventListener: (t: string, fn: (e: unknown) => void) => {
      if (!winListeners.has(t)) winListeners.set(t, new Set());
      winListeners.get(t)!.add(fn);
    },
    removeEventListener: (t: string, fn: (e: unknown) => void) => {
      winListeners.get(t)?.delete(fn);
    },
    coraHost: {
      postMessage: vi.fn(),
      onPlayerTick: vi.fn(() => () => {}),
      invokeChannelRpc: async () => ({ ok: true })
    }
  };

  Object.assign(globalThis, {
    Node: FakeNode,
    Element: FakeElement,
    HTMLElement: FakeElement,
    HTMLIFrameElement: FakeHTMLIFrameElement,
    document: fakeDoc,
    window: fakeWin,
    requestAnimationFrame: (cb: () => void) => setTimeout(cb, 0),
    cancelAnimationFrame: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
    getComputedStyle: () => ({ overflowX: "visible", overflowY: "visible" })
  });

  return { container, fakeWin };
}

const SAMPLE_SERVER: WebDAVServerConfig = {
  id: "srv-1",
  name: "OpenList",
  baseURL: "http://192.168.2.114:5244/dav",
  username: "xpfyg",
  password: "secret",
  scanSubdirs: true
};

const SAMPLE_SERIES: NASMediaItem = {
  id: "tv|群星|2024",
  kind: "tvSeries",
  title: "群星",
  originalTitle: "Constellation",
  year: "2024",
  rating: 7.9,
  overview: "宇航员乔在空间站事故后返回地球，却发现生活记忆出现神秘错位。",
  genres: ["科幻", "悬疑"],
  posterURL: "https://image.tmdb.org/t/p/w500/const_p.jpg",
  backdropURL: "https://image.tmdb.org/t/p/w1280/const_b.jpg",
  logoURL: "https://image.tmdb.org/t/p/w500/const_logo.png",
  tmdbID: 221851,
  runtimeMin: 55,
  badges: ["4K", "DV", "HDR", "Atmos"],
  resolutionBadge: "4K HDR",
  metadataSource: "tmdb",
  cast: [
    { name: "Noomi Rapace", role: "Jo Ericsson", kind: "cast" },
    { name: "Jonathan Banks", role: "Henry Caldera", kind: "cast" }
  ],
  episodesMeta: {
    S01E01: {
      season: 1,
      episode: 1,
      title: "受伤的天使",
      overview: "空间站突发未知撞击事故。",
      stillURL: "https://image.tmdb.org/t/p/w780/ep1.jpg"
    },
    S02E01: {
      season: 2,
      episode: 1,
      title: "第二季首集",
      overview: "平行宇宙线索展开。",
      stillURL: "https://image.tmdb.org/t/p/w780/s2ep1.jpg"
    }
  },
  files: [
    {
      id: "ep1",
      serverID: "srv-1",
      fileName: "Constellation.S01E01.2160p.DV.HDR.Atmos.mkv",
      parentFolder: "群星",
      remoteURL: "http://192.168.2.114:5244/dav/s01e01.mkv",
      sizeBytes: 4_000_000_000,
      seasonNumber: 1,
      episodeNumber: 1,
      subtitleURLs: ["http://192.168.2.114:5244/dav/s01e01.ass"]
    },
    {
      id: "s2ep1",
      serverID: "srv-1",
      fileName: "Constellation.S02E01.2160p.mkv",
      parentFolder: "群星",
      remoteURL: "http://192.168.2.114:5244/dav/s02e01.mkv",
      sizeBytes: 4_000_000_000,
      seasonNumber: 2,
      episodeNumber: 1,
      subtitleURLs: []
    }
  ],
  watchProgressSeconds: 320,
  watchDurationSeconds: 3000,
  lastPlayedFileID: "ep1"
};

const SAMPLE_MULTI_MOVIE: NASMediaItem = {
  id: "movie|m1",
  kind: "movie",
  title: "沙丘",
  originalTitle: "Dune",
  year: "2021",
  rating: 7.8,
  overview: "保罗·厄崔迪前往沙丘星球。",
  genres: ["科幻"],
  posterURL: "https://image.tmdb.org/t/p/w500/dune.jpg",
  backdropURL: "https://image.tmdb.org/t/p/w1280/dune_b.jpg",
  tmdbID: 438631,
  badges: ["4K", "DV", "1080P"],
  resolutionBadge: "4K HDR",
  metadataSource: "nfo",
  files: [
    {
      id: "dune-4k",
      serverID: "srv-1",
      fileName: "Dune.2021.2160p.DV.mkv",
      parentFolder: "Movies",
      remoteURL: "http://192.168.2.114:5244/dav/dune-4k.mkv",
      sizeBytes: 45_000_000_000,
      subtitleURLs: []
    },
    {
      id: "dune-1080",
      serverID: "srv-1",
      fileName: "Dune.2021.1080p.mkv",
      parentFolder: "Movies",
      remoteURL: "http://192.168.2.114:5244/dav/dune-1080.mkv",
      sizeBytes: 12_000_000_000,
      subtitleURLs: []
    }
  ]
};

describe("NAS Cinema M5 UI Integration (F15–F18 & Design Guardrails)", () => {
  let root: ReturnType<typeof createRoot> | null = null;
  const origFetch = globalThis.fetch;

  beforeEach(() => {
    Object.defineProperty(globalThis, "localStorage", {
      value: createMemoryStorage(),
      configurable: true
    });
    updateSystemPrefs({ language: "zh-CN" });
    vi.useFakeTimers();
    vi.spyOn(NativeBridge, "sound").mockImplementation(() => {});
  });

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root!.unmount();
      });
      root = null;
    }
    FocusEngine.setFocus(null, { silent: true });
    vi.restoreAllMocks();
    vi.useRealTimers();
    globalThis.fetch = origFetch;
    delete (globalThis as Record<string, unknown>).window;
    delete (globalThis as Record<string, unknown>).document;
    delete (globalThis as Record<string, unknown>).Node;
    delete (globalThis as Record<string, unknown>).Element;
    delete (globalThis as Record<string, unknown>).HTMLElement;
    delete (globalThis as Record<string, unknown>).HTMLIFrameElement;
    delete (globalThis as Record<string, unknown>).getComputedStyle;
    delete (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT;
  });

  it("F15: CapsuleNavbar renders 6 tabs in .glass-regular, hides when hidden=true, and restores on focus", async () => {
    const dom = setupFakeDom();
    const onChangeTab = vi.fn();
    const onFocusNavbar = vi.fn();

    root = createRoot(dom.container as unknown as HTMLElement);
    await act(async () => {
      root!.render(
        React.createElement(CapsuleNavbar, {
          activeTab: "home",
          hidden: true,
          onChangeTab,
          onFocusNavbar
        })
      );
      vi.advanceTimersByTime(30);
    });

    const nav = dom.container.querySelectorAll(".nas-capsule-nav.glass-regular.tv-glass-tabbar");
    expect(nav).toHaveLength(1);
    expect(dom.container.querySelectorAll(".nas-capsule-divider")).toHaveLength(1);
    const tabs = dom.container.querySelectorAll(".nas-capsule-nav .tv-btn");
    expect(tabs).toHaveLength(6);
    expect(tabs.map((el) => el.textContent)).toEqual([
      "主页",
      "电影",
      "剧集",
      "文件直览",
      "搜索",
      "设置"
    ]);
    expect(dom.container.querySelectorAll(".nas-capsule-wrap.is-hidden")).toHaveLength(1);

    // FocusEngine moving back up to navbar invokes onFocusNavbar
    await act(async () => {
      FocusEngine.setFocus("nas-nav-movies");
      vi.advanceTimersByTime(20);
    });
    expect(onFocusNavbar).toHaveBeenCalled();
  });

  it("F16: Continue Watching poster triggers direct play on select and MediaDetail on long-press", async () => {
    const dom = setupFakeDom();
    const onSelect = vi.fn();
    const onLongPress = vi.fn();

    root = createRoot(dom.container as unknown as HTMLElement);
    await act(async () => {
      root!.render(
        React.createElement(NasPoster, {
          id: "cw-1",
          autoFocus: true,
          aspect: "landscape",
          title: "群星",
          onSelect,
          onLongPress
        })
      );
    });
    await act(async () => {
      vi.advanceTimersByTime(30);
      FocusEngine.setFocus("cw-1");
    });

    await act(async () => {
      InputRouter.dispatch({ type: "nav", key: "select" });
    });
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onLongPress).not.toHaveBeenCalled();

    await act(async () => {
      InputRouter.dispatch({ type: "nav", key: "longpress" });
    });
    expect(onLongPress).toHaveBeenCalledTimes(1);
  });

  it("F16 & F17: Library renders Continue Watching & Other shelves; MediaDetail renders badges, season 16:9 episode cards, cast rail & version picker", async () => {
    const dom = setupFakeDom();
    const onPlayResume = vi.fn();
    const onOpenDetail = vi.fn();

    const otherItem: NASMediaItem = {
      id: "other|1",
      kind: "other",
      title: "开屏动画",
      originalTitle: "",
      year: "",
      rating: 0,
      overview: "demo.mov",
      genres: [],
      resolutionBadge: "4K",
      files: [
        {
          id: "o1",
          serverID: "srv-1",
          fileName: "demo.mov",
          parentFolder: "Clips",
          remoteURL: "http://192.168.2.114:5244/dav/demo.mov",
          sizeBytes: 1024,
          subtitleURLs: []
        }
      ]
    };

    root = createRoot(dom.container as unknown as HTMLElement);
    await act(async () => {
      root!.render(
        React.createElement(Library, {
          activeTab: "home",
          items: [SAMPLE_SERIES, SAMPLE_MULTI_MOVIE, otherItem],
          servers: [SAMPLE_SERVER],
          settings: DEFAULT_NAS_SETTINGS,
          hasServers: true,
          isScanning: false,
          scanProgress: "",
          errorText: null,
          scrollTopSignal: 0,
          onScrollTopChange: () => {},
          onPlayResume,
          onOpenDetail,
          onRescan: () => {},
          onOpenAddWebdav: () => {},
          onOpenSettings: () => {}
        })
      );
      vi.advanceTimersByTime(40);
    });

    const shelfTitles = dom.container.querySelectorAll(".tv-shelf-title").map((s) => s.textContent);
    expect(shelfTitles).toContain("继续观看");
    expect(shelfTitles).toContain("其他");

    // Mount MediaDetail for TV Series -> season pills + 16:9 episode card + circular cast rail
    const onPlayFile = vi.fn();
    await act(async () => {
      root!.render(
        React.createElement(MediaDetail, {
          item: SAMPLE_SERIES,
          allItems: [SAMPLE_SERIES, SAMPLE_MULTI_MOVIE],
          servers: [SAMPLE_SERVER],
          history: { ep1: { pos: 320, dur: 3000 } },
          tmdbKey: "k",
          settings: DEFAULT_NAS_SETTINGS,
          onPlayFile,
          onToggleWatched: () => {},
          onApplyManualMatch: () => {},
          onOpenSimilar: () => {},
          onBack: () => {}
        })
      );
      vi.advanceTimersByTime(40);
    });

    expect(dom.container.querySelectorAll(".nas-ep-card")).toHaveLength(1);
    expect(dom.container.querySelectorAll(".nas-cast-avatar")).toHaveLength(2);
    expect(dom.container.textContent).toContain("受伤的天使");
    expect(dom.container.textContent).toContain("Atmos");

    // Switch season to Season 2
    const seasonBtns = dom.container.querySelectorAll(".nas-season-pills .tv-btn");
    expect(seasonBtns).toHaveLength(2);
    await act(async () => {
      seasonBtns[1].click();
      vi.advanceTimersByTime(20);
    });
    expect(dom.container.textContent).toContain("第二季首集");

    // Mount MediaDetail for Multi-version Movie -> version switch button opens version sheet
    await act(async () => {
      root!.render(
        React.createElement(MediaDetail, {
          item: SAMPLE_MULTI_MOVIE,
          allItems: [SAMPLE_SERIES, SAMPLE_MULTI_MOVIE],
          servers: [SAMPLE_SERVER],
          history: {},
          tmdbKey: "k",
          settings: DEFAULT_NAS_SETTINGS,
          onPlayFile,
          onToggleWatched: () => {},
          onApplyManualMatch: () => {},
          onOpenSimilar: () => {},
          onBack: () => {}
        })
      );
      vi.advanceTimersByTime(40);
    });
    expect(dom.container.textContent).toContain("切换版本 (2)");
  });

  it("F18: ServerEditorSheet probes /api/nas/discover-webdav, autofills, edits existing creds, and renders OSK-free TVTextFields", async () => {
    const dom = setupFakeDom();
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input) === "/api/nas/discover-webdav") {
        return new Response(
          JSON.stringify({
            ok: true,
            services: [
              {
                name: "OpenList (192.168.2.114)",
                host: "192.168.2.114",
                port: 5244,
                path: "/dav",
                url: "http://192.168.2.114:5244/dav",
                protocol: "http",
                vendorHint: "OpenList",
                source: "probe"
              }
            ]
          }),
          { status: 200 }
        );
      }
      return new Response("{}", { status: 404 });
    }) as typeof fetch;

    const onSave = vi.fn();
    root = createRoot(dom.container as unknown as HTMLElement);
    await act(async () => {
      root!.render(
        React.createElement(ServerEditorSheet, {
          open: true,
          editingServer: null,
          onClose: () => {},
          onSave
        })
      );
      await Promise.resolve();
      vi.advanceTimersByTime(50);
    });

    expect(dom.container.textContent).toContain("OpenList · 192.168.2.114:5244/dav");
    const inputs = dom.container.querySelectorAll("input.tv-field-input");
    expect(inputs.length).toBeGreaterThanOrEqual(4);
    expect(inputs.every((i) => !i.attributes.has("data-cora-open-osk"))).toBe(true);
    expect(inputs.every((i) => i.attributes.has("data-cora-label"))).toBe(true);
  });

  it("F18: SettingsScreen renders 4 settings groups with zero Fanart.tv references", async () => {
    const dom = setupFakeDom();
    vi.spyOn(NativeBridge.system, "listDrives").mockResolvedValue([]);

    root = createRoot(dom.container as unknown as HTMLElement);
    await act(async () => {
      root!.render(
        React.createElement(SettingsScreen, {
          servers: [SAMPLE_SERVER],
          tmdbKey: "t-key",
          settings: DEFAULT_NAS_SETTINGS,
          isScanning: false,
          scanProgress: "",
          scrollTopSignal: 0,
          onScrollTopChange: () => {},
          onAddWebdav: () => {},
          onEditServer: () => {},
          onAddDrive: () => {},
          onUpdateServerPaths: () => {},
          onScanServer: () => {},
          onRemoveServer: () => {},
          onScanAll: () => {},
          onClearAndRescrape: () => {},
          onUpdateTmdbKey: () => {},
          onUpdateSettings: () => {}
        })
      );
      vi.advanceTimersByTime(40);
    });

    const headers = dom.container.querySelectorAll(".tv-section-header").map((h) => h.textContent);
    expect(headers).toEqual(["媒体源管理", "刮削设置", "播放与字幕", "浏览排序"]);
    expect(dom.container.textContent.toLowerCase()).not.toContain("fanart.tv");
    expect(dom.container.textContent).not.toContain("Fanart.tv API Key");
  });

  it("F17 & F18: FilesBrowser drills down folders & plays raw video; SearchScreen filters by title, cast & kind", async () => {
    const dom = setupFakeDom();
    vi.spyOn(NativeBridge, "proxyFetch").mockResolvedValue({
      ok: true,
      status: 207,
      body: `<?xml version="1.0" encoding="utf-8"?><D:multistatus xmlns:D="DAV:">
        <D:response><D:href>/dav/</D:href><D:propstat><D:prop><D:resourcetype><D:collection/></D:resourcetype></D:prop></D:propstat></D:response>
        <D:response><D:href>/dav/RawClips/</D:href><D:propstat><D:prop><D:displayname>RawClips</D:displayname><D:resourcetype><D:collection/></D:resourcetype></D:prop></D:propstat></D:response>
        <D:response><D:href>/dav/Test.4K.mkv</D:href><D:propstat><D:prop><D:displayname>Test.4K.mkv</D:displayname><D:resourcetype/><D:getcontentlength>2097152</D:getcontentlength></D:prop></D:propstat></D:response>
        <D:response><D:href>/dav/Test.4K.srt</D:href><D:propstat><D:prop><D:displayname>Test.4K.srt</D:displayname><D:resourcetype/><D:getcontentlength>1024</D:getcontentlength></D:prop></D:propstat></D:response>
      </D:multistatus>`
    });

    const onPlayRawFile = vi.fn();
    root = createRoot(dom.container as unknown as HTMLElement);
    await act(async () => {
      root!.render(
        React.createElement(FilesBrowser, {
          servers: [SAMPLE_SERVER],
          scrollTopSignal: 0,
          onScrollTopChange: () => {},
          onPlayRawFile,
          onOpenSettings: () => {}
        })
      );
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      vi.advanceTimersByTime(30);
    });

    expect(dom.container.textContent).toContain("RawClips");
    expect(dom.container.textContent).toContain("Test.4K.mkv");
    expect(dom.container.textContent).toContain("外挂字幕 (1)");

    const videoCard = dom.container
      .querySelectorAll(".nas-files-list .tv-card")
      .find((c) => c.textContent.includes("Test.4K.mkv"));
    expect(videoCard).toBeDefined();
    await act(async () => {
      videoCard!.click();
    });
    expect(onPlayRawFile).toHaveBeenCalledTimes(1);

    // SearchScreen filters by cast name and kind
    const onOpenDetail = vi.fn();
    await act(async () => {
      root!.render(
        React.createElement(SearchScreen, {
          items: [SAMPLE_SERIES, SAMPLE_MULTI_MOVIE],
          servers: [SAMPLE_SERVER],
          scrollTopSignal: 0,
          onScrollTopChange: () => {},
          onOpenDetail
        })
      );
      vi.advanceTimersByTime(30);
    });
    expect(dom.container.textContent).toContain("共 2 条结果");
    const moviesFilterBtn = dom.container
      .querySelectorAll("#nas-search-filters .tv-btn, .nas-folder-chips .tv-btn")
      .find((b) => b.textContent === "电影");
    expect(moviesFilterBtn).toBeDefined();
    await act(async () => {
      moviesFilterBtn!.click();
      vi.advanceTimersByTime(20);
    });
    expect(dom.container.textContent).toContain("共 1 条结果");
  });

  it("F18: NasPlayerScreen mounts <TVPlayerViewController />, auto-adds external subtitle, and mounts OpenSubtitles download", async () => {
    const dom = setupFakeDom();
    const openSpy = vi.spyOn(NativeBridge.player, "open").mockImplementation(() => {});
    const addSubSpy = vi.spyOn(NativeBridge.player, "addSubtitle").mockImplementation(() => {});
    vi.spyOn(NativeBridge.player, "stop").mockImplementation(() => {});
    vi.spyOn(NativeBridge, "syncRemoteState").mockImplementation(() => {});

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith("/api/subtitles/search")) {
        return new Response(
          JSON.stringify({
            ok: true,
            items: [
              {
                fileId: 777,
                fileName: "Constellation.S01E01.zh.srt",
                language: "zh-cn",
                downloadCount: 99,
                ratings: 5
              }
            ]
          }),
          { status: 200 }
        );
      }
      if (url === "/api/subtitles/download") {
        return new Response(
          JSON.stringify({
            ok: true,
            localPath: "/tmp/sub_cache/777_Constellation.S01E01.zh.srt",
            fileName: "777_Constellation.S01E01.zh.srt",
            format: "srt",
            content: "1\n00:00:01,000 --> 00:00:03,000\n空间站警报\n"
          }),
          { status: 200 }
        );
      }
      return new Response("{}", { status: 404 });
    }) as typeof fetch;

    const sysApi = {
      activeApp: null,
      phase: "app",
      apps: [],
      switcherOpen: false,
      controlCenterOpen: false,
      aiOpen: false,
      toastText: null,
      launchApp: () => {},
      closeApp: () => {},
      openSwitcher: () => {},
      closeSwitcher: () => {},
      setControlCenterOpen: () => {},
      setAIOpen: () => {},
      toast: vi.fn()
    } as unknown as SystemApi;

    root = createRoot(dom.container as unknown as HTMLElement);
    await act(async () => {
      root!.render(
        <SystemProvider value={sysApi}>
          <NasPlayerScreen
            media={SAMPLE_SERIES}
            file={SAMPLE_SERIES.files[0]}
            servers={[SAMPLE_SERVER]}
            history={{}}
            settings={{ ...DEFAULT_NAS_SETTINGS, openSubtitlesKey: "os-key" }}
            startSeconds={45}
            onProgress={() => {}}
            onPlayFile={() => {}}
            onExit={() => {}}
          />
        </SystemProvider>
      );
    });
    await act(async () => {
      vi.advanceTimersByTime(350);
    });

    expect(dom.container.querySelectorAll(".tv-pvc-stage")).toHaveLength(1);
    expect(openSpy).toHaveBeenCalledTimes(1);
    expect(addSubSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        url: "http://192.168.2.114:5244/dav/s01e01.ass"
      })
    );

    // Open drawer -> switch to Subtitles tab -> trigger OpenSubtitles search -> click result to mount
    await act(async () => {
      InputRouter.dispatch({ type: "nav", key: "down" });
      vi.advanceTimersByTime(30);
    });
    const drawerTabs = dom.container.querySelectorAll(".tv-pvc-drawer-head .tv-btn");
    const subTab = drawerTabs.find((b) => b.textContent.includes("字幕"));
    expect(subTab).toBeDefined();
    await act(async () => {
      subTab!.click();
      vi.advanceTimersByTime(30);
    });

    const searchBtn = dom.container
      .querySelectorAll("#nas-opensub-bar .tv-btn, .nas-sub-search .tv-btn")
      .find((b) => b.textContent.includes("搜索字幕"));
    expect(searchBtn).toBeDefined();
    await act(async () => {
      searchBtn!.click();
      await Promise.resolve();
      await Promise.resolve();
      vi.advanceTimersByTime(30);
    });

    expect(dom.container.textContent).toContain("Constellation.S01E01.zh.srt");
    const subRow = dom.container
      .querySelectorAll(".nas-sub-results .tv-row")
      .find((r) => r.textContent.includes("Constellation.S01E01.zh.srt"));
    expect(subRow).toBeDefined();

    await act(async () => {
      subRow!.click();
      await Promise.resolve();
      await Promise.resolve();
      vi.advanceTimersByTime(30);
    });

    expect(addSubSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        path: "/tmp/sub_cache/777_Constellation.S01E01.zh.srt",
        lang: "zh-cn"
      })
    );
  });

  it("FocusScope stack stays on detail/library after exiting NasPlayerScreen (no nas-browse-root inversion)", async () => {
    const dom = setupFakeDom();
    vi.spyOn(NativeBridge, "loadPersistentStore").mockResolvedValue({});
    vi.spyOn(NativeBridge, "savePersistentStore").mockResolvedValue(undefined);
    vi.spyOn(NativeBridge, "syncRemoteState").mockImplementation(() => {});
    vi.spyOn(NativeBridge.player, "open").mockImplementation(() => {});
    vi.spyOn(NativeBridge.player, "stop").mockImplementation(() => {});
    vi.spyOn(NativeBridge.player, "addSubtitle").mockImplementation(() => {});

    globalThis.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        tmdbKey: "k",
        servers: [SAMPLE_SERVER],
        items: [SAMPLE_SERIES, SAMPLE_MULTI_MOVIE],
        watchHistory: { ep1: { pos: 320, dur: 3000 } },
        watchHistoryByProfile: { default: { ep1: { pos: 320, dur: 3000 } } },
        scrapeCache: {},
        dirSnapshots: {},
        settings: { ...DEFAULT_NAS_SETTINGS, autoScanOnLaunch: false }
      })
    );

    const sysApi = {
      activeApp: null,
      phase: "app",
      apps: [],
      switcherOpen: false,
      controlCenterOpen: false,
      aiOpen: false,
      toastText: null,
      launchApp: () => {},
      closeApp: () => {},
      openSwitcher: () => {},
      closeSwitcher: () => {},
      setControlCenterOpen: () => {},
      setAIOpen: () => {},
      toast: vi.fn()
    } as unknown as SystemApi;

    root = createRoot(dom.container as unknown as HTMLElement);
    await act(async () => {
      root!.render(
        <SystemProvider value={sysApi}>
          <NASCinemaApp launch={{ route: "home" }} />
        </SystemProvider>
      );
      await Promise.resolve();
      await Promise.resolve();
      vi.advanceTimersByTime(60);
    });

    expect(FocusEngine.topScope).toMatch(/^nav:.*:library$/);

    // 1) MediaDetail -> NasPlayerScreen -> Back must leave FocusEngine.topScope on detail-... (NOT nas-browse-root)
    const moviePoster = dom.container
      .querySelectorAll(".nas-rows .tv-poster")
      .find((p) => p.textContent.includes("沙丘"));
    expect(moviePoster).toBeDefined();
    await act(async () => {
      moviePoster!.click();
      vi.advanceTimersByTime(50);
    });

    expect(dom.container.querySelectorAll(".nas-detail")).toHaveLength(1);
    expect(FocusEngine.topScope).toMatch(/^nav:.*:detail-/);
    expect(
      FocusEngine.getSemanticSnapshot().items.some((it) => it.id.startsWith("nas-nav-"))
    ).toBe(false);

    const playBtn = dom.container
      .querySelectorAll(".nas-detail-actions .tv-btn")
      .find((b) => b.textContent.includes("播放"));
    expect(playBtn).toBeDefined();
    await act(async () => {
      playBtn!.click();
      vi.advanceTimersByTime(50);
    });

    expect(dom.container.querySelectorAll(".tv-pvc-stage")).toHaveLength(1);
    expect(FocusEngine.topScope).toBe("tv-pvc");

    await act(async () => {
      InputRouter.dispatch({ type: "nav", key: "back" });
      vi.advanceTimersByTime(50);
    });

    expect(dom.container.querySelectorAll(".tv-pvc-stage")).toHaveLength(0);
    expect(dom.container.querySelectorAll(".nas-detail")).toHaveLength(1);
    expect(FocusEngine.topScope).toMatch(/^nav:.*:detail-/);
    expect(FocusEngine.topScope).not.toBe("nas-browse-root");
    expect(
      FocusEngine.getSemanticSnapshot().items.some((it) => it.id.startsWith("nas-nav-"))
    ).toBe(false);

    // Exit MediaDetail back to Library
    await act(async () => {
      InputRouter.dispatch({ type: "nav", key: "back" });
      vi.advanceTimersByTime(50);
    });
    expect(FocusEngine.topScope).toMatch(/^nav:.*:library$/);

    // 2) Continue Watching -> NasPlayerScreen -> Back returns topScope to library
    const resumePoster = dom.container.querySelectorAll(".nas-rows .tv-poster")[0];
    expect(resumePoster).toBeDefined();
    await act(async () => {
      resumePoster.click();
      vi.advanceTimersByTime(50);
    });
    expect(FocusEngine.topScope).toBe("tv-pvc");

    await act(async () => {
      InputRouter.dispatch({ type: "nav", key: "back" });
      vi.advanceTimersByTime(50);
    });
    expect(FocusEngine.topScope).toMatch(/^nav:.*:library$/);
  });

  it("NavbarBackRestorer restores focus to nas-nav-home, and FilesBrowser drill-then-scroll Back pops directory first", async () => {
    const dom = setupFakeDom();
    vi.spyOn(NativeBridge, "loadPersistentStore").mockResolvedValue({});
    vi.spyOn(NativeBridge, "savePersistentStore").mockResolvedValue(undefined);
    vi.spyOn(NativeBridge, "syncRemoteState").mockImplementation(() => {});
    vi.spyOn(NativeBridge, "proxyFetch").mockImplementation(async (spec) => {
      if (spec.url.endsWith("/RawClips/")) {
        return {
          ok: true,
          status: 207,
          body: `<?xml version="1.0" encoding="utf-8"?><D:multistatus xmlns:D="DAV:">
            <D:response><D:href>/dav/RawClips/</D:href><D:propstat><D:prop><D:resourcetype><D:collection/></D:resourcetype></D:prop></D:propstat></D:response>
            <D:response><D:href>/dav/RawClips/Clip.mkv</D:href><D:propstat><D:prop><D:displayname>Clip.mkv</D:displayname><D:resourcetype/><D:getcontentlength>1024</D:getcontentlength></D:prop></D:propstat></D:response>
          </D:multistatus>`
        };
      }
      return {
        ok: true,
        status: 207,
        body: `<?xml version="1.0" encoding="utf-8"?><D:multistatus xmlns:D="DAV:">
          <D:response><D:href>/dav/</D:href><D:propstat><D:prop><D:resourcetype><D:collection/></D:resourcetype></D:prop></D:propstat></D:response>
          <D:response><D:href>/dav/RawClips/</D:href><D:propstat><D:prop><D:displayname>RawClips</D:displayname><D:resourcetype><D:collection/></D:resourcetype></D:prop></D:propstat></D:response>
        </D:multistatus>`
      };
    });

    globalThis.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        tmdbKey: "k",
        servers: [SAMPLE_SERVER],
        items: [SAMPLE_SERIES, SAMPLE_MULTI_MOVIE],
        watchHistory: {},
        watchHistoryByProfile: { default: {} },
        scrapeCache: {},
        dirSnapshots: {},
        settings: { ...DEFAULT_NAS_SETTINGS, autoScanOnLaunch: false }
      })
    );

    const sysApi = {
      activeApp: null,
      phase: "app",
      apps: [],
      switcherOpen: false,
      controlCenterOpen: false,
      aiOpen: false,
      toastText: null,
      launchApp: () => {},
      closeApp: () => {},
      openSwitcher: () => {},
      closeSwitcher: () => {},
      setControlCenterOpen: () => {},
      setAIOpen: () => {},
      toast: vi.fn()
    } as unknown as SystemApi;

    root = createRoot(dom.container as unknown as HTMLElement);
    await act(async () => {
      root!.render(
        <SystemProvider value={sysApi}>
          <NASCinemaApp launch={{ route: "home" }} />
        </SystemProvider>
      );
      await Promise.resolve();
      await Promise.resolve();
      vi.advanceTimersByTime(60);
    });

    // Scroll Library -> navHidden -> Back restores navbar AND sets FocusEngine focus to nas-nav-home
    const rowsScroll = dom.container.querySelectorAll(".nas-rows")[0];
    expect(rowsScroll).toBeDefined();
    await act(async () => {
      rowsScroll.scrollTop = 200;
      rowsScroll.dispatchEvent({ type: "scroll", bubbles: false });
      vi.advanceTimersByTime(30);
    });
    expect(dom.container.querySelectorAll(".nas-capsule-wrap.is-hidden")).toHaveLength(1);

    await act(async () => {
      InputRouter.dispatch({ type: "nav", key: "back" });
      vi.advanceTimersByTime(30);
    });
    expect(dom.container.querySelectorAll(".nas-capsule-wrap.is-hidden")).toHaveLength(0);
    expect(FocusEngine.getFocused()).toBe("nas-nav-home");

    // Switch to Files tab -> drill into RawClips FIRST -> scroll down SECOND -> Back pops directory first
    const filesTab = dom.container
      .querySelectorAll(".nas-capsule-nav .tv-btn")
      .find((b) => b.textContent === "文件直览");
    expect(filesTab).toBeDefined();
    await act(async () => {
      filesTab!.click();
      await Promise.resolve();
      await Promise.resolve();
      vi.advanceTimersByTime(40);
    });

    const rawClipsCard = dom.container
      .querySelectorAll(".nas-files-list .tv-card")
      .find((c) => c.textContent.includes("RawClips"));
    expect(rawClipsCard).toBeDefined();
    await act(async () => {
      rawClipsCard!.click();
      await Promise.resolve();
      await Promise.resolve();
      vi.advanceTimersByTime(40);
    });
    expect(dom.container.querySelectorAll(".nas-files-crumb")[0]?.textContent).toContain("/RawClips");

    const pageScroll = dom.container.querySelectorAll(".nas-page-scroll")[0];
    expect(pageScroll).toBeDefined();
    await act(async () => {
      pageScroll.scrollTop = 200;
      pageScroll.dispatchEvent({ type: "scroll", bubbles: false });
      vi.advanceTimersByTime(30);
    });
    expect(dom.container.querySelectorAll(".nas-capsule-wrap.is-hidden")).toHaveLength(1);

    await act(async () => {
      InputRouter.dispatch({ type: "nav", key: "back" });
      await Promise.resolve();
      await Promise.resolve();
      vi.advanceTimersByTime(40);
    });
    expect(dom.container.querySelectorAll(".nas-files-crumb")[0]?.textContent).toContain("OpenList · /");
    expect(dom.container.textContent).toContain("RawClips");
  });

  it("NasPlayerScreen resets mountedSubs on episode switch, hides HTML5 overlay on subtitle off, and omits short query when IDs exist", async () => {
    const dom = setupFakeDom();
    // Test HTML5 fallback mode (!isNativeHost())
    delete (dom.fakeWin as { coraHost?: unknown }).coraHost;
    vi.spyOn(NativeBridge, "syncRemoteState").mockImplementation(() => {});
    vi.spyOn(NativeBridge, "proxyFetch").mockResolvedValue({
      ok: true,
      status: 200,
      body: "1\n00:00:01,000 --> 00:01:00,000\n空间站一号字幕\n"
    });

    const searchURLs: string[] = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("s01e01.ass")) {
        return new Response(
          "1\n00:00:01,000 --> 00:01:00,000\n空间站一号字幕\n",
          { status: 200 }
        );
      }
      if (url.startsWith("/api/subtitles/search")) {
        searchURLs.push(url);
        return new Response(
          JSON.stringify({
            ok: true,
            items: [
              {
                fileId: 888,
                fileName: "Totoro.1988.zh.srt",
                language: "zh-cn",
                downloadCount: 55,
                ratings: 4.8
              }
            ]
          }),
          { status: 200 }
        );
      }
      if (url === "/api/subtitles/download") {
        return new Response(
          JSON.stringify({
            ok: true,
            localPath: "/tmp/sub_cache/888_Totoro.1988.zh.srt",
            fileName: "888_Totoro.1988.zh.srt",
            format: "srt",
            content: "1\n00:00:01,000 --> 00:01:00,000\n龙猫在线字幕\n"
          }),
          { status: 200 }
        );
      }
      return new Response("{}", { status: 404 });
    }) as typeof fetch;

    const sysApi = {
      activeApp: null,
      phase: "app",
      apps: [],
      switcherOpen: false,
      controlCenterOpen: false,
      aiOpen: false,
      toastText: null,
      launchApp: () => {},
      closeApp: () => {},
      openSwitcher: () => {},
      closeSwitcher: () => {},
      setControlCenterOpen: () => {},
      setAIOpen: () => {},
      toast: vi.fn()
    } as unknown as SystemApi;

    const totoroMedia: NASMediaItem = {
      ...SAMPLE_MULTI_MOVIE,
      id: "movie|totoro",
      title: "龙猫",
      originalTitle: "",
      year: "1988",
      tmdbID: 8392,
      imdbID: "tt0096283",
      files: SAMPLE_SERIES.files
    };

    root = createRoot(dom.container as unknown as HTMLElement);
    await act(async () => {
      root!.render(
        <SystemProvider value={sysApi}>
          <NasPlayerScreen
            media={totoroMedia}
            file={totoroMedia.files[0]}
            servers={[SAMPLE_SERVER]}
            history={{}}
            settings={{ ...DEFAULT_NAS_SETTINGS, openSubtitlesKey: "os-key" }}
            startSeconds={10}
            onProgress={() => {}}
            onPlayFile={() => {}}
            onExit={() => {}}
          />
        </SystemProvider>
      );
    });
    await act(async () => {
      vi.advanceTimersByTime(350);
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    // HTML5 fallback renders external subtitle overlay initially
    expect(dom.container.querySelectorAll(".nas-player-sub-overlay")).toHaveLength(1);
    expect(dom.container.textContent).toContain("空间站一号字幕");

    // Open drawer -> Subtitles tab -> click "关闭字幕" -> HTML5 overlay hides immediately
    await act(async () => {
      InputRouter.dispatch({ type: "nav", key: "down" });
      vi.advanceTimersByTime(30);
    });
    const subTab = dom.container
      .querySelectorAll(".tv-pvc-drawer-head .tv-btn")
      .find((b) => b.textContent.includes("字幕"));
    expect(subTab).toBeDefined();
    await act(async () => {
      subTab!.click();
      vi.advanceTimersByTime(30);
    });

    const offRow = dom.container
      .querySelectorAll(".tv-pvc-drawer-stack .tv-row")
      .find((r) => r.textContent.includes("关闭字幕"));
    expect(offRow).toBeDefined();
    await act(async () => {
      offRow!.click();
      vi.advanceTimersByTime(30);
    });
    expect(dom.container.querySelectorAll(".nas-player-sub-overlay")).toHaveLength(0);

    // Search OpenSubtitles with <3-char title "龙猫" + imdbId/tmdbId -> omits query=
    const searchBtn = dom.container
      .querySelectorAll("#nas-opensub-bar .tv-btn, .nas-sub-search .tv-btn")
      .find((b) => b.textContent.includes("搜索字幕"));
    expect(searchBtn).toBeDefined();
    await act(async () => {
      searchBtn!.click();
      await Promise.resolve();
      await Promise.resolve();
      vi.advanceTimersByTime(30);
    });
    expect(searchURLs).toHaveLength(1);
    expect(searchURLs[0]).not.toContain("query=");
    expect(searchURLs[0]).toContain("imdbId=tt0096283");
    expect(searchURLs[0]).toContain("tmdbId=8392");

    // Mount downloaded subtitle on Episode 1
    const dlRow = dom.container
      .querySelectorAll(".nas-sub-results .tv-row")
      .find((r) => r.textContent.includes("Totoro.1988.zh.srt"));
    expect(dlRow).toBeDefined();
    await act(async () => {
      dlRow!.click();
      await Promise.resolve();
      await Promise.resolve();
      vi.advanceTimersByTime(30);
    });
    expect(dom.container.textContent).toContain("888_Totoro.1988.zh.srt");

    // Switch to Episode 2 -> mountedSubs & subResults & subStatusMsg reset cleanly
    await act(async () => {
      root!.render(
        <SystemProvider value={sysApi}>
          <NasPlayerScreen
            media={totoroMedia}
            file={totoroMedia.files[1]}
            servers={[SAMPLE_SERVER]}
            history={{}}
            settings={{ ...DEFAULT_NAS_SETTINGS, openSubtitlesKey: "os-key" }}
            startSeconds={0}
            onProgress={() => {}}
            onPlayFile={() => {}}
            onExit={() => {}}
          />
        </SystemProvider>
      );
      vi.advanceTimersByTime(300);
    });

    // Open drawer -> Subtitles tab on Episode 2 -> old mounted subtitle is gone
    await act(async () => {
      InputRouter.dispatch({ type: "nav", key: "down" });
      vi.advanceTimersByTime(30);
    });
    const subTab2 = dom.container
      .querySelectorAll(".tv-pvc-drawer-head .tv-btn")
      .find((b) => b.textContent.includes("字幕"));
    await act(async () => {
      subTab2!.click();
      vi.advanceTimersByTime(30);
    });
    expect(dom.container.textContent).not.toContain("888_Totoro.1988.zh.srt");
    expect(dom.container.textContent).not.toContain("Totoro.1988.zh.srt");

    // Without IDs and <3-char title ("Up"), search shows validation hint without calling fetch
    const shortNoIdMedia: NASMediaItem = {
      ...totoroMedia,
      id: "movie|up",
      title: "Up",
      originalTitle: "",
      tmdbID: undefined,
      imdbID: undefined
    };
    const countBefore = searchURLs.length;
    await act(async () => {
      root!.render(
        <SystemProvider value={sysApi}>
          <NasPlayerScreen
            media={shortNoIdMedia}
            file={shortNoIdMedia.files[1]}
            servers={[SAMPLE_SERVER]}
            history={{}}
            settings={{ ...DEFAULT_NAS_SETTINGS, openSubtitlesKey: "os-key" }}
            startSeconds={0}
            onProgress={() => {}}
            onPlayFile={() => {}}
            onExit={() => {}}
          />
        </SystemProvider>
      );
      vi.advanceTimersByTime(30);
    });
    await act(async () => {
      InputRouter.dispatch({ type: "nav", key: "down" });
      vi.advanceTimersByTime(30);
    });
    const subTab3 = dom.container
      .querySelectorAll(".tv-pvc-drawer-head .tv-btn")
      .find((b) => b.textContent.includes("字幕"));
    await act(async () => {
      subTab3!.click();
      vi.advanceTimersByTime(30);
    });
    const searchBtn3 = dom.container
      .querySelectorAll("#nas-opensub-bar .tv-btn, .nas-sub-search .tv-btn")
      .find((b) => b.textContent.includes("搜索字幕"));
    await act(async () => {
      searchBtn3!.click();
      vi.advanceTimersByTime(20);
    });
    expect(searchURLs.length).toBe(countBefore);
    expect(dom.container.textContent).toContain("请输入至少 3 个字符");
  });

  it("DESIGN_LANGUAGE & MOTION compliance: nas.css has zero hardcoded px, zero linear animations, and zero fanart.tv URLs in nas-cinema", async () => {
    const fsModName = ["node", "fs"].join(":");
    const fsMod = (await import(/* @vite-ignore */ fsModName)) as {
      readFileSync: (file: URL, encoding: string) => string;
    };
    const css = fsMod.readFileSync(new URL("./nas.css", import.meta.url), "utf8");
    expect(css).not.toMatch(/\d+px\b/);
    expect(css.replace(/linear-gradient\(/g, "grad(")).not.toMatch(/\blinear\b/);
    expect(css).toMatch(/\.nas-capsule-wrap\.is-hidden[\s\S]*pointer-events:\s*none;/);

    const files = [
      "./App.tsx",
      "./store.ts",
      "./types.ts",
      "./services/tmdbScraper.ts",
      "./screens/SettingsScreen.tsx",
      "./components/ServerEditorSheet.tsx"
    ];
    for (const rel of files) {
      const content = fsMod.readFileSync(new URL(rel, import.meta.url), "utf8");
      expect(content).not.toContain("fanart.tv");
    }
  });

  it("ArtworkImg enforces strict origin and path-boundary matching and never leaks WebDAV Basic Auth cross-origin", async () => {
    vi.useRealTimers();
    const dom = setupFakeDom();
    const fetchCalls: Array<{ url: string; auth?: string }> = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const headers = (init?.headers || {}) as Record<string, string>;
      fetchCalls.push({ url: String(input), auth: headers.Authorization });
      return new Response(new Blob(["img"], { type: "image/jpeg" }), { status: 200 });
    }) as typeof fetch;
    const createObjSpy = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:mock-dav-img");

    const servers: WebDAVServerConfig[] = [
      { id: "s1", name: "NAS1", baseURL: "http://192.168.2.114:5244", username: "u1", password: "p1" },
      { id: "s2", name: "NAS2", baseURL: "https://nas.local", username: "u2", password: "p2" },
      { id: "s3", name: "NAS3", baseURL: "http://192.168.2.114:5245/dav", username: "u3", password: "p3" },
      { id: "s4", name: "Bad", baseURL: "not-a-valid-url", username: "u4", password: "p4" }
    ];

    root = createRoot(dom.container as unknown as HTMLElement);

    // 1) Cross-origin port-suffix spoof with matching serverId -> must NOT fetch with Authorization
    await act(async () => {
      root!.render(
        React.createElement(ArtworkImg, {
          src: "http://192.168.2.114:52440/evil.jpg",
          servers,
          serverId: "s1"
        })
      );
      await new Promise((r) => setTimeout(r, 10));
    });
    expect(fetchCalls).toHaveLength(0);
    expect(dom.container.querySelectorAll("img")[0]?.getAttribute("src")).toBe("http://192.168.2.114:52440/evil.jpg");

    // 2) Cross-origin domain-suffix spoof with matching serverId -> must NOT fetch with Authorization
    await act(async () => {
      root!.render(
        React.createElement(ArtworkImg, {
          src: "https://nas.local.attacker.com/evil.jpg",
          servers,
          serverId: "s2"
        })
      );
      await new Promise((r) => setTimeout(r, 10));
    });
    expect(fetchCalls).toHaveLength(0);

    // 3) Same-origin non-matching path prefix without serverId -> must NOT fetch with Authorization
    await act(async () => {
      root!.render(
        React.createElement(ArtworkImg, {
          src: "http://192.168.2.114:5245/dav2/evil.jpg",
          servers
        })
      );
      await new Promise((r) => setTimeout(r, 10));
    });
    expect(fetchCalls).toHaveLength(0);

    // 3b) Same-origin non-matching path prefix WITH serverId -> must NOT fetch with Authorization
    await act(async () => {
      root!.render(
        React.createElement(ArtworkImg, {
          src: "http://192.168.2.114:5245/dav2/evil.jpg",
          servers,
          serverId: "s3"
        })
      );
      await new Promise((r) => setTimeout(r, 10));
    });
    expect(fetchCalls).toHaveLength(0);
    expect(dom.container.querySelectorAll("img")[0]?.getAttribute("src")).toBe("http://192.168.2.114:5245/dav2/evil.jpg");

    // 4) Valid same-origin path-boundary match -> DOES fetch with Authorization Basic header
    await act(async () => {
      root!.render(
        React.createElement(ArtworkImg, {
          src: "http://192.168.2.114:5245/dav/poster.jpg",
          servers
        })
      );
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(fetchCalls).toHaveLength(1);
    expect(fetchCalls[0].url).toBe("http://192.168.2.114:5245/dav/poster.jpg");
    expect(fetchCalls[0].auth).toMatch(/^Basic /);
    expect(createObjSpy).toHaveBeenCalled();
    expect(dom.container.querySelectorAll("img")[0]?.getAttribute("src")).toBe("blob:mock-dav-img");
  });

  it("Tier 5 Finding 8 & 9: NASCinemaApp runScan cancels stale scans and removeServer prunes only target server files", async () => {
    vi.useRealTimers();
    const dom = setupFakeDom();
    const memStorage = createMemoryStorage();
    Object.defineProperty(globalThis, "localStorage", {
      value: memStorage,
      configurable: true
    });

    let scanCallCount = 0;
    let resolveScan1!: (v: { ok: boolean; status: number; body: string }) => void;
    let resolveScan2!: (v: { ok: boolean; status: number; body: string }) => void;

    vi.spyOn(NativeBridge, "loadPersistentStore").mockResolvedValue({});
    vi.spyOn(NativeBridge, "savePersistentStore").mockResolvedValue(undefined);
    vi.spyOn(NativeBridge.system, "listDrives").mockResolvedValue([]);
    globalThis.fetch = vi.fn(async () => new Response(JSON.stringify({ results: [] }), { status: 200 })) as typeof fetch;
    vi.spyOn(NativeBridge, "proxyFetch").mockImplementation(async (req) => {
      if (req.method === "PROPFIND") {
        scanCallCount++;
        if (scanCallCount === 1) {
          return await new Promise((resolve) => {
            resolveScan1 = resolve;
          });
        }
        return await new Promise((resolve) => {
          resolveScan2 = resolve;
        });
      }
      return { ok: false, status: 404, body: "" };
    });

    const initialStore = {
      tmdbKey: "",
      servers: [
        { id: "srv-1", name: "NAS1", baseURL: "http://127.0.0.1:5244/dav1", username: "", password: "" },
        { id: "srv-2", name: "NAS2", baseURL: "http://127.0.0.1:5244/dav2", username: "", password: "" }
      ],
      items: [
        {
          id: "mov-multi",
          kind: "movie",
          title: "Dual Server Movie",
          originalTitle: "Dual Server Movie",
          year: "2022",
          rating: 8.1,
          overview: "",
          genres: [],
          resolutionBadge: "4K",
          lastPlayedFileID: "f-s2",
          files: [
            {
              id: "f-s1",
              serverID: "srv-1",
              fileName: "Dual.Server.Movie.2022.mkv",
              parentFolder: "Movies",
              remoteURL: "http://127.0.0.1:5244/dav1/Dual.Server.Movie.2022.mkv",
              sizeBytes: 1000
            },
            {
              id: "f-s2",
              serverID: "srv-2",
              fileName: "Dual.Server.Movie.2022.mkv",
              parentFolder: "Movies",
              remoteURL: "http://127.0.0.1:5244/dav2/Dual.Server.Movie.2022.mkv",
              sizeBytes: 2000
            }
          ]
        }
      ],
      watchHistory: {},
      watchHistoryByProfile: { default: {} },
      scrapeCache: {},
      dirSnapshots: {},
      settings: { ...DEFAULT_NAS_SETTINGS, autoScanOnLaunch: false }
    };
    memStorage.setItem(STORAGE_KEY, JSON.stringify(initialStore));

    const sysApi = { launch: () => {}, exit: () => {}, toast: () => {} } as unknown as SystemApi;
    root = createRoot(dom.container as unknown as HTMLElement);
    await act(async () => {
      root!.render(
        React.createElement(SystemProvider, {
          value: sysApi,
          children: React.createElement(NASCinemaApp, { launch: { route: "settings" } })
        })
      );
      await new Promise((r) => setTimeout(r, 20));
    });

    // Finding 9: click remove on srv-2 -> mov-multi must survive with only srv-1 file
    const removeBtns = dom.container.querySelectorAll("button").filter((b) => b.textContent.includes("移除") || b.textContent.includes("删除"));
    expect(removeBtns.length).toBeGreaterThanOrEqual(2);
    await act(async () => {
      removeBtns[1].click();
      await new Promise((r) => setTimeout(r, 20));
    });
    const afterRemove2 = JSON.parse(memStorage.getItem(STORAGE_KEY) || "{}");
    expect(afterRemove2.servers.map((s: { id: string }) => s.id)).toEqual(["srv-1"]);
    expect(afterRemove2.items).toHaveLength(1);
    expect(afterRemove2.items[0].files.map((f: { serverID: string }) => f.serverID)).toEqual(["srv-1"]);
    expect(afterRemove2.items[0].lastPlayedFileID).toBe("f-s1");

    // Finding 8: trigger scan #1 and clear-rescan #2
    const scanAllBtn = dom.container.querySelectorAll("button").find((b) => b.textContent.includes("立即增量扫描全部片源"));
    const clearBtn = dom.container.querySelectorAll("button").find((b) => b.textContent.includes("清空缓存并全量重刮"));
    expect(scanAllBtn).toBeDefined();
    expect(clearBtn).toBeDefined();

    scanCallCount = 0;
    await act(async () => {
      scanAllBtn!.click();
      await new Promise((r) => setTimeout(r, 10));
      clearBtn!.click();
      await new Promise((r) => setTimeout(r, 10));
    });

    const xmlNew = `<?xml version="1.0" encoding="utf-8"?><D:multistatus xmlns:D="DAV:">
      <D:response><D:href>/dav1/</D:href><D:propstat><D:prop><D:resourcetype><D:collection/></D:resourcetype></D:prop></D:propstat></D:response>
      <D:response><D:href>/dav1/NEW_MOVIE.2024.mkv</D:href><D:propstat><D:prop><D:displayname>NEW_MOVIE.2024.mkv</D:displayname><D:getcontentlength>4096</D:getcontentlength></D:prop></D:propstat></D:response>
    </D:multistatus>`;
    const xmlStale = `<?xml version="1.0" encoding="utf-8"?><D:multistatus xmlns:D="DAV:">
      <D:response><D:href>/dav1/</D:href><D:propstat><D:prop><D:resourcetype><D:collection/></D:resourcetype></D:prop></D:propstat></D:response>
      <D:response><D:href>/dav1/STALE_OLD_MOVIE.2020.mkv</D:href><D:propstat><D:prop><D:displayname>STALE_OLD_MOVIE.2020.mkv</D:displayname><D:getcontentlength>4096</D:getcontentlength></D:prop></D:propstat></D:response>
    </D:multistatus>`;

    // Resolve scan #2 first, wait for scrapeMediaIncremental polite interval to settle, then resolve stale scan #1
    await act(async () => {
      resolveScan2({ ok: true, status: 207, body: xmlNew });
      for (let i = 0; i < 60; i++) {
        await new Promise((r) => setTimeout(r, 25));
        const cur = JSON.parse(memStorage.getItem(STORAGE_KEY) || "{}");
        const curTitles = (cur.items || []).map((it: { title: string }) => it.title);
        if (curTitles.some((t: string) => t.includes("NEW"))) break;
      }
    });
    await act(async () => {
      resolveScan1({ ok: true, status: 207, body: xmlStale });
      await new Promise((r) => setTimeout(r, 150));
    });

    const afterRace = JSON.parse(memStorage.getItem(STORAGE_KEY) || "{}");
    const titles = (afterRace.items || []).map((it: { title: string }) => it.title);
    expect(titles.some((t: string) => t.includes("NEW"))).toBe(true);
    expect(titles.some((t: string) => t.includes("STALE"))).toBe(false);
  });

  it("Tier 5 Finding 3, 4 & 6 (Iter2): file:// subdirectory browse, single-server rescan deduplication, and NasPlayerScreen initialSubDelay sync", async () => {
    vi.useRealTimers();
    const dom = setupFakeDom();
    const memStorage = createMemoryStorage();
    Object.defineProperty(globalThis, "localStorage", {
      value: memStorage,
      configurable: true
    });

    // Finding 3: listWebDAVDirectoryEntries with file:// baseURL and subdirectory /Movies
    const { listWebDAVDirectoryEntries } = await import("./services/webdavClient");
    const scanSpy = vi.spyOn(NativeBridge, "scanLocalFolder").mockResolvedValue([
      {
        fileName: "Inception.2010.mkv",
        parentFolder: "Movies",
        fullURL: "file:///Volumes/NAS/Movies/Inception.2010.mkv",
        sizeBytes: 4096,
        subtitleURLs: []
      },
      {
        fileName: "Dune.2021.mkv",
        parentFolder: "SciFi",
        fullURL: "file:///Volumes/NAS/Movies/SciFi/Dune.2021.mkv",
        sizeBytes: 8192,
        subtitleURLs: []
      }
    ]);
    const browseRes = await listWebDAVDirectoryEntries(
      { id: "local-1", name: "Local", baseURL: "file:///Volumes/NAS", username: "", password: "" },
      "/Movies"
    );
    expect(browseRes.files.map((f) => f.name)).toEqual(["Inception.2010.mkv"]);
    expect(browseRes.folders.map((d) => d.name)).toEqual(["SciFi"]);
    scanSpy.mockRestore();

    // Finding 4: single-server scan on srv-1 when srv-1 & srv-2 share item id must merge without duplicate item ids
    vi.spyOn(NativeBridge, "loadPersistentStore").mockResolvedValue({});
    vi.spyOn(NativeBridge, "savePersistentStore").mockResolvedValue(undefined);
    vi.spyOn(NativeBridge.system, "listDrives").mockResolvedValue([]);
    globalThis.fetch = vi.fn(async () => new Response(JSON.stringify({ results: [] }), { status: 200 })) as typeof fetch;
    vi.spyOn(NativeBridge, "proxyFetch").mockResolvedValue({
      ok: true,
      status: 207,
      body: `<?xml version="1.0" encoding="utf-8"?><D:multistatus xmlns:D="DAV:">
        <D:response><D:href>/dav1/</D:href><D:propstat><D:prop><D:resourcetype><D:collection/></D:resourcetype></D:prop></D:propstat></D:response>
        <D:response><D:href>/dav1/Shared.Show.S01E01.mkv</D:href><D:propstat><D:prop><D:displayname>Shared.Show.S01E01.mkv</D:displayname><D:getcontentlength>4096</D:getcontentlength></D:prop></D:propstat></D:response>
      </D:multistatus>`
    });

    const sharedId = "tv|shared show|";
    memStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        tmdbKey: "",
        servers: [
          { id: "srv-1", name: "NAS1", baseURL: "http://127.0.0.1:5244/dav1", username: "", password: "" },
          { id: "srv-2", name: "NAS2", baseURL: "http://127.0.0.1:5244/dav2", username: "", password: "" }
        ],
        items: [
          {
            id: sharedId,
            kind: "tvSeries",
            title: "Shared Show",
            originalTitle: "Shared Show",
            year: "",
            rating: 0,
            overview: "",
            genres: [],
            resolutionBadge: "4K",
            files: [
              {
                id: "old-f1",
                serverID: "srv-1",
                fileName: "Shared.Show.S01E01.mkv",
                parentFolder: "",
                remoteURL: "http://127.0.0.1:5244/dav1/Shared.Show.S01E01.mkv",
                sizeBytes: 4096,
                seasonNumber: 1,
                episodeNumber: 1,
                subtitleURLs: []
              },
              {
                id: "f2",
                serverID: "srv-2",
                fileName: "Shared.Show.S01E02.mkv",
                parentFolder: "",
                remoteURL: "http://127.0.0.1:5244/dav2/Shared.Show.S01E02.mkv",
                sizeBytes: 4096,
                seasonNumber: 1,
                episodeNumber: 2,
                subtitleURLs: []
              }
            ]
          }
        ],
        watchHistory: {},
        watchHistoryByProfile: { default: {} },
        scrapeCache: {},
        dirSnapshots: {},
        settings: { ...DEFAULT_NAS_SETTINGS, autoScanOnLaunch: false }
      })
    );

    const sysApi = { launch: () => {}, exit: () => {}, toast: () => {} } as unknown as SystemApi;
    root = createRoot(dom.container as unknown as HTMLElement);
    await act(async () => {
      root!.render(
        React.createElement(SystemProvider, {
          value: sysApi,
          children: React.createElement(NASCinemaApp, { launch: { route: "settings" } })
        })
      );
      await new Promise((r) => setTimeout(r, 20));
    });

    const scanServerBtns = dom.container
      .querySelectorAll("button")
      .filter((b) => b.textContent.trim() === "扫描");
    expect(scanServerBtns.length).toBeGreaterThanOrEqual(1);
    await act(async () => {
      scanServerBtns[0].click();
      for (let i = 0; i < 40; i++) {
        await new Promise((r) => setTimeout(r, 20));
        const cur = JSON.parse(memStorage.getItem(STORAGE_KEY) || "{}");
        if (cur.items?.[0]?.files?.some((f: { id: string; serverID: string }) => f.id !== "old-f1" && f.serverID === "srv-1")) break;
      }
    });

    const afterSingleScan = JSON.parse(memStorage.getItem(STORAGE_KEY) || "{}");
    const ids = (afterSingleScan.items || []).map((it: { id: string }) => it.id);
    expect(ids).toEqual([sharedId]);
    expect(afterSingleScan.items[0].files).toHaveLength(2);
    expect(afterSingleScan.items[0].files.map((f: { serverID: string }) => f.serverID).sort()).toEqual(["srv-1", "srv-2"]);

    // Finding 6: NasPlayerScreen passes settings.subtitleDelayDefaultSec to TVPlayerViewController -> +2.5s visible in UI
    const callOrder: string[] = [];
    vi.spyOn(NativeBridge.player, "open").mockImplementation(() => {
      callOrder.push("open");
    });
    vi.spyOn(NativeBridge.player, "setSubtitleDelay").mockImplementation((sec: number) => {
      callOrder.push(`delay:${sec}`);
    });
    vi.spyOn(NativeBridge, "syncRemoteState").mockImplementation(() => {});

    await act(async () => {
      root!.render(
        React.createElement(SystemProvider, {
          value: sysApi,
          children: React.createElement(NasPlayerScreen, {
            media: SAMPLE_MULTI_MOVIE,
            file: SAMPLE_MULTI_MOVIE.files[0],
            servers: [SAMPLE_SERVER],
            history: {},
            settings: { ...DEFAULT_NAS_SETTINGS, subtitleDelayDefaultSec: 2.5 },
            startSeconds: 0,
            onProgress: () => {},
            onPlayFile: () => {},
            onExit: () => {}
          })
        })
      );
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(callOrder[0]).toBe("open");
    expect(callOrder[1]).toBe("delay:2.5");

    await act(async () => {
      InputRouter.dispatch({ type: "nav", key: "down" });
      await new Promise((r) => setTimeout(r, 20));
    });
    const subTab = dom.container
      .querySelectorAll(".tv-pvc-drawer-head .tv-btn")
      .find((b) => b.textContent.includes("字幕"));
    await act(async () => {
      subTab!.click();
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(dom.container.textContent).toContain("+2.5s");
  });

  it("tvOS 26 .tv-glass-tabbar low-fx exemption and NAS player underlay isolation during playback", async () => {
    vi.useRealTimers();
    const dom = setupFakeDom();
    const memStorage = createMemoryStorage();
    Object.defineProperty(globalThis, "localStorage", {
      value: memStorage,
      configurable: true
    });

    const fsModName = ["node", "fs"].join(":");
    const fsMod = (await import(/* @vite-ignore */ fsModName)) as {
      readFileSync: (file: URL, encoding: string) => string;
    };
    const tokensCss = fsMod.readFileSync(new URL("../../system/theme/tokens.css", import.meta.url), "utf8");
    const baseCss = fsMod.readFileSync(new URL("../../system/theme/base.css", import.meta.url), "utf8");
    const nasCss = fsMod.readFileSync(new URL("./nas.css", import.meta.url), "utf8");

    expect(tokensCss).toContain("--glass-tabbar-bg:");
    expect(tokensCss).toContain("--glass-tabbar-blur:");
    expect(tokensCss).toContain("--glass-tabbar-blur-low-fx:");
    expect(baseCss).toMatch(/\.tv-glass-tabbar\s*\{[\s\S]*backdrop-filter:\s*var\(--glass-tabbar-blur\)/);
    expect(baseCss).toMatch(
      /html\.cora-low-fx\s+\.tv-glass-tabbar\s*\{[\s\S]*backdrop-filter:\s*var\(--glass-tabbar-blur-low-fx\)\s*!important/
    );
    expect(nasCss).toMatch(
      /html\.native-video-playing\s+\.nas-shell,[\s\S]*html\.native-video-playing\s+\.nas-library,[\s\S]*html\.native-video-playing\s+\.nas-detail\s*\{[\s\S]*background:\s*transparent\s*!important;/
    );

    vi.spyOn(NativeBridge, "loadPersistentStore").mockResolvedValue({});
    vi.spyOn(NativeBridge, "savePersistentStore").mockResolvedValue(undefined);
    vi.spyOn(NativeBridge.player, "open").mockImplementation(() => {});
    vi.spyOn(NativeBridge.player, "stop").mockImplementation(() => {});
    vi.spyOn(NativeBridge, "syncRemoteState").mockImplementation(() => {});

    memStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        tmdbKey: "",
        servers: [SAMPLE_SERVER],
        items: [SAMPLE_MULTI_MOVIE],
        watchHistory: {},
        watchHistoryByProfile: { default: {} },
        scrapeCache: {},
        dirSnapshots: {},
        settings: { ...DEFAULT_NAS_SETTINGS, autoScanOnLaunch: false }
      })
    );

    const sysApi = { launch: () => {}, exit: () => {}, toast: () => {} } as unknown as SystemApi;
    root = createRoot(dom.container as unknown as HTMLElement);
    await act(async () => {
      root!.render(
        React.createElement(SystemProvider, {
          value: sysApi,
          children: React.createElement(NASCinemaApp, {
            launch: { route: "play", params: { itemId: SAMPLE_MULTI_MOVIE.id } }
          })
        })
      );
      await new Promise((r) => setTimeout(r, 40));
    });

    const underlay = dom.container.querySelectorAll(".nas-nav-underlay");
    expect(underlay).toHaveLength(1);
    expect(underlay[0].style.visibility).toBe("hidden");
    expect(underlay[0].style.pointerEvents).toBe("none");
    expect(dom.container.querySelectorAll(".tv-pvc-stage")).toHaveLength(1);

    // Pressing Back during playback exits NasPlayerScreen and restores underlay visibility
    await act(async () => {
      InputRouter.dispatch({ type: "nav", key: "back" });
      await new Promise((r) => setTimeout(r, 30));
    });

    const underlayAfter = dom.container.querySelectorAll(".nas-nav-underlay");
    expect(underlayAfter).toHaveLength(1);
    expect(underlayAfter[0].style.visibility).not.toBe("hidden");
    expect(dom.container.querySelectorAll(".tv-pvc-stage")).toHaveLength(0);
  });
});
