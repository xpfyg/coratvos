import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("motion/react", () => {
  const stripMotionProps = (props: Record<string, unknown>) => {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(props)) {
      if (
        k === "initial" ||
        k === "animate" ||
        k === "exit" ||
        k === "transition" ||
        k === "onAnimationComplete"
      ) {
        continue;
      }
      out[k] = v;
    }
    return out;
  };
  return {
    AnimatePresence: ({ children }: { children?: React.ReactNode }) => React.createElement(React.Fragment, null, children),
    motion: {
      section: React.forwardRef<HTMLElement, Record<string, unknown>>((props, ref) =>
        React.createElement("section", { ...stripMotionProps(props), ref })
      ),
      div: React.forwardRef<HTMLDivElement, Record<string, unknown>>((props, ref) =>
        React.createElement("div", { ...stripMotionProps(props), ref })
      )
    }
  };
});

import { NativeBridge, updateSystemPrefs } from "@cora/sdk";
import { FocusEngine } from "../focus/FocusEngine";
import { InputRouter } from "../input/InputRouter";
import { SystemProvider, type SystemApi } from "../apps/AppManager";
import type { AppManifest, TopShelfContent } from "../apps/types";
import { TopShelf } from "./TopShelf";
import { provider as nasTopShelfProvider } from "../../system-apps/nas-cinema/topShelf";
import { DEFAULT_NAS_SETTINGS, STORAGE_KEY } from "../../system-apps/nas-cinema/store";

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
  if (sel.startsWith("#")) return el.id === sel.slice(1);
  if (sel.startsWith("[") && sel.endsWith("]")) return el.attributes.has(sel.slice(1, -1));
  const dotIdx = sel.indexOf(".");
  if (dotIdx > 0) {
    const tag = sel.slice(0, dotIdx);
    const clsPart = sel.slice(dotIdx + 1);
    if (el.tagName.toLowerCase() !== tag.toLowerCase()) return false;
    return clsPart
      .split(".")
      .filter(Boolean)
      .every((c) => el.classList.contains(c));
  }
  if (sel.startsWith(".")) {
    return sel
      .slice(1)
      .split(".")
      .filter(Boolean)
      .every((c) => el.classList.contains(c));
  }
  return el.tagName.toLowerCase() === sel.toLowerCase();
}

class FakeNode {
  parentNode: FakeNode | null = null;
  childNodes: FakeNode[] = [];
  ownerDocument: unknown = null;
  get parentElement(): FakeElement | null {
    return this.parentNode instanceof FakeElement ? this.parentNode : null;
  }
  get children(): FakeElement[] {
    return this.childNodes.filter((c): c is FakeElement => c instanceof FakeElement);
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
  src = "";
  alt = "";
  dataset: Record<string, string> = {};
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
      contains: (c: string) => getSet().has(c)
    };
  }
  setAttribute(k: string, v: string) {
    this.attributes.set(k, String(v));
    if (k === "class") this.className = String(v);
    if (k === "id") this.id = String(v);
    if (k === "src") this.src = String(v);
    if (k === "alt") this.alt = String(v);
  }
  getAttribute(k: string) {
    if (k === "class") return this.className;
    if (k === "id") return this.id;
    if (k === "src") return this.src;
    if (k === "alt") return this.alt;
    return this.attributes.get(k) ?? null;
  }
  removeAttribute(k: string) {
    this.attributes.delete(k);
  }
  getAttributeNames() {
    return Array.from(this.attributes.keys());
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
    this.dispatchEvent({ type: "focus", bubbles: true });
  }
  blur() {
    this.dispatchEvent({ type: "blur", bubbles: true });
  }
  animate() {
    return { cancel() {} };
  }
  getBoundingClientRect() {
    return { left: 100, top: 100, right: 300, bottom: 200, width: 200, height: 100, x: 100, y: 100 };
  }
  querySelectorAll(selector: string): FakeElement[] {
    const results: FakeElement[] = [];
    const branches = selector
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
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
    addEventListener: () => {},
    removeEventListener: () => {}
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
    addEventListener: () => {},
    removeEventListener: () => {}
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

  return { container };
}

