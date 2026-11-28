import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NativeBridge } from "../system/bridge/nativeBridge";
import { FocusEngine } from "../system/focus/FocusEngine";
import { getCompensatedRect, isScrollableAxis, scrollElementIntoView } from "../system/focus/scroll";
import { createAppStore, shallowEqual } from "./storage";
import { createProgressTracker } from "./video";
import { acquireUnderlaySurface, resetUnderlaySurfaceForTests } from "./drm";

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

interface MockStyle {
  overflowX: string;
  overflowY: string;
}

function makeMockEl(opts: {
  rect: { left: number; top: number; width: number; height: number };
  parent?: HTMLElement | null;
  scrollWidth?: number;
  scrollHeight?: number;
  clientWidth?: number;
  clientHeight?: number;
  scrollLeft?: number;
  scrollTop?: number;
  attrs?: Record<string, string>;
  onScrollTo?: (o: { left?: number; top?: number; behavior?: string }) => void;
}): HTMLElement {
  const el: Record<string, unknown> = {
    parentElement: opts.parent ?? null,
    scrollWidth: opts.scrollWidth ?? opts.rect.width,
    scrollHeight: opts.scrollHeight ?? opts.rect.height,
    clientWidth: opts.clientWidth ?? opts.rect.width,
    clientHeight: opts.clientHeight ?? opts.rect.height,
    scrollLeft: opts.scrollLeft ?? 0,
    scrollTop: opts.scrollTop ?? 0,
    textContent: "item",
    getAttribute(name: string) {
      return opts.attrs?.[name] ?? null;
    },
    getBoundingClientRect() {
      return {
        left: opts.rect.left,
        top: opts.rect.top,
        right: opts.rect.left + opts.rect.width,
        bottom: opts.rect.top + opts.rect.height,
        width: opts.rect.width,
        height: opts.rect.height,
        x: opts.rect.left,
        y: opts.rect.top,
        toJSON() {
          return this;
        }
      };
    },
    scrollTo: opts.onScrollTo
  };
  return el as unknown as HTMLElement;
}

