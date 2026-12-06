import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "../system/apps/coraRuntimeGlobals";
import { FocusEngine } from "../system/focus/FocusEngine";
import { InputRouter } from "../system/input/InputRouter";
import {
  NativeBridge,
  TVPlayerViewController,
  TVVideoPlayer,
  type NativePlayerTick,
  type OpenPlayerOptions
} from "./index";
import {
  computeNextEpisodeCountdown,
  countVisibleGlassLayers,
  createInitialPlayerState,
  formatPlayerTime,
  reduceHold2x,
  reducePlayerBack,
  reducePlayerLeftRight,
  reducePlayerSelect,
  reduceTempSubTick
} from "./playerControllerState";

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

describe("F12 & F4 TVPlayerViewController, State Machine & NativeBridge.player", () => {
  beforeEach(() => {
    Object.defineProperty(globalThis, "localStorage", {
      value: createMemoryStorage(),
      configurable: true
    });
    vi.spyOn(NativeBridge, "sound").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    delete (globalThis as Record<string, unknown>).window;
    delete (globalThis as Record<string, unknown>).fetch;
  });

  it("exposes TVPlayerViewController and preserves TVVideoPlayer on CoraSDK and globalThis.__CORA_RUNTIME__", () => {
    expect(typeof TVPlayerViewController).toBe("function");
    expect(typeof TVVideoPlayer).toBe("function");
    const runtime = globalThis.__CORA_RUNTIME__;
    expect(runtime).toBeDefined();
    expect(runtime?.CoraSDK.TVPlayerViewController).toBe(TVPlayerViewController);
    expect(runtime?.CoraSDK.TVVideoPlayer).toBe(TVVideoPlayer);
  });

  it("handles playing ±15s seek, 15s temporary subtitles on rewind, and fake-timer expiry", () => {
    vi.useFakeTimers();
    let state = createInitialPlayerState({ startSeconds: 100, subtitlesOn: false });
    state = { ...state, duration: 600 };

    // Forward +15s while playing does NOT trigger temp subtitles
    const fwd = reducePlayerLeftRight(state, "right", 15);
    expect(fwd.seekDelta).toBe(15);
    expect(fwd.activateTempSub).toBe(false);
    expect(fwd.state.currentTime).toBe(115);
    expect(fwd.state.tempSubRemainingSec).toBe(0);

    // Rewind -15s while subtitles are off activates 15s temporary subtitles
    const rew = reducePlayerLeftRight(fwd.state, "left", 15);
    expect(rew.seekDelta).toBe(-15);
    expect(rew.activateTempSub).toBe(true);
    expect(rew.state.currentTime).toBe(100);
    expect(rew.state.tempSubRemainingSec).toBe(15);

    // Tick down 15 seconds using fake timers
    let current = rew.state;
    let expiredFired = false;
    const timer = setInterval(() => {
      const tick = reduceTempSubTick(current);
      current = tick.state;
      if (tick.expired) expiredFired = true;
    }, 1000);

    vi.advanceTimersByTime(14000);
    expect(current.tempSubRemainingSec).toBe(1);
    expect(expiredFired).toBe(false);

    vi.advanceTimersByTime(1000);
    expect(current.tempSubRemainingSec).toBe(0);
    expect(expiredFired).toBe(true);
    clearInterval(timer);

    // Rewind when subtitles are already on does NOT trigger temporary subtitles
    const subsAlreadyOn = createInitialPlayerState({ startSeconds: 80, subtitlesOn: true });
    const rewWithSubs = reducePlayerLeftRight({ ...subsAlreadyOn, duration: 500 }, "left", 15);
    expect(rewWithSubs.activateTempSub).toBe(false);
    expect(rewWithSubs.state.tempSubRemainingSec).toBe(0);
  });

  it("handles 2x speed hold and restore + OK play/pause flash", () => {
    let state = createInitialPlayerState({ startSeconds: 20 });
    state = { ...state, playbackRate: 1.25, duration: 300 };

    const holdOn = reduceHold2x(state, true);
    expect(holdOn.state.isBoosting2x).toBe(true);
    expect(holdOn.state.playbackRate).toBe(2);
    expect(holdOn.nextRate).toBe(2);

    const holdOff = reduceHold2x(holdOn.state, false);
    expect(holdOff.state.isBoosting2x).toBe(false);
    expect(holdOff.state.playbackRate).toBe(1.25);
    expect(holdOff.nextRate).toBe(1.25);

    const sel = reducePlayerSelect(holdOff.state);
    expect(sel.togglePlay).toBe(true);
    expect(sel.state.paused).toBe(true);
    expect(sel.state.playPauseFlash?.icon).toBe("pause");
  });

  it("handles paused scrubbing preview cursor (no immediate seek, OK commits, Back cancels)", () => {
    let state = createInitialPlayerState({ startSeconds: 120 });
    state = { ...state, paused: true, duration: 600 };

    // Left/right moves scrubTime only, does not emit seekDelta
    const scrub1 = reducePlayerLeftRight(state, "right", 15);
    expect(scrub1.seekDelta).toBeUndefined();
    expect(scrub1.state.scrubTime).toBe(135);
    expect(scrub1.state.currentTime).toBe(120);

    const scrub2 = reducePlayerLeftRight(scrub1.state, "right", 15);
    expect(scrub2.state.scrubTime).toBe(150);

    // Back cancels scrubbing without exiting
    const backCancel = reducePlayerBack(scrub2.state);
    expect(backCancel.exitPlayer).toBe(false);
    expect(backCancel.state.scrubTime).toBeNull();
    expect(backCancel.state.currentTime).toBe(120);

    // Scrub again and commit via OK
    const scrub3 = reducePlayerLeftRight(backCancel.state, "left", 15);
    expect(scrub3.state.scrubTime).toBe(105);
    const commit = reducePlayerSelect(scrub3.state);
    expect(commit.commitSeekTo).toBe(105);
    expect(commit.state.currentTime).toBe(105);
    expect(commit.state.scrubTime).toBeNull();

    // Next Back exits player
    const backExit = reducePlayerBack(commit.state);
    expect(backExit.exitPlayer).toBe(true);
  });

  it("enforces Back hierarchy (drawer -> quickBar -> scrub -> exit) and <=15s next episode countdown", () => {
    const base = createInitialPlayerState({ startSeconds: 50 });
    expect(reducePlayerBack({ ...base, drawerOpen: true, quickBarFocused: true, scrubTime: 80 })).toEqual({
      state: { ...base, drawerOpen: false, quickBarFocused: true, scrubTime: 80 },
      exitPlayer: false
    });
    expect(reducePlayerBack({ ...base, quickBarFocused: true, scrubTime: 80 })).toEqual({
      state: { ...base, quickBarFocused: false, scrubTime: 80 },
      exitPlayer: false
    });

    // Next Episode countdown <= 15s
    expect(computeNextEpisodeCountdown(80, 100, true, false, false)).toEqual({ visible: false, remainingSec: 0 });
    expect(computeNextEpisodeCountdown(85.2, 100, true, false, false)).toEqual({ visible: true, remainingSec: 15 });
    expect(computeNextEpisodeCountdown(94.1, 100, true, false, false)).toEqual({ visible: true, remainingSec: 6 });
    expect(computeNextEpisodeCountdown(94.1, 100, true, true, false)).toEqual({ visible: false, remainingSec: 0 });
    expect(computeNextEpisodeCountdown(94.1, 100, true, false, true)).toEqual({ visible: false, remainingSec: 0 });
    expect(formatPlayerTime(3665)).toBe("1:01:05");
  });

  it("enforces <= 3 simultaneous backdrop-filter glass layers across all player states", () => {
    expect(
      countVisibleGlassLayers({
        drawerOpen: false,
        isBoosting2x: true,
        quickActionsCount: 5,
        osdVisible: true,
        scrubActive: true,
        tempSubActive: true,
        nextEpisodeVisible: true,
        playPauseFlashVisible: true,
        seekFlashVisible: true
      })
    ).toBeLessThanOrEqual(3);

    expect(
      countVisibleGlassLayers({
        drawerOpen: true,
        isBoosting2x: true,
        quickActionsCount: 5,
        osdVisible: true,
        scrubActive: true,
        tempSubActive: true,
        nextEpisodeVisible: true,
        playPauseFlashVisible: true,
        seekFlashVisible: true
      })
    ).toBeLessThanOrEqual(3);
  });

  it("renders TVPlayerViewController with video/audio fallback, overlaySlot, quickActions, and badges", () => {
    const html = renderToStaticMarkup(
      React.createElement(TVPlayerViewController, {
        src: "https://cdn.example.com/video.mp4",
        audioSrc: "https://cdn.example.com/audio.m4a",
        preferNativeMpv: false,
        title: "4K 测试影片",
        subtitle: "第 1 集 · 先导片",
        metadataBadges: ["4K", "HDR", "杜比全景声"],
        overlaySlot: React.createElement("div", { className: "test-danmaku-layer" }, "前方高能弹幕"),
        quickActions: [
          { id: "danmaku", label: "弹幕开关", active: true, onSelect: () => {} },
          { id: "triple", label: "一键三连", onSelect: () => {} }
        ],
        extraTabs: [
          {
            id: "danmaku-tab",
            label: "弹幕设置",
            render: () => React.createElement("div", null, "弹幕透明度")
          }
        ],
        onBack: () => {}
      })
    );

    expect(html).toContain("tv-pvc-stage");
    expect(html).toContain("tv-pvc-video");
    expect(html).toContain("<audio");
    expect(html).toContain("https://cdn.example.com/audio.m4a");
    expect(html).toContain("4K 测试影片");
    expect(html).toContain("杜比全景声");
    expect(html).toContain("前方高能弹幕");
    expect(html).toContain("弹幕开关");
    expect(html).toContain("一键三连");
  });

  it("keeps TVVideoPlayer untouched and rendering properly (Red-Line F4)", () => {
    const html = renderToStaticMarkup(
      React.createElement(TVVideoPlayer, {
        src: "https://cdn.example.com/drm-demo.mp4",
        mediaKey: "qq:123",
        title: "DRM 剧集",
        subtitle: "第 1 集",
        onExit: () => {}
      })
    );
    expect(html).toContain("tv-video-stage");
    expect(html).toContain("tv-video-el");
    expect(html).toContain("tv-video-hud");
    expect(html).toContain("tv-video-controls");
    expect(html).toContain("DRM 剧集");
  });

  it("supports NativeBridge.player backward-compatible & OpenPlayerOptions IPC plus HTTP fallback", async () => {
    const posted: Array<Record<string, unknown>> = [];
    const rpcCalls: Array<Record<string, unknown>> = [];
    vi.resetModules();

    Object.defineProperty(globalThis, "window", {
      value: {
        coraHost: {
          postMessage: (msg: Record<string, unknown>) => posted.push(msg),
          invokeChannelRpc: async (payload: Record<string, unknown>) => {
            rpcCalls.push(payload);
            return {
              ok: true,
              status: {
                isActive: true,
                isPlaying: true,
                paused: false,
                isBuffering: false,
                buffering: false,
                currentTime: 42,
                position: 42,
                duration: 1200,
                playbackRate: 1,
                rate: 1,
                isBoosting2x: false,
                audioTracks: [{ id: 1, label: "国语 · AAC" }],
                selectedAudioTrack: 1,
                subtitleTracks: [{ id: 1, type: "sub", title: "中文", selected: true }],
                selectedSubtitleTrack: 1,
                subDelay: -0.5,
                audioFilter: { nightMode: true, dialogueEnhance: false }
              }
            };
          }
        }
      },
      configurable: true
    });

    const { NativeBridge: ElectronBridge } = await import("../system/bridge/nativeBridge");
    ElectronBridge.player.open("http://nas.local/movie.mkv", "Basic abc", 60);
    expect(posted[0]).toMatchObject({
      type: "nativePlayer.open",
      url: "http://nas.local/movie.mkv",
      authHeader: "Basic abc",
      startSeconds: 60
    });

    const opts: OpenPlayerOptions = {
      url: "https://cdn.example.com/v.m4s",
      audioUrl: "https://cdn.example.com/a.m4s",
      headers: { Referer: "https://www.bilibili.com/" },
      title: "B站测试",
      audioFilter: { nightMode: true, dialogueEnhance: true }
    };
    ElectronBridge.player.open(opts);
    expect(posted[1]).toMatchObject({
      type: "nativePlayer.open",
      url: "https://cdn.example.com/v.m4s",
      audioUrl: "https://cdn.example.com/a.m4s",
      headers: { Referer: "https://www.bilibili.com/" },
      title: "B站测试"
    });

    ElectronBridge.player.addSubtitle({ url: "http://sub.local/a.srt", title: "中英", lang: "zh" });
    ElectronBridge.player.setSubtitleTrack("no");
    ElectronBridge.player.setSubtitleDelay(0.5);
    ElectronBridge.player.setAudioFilter({ nightMode: true, dialogueEnhance: true });

    expect(posted.slice(2)).toEqual([
      { type: "nativePlayer.addSubtitle", url: "http://sub.local/a.srt", title: "中英", lang: "zh" },
      { type: "nativePlayer.setSubtitleTrack", trackId: "no" },
      { type: "nativePlayer.setSubtitleDelay", seconds: 0.5 },
      {
        type: "nativePlayer.setAudioFilter",
        filter: { nightMode: true, dialogueEnhance: true },
        nightMode: true,
        dialogueEnhance: true
      }
    ]);

    const status = await ElectronBridge.player.getStatus();
    expect(rpcCalls[0]).toEqual({ action: "player.getStatus" });
    expect(status.currentTime).toBe(42);
    expect(status.subDelay).toBe(-0.5);

    // Now test HTTP fallback when !isNativeHost()
    delete (globalThis as Record<string, unknown>).window;
    const fetchCalls: Array<{ url: string; init?: RequestInit }> = [];
    Object.defineProperty(globalThis, "fetch", {
      value: async (url: string, init?: RequestInit) => {
        fetchCalls.push({ url, init });
        return {
          ok: true,
          json: async () => ({ isActive: true, isPlaying: false, currentTime: 99, duration: 500 })
        };
      },
      configurable: true
    });

    vi.resetModules();
    const { NativeBridge: HttpBridge } = await import("../system/bridge/nativeBridge");
    HttpBridge.player.open({ url: "http://nas.local/a.mp4", startSeconds: 10 });
    HttpBridge.player.setSubtitleDelay(-1);
    const httpStatus = await HttpBridge.player.getStatus();
    expect(fetchCalls.some((c) => c.url === "/api/player/open")).toBe(true);
    expect(fetchCalls.some((c) => c.url === "/api/player/command")).toBe(true);
    expect(fetchCalls.some((c) => c.url === "/api/player/status")).toBe(true);
    expect(httpStatus.currentTime).toBe(99);
  });

  it("uses valid Cinema Noir radius and motion tokens in components.css", async () => {
    const fsModName = ["node", "fs"].join(":");
    const fsMod = (await import(/* @vite-ignore */ fsModName)) as {
      readFileSync: (file: URL, encoding: string) => string;
    };
    const css = fsMod.readFileSync(new URL("./components.css", import.meta.url), "utf8");
    const forbiddenRadius = new RegExp(`--r-(?:${["sm", "md", "xs"].join("|")})\\b`);
    expect(css).not.toMatch(forbiddenRadius);
    expect(css).toContain("transition: opacity var(--dur-fade) var(--ease-out);");
    expect(css).toContain("var(--dur-focus) var(--ease-spring)");
  });

  it("resets tempSubRemainingSec on repeated -15s rewind and hides next-episode while scrubbing", () => {
    let state = createInitialPlayerState({ startSeconds: 100, subtitlesOn: false });
    state = { ...state, duration: 600 };

    const rew1 = reducePlayerLeftRight(state, "left", 15);
    expect(rew1.activateTempSub).toBe(true);
    expect(rew1.state.tempSubRemainingSec).toBe(15);

    const ticked = { ...rew1.state, tempSubRemainingSec: 5 };
    const rew2 = reducePlayerLeftRight(ticked, "left", 15);
    expect(rew2.activateTempSub).toBe(true);
    expect(rew2.state.tempSubRemainingSec).toBe(15);

    // Next episode capsule hides during paused scrubbing
    expect(computeNextEpisodeCountdown(92, 100, true, false, false, true)).toEqual({
      visible: false,
      remainingSec: 0
    });

    // Glass layers always <= 3 in every state
    expect(
      countVisibleGlassLayers({
        drawerOpen: false,
        isBoosting2x: true,
        quickActionsCount: 5,
        osdVisible: true,
        scrubActive: true,
        tempSubActive: true,
        nextEpisodeVisible: true,
        playPauseFlashVisible: true,
        seekFlashVisible: true
      })
    ).toBeLessThanOrEqual(3);
  });
});