describe("Home TopShelf stacking isolation, transitions, and NAS Cinema TopShelf provider", () => {
  let root: ReturnType<typeof createRoot> | null = null;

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
    delete (globalThis as Record<string, unknown>).window;
    delete (globalThis as Record<string, unknown>).document;
    delete (globalThis as Record<string, unknown>).Node;
    delete (globalThis as Record<string, unknown>).Element;
    delete (globalThis as Record<string, unknown>).HTMLElement;
    delete (globalThis as Record<string, unknown>).HTMLIFrameElement;
    delete (globalThis as Record<string, unknown>).getComputedStyle;
    delete (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT;
  });

  it("home.css isolates .top-shelf stacking context and keeps .home-grid strictly above TopShelf", async () => {
    const fsModName = ["node", "fs"].join(":");
    const fsMod = (await import(/* @vite-ignore */ fsModName)) as {
      readFileSync: (file: URL, encoding: string) => string;
    };
    const css = fsMod.readFileSync(new URL("./home.css", import.meta.url), "utf8");

    expect(css).toMatch(/\.home-wallpaper\s*\{[\s\S]*z-index:\s*0;[\s\S]*isolation:\s*isolate;/);
    expect(css).toMatch(/\.top-shelf\s*\{[\s\S]*z-index:\s*1;[\s\S]*isolation:\s*isolate;/);
    expect(css).toMatch(/\.top-shelf\.is-dimmed\s*\{[\s\S]*pointer-events:\s*none;/);
    expect(css).toMatch(/\.shelf-ambient\s*\{[\s\S]*z-index:\s*0;/);
    expect(css).toMatch(/\.shelf-backdrop\s*\{[\s\S]*z-index:\s*1;/);
    expect(css).toMatch(/\.shelf-backdrop\.is-incoming\s*\{[\s\S]*z-index:\s*2;/);
    expect(css).toMatch(/\.shelf-aurora\s*\{[\s\S]*z-index:\s*2;/);
    expect(css).toMatch(/\.shelf-scrim\s*\{[\s\S]*z-index:\s*3;/);
    expect(css).toMatch(/\.shelf-dock-vignette\s*\{[\s\S]*z-index:\s*3;/);
    expect(css).toMatch(/\.shelf-glow\s*\{[\s\S]*z-index:\s*4;/);
    expect(css).toMatch(/\.shelf-smart-preview\s*\{[\s\S]*z-index:\s*5;/);
    expect(css).toMatch(/\.shelf-copy\s*\{[\s\S]*z-index:\s*6;/);
    expect(css).toMatch(/\.home-grid\s*\{[\s\S]*z-index:\s*10;/);
  });

  it("TopShelf commits incoming backdrop via 560ms fallback timer, handles rapid A->B->A, marks is-dimmed, and remembers multiple failed logos", async () => {
    const dom = setupFakeDom();
    const content: TopShelfContent = {
      style: "carousel",
      items: [
        {
          id: "item-a",
          title: "影片 A",
          logo: "https://example.test/logo-a.png",
          image: "https://example.test/bg-a.jpg",
          action: { appId: "test-shelf-app", route: "play", params: { itemId: "item-a" } }
        },
        {
          id: "item-b",
          title: "影片 B",
          logo: "https://example.test/logo-b.png",
          image: "https://example.test/bg-b.jpg",
          action: { appId: "test-shelf-app", route: "play", params: { itemId: "item-b" } }
        }
      ]
    };

    const appManifest = {
      id: "test-shelf-app",
      name: "Test Cinema",
      tier: "system",
      tint: "#1a7bff",
      topShelf: async () => ({ load: async () => content })
    } as unknown as AppManifest;

    const sysApi = { launch: vi.fn(), exit: vi.fn(), toast: vi.fn() } as unknown as SystemApi;
    root = createRoot(dom.container as unknown as HTMLElement);

    await act(async () => {
      root!.render(
        React.createElement(SystemProvider, {
          value: sysApi,
          children: React.createElement(TopShelf, {
            app: appManifest,
            allApps: [appManifest],
            dimmed: false,
            paused: true
          })
        })
      );
    });

    // Advance past 90ms load debounce & promise microtasks
    await act(async () => {
      vi.advanceTimersByTime(120);
      await Promise.resolve();
      await Promise.resolve();
    });

    // Initial base backdrop A is mounted without incoming layer
    expect(dom.container.querySelectorAll(".shelf-backdrop")).toHaveLength(1);
    expect(dom.container.querySelectorAll(".shelf-backdrop.is-incoming")).toHaveLength(0);
    expect(dom.container.querySelectorAll(".shelf-backdrop img")[0].getAttribute("src")).toBe(
      "https://example.test/bg-a.jpg"
    );

    // Fail logo A -> falls back to title text
    const logoA = dom.container.querySelectorAll(".shelf-logo")[0];
    expect(logoA).toBeTruthy();
    await act(async () => {
      logoA.dispatchEvent({ type: "error", bubbles: false });
    });
    expect(dom.container.querySelectorAll(".shelf-logo")).toHaveLength(0);
    expect(dom.container.textContent).toContain("影片 A");

    // Focus shelf play button via mousemove and switch to slide B via Right
    const playBtn = dom.container.querySelectorAll(".shelf-play")[0];
    expect(playBtn).toBeTruthy();
    await act(async () => {
      playBtn.dispatchEvent({ type: "mousemove", bubbles: true });
      InputRouter.dispatch({ type: "nav", key: "right" });
      await Promise.resolve();
      await Promise.resolve();
    });

    // Incoming backdrop B is mounted
    expect(dom.container.querySelectorAll(".shelf-backdrop.is-incoming")).toHaveLength(1);
    expect(dom.container.querySelectorAll(".shelf-backdrop.is-incoming img")[0].getAttribute("src")).toBe(
      "https://example.test/bg-b.jpg"
    );

    // Fail logo B too
    const logoB = dom.container.querySelectorAll(".shelf-logo")[0];
    expect(logoB).toBeTruthy();
    await act(async () => {
      logoB.dispatchEvent({ type: "error", bubbles: false });
    });
    expect(dom.container.querySelectorAll(".shelf-logo")).toHaveLength(0);
    expect(dom.container.textContent).toContain("影片 B");

    // Rapid switch back to A before 560ms commit -> incomingBackdrop clears immediately (no redundant incoming = base)
    const playBtnB = dom.container.querySelectorAll(".shelf-play")[0];
    expect(playBtnB).toBeTruthy();
    await act(async () => {
      playBtnB.dispatchEvent({ type: "mousemove", bubbles: true });
      InputRouter.dispatch({ type: "nav", key: "left" });
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(dom.container.querySelectorAll(".shelf-backdrop.is-incoming")).toHaveLength(0);
    expect(dom.container.querySelectorAll(".shelf-backdrop img")[0].getAttribute("src")).toBe(
      "https://example.test/bg-a.jpg"
    );
    // Logo A is still remembered as failed (no flicker back to broken <img>)
    expect(dom.container.querySelectorAll(".shelf-logo")).toHaveLength(0);

    // Switch to B again and verify 560ms fallback timer commits baseBackdrop -> B and clears incomingBackdrop
    const playBtnA2 = dom.container.querySelectorAll(".shelf-play")[0];
    expect(playBtnA2).toBeTruthy();
    await act(async () => {
      playBtnA2.dispatchEvent({ type: "mousemove", bubbles: true });
      InputRouter.dispatch({ type: "nav", key: "right" });
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(dom.container.querySelectorAll(".shelf-backdrop.is-incoming")).toHaveLength(1);
    await act(async () => {
      vi.advanceTimersByTime(560);
    });
    expect(dom.container.querySelectorAll(".shelf-backdrop.is-incoming")).toHaveLength(0);
    expect(dom.container.querySelectorAll(".shelf-backdrop img")[0].getAttribute("src")).toBe(
      "https://example.test/bg-b.jpg"
    );
    // Logo B is still remembered as failed
    expect(dom.container.querySelectorAll(".shelf-logo")).toHaveLength(0);

    // Verify dimmed=true applies .is-dimmed on .top-shelf
    await act(async () => {
      root!.render(
        React.createElement(SystemProvider, {
          value: sysApi,
          children: React.createElement(TopShelf, {
            app: appManifest,
            allApps: [appManifest],
            dimmed: true,
            paused: true
          })
        })
      );
    });
    expect(dom.container.querySelectorAll(".top-shelf.is-dimmed")).toHaveLength(1);
  });

  it("nas-cinema/topShelf.ts deduplicates library entries, prefers resume/files/rating, includes badges, and guards malformed fields", async () => {
    vi.useRealTimers();
    const memStorage = createMemoryStorage();
    Object.defineProperty(globalThis, "localStorage", {
      value: memStorage,
      configurable: true
    });
    vi.spyOn(NativeBridge, "loadPersistentStore").mockResolvedValue({});

    memStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        tmdbKey: "",
        servers: [],
        items: [
          {
            id: "dup-low",
            kind: "movie",
            title: "沙丘",
            originalTitle: "Dune",
            year: "2021",
            rating: 7.5,
            overview: "低配重复条目",
            genres: ["科幻"],
            backdropURL: "https://image.tmdb.org/t/p/w1280/dune-low.jpg",
            tmdbID: 438631,
            resolutionBadge: "1080P",
            files: [{ id: "f-low", serverID: "s1", fileName: "dune.mkv", parentFolder: "", remoteURL: "http://x/1.mkv", sizeBytes: 1, subtitleURLs: [] }]
          },
          {
            id: "dup-high",
            kind: "movie",
            title: "沙丘",
            originalTitle: "Dune",
            year: "2021",
            rating: 8.2,
            overview: "高配杜比视界条目",
            genres: ["科幻", "冒险", "剧情"],
            backdropURL: "https://image.tmdb.org/t/p/w1280/dune-high.jpg",
            tmdbID: 438631,
            badges: ["4K", "DV", "Atmos"],
            resolutionBadge: "4K HDR",
            files: [
              { id: "f-hi-1", serverID: "s1", fileName: "dune-4k.mkv", parentFolder: "", remoteURL: "http://x/2.mkv", sizeBytes: 2, subtitleURLs: [] },
              { id: "f-hi-2", serverID: "s1", fileName: "dune-1080.mkv", parentFolder: "", remoteURL: "http://x/3.mkv", sizeBytes: 1, subtitleURLs: [] }
            ]
          },
          {
            id: "malformed-item",
            kind: "movie",
            title: "边界片目",
            originalTitle: "Edge",
            year: "2024",
            rating: "not-a-number",
            overview: "  测试异常字段",
            genres: null,
            backdropURL: "https://image.tmdb.org/t/p/w1280/edge.jpg",
            resolutionBadge: "4K",
            files: [{ id: "f-edge", serverID: "s1", fileName: "edge.mkv", parentFolder: "", remoteURL: "http://x/4.mkv", sizeBytes: 1, subtitleURLs: [] }]
          }
        ],
        watchHistory: {
          "f-hi-1": { pos: 600, dur: 3600, watched: false, updatedAt: Date.now() }
        },
        watchHistoryByProfile: {
          default: {
            "f-hi-1": { pos: 600, dur: 3600, watched: false, updatedAt: Date.now() }
          }
        },
        scrapeCache: {},
        dirSnapshots: {},
        settings: DEFAULT_NAS_SETTINGS
      })
    );

    const res = await nasTopShelfProvider.load();
    expect(res?.style).toBe("carousel");
    if (res?.style !== "carousel") return;

    // Duplicate TMDB ID 438631 collapsed to single slide preferring dup-high
    expect(res.items).toHaveLength(2);
    expect(res.items[0].id).toBe("dup-high");
    expect(res.items[0].meta).toEqual(["2021", "科幻 / 冒险", "★ 8.2", "4K", "DV"]);
    // Malformed genres/rating handled gracefully without NaN or throwing
    expect(res.items[1].id).toBe("malformed-item");
    expect(res.items[1].meta).toEqual(["2024", "4K"]);
  });
});