describe("@cora/sdk v2.0", () => {
  const registeredIds: string[] = [];
  const registeredGroups: string[] = [];

  beforeEach(() => {
    Object.defineProperty(globalThis, "localStorage", {
      value: createMemoryStorage(),
      configurable: true
    });
    vi.spyOn(NativeBridge, "sound").mockImplementation(() => {});
  });

  afterEach(() => {
    for (const id of registeredIds.splice(0)) {
      FocusEngine.unregister(id);
    }
    for (const gid of registeredGroups.splice(0)) {
      FocusEngine.unregisterGroup(gid);
    }
    FocusEngine.popScope("sdk-v2-scope");
    FocusEngine.setFocus(null, { silent: true });
    vi.restoreAllMocks();
    vi.useRealTimers();
    delete (globalThis as Record<string, unknown>).window;
    delete (globalThis as Record<string, unknown>).document;
    delete (globalThis as Record<string, unknown>).getComputedStyle;
  });

  it("isolates scoped FocusGroup memory and preserves state with refcounting", () => {
    FocusEngine.pushScope("sdk-v2-scope");

    const addItem = (id: string, group: string | undefined, left: number, top: number) => {
      registeredIds.push(id);
      FocusEngine.register({
        id,
        el: makeMockEl({ rect: { left, top, width: 100, height: 40 } }),
        scopes: ["sdk-v2-scope"],
        group,
        aiLabel: id,
        handlers: {}
      });
    };

    // 组 A（被重渲染或双实例引用计数 2 次）与组 B（不同作用域命名空间，同名 shelf）
    FocusEngine.registerGroup("scopeA::shelf", true);
    FocusEngine.registerGroup("scopeA::shelf", true);
    registeredGroups.push("scopeA::shelf");

    FocusEngine.registerGroup("scopeB::shelf", true);
    registeredGroups.push("scopeB::shelf");

    addItem("other", undefined, 0, 0);
    addItem("a1", "scopeA::shelf", 200, 0);
    addItem("a2", "scopeA::shelf", 340, 0);
    addItem("b1", "scopeB::shelf", 0, 200);
    addItem("b2", "scopeB::shelf", 140, 200);

    FocusEngine.setFocus("a2", { silent: true });
    FocusEngine.setFocus("b2", { silent: true });

    // 卸载 1 次引用后 count: 2 -> 1，仍保留 rememberLast ("a2")
    FocusEngine.unregisterGroup("scopeA::shelf");
    registeredGroups.shift();

    FocusEngine.setFocus("other", { silent: true });
    expect(FocusEngine.move("right")).toBe(true);
    expect(FocusEngine.focusedId).toBe("a2");

    // Scope B 的同名组保持完全独立的焦点记忆 ("b2")
    FocusEngine.setFocus("other", { silent: true });
    expect(FocusEngine.move("down")).toBe(true);
    expect(FocusEngine.focusedId).toBe("b2");

    // 卸载第 2 次引用后 count: 1 -> 0，清除 "a2" 记忆，回退空间最近项 "a1"
    FocusEngine.unregisterGroup("scopeA::shelf");
    FocusEngine.setFocus("other", { silent: true });
    expect(FocusEngine.move("right")).toBe(true);
    expect(FocusEngine.focusedId).toBe("a1");
  });

  it("scrolls only overflow auto/scroll containers, respects top-snap and data-tv-scroll=none, and compensates active scroll", () => {
    expect(isScrollableAxis("hidden", 1000, 400)).toBe(false);
    expect(isScrollableAxis("clip", 1000, 400)).toBe(false);
    expect(isScrollableAxis("visible", 1000, 400)).toBe(false);
    expect(isScrollableAxis("auto", 402, 400)).toBe(false);
    expect(isScrollableAxis("auto", 1000, 400)).toBe(true);
    expect(isScrollableAxis("scroll", 1000, 400)).toBe(true);
    expect(isScrollableAxis("overlay", 1000, 400)).toBe(true);

    const styleMap = new WeakMap<HTMLElement, MockStyle>();
    const docEl = {} as HTMLElement;
    const bodyEl = makeMockEl({ rect: { left: 0, top: 0, width: 1920, height: 1080 }, parent: docEl });
    styleMap.set(bodyEl, { overflowX: "visible", overflowY: "visible" });

    Object.assign(globalThis, {
      window: { innerWidth: 1920, innerHeight: 1080 },
      document: { documentElement: docEl, body: bodyEl },
      getComputedStyle: (el: HTMLElement) => styleMap.get(el) || { overflowX: "visible", overflowY: "visible" }
    });

    const hiddenScrollSpy = vi.fn();
    const hiddenAncestor = makeMockEl({
      rect: { left: 0, top: 0, width: 1920, height: 1080 },
      parent: bodyEl,
      scrollHeight: 2400,
      clientHeight: 1080,
      onScrollTo: hiddenScrollSpy
    });
    styleMap.set(hiddenAncestor, { overflowX: "hidden", overflowY: "hidden" });

    const yScrollSpy = vi.fn((o: { left?: number; top?: number }) => {
      if (typeof o.top === "number") yScroller.scrollTop = o.top;
      if (typeof o.left === "number") yScroller.scrollLeft = o.left;
    });
    const yScroller = makeMockEl({
      rect: { left: 0, top: 0, width: 1920, height: 1000 },
      parent: hiddenAncestor,
      scrollHeight: 2400,
      clientHeight: 1000,
      scrollTop: 0,
      onScrollTo: yScrollSpy
    });
    styleMap.set(yScroller, { overflowX: "hidden", overflowY: "auto" });

    const xScrollSpy = vi.fn((o: { left?: number; top?: number }) => {
      if (typeof o.left === "number") xScroller.scrollLeft = o.left;
    });
    const xScroller = makeMockEl({
      rect: { left: 100, top: 1200, width: 800, height: 200 },
      parent: yScroller,
      scrollWidth: 1800,
      clientWidth: 800,
      scrollLeft: 0,
      onScrollTo: xScrollSpy
    });
    styleMap.set(xScroller, { overflowX: "auto", overflowY: "visible" });

    // 远离顶部与左侧的元素会触发双向居中滚动，且跳过 overflow: hidden 祖先
    const farItem = makeMockEl({
      rect: { left: 1100, top: 1220, width: 200, height: 160 },
      parent: xScroller
    });
    scrollElementIntoView(farItem, "auto");

    expect(hiddenScrollSpy).not.toHaveBeenCalled();
    expect(yScrollSpy).toHaveBeenCalledWith({
      left: 0,
      top: 1220 - (1000 - 160) / 2,
      behavior: "smooth"
    });
    expect(xScrollSpy).toHaveBeenCalledWith({
      left: 1100 - 100 - (800 - 200) / 2,
      top: 0,
      behavior: "smooth"
    });

    // 平滑滚动仍在进行中时（scrollTop 尚未完全到达 pending.top），getCompensatedRect 会抵消中间态偏移
    yScroller.scrollTop = 100;
    const compensated = getCompensatedRect(farItem);
    expect(compensated.top).toBe(1220 + (100 - (1220 - (1000 - 160) / 2)));

    // 靠近顶部的元素在 auto 模式下自动吸顶到 0
    yScroller.scrollTop = 180;
    const topItem = makeMockEl({
      rect: { left: 120, top: 20, width: 200, height: 80 },
      parent: yScroller
    });
    scrollElementIntoView(topItem, "auto");
    expect(yScrollSpy).toHaveBeenLastCalledWith({ left: 0, top: 0, behavior: "smooth" });

    // data-tv-scroll="none" 与 mode="none" 均禁止滚动
    const callsBeforeDisabled = yScrollSpy.mock.calls.length;
    const disabledWrapper = makeMockEl({
      rect: { left: 0, top: 0, width: 800, height: 200 },
      parent: yScroller,
      attrs: { "data-tv-scroll": "none" }
    });
    const frozenChild = makeMockEl({
      rect: { left: 0, top: 950, width: 200, height: 80 },
      parent: disabledWrapper
    });
    scrollElementIntoView(frozenChild, "auto");
    scrollElementIntoView(topItem, "none");
    expect(yScrollSpy).toHaveBeenCalledTimes(callsBeforeDisabled);
  });

  it("persists createAppStore updates to mirror & debounced host API without overwriting dirty local state on hydrate", async () => {
    vi.useFakeTimers();
    const saveSpy = vi.spyOn(NativeBridge.appStore, "save").mockResolvedValue(undefined);
    const loadSpy = vi.spyOn(NativeBridge.appStore, "load").mockResolvedValue({ count: 99, tag: "remote" });

    const cleanStore = createAppStore("sdk-test-clean", { count: 0, tag: "init" });
    const listener = vi.fn();
    const unsub = cleanStore.subscribe(listener);

    cleanStore.set({ count: 4, tag: "local" });
    expect(listener).toHaveBeenCalledTimes(1);
    expect(JSON.parse(localStorage.getItem("coraos.appstore.v2.sdk-test-clean") || "{}")).toEqual({
      count: 4,
      tag: "local"
    });
    expect(saveSpy).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(180);
    expect(saveSpy).toHaveBeenCalledWith("sdk-test-clean", { count: 4, tag: "local" });
    unsub();

    // 验证 clean store 可被远程宿主数据水合
    const remoteStore = createAppStore("sdk-test-remote", { count: 0, tag: "init" });
    await remoteStore.hydrate();
    expect(remoteStore.get()).toEqual({ count: 99, tag: "remote" });
    expect(loadSpy).toHaveBeenCalledWith("sdk-test-remote");

    // 若 hydrate 返回前本地已写入（dirtyBeforeHydrate），不应被旧远程快照覆盖
    let resolveLate!: (v: Record<string, unknown>) => void;
    loadSpy.mockReturnValueOnce(
      new Promise((r) => {
        resolveLate = r;
      })
    );
    const dirtyStore = createAppStore("sdk-test-dirty", { count: 0, tag: "init" });
    const pendingHydrate = dirtyStore.hydrate();
    dirtyStore.set({ count: 7, tag: "fresh" });
    resolveLate({ count: 1, tag: "stale" });
    await pendingHydrate;
    expect(dirtyStore.get()).toEqual({ count: 7, tag: "fresh" });
  });

  it("skips duplicate createAppStore emissions via shallowEqual and throttles progress saves safely", () => {
    expect(shallowEqual({ a: 1, b: "x" }, { a: 1, b: "x" })).toBe(true);
    expect(shallowEqual([1, 2], [1, 2])).toBe(true);
    expect(shallowEqual({ a: 1 }, { a: 2 })).toBe(false);

    const store = createAppStore("sdk-test-noop", { count: 1, tag: "same" });
    const listener = vi.fn();
    store.subscribe(listener);
    store.set({ count: 1, tag: "same" });
    expect(listener).not.toHaveBeenCalled();
    store.set({ count: 2, tag: "same" });
    expect(listener).toHaveBeenCalledTimes(1);

    let savedCalls = 0;
    let lastSaved: [number, number] | null = null;
    const tracker = createProgressTracker({
      mediaKey: "ep-1",
      minPositionSec: 1,
      minDeltaSec: 2,
      onSave: (pos, dur) => {
        savedCalls += 1;
        lastSaved = [pos, dur];
      }
    });

    tracker.updateMetrics(0.5, 100);
    expect(tracker.flush()).toBe(false);

    tracker.updateMetrics(3.2, 100);
    expect(tracker.flush()).toBe(true);
    expect(savedCalls).toBe(1);
    expect(lastSaved).toEqual([3.2, 100]);

    tracker.updateMetrics(4.0, 100);
    expect(tracker.flush()).toBe(false);

    tracker.setMediaKey("ep-2");
    tracker.updateMetrics(2.5, 200);
    expect(tracker.flush()).toBe(true);
    expect(savedCalls).toBe(2);
    expect(lastSaved).toEqual([2.5, 200]);
  });

  it("manages underlay transparency ref-counting and dispatches NativeBridge.drm commands", () => {
    const toggleSpy = vi.fn();
    const removeSpy = vi.fn();
    (globalThis as Record<string, unknown>).document = {
      documentElement: {
        classList: {
          toggle: toggleSpy,
          remove: removeSpy
        }
      }
    };
    resetUnderlaySurfaceForTests();

    const relA = acquireUnderlaySurface();
    expect(toggleSpy).toHaveBeenLastCalledWith("native-video-playing", true);

    const relB = acquireUnderlaySurface();
    expect(toggleSpy).toHaveBeenLastCalledWith("native-video-playing", true);

    relA();
    expect(toggleSpy).toHaveBeenLastCalledWith("native-video-playing", true);
    relB();
    expect(toggleSpy).toHaveBeenLastCalledWith("native-video-playing", false);

    const posted: Array<Record<string, unknown>> = [];
    (globalThis as Record<string, unknown>).window = {
      coraHost: {
        postMessage: (msg: Record<string, unknown>) => posted.push(msg)
      }
    };
    const onOpenSpy = vi.fn();
    const unsubOpen = NativeBridge.player.onOpen(onOpenSpy);

    NativeBridge.drm.open({
      provider: "sample-drm",
      mediaId: "v4100nsh6z8",
      collectionId: "mzc00200vkqr54u",
      quality: "fhd",
      startSeconds: 45
    });
    expect(onOpenSpy).toHaveBeenCalledTimes(1);
    expect(posted[0]).toEqual({
      type: "drmPlayer.open",
      provider: "sample-drm",
      mediaId: "v4100nsh6z8",
      collectionId: "mzc00200vkqr54u",
      quality: "fhd",
      startSeconds: 45
    });

    NativeBridge.drm.setQuality("shd");
    NativeBridge.drm.stop();
    expect(posted[1]).toEqual({ type: "drmPlayer.setQuality", quality: "shd" });
    expect(posted[2]).toEqual({ type: "drmPlayer.stop" });
    unsubOpen();
  });
});