// ---------------- Lightweight ReactDOM Mount Harness for Regression Tests ----------------

interface RectBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

class FakeNode {
  nodeType: number;
  parentNode: FakeNode | null = null;
  childNodes: FakeNode[] = [];
  nodeValue = "";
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

function matchesSimpleSelector(el: FakeElement, part: string): boolean {
  const classes = el.className.split(/\s+/).filter(Boolean);
  const segs = part.trim().split(/(?=\.)/);
  for (const seg of segs) {
    if (!seg) continue;
    if (seg.startsWith(".")) {
      if (!classes.includes(seg.slice(1))) return false;
    } else if (el.tagName.toLowerCase() !== seg.toLowerCase()) {
      return false;
    }
  }
  return true;
}

class FakeElement extends FakeNode {
  tagName: string;
  attributes = new Map<string, string>();
  listeners = new Map<string, Set<(e: unknown) => void>>();
  style: Record<string, string> & {
    setProperty: (k: string, v: string) => void;
    removeProperty: (k: string) => void;
    getPropertyValue: (k: string) => string;
  };
  rectOverride: RectBox | null = null;
  textTracks: Array<{ mode: string }> = [{ mode: "disabled" }];
  currentTime = 0;
  duration = 100;
  paused = false;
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

  get className(): string {
    return this.attributes.get("class") ?? "";
  }
  set className(val: string) {
    this.attributes.set("class", val);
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
  }
  getAttribute(k: string): string | null {
    return this.attributes.get(k) ?? null;
  }
  removeAttribute(k: string) {
    this.attributes.delete(k);
  }
  addEventListener(type: string, fn: (e: unknown) => void) {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }
  removeEventListener(type: string, fn: (e: unknown) => void) {
    this.listeners.get(type)?.delete(fn);
  }
  dispatchEvent(ev: { type: string; target?: unknown; currentTarget?: unknown; bubbles?: boolean; stopPropagation?: () => void; preventDefault?: () => void }) {
    if (!ev.target) ev.target = this;
    let stopped = false;
    ev.stopPropagation = () => { stopped = true; };
    ev.preventDefault = () => {};
    let cur: FakeNode | null = this;
    while (cur && !stopped) {
      if (cur instanceof FakeElement) {
        ev.currentTarget = cur;
        for (const fn of cur.listeners.get(ev.type) ?? []) fn(ev);
      }
      cur = cur.parentNode;
    }
    return true;
  }
  click() {
    this.dispatchEvent({ type: "click", bubbles: true });
  }
  play() {
    this.paused = false;
    return Promise.resolve();
  }
  pause() {
    this.paused = true;
  }
  animate() {
    return { cancel() {} };
  }
  scrollTo() {}
  getBoundingClientRect() {
    if (this.rectOverride) {
      const r = this.rectOverride;
      return { ...r, right: r.left + r.width, bottom: r.top + r.height, x: r.left, y: r.top, toJSON() { return this; } };
    }
    if (this.className.includes("tv-pvc-capsule")) {
      const idx = this.parentElement ? Math.max(0, this.parentElement.childNodes.indexOf(this)) : 0;
      const left = 1620 + idx * 70;
      return { left, top: 60, right: left + 60, bottom: 120, width: 60, height: 60, x: left, y: 60, toJSON() { return this; } };
    }
    if (this.parentElement?.className.includes("tv-pvc-next-actions")) {
      const idx = Math.max(0, this.parentElement.childNodes.indexOf(this));
      const left = 1560 + idx * 140;
      return { left, top: 820, right: left + 120, bottom: 870, width: 120, height: 50, x: left, y: 820, toJSON() { return this; } };
    }
    return { left: 100, top: 100, right: 200, bottom: 140, width: 100, height: 40, x: 100, y: 100, toJSON() { return this; } };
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
  let tickListener: ((t: NativePlayerTick) => void) | null = null;
  const postedMessages: Array<Record<string, unknown>> = [];
  const fakeWin = {
    document: fakeDoc,
    HTMLIFrameElement: FakeHTMLIFrameElement,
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
      postMessage: (msg: Record<string, unknown>) => {
        postedMessages.push(msg);
      },
      onPlayerTick: (fn: (t: NativePlayerTick) => void) => {
        tickListener = fn;
        return () => {
          if (tickListener === fn) tickListener = null;
        };
      },
      invokeChannelRpc: async () => ({ ok: true, status: { isActive: false } })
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

  return {
    container,
    postedMessages,
    emitTick: (partial: Partial<NativePlayerTick>) => {
      const full: NativePlayerTick = {
        isActive: true,
        isPlaying: !partial.paused,
        paused: Boolean(partial.paused),
        isBuffering: false,
        buffering: false,
        currentTime: 0,
        position: partial.currentTime ?? 0,
        duration: 100,
        playbackRate: 1,
        rate: 1,
        isBoosting2x: false,
        audioTracks: [{ id: 1, label: "Audio 1" }],
        selectedAudioTrack: 1,
        subtitleTracks: [{ id: 1, type: "sub", title: "中文", lang: "zh", selected: false }],
        selectedSubtitleTrack: "no",
        ...partial
      };
      tickListener?.(full);
    }
  };
}

function makeNativeTickSpy(emitNativeTick: (p: Partial<NativePlayerTick>) => void) {
  const listeners = new Set<(t: NativePlayerTick) => void>();
  vi.spyOn(NativeBridge, "onPlayerTick").mockImplementation((fn) => {
    listeners.add(fn);
    return () => {
      listeners.delete(fn);
    };
  });
  return {
    emit: (partial: Partial<NativePlayerTick>) => {
      emitNativeTick(partial);
      const full: NativePlayerTick = {
        isActive: true,
        isPlaying: !partial.paused,
        paused: Boolean(partial.paused),
        isBuffering: false,
        buffering: false,
        currentTime: 0,
        position: partial.currentTime ?? 0,
        duration: 100,
        playbackRate: 1,
        rate: 1,
        isBoosting2x: false,
        audioTracks: [{ id: 1, label: "Audio 1" }],
        selectedAudioTrack: 1,
        subtitleTracks: [{ id: 1, type: "sub", title: "中文", lang: "zh", selected: false }],
        selectedSubtitleTrack: "no",
        ...partial
      };
      listeners.forEach((fn) => fn(full));
    }
  };
}

describe("TVPlayerViewController Mounted Regression Suite (Findings 2, 3, 4, 6)", () => {
  let root: ReturnType<typeof createRoot> | null = null;

  beforeEach(() => {
    Object.defineProperty(globalThis, "localStorage", {
      value: createMemoryStorage(),
      configurable: true
    });
    vi.useFakeTimers();
    vi.spyOn(NativeBridge, "sound").mockImplementation(() => {});
  });

  afterEach(async () => {
    if (root) {
      try {
        await act(async () => {
          root!.unmount();
        });
      } catch {
        /* ignore unmount cleanup errors */
      }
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

  it("does not leak .is-focused on quick bar during playback, focuses quick bar on ↑, and navigates D-pad to Next Episode Cancel", async () => {
    const dom = setupFakeDom();
    const tickSpy = makeNativeTickSpy(dom.emitTick);
    const onPlayNext = vi.fn();

    root = createRoot(dom.container as unknown as HTMLElement);
    await act(async () => {
      root!.render(
        React.createElement(TVPlayerViewController, {
          src: "http://nas.local/ep1.mkv",
          preferNativeMpv: true,
          title: "Episode 1",
          quickActions: [{ id: "qa1", label: "QA1", onSelect: () => {} }],
          nextEpisode: { title: "Episode 2", onPlayNext },
          onBack: () => {}
        })
      );
      vi.advanceTimersByTime(50);
    });

    await act(async () => {
      tickSpy.emit({ currentTime: 90, duration: 100, paused: false });
      vi.advanceTimersByTime(50);
    });

    // No premature white focus highlight while quickBarFocused === false
    expect(dom.container.querySelectorAll(".tv-pvc-capsule.is-focused").length).toBe(0);
    expect(dom.container.querySelectorAll(".tv-pvc-next-capsule .is-focused").length).toBe(0);
    expect(dom.container.querySelectorAll(".tv-pvc-next-capsule").length).toBe(1);

    // Press Up -> quickBarFocused activates and first capsule gets .is-focused
    await act(async () => {
      InputRouter.dispatch({ type: "nav", key: "up" });
      vi.advanceTimersByTime(50);
    });
    expect(dom.container.querySelectorAll(".tv-pvc-capsule.is-focused").length).toBe(1);

    // Press Down inside quickBarFocused -> FocusEngine moves down to Next Episode Play Now -> Right to Cancel -> Select dismisses
    await act(async () => {
      InputRouter.dispatch({ type: "nav", key: "down" });
      vi.advanceTimersByTime(20);
    });
    expect(dom.container.querySelectorAll(".tv-pvc-next-actions .is-focused").length).toBe(1);

    await act(async () => {
      InputRouter.dispatch({ type: "nav", key: "right" });
      vi.advanceTimersByTime(20);
    });
    expect(FocusEngine.getFocusedLabel()).toMatch(/cancel|取消/i);
    await act(async () => {
      InputRouter.dispatch({ type: "nav", key: "select" });
      vi.advanceTimersByTime(20);
    });

    expect(dom.container.querySelectorAll(".tv-pvc-next-capsule").length).toBe(0);
    expect(onPlayNext).not.toHaveBeenCalled();

    // Down during playback (when quickBarFocused === false) still opens 4-tab drawer
    await act(async () => {
      InputRouter.dispatch({ type: "nav", key: "down" });
      vi.advanceTimersByTime(50);
    });
    expect(dom.container.querySelectorAll(".tv-pvc-drawer").length).toBe(1);
  });

  it("resets 15s temp-subtitle timer on repeated -15s rewind and cancels auto-off if subtitles prop becomes selected", async () => {
    const dom = setupFakeDom();
    const tickSpy = makeNativeTickSpy(dom.emitTick);
    const setSubSpy = vi.spyOn(NativeBridge.player, "setSubtitleTrack").mockImplementation(() => {});

    const propsBase = {
      src: "http://nas.local/movie.mkv",
      preferNativeMpv: true,
      title: "Movie",
      onBack: () => {}
    };

    root = createRoot(dom.container as unknown as HTMLElement);
    await act(async () => {
      root!.render(
        React.createElement(TVPlayerViewController, {
          ...propsBase,
          subtitles: [{ id: "1", label: "中文", lang: "zh", selected: false, onSelect: () => {} }]
        })
      );
      vi.advanceTimersByTime(50);
    });

    await act(async () => {
      tickSpy.emit({ currentTime: 60, duration: 300, selectedSubtitleTrack: "no" });
    });

    // First -15s activates temporary subtitles for 15s
    await act(async () => {
      InputRouter.dispatch({ type: "nav", key: "left" });
    });
    expect(setSubSpy).toHaveBeenCalledWith(1);
    expect(dom.container.querySelectorAll(".tv-pvc-status-pill")[0]?.textContent).toContain("15");

    // mpv tick echoes selectedSubtitleTrack: 1
    await act(async () => {
      tickSpy.emit({ currentTime: 45, duration: 300, selectedSubtitleTrack: 1 });
      vi.advanceTimersByTime(10000);
    });
    expect(dom.container.querySelectorAll(".tv-pvc-status-pill")[0]?.textContent).toContain("5");

    // Second -15s resets timer back to 15s
    setSubSpy.mockClear();
    await act(async () => {
      InputRouter.dispatch({ type: "nav", key: "left" });
    });
    expect(dom.container.querySelectorAll(".tv-pvc-status-pill")[0]?.textContent).toContain("15");

    // Advance 5s (would have expired first timer): must NOT turn subtitles off!
    await act(async () => {
      vi.advanceTimersByTime(5000);
    });
    expect(setSubSpy).not.toHaveBeenCalledWith("no");
    expect(dom.container.querySelectorAll(".tv-pvc-status-pill")[0]?.textContent).toContain("10");

    // Advance remaining 10s -> expires and turns off
    await act(async () => {
      vi.advanceTimersByTime(10000);
    });
    expect(setSubSpy).toHaveBeenCalledWith("no");

    // Mid-window user prop selection cancels temporary subtitle auto-off
    setSubSpy.mockClear();
    await act(async () => {
      tickSpy.emit({ currentTime: 40, duration: 300, selectedSubtitleTrack: "no" });
      InputRouter.dispatch({ type: "nav", key: "left" });
    });
    expect(setSubSpy).toHaveBeenCalledWith(1);
    setSubSpy.mockClear();

    await act(async () => {
      vi.advanceTimersByTime(5000);
      root!.render(
        React.createElement(TVPlayerViewController, {
          ...propsBase,
          subtitles: [{ id: "1", label: "中文", lang: "zh", selected: true, onSelect: () => {} }]
        })
      );
      vi.advanceTimersByTime(15000);
    });
    expect(setSubSpy).not.toHaveBeenCalledWith("no");
  });

  it("handles 'Subtitles Off' even with selected prop and lets subsequent -15s re-enable temp subtitles", async () => {
    const dom = setupFakeDom();
    const tickSpy = makeNativeTickSpy(dom.emitTick);
    const setSubSpy = vi.spyOn(NativeBridge.player, "setSubtitleTrack").mockImplementation(() => {});

    root = createRoot(dom.container as unknown as HTMLElement);
    await act(async () => {
      root!.render(
        React.createElement(TVPlayerViewController, {
          src: "http://nas.local/movie2.mkv",
          preferNativeMpv: true,
          title: "Movie 2",
          subtitles: [{ id: "1", label: "中文", lang: "zh", selected: true, onSelect: () => {} }],
          onBack: () => {}
        })
      );
      vi.advanceTimersByTime(50);
    });

    await act(async () => {
      tickSpy.emit({ currentTime: 80, duration: 300, selectedSubtitleTrack: 1 });
    });

    // Open drawer and switch to Subtitles tab
    await act(async () => {
      InputRouter.dispatch({ type: "nav", key: "down" });
      vi.advanceTimersByTime(50);
    });
    const tabs = dom.container.querySelectorAll(".tv-tabs .tv-btn");
    expect(tabs.length).toBeGreaterThanOrEqual(4);
    await act(async () => {
      tabs[2].click(); // Subtitles tab
      vi.advanceTimersByTime(20);
    });

    const rows = dom.container.querySelectorAll(".tv-row");
    expect(rows.length).toBeGreaterThanOrEqual(2);
    // Click "Subtitles Off" row
    await act(async () => {
      rows[0].click();
      vi.advanceTimersByTime(20);
    });
    expect(setSubSpy).toHaveBeenCalledWith("no");
    expect(rows[0].querySelectorAll(".tv-row-check").length).toBe(1);
    expect(rows[1].querySelectorAll(".tv-row-check").length).toBe(0);

    // Close drawer via Back, then press -15s -> must re-enable temp subtitles in both HUD and mpv
    setSubSpy.mockClear();
    await act(async () => {
      InputRouter.back();
      vi.advanceTimersByTime(20);
    });
    await act(async () => {
      InputRouter.dispatch({ type: "nav", key: "left" });
    });
    expect(setSubSpy).toHaveBeenCalledWith(1);
    expect(dom.container.querySelectorAll(".tv-pvc-status-pill").length).toBe(1);
  });

  it("never mounts more than 3 simultaneous .glass-* elements (paused + scrub + tempSub + nextEpisode) and keeps EOF callbacks exclusive", async () => {
    const dom = setupFakeDom();
    const tickSpy = makeNativeTickSpy(dom.emitTick);
    const onPlayNext = vi.fn();
    const onEnded = vi.fn();

    root = createRoot(dom.container as unknown as HTMLElement);
    await act(async () => {
      root!.render(
        React.createElement(TVPlayerViewController, {
          src: "http://nas.local/ep3.mkv",
          preferNativeMpv: true,
          title: "Ep 3",
          subtitles: [{ id: "1", label: "中文", lang: "zh", selected: false, onSelect: () => {} }],
          nextEpisode: { title: "Ep 4", onPlayNext },
          onEnded,
          onBack: () => {}
        })
      );
      vi.advanceTimersByTime(50);
    });

    // State: tempSub + nextEpisode + OSD
    await act(async () => {
      tickSpy.emit({ currentTime: 90, duration: 100, paused: false, selectedSubtitleTrack: "no" });
      InputRouter.dispatch({ type: "nav", key: "left" }); // tempSub active
      tickSpy.emit({ currentTime: 90, duration: 100, paused: false, selectedSubtitleTrack: 1 });
    });
    expect(dom.container.querySelectorAll(".glass-thin, .glass-regular, .glass-thick").length).toBeLessThanOrEqual(3);

    // Pause + Scrub + tempSub + nextEpisode condition
    await act(async () => {
      tickSpy.emit({ currentTime: 92, duration: 100, paused: true, selectedSubtitleTrack: 1 });
    });
    await act(async () => {
      InputRouter.dispatch({ type: "nav", key: "left" }); // enters scrub mode
    });
    expect(dom.container.querySelectorAll(".tv-pvc-scrub-bubble").length).toBe(1);
    expect(dom.container.querySelectorAll(".glass-thin, .glass-regular, .glass-thick").length).toBeLessThanOrEqual(3);

    // Cancel scrub so nextEpisode reappears, then emit EOF tick -> only onPlayNext fires, NOT onEnded
    await act(async () => {
      InputRouter.back(); // cancel scrub
      tickSpy.emit({ currentTime: 99.8, duration: 100, paused: true });
      vi.advanceTimersByTime(20);
    });
    expect(onPlayNext).toHaveBeenCalledTimes(1);
    expect(onEnded).toHaveBeenCalledTimes(0);

    // Without nextEpisode, EOF fires onEnded once
    onPlayNext.mockClear();
    onEnded.mockClear();
    await act(async () => {
      root!.render(
        React.createElement(TVPlayerViewController, {
          src: "http://nas.local/ep4.mkv",
          preferNativeMpv: true,
          title: "Ep 4",
          onEnded,
          onBack: () => {}
        })
      );
      vi.advanceTimersByTime(50);
    });
    await act(async () => {
      tickSpy.emit({ currentTime: 99.8, duration: 100, paused: true });
      vi.advanceTimersByTime(20);
    });
    expect(onEnded).toHaveBeenCalledTimes(1);
  });

  it("pops drawer FocusScope synchronously on Back during AnimatePresence exit so immediate quick-bar/Next-Episode navigation works", async () => {
    const dom = setupFakeDom();
    const tickSpy = makeNativeTickSpy(dom.emitTick);
    const onPlayNext = vi.fn();

    root = createRoot(dom.container as unknown as HTMLElement);
    await act(async () => {
      root!.render(
        React.createElement(TVPlayerViewController, {
          src: "http://nas.local/ep-exit.mkv",
          preferNativeMpv: true,
          title: "Episode Exit Test",
          quickActions: [{ id: "qa1", label: "QA1", onSelect: () => {} }],
          nextEpisode: { title: "Episode Next", onPlayNext },
          onBack: () => {}
        })
      );
      vi.advanceTimersByTime(50);
    });

    await act(async () => {
      tickSpy.emit({ currentTime: 90, duration: 100, paused: false });
      vi.advanceTimersByTime(50);
    });
    expect(FocusEngine.topScope).toBe("tv-pvc");

    // Open drawer -> FocusScope becomes "tv-pvc-drawer"
    await act(async () => {
      InputRouter.dispatch({ type: "nav", key: "down" });
      vi.advanceTimersByTime(50);
    });
    expect(dom.container.querySelectorAll(".tv-pvc-drawer").length).toBe(1);
    expect(FocusEngine.topScope).toBe("tv-pvc-drawer");
    // Give exiting drawer buttons realistic 1080p bottom-sheet coordinates directly between QA1 (top: 60) and Play Now (top: 820)
    for (const btn of dom.container.querySelectorAll(".tv-pvc-drawer .tv-btn")) {
      btn.rectOverride = { left: 1600, top: 620, width: 120, height: 50 };
    }

    // Close drawer via nav:back (while <AnimatePresence> exit animation is still active)
    await act(async () => {
      InputRouter.dispatch({ type: "nav", key: "back" });
      vi.advanceTimersByTime(20);
    });
    // Exiting drawer is still mounted in DOM during AnimatePresence exit, yet FocusScope popped synchronously
    expect(dom.container.querySelectorAll(".tv-pvc-drawer").length).toBe(1);
    expect(FocusEngine.topScope).toBe("tv-pvc");

    // Immediate quick-bar -> Next Episode Cancel flow must NOT steal focus into the exiting drawer
    await act(async () => {
      InputRouter.dispatch({ type: "nav", key: "up" });
      vi.advanceTimersByTime(20);
    });
    expect(FocusEngine.getFocusedLabel()).toBe("QA1");

    await act(async () => {
      InputRouter.dispatch({ type: "nav", key: "down" });
      vi.advanceTimersByTime(20);
    });
    expect(dom.container.querySelectorAll(".tv-pvc-next-actions .is-focused").length).toBe(1);
    expect(FocusEngine.getFocusedLabel()).toMatch(/play now|立即播放/i);

    await act(async () => {
      InputRouter.dispatch({ type: "nav", key: "right" });
      vi.advanceTimersByTime(20);
    });
    expect(FocusEngine.getFocusedLabel()).toMatch(/cancel|取消/i);

    await act(async () => {
      InputRouter.dispatch({ type: "nav", key: "select" });
      vi.advanceTimersByTime(20);
    });
    expect(dom.container.querySelectorAll(".tv-pvc-next-capsule").length).toBe(0);
    expect(onPlayNext).not.toHaveBeenCalled();
  });

  it("ignores stale selectedSubtitleTrack tick after 15s temp-sub expiry when subtitles prop is omitted", async () => {
    const dom = setupFakeDom();
    const tickSpy = makeNativeTickSpy(dom.emitTick);
    const setSubSpy = vi.spyOn(NativeBridge.player, "setSubtitleTrack").mockImplementation(() => {});

    root = createRoot(dom.container as unknown as HTMLElement);
    await act(async () => {
      root!.render(
        React.createElement(TVPlayerViewController, {
          src: "http://nas.local/no-prop-subs.mkv",
          preferNativeMpv: true,
          title: "Native Sub Only",
          onBack: () => {}
        })
      );
      vi.advanceTimersByTime(50);
    });

    await act(async () => {
      tickSpy.emit({
        currentTime: 60,
        duration: 300,
        selectedSubtitleTrack: "no",
        subtitleTracks: [{ id: 1, type: "sub", title: "中文", lang: "zh", selected: false }]
      });
    });

    // -15s enables temporary subtitle track 1
    await act(async () => {
      InputRouter.dispatch({ type: "nav", key: "left" });
    });
    expect(setSubSpy).toHaveBeenCalledWith(1);
    expect(dom.container.querySelectorAll(".tv-pvc-status-pill")[0]?.textContent).toContain("15");

    // 15s expires -> emits setSubtitleTrack("no")
    setSubSpy.mockClear();
    await act(async () => {
      vi.advanceTimersByTime(15000);
    });
    expect(setSubSpy).toHaveBeenCalledWith("no");
    expect(dom.container.querySelectorAll(".tv-pvc-status-pill").length).toBe(0);

    // Immediate stale in-flight pollState() tick arrives with selectedSubtitleTrack: 1 -> must NOT turn subtitlesOn back to true
    await act(async () => {
      tickSpy.emit({ currentTime: 46, duration: 300, selectedSubtitleTrack: 1 });
      vi.advanceTimersByTime(20);
    });

    // Subsequent -15s rewind must still activate temporary subtitles
    setSubSpy.mockClear();
    await act(async () => {
      InputRouter.dispatch({ type: "nav", key: "left" });
    });
    expect(setSubSpy).toHaveBeenCalledWith(1);
    expect(dom.container.querySelectorAll(".tv-pvc-status-pill")[0]?.textContent).toContain("15");

    // Let second temp-sub expire, confirm "no" tick, then explicitly enable track 1 -> subtitlesOn becomes true
    setSubSpy.mockClear();
    await act(async () => {
      vi.advanceTimersByTime(15000);
    });
    expect(setSubSpy).toHaveBeenCalledWith("no");

    await act(async () => {
      tickSpy.emit({ currentTime: 50, duration: 300, selectedSubtitleTrack: "no" });
      vi.advanceTimersByTime(20);
    });

    // Open drawer -> Subtitles tab -> explicitly select native track 1
    await act(async () => {
      InputRouter.dispatch({ type: "nav", key: "down" });
      vi.advanceTimersByTime(50);
    });
    const tabs = dom.container.querySelectorAll(".tv-tabs .tv-btn");
    await act(async () => {
      tabs[2].click();
      vi.advanceTimersByTime(20);
    });
    const rows = dom.container.querySelectorAll(".tv-row");
    expect(rows.length).toBeGreaterThanOrEqual(2);
    setSubSpy.mockClear();
    await act(async () => {
      rows[1].click();
      vi.advanceTimersByTime(20);
    });
    expect(setSubSpy).toHaveBeenCalledWith(1);
    expect(rows[1].querySelectorAll(".tv-row-check").length).toBe(1);

    // Close drawer and rewind -15s: since subtitles are explicitly ON, temp-sub pill must NOT appear
    await act(async () => {
      InputRouter.dispatch({ type: "nav", key: "back" });
      vi.advanceTimersByTime(20);
    });
    setSubSpy.mockClear();
    await act(async () => {
      InputRouter.dispatch({ type: "nav", key: "left" });
    });
    expect(dom.container.querySelectorAll(".tv-pvc-status-pill").length).toBe(0);
    expect(setSubSpy).not.toHaveBeenCalled();
  });

  it("Tier 5 Finding 1 (Iter2): advances only one episode on end-of-stream (EP1 -> EP2 -> EP3 never skips EP2)", async () => {
    const dom = setupFakeDom();
    const tickSpy = makeNativeTickSpy(dom.emitTick);
    const playedEps: string[] = [];

    const EPISODES = [
      { id: "ep1", title: "EP1", src: "http://nas.local/ep1.mkv" },
      { id: "ep2", title: "EP2", src: "http://nas.local/ep2.mkv" },
      { id: "ep3", title: "EP3", src: "http://nas.local/ep3.mkv" }
    ];

    const Harness: React.FC = () => {
      const [idx, setIdx] = React.useState(0);
      const cur = EPISODES[idx];
      const next = EPISODES[idx + 1];
      return React.createElement(TVPlayerViewController, {
        src: cur.src,
        preferNativeMpv: true,
        title: cur.title,
        nextEpisode: next
          ? {
              title: next.title,
              onPlayNext: () => {
                playedEps.push(next.title);
                setIdx((i) => Math.min(EPISODES.length - 1, i + 1));
              }
            }
          : undefined,
        onBack: () => {}
      });
    };

    root = createRoot(dom.container as unknown as HTMLElement);
    await act(async () => {
      root!.render(React.createElement(Harness));
      vi.advanceTimersByTime(50);
    });

    // EP1 reaches end-of-stream -> must transition ONLY to EP2, not skip to EP3
    await act(async () => {
      tickSpy.emit({ currentTime: 99.8, duration: 100, paused: false, isPlaying: true });
      vi.advanceTimersByTime(30);
    });
    expect(playedEps).toEqual(["EP2"]);
    expect(dom.container.textContent).toContain("EP2");

    // Now EP2 plays and reaches end-of-stream -> transitions to EP3
    await act(async () => {
      tickSpy.emit({ currentTime: 50, duration: 100, paused: false, isPlaying: true });
      vi.advanceTimersByTime(20);
    });
    await act(async () => {
      tickSpy.emit({ currentTime: 99.8, duration: 100, paused: false, isPlaying: true });
      vi.advanceTimersByTime(30);
    });
    expect(playedEps).toEqual(["EP2", "EP3"]);
  });

  it("Tier 5 Finding 6 (Iter2): initialSubDelay initializes UI subDelay and applies after NativeBridge.player.open without stale-0 reset", async () => {
    const dom = setupFakeDom();
    const tickSpy = makeNativeTickSpy(dom.emitTick);
    const callOrder: string[] = [];
    const origOpen = NativeBridge.player.open;
    const origDelay = NativeBridge.player.setSubtitleDelay;

    vi.spyOn(NativeBridge.player, "open").mockImplementation((...args) => {
      callOrder.push("open");
      return origOpen.apply(NativeBridge.player, args as Parameters<typeof origOpen>);
    });
    const delaySpy = vi.spyOn(NativeBridge.player, "setSubtitleDelay").mockImplementation((sec: number) => {
      callOrder.push(`delay:${sec}`);
      return origDelay.call(NativeBridge.player, sec);
    });

    root = createRoot(dom.container as unknown as HTMLElement);
    await act(async () => {
      root!.render(
        React.createElement(TVPlayerViewController, {
          src: "http://nas.local/delayed.mkv",
          preferNativeMpv: true,
          title: "Delayed Subs",
          initialSubDelay: 2.5,
          onBack: () => {}
        })
      );
      vi.advanceTimersByTime(50);
    });

    expect(callOrder[0]).toBe("open");
    expect(callOrder[1]).toBe("delay:2.5");
    expect(delaySpy).toHaveBeenCalledWith(2.5);

    // Stale initial tick with subDelay: 0 must not wipe pending initialSubDelay
    await act(async () => {
      tickSpy.emit({ currentTime: 5, duration: 100, subDelay: 0 });
      vi.advanceTimersByTime(20);
    });

    await act(async () => {
      InputRouter.dispatch({ type: "nav", key: "down" });
      vi.advanceTimersByTime(30);
    });
    const tabs = dom.container.querySelectorAll(".tv-tabs .tv-btn");
    await act(async () => {
      tabs[2].click();
      vi.advanceTimersByTime(20);
    });
    expect(dom.container.textContent).toContain("+2.5s");
  });

  it("Tier 5 Finding 1 (Iter3): trailing EP1 tick after EP2 commits (with or without tick.url) cannot skip EP2 -> EP3", async () => {
    const dom = setupFakeDom();
    const tickSpy = makeNativeTickSpy(dom.emitTick);
    const playedEps: string[] = [];
    const EPISODES = [
      { id: "ep1", title: "EP1", src: "http://nas.local/ep1.mkv" },
      { id: "ep2", title: "EP2", src: "http://nas.local/ep2.mkv" },
      { id: "ep3", title: "EP3", src: "http://nas.local/ep3.mkv" }
    ];

    const Harness: React.FC = () => {
      const [idx, setIdx] = React.useState(0);
      const cur = EPISODES[idx];
      const next = EPISODES[idx + 1];
      return React.createElement(TVPlayerViewController, {
        src: cur.src,
        preferNativeMpv: true,
        title: cur.title,
        nextEpisode: next
          ? {
              title: next.title,
              onPlayNext: () => {
                playedEps.push(next.title);
                setIdx((i) => Math.min(EPISODES.length - 1, i + 1));
              }
            }
          : undefined,
        onBack: () => {}
      });
    };

    root = createRoot(dom.container as unknown as HTMLElement);
    await act(async () => {
      root!.render(React.createElement(Harness));
      vi.advanceTimersByTime(50);
    });

    // EP1 reaches EOF -> EP2 commits
    await act(async () => {
      tickSpy.emit({ currentTime: 99.8, duration: 100, paused: false, isPlaying: true });
      vi.advanceTimersByTime(30);
    });
    expect(playedEps).toEqual(["EP2"]);
    expect(dom.container.textContent).toContain("EP2");

    // Trailing EP1 tick WITHOUT url arriving right after EP2 commits must be ignored
    await act(async () => {
      tickSpy.emit({ currentTime: 99.9, duration: 100, paused: false, isPlaying: true });
      vi.advanceTimersByTime(30);
    });
    expect(playedEps).toEqual(["EP2"]);

    // Trailing EP1 tick WITH stale url="ep1.mkv" even after EP2 starts must be ignored
    await act(async () => {
      tickSpy.emit({ url: "http://nas.local/ep2.mkv", currentTime: 10, duration: 100, paused: false, isPlaying: true });
      tickSpy.emit({ url: "http://nas.local/ep1.mkv", currentTime: 99.9, duration: 100, paused: false, isPlaying: true });
      vi.advanceTimersByTime(30);
    });
    expect(playedEps).toEqual(["EP2"]);

    // Genuine EP2 EOF advances cleanly to EP3
    await act(async () => {
      tickSpy.emit({ url: "http://nas.local/ep2.mkv", currentTime: 99.8, duration: 100, paused: false, isPlaying: true });
      vi.advanceTimersByTime(30);
    });
    expect(playedEps).toEqual(["EP2", "EP3"]);
  });

  it("acquires native-video-playing underlay immediately on mount before first mpv tick and keeps poster until nativeSurfaceReady", async () => {
    const dom = setupFakeDom();
    const tickSpy = makeNativeTickSpy(dom.emitTick);

    root = createRoot(dom.container as unknown as HTMLElement);
    await act(async () => {
      root!.render(
        React.createElement(TVPlayerViewController, {
          src: "https://cdn.example.com/video.m4s",
          audioSrc: "https://cdn.example.com/audio.m4s",
          preferNativeMpv: true,
          title: "Wayland Underlay Test",
          posterUrl: "https://cdn.example.com/poster.jpg",
          onBack: () => {}
        })
      );
      vi.advanceTimersByTime(20);
    });

    // Immediately active BEFORE any mpv tick arrives (prevents Wayland occlusion deadlock on Frame 1)
    expect(document.documentElement.classList.contains("native-video-playing")).toBe(true);
    expect(dom.container.querySelectorAll(".tv-pvc-stage.is-underlay-ready").length).toBe(1);
    // Poster backdrop remains visible while !nativeSurfaceReady
    expect(dom.container.querySelectorAll(".tv-pvc-poster-backdrop").length).toBe(1);

    // Once mpv tick reports playback/duration ready, poster backdrop clears while underlay remains active
    await act(async () => {
      tickSpy.emit({ url: "https://cdn.example.com/video.m4s", currentTime: 0.5, duration: 120, isPlaying: true, paused: false });
      vi.advanceTimersByTime(20);
    });
    expect(document.documentElement.classList.contains("native-video-playing")).toBe(true);
    expect(dom.container.querySelectorAll(".tv-pvc-poster-backdrop").length).toBe(0);

    // Unmount releases underlay surface
    await act(async () => {
      root!.unmount();
    });
    root = null;
    expect(document.documentElement.classList.contains("native-video-playing")).toBe(false);
  });

  it("positions .tv-pvc-stage deterministically with absolute inset: 0 and z-index: 40 without altering .tv-video-stage", async () => {
    const fsModName = ["node", "fs"].join(":");
    const fsMod = (await import(/* @vite-ignore */ fsModName)) as {
      readFileSync: (file: URL, encoding: string) => string;
    };
    const css = fsMod.readFileSync(new URL("./components.css", import.meta.url), "utf8");
    const pvcStageMatch = css.match(/\.tv-pvc-stage\s*\{([^}]+)\}/);
    expect(pvcStageMatch).toBeTruthy();
    const pvcStageBody = pvcStageMatch![1];
    expect(pvcStageBody).toContain("position: absolute;");
    expect(pvcStageBody).toContain("inset: 0;");
    expect(pvcStageBody).toContain("z-index: 40;");
    expect(pvcStageBody).toContain("width: 100%;");
    expect(pvcStageBody).toContain("height: 100%;");
  });

  it("renders live Dolby Vision badge (deduplicated against static DV/HDR tags) and color summary on mpv ticks", async () => {
    const dom = setupFakeDom();
    const tickSpy = makeNativeTickSpy(dom.emitTick);

    root = createRoot(dom.container as unknown as HTMLElement);
    await act(async () => {
      root!.render(
        React.createElement(TVPlayerViewController, {
          src: "http://nas.local/dv_film.mkv",
          preferNativeMpv: true,
          title: "两京十五日",
          metadataBadges: ["4K", "DV", "DTS 5.1"],
          onBack: () => {}
        })
      );
      vi.advanceTimersByTime(20);
    });

    await act(async () => {
      tickSpy.emit({
        url: "http://nas.local/dv_film.mkv",
        currentTime: 12,
        duration: 2700,
        isPlaying: true,
        paused: false,
        videoDynamicRange: "dolbyvision",
        videoColorSummary: "Dolby Vision · 动态映射"
      });
      vi.advanceTimersByTime(20);
    });

    const badgeTexts = Array.from(dom.container.querySelectorAll(".tv-pvc-top .tv-pvc-badge")).map((el) =>
      (el.textContent || "").trim()
    );
    expect(badgeTexts).toEqual(["Dolby Vision", "4K", "DTS 5.1"]);

    await act(async () => {
      root!.unmount();
    });
    root = null;
  });
});
