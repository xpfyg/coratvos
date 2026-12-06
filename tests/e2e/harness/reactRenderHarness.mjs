import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createRoot } from "react-dom/client";

function createMemoryStorage() {
  const map = new Map();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    key(idx) {
      return Array.from(map.keys())[idx] ?? null;
    },
    removeItem(key) {
      map.delete(key);
    },
    setItem(key, value) {
      map.set(key, String(value));
    }
  };
}

function createFakeElement(tagName = "div", ownerDoc = null) {
  const attrs = new Map();
  const listeners = new Map();
  const classSet = new Set();
  const dataset = {};
  const styleProps = new Map();
  const style = new Proxy(
    {
      setProperty(k, v) {
        styleProps.set(k, String(v));
      },
      getPropertyValue(k) {
        return styleProps.get(k) || "";
      }
    },
    {
      get(target, prop) {
        if (prop in target) return target[prop];
        return styleProps.get(String(prop)) || "";
      },
      set(_target, prop, val) {
        styleProps.set(String(prop), String(val));
        return true;
      }
    }
  );

  const el = {
    nodeType: 1,
    nodeName: String(tagName).toUpperCase(),
    tagName: String(tagName).toUpperCase(),
    nodeValue: null,
    type: "text",
    value: "",
    placeholder: "",
    readOnly: false,
    disabled: false,
    isContentEditable: false,
    dataset,
    style,
    childNodes: [],
    parentNode: null,
    parentElement: null,
    ownerDocument: ownerDoc,
    get firstChild() {
      return el.childNodes[0] || null;
    },
    get lastChild() {
      return el.childNodes[el.childNodes.length - 1] || null;
    },
    get nextSibling() {
      if (!el.parentNode) return null;
      const idx = el.parentNode.childNodes.indexOf(el);
      return idx >= 0 ? el.parentNode.childNodes[idx + 1] || null : null;
    },
    get className() {
      return Array.from(classSet).join(" ");
    },
    set className(val) {
      classSet.clear();
      for (const c of String(val || "").split(/\s+/).filter(Boolean)) {
        classSet.add(c);
      }
    },
    get textContent() {
      return el.childNodes.map((c) => c.textContent || "").join("");
    },
    set textContent(val) {
      el.childNodes = [];
      if (val !== "" && val !== null && val !== undefined) {
        el.appendChild(createFakeTextNode(String(val), el.ownerDocument));
      }
    },
    classList: {
      add(...cls) {
        for (const c of cls) classSet.add(c);
      },
      remove(...cls) {
        for (const c of cls) classSet.delete(c);
      },
      contains(c) {
        return classSet.has(c);
      },
      toggle(c, force) {
        if (force === undefined) {
          if (classSet.has(c)) {
            classSet.delete(c);
            return false;
          }
          classSet.add(c);
          return true;
        }
        if (force) classSet.add(c);
        else classSet.delete(c);
        return Boolean(force);
      }
    },
    setAttribute(name, val) {
      attrs.set(name, String(val));
      if (name === "class") {
        el.className = String(val);
      }
      if (name.startsWith("data-")) {
        const camel = name
          .slice(5)
          .replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
        dataset[camel] = String(val);
      }
    },
    getAttribute(name) {
      if (name === "class") return el.className || (attrs.has("class") ? attrs.get("class") : null);
      return attrs.has(name) ? attrs.get(name) : null;
    },
    hasAttribute(name) {
      return attrs.has(name) || (name === "class" && classSet.size > 0);
    },
    removeAttribute(name) {
      attrs.delete(name);
      if (name === "class") classSet.clear();
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    dispatchEvent(ev) {
      const e = ev && typeof ev === "object" ? ev : { type: String(ev) };
      if (!e.target) {
        try {
          Object.defineProperty(e, "target", { value: el, configurable: true });
        } catch {
          /* ignore */
        }
      }
      if (!e.preventDefault) e.preventDefault = () => {};
      if (!e.stopPropagation) e.stopPropagation = () => {};
      const set = listeners.get(e.type);
      if (set) {
        for (const fn of set) fn(e);
      }
      return true;
    },
    focus() {
      if (typeof globalThis.document === "object" && globalThis.document) {
        globalThis.document.activeElement = el;
      }
    },
    blur() {
      if (typeof globalThis.document === "object" && globalThis.document && globalThis.document.activeElement === el) {
        globalThis.document.activeElement = null;
      }
    },
    matches(selector) {
      const s = String(selector || "").trim();
      if (s.startsWith(".")) return classSet.has(s.slice(1));
      if (s.startsWith("#")) return attrs.get("id") === s.slice(1);
      const attrM = s.match(/^\[([^=\]]+)(?:=(?:"([^"]*)"|'([^']*)'))?\]$/);
      if (attrM) {
        const v = el.getAttribute(attrM[1]);
        const expected = attrM[2] ?? attrM[3];
        return expected !== undefined ? v === expected : v !== null;
      }
      return el.tagName.toLowerCase() === s.toLowerCase();
    },
    querySelector(selector) {
      const all = el.querySelectorAll(selector);
      return all[0] || null;
    },
    querySelectorAll(selector) {
      const parts = String(selector || "").split(",").map((p) => p.trim()).filter(Boolean);
      const hits = [];
      const walk = (node) => {
        for (const child of node.childNodes || []) {
          if (child.nodeType === 1) {
            if (parts.some((p) => child.matches?.(p))) hits.push(child);
            walk(child);
          }
        }
      };
      walk(el);
      return hits;
    },
    closest() {
      return null;
    },
    appendChild(child) {
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = el;
      child.parentElement = el;
      child.ownerDocument = el.ownerDocument;
      el.childNodes.push(child);
      return child;
    },
    insertBefore(child, ref) {
      if (!ref) return el.appendChild(child);
      if (child.parentNode) child.parentNode.removeChild(child);
      const idx = el.childNodes.indexOf(ref);
      if (idx < 0) return el.appendChild(child);
      child.parentNode = el;
      child.parentElement = el;
      child.ownerDocument = el.ownerDocument;
      el.childNodes.splice(idx, 0, child);
      return child;
    },
    removeChild(child) {
      const idx = el.childNodes.indexOf(child);
      if (idx >= 0) {
        el.childNodes.splice(idx, 1);
        child.parentNode = null;
        child.parentElement = null;
      }
      return child;
    },
    remove() {
      if (el.parentNode) el.parentNode.removeChild(el);
    },
    scrollTo() {},
    getBoundingClientRect() {
      return { left: 0, top: 0, width: 100, height: 40, right: 100, bottom: 40, x: 0, y: 0, toJSON() { return this; } };
    },
    toHTML() {
      const tag = el.tagName.toLowerCase();
      const attrEntries = Array.from(attrs.entries()).filter(([k]) => k !== "class");
      if (classSet.size > 0) attrEntries.push(["class", el.className]);
      const attrStr = attrEntries.map(([k, v]) => ` ${k}="${v}"`).join("");
      return `<${tag}${attrStr}>${el.childNodes.map((c) => c.toHTML ? c.toHTML() : (c.nodeValue || "")).join("")}</${tag}>`;
    }
  };
  return el;
}

function createFakeTextNode(text = "", ownerDoc = null, nodeType = 3) {
  const node = {
    nodeType,
    nodeName: nodeType === 8 ? "#comment" : "#text",
    nodeValue: String(text),
    parentNode: null,
    parentElement: null,
    ownerDocument: ownerDoc,
    get textContent() {
      return node.nodeType === 3 ? node.nodeValue : "";
    },
    set textContent(v) {
      node.nodeValue = String(v ?? "");
    },
    toHTML() {
      return node.nodeType === 3 ? node.nodeValue : "";
    }
  };
  return node;
}

/**
 * Installs minimal window, document, localStorage, matchMedia, navigator, and HTMLElement shims for Vitest node env.
 */
export function setupFakeDom(opts = {}) {
  const prev = {
    window: globalThis.window,
    document: globalThis.document,
    localStorage: globalThis.localStorage,
    matchMedia: globalThis.matchMedia,
    navigator: globalThis.navigator,
    Node: globalThis.Node,
    Element: globalThis.Element,
    HTMLElement: globalThis.HTMLElement,
    SVGElement: globalThis.SVGElement,
    HTMLInputElement: globalThis.HTMLInputElement,
    HTMLTextAreaElement: globalThis.HTMLTextAreaElement,
    HTMLIFrameElement: globalThis.HTMLIFrameElement,
    Event: globalThis.Event,
    KeyboardEvent: globalThis.KeyboardEvent,
    getComputedStyle: globalThis.getComputedStyle,
    MutationObserver: globalThis.MutationObserver,
    requestAnimationFrame: globalThis.requestAnimationFrame,
    cancelAnimationFrame: globalThis.cancelAnimationFrame,
    IS_REACT_ACT_ENVIRONMENT: globalThis.IS_REACT_ACT_ENVIRONMENT
  };

  const storage = createMemoryStorage();
  const docListeners = new Map();
  const winListeners = new Map();

  const documentShim = {
    nodeType: 9,
    documentElement: null,
    head: null,
    body: null,
    activeElement: null,
    createElement(tag) {
      return createFakeElement(tag, documentShim);
    },
    createElementNS(_ns, tag) {
      return createFakeElement(tag, documentShim);
    },
    createTextNode(text) {
      return createFakeTextNode(text, documentShim, 3);
    },
    createComment(text) {
      return createFakeTextNode(text, documentShim, 8);
    },
    querySelector(sel) {
      return documentShim.body?.querySelector?.(sel) ?? null;
    },
    querySelectorAll(sel) {
      return documentShim.body?.querySelectorAll?.(sel) ?? [];
    },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      docListeners.get(type)?.delete(fn);
    },
    dispatchEvent(ev) {
      const e = ev && typeof ev === "object" ? ev : { type: String(ev) };
      if (!e.preventDefault) e.preventDefault = () => {};
      if (!e.stopPropagation) e.stopPropagation = () => {};
      const set = docListeners.get(e.type);
      if (set) {
        for (const fn of set) fn(e);
      }
      return true;
    }
  };
  documentShim.documentElement = createFakeElement("html", documentShim);
  documentShim.head = createFakeElement("head", documentShim);
  documentShim.body = createFakeElement("body", documentShim);
  documentShim.documentElement.appendChild(documentShim.head);
  documentShim.documentElement.appendChild(documentShim.body);

  const matchMediaFn =
    opts.matchMedia ||
    ((query) => ({
      matches: Boolean(opts.reducedMotion && String(query).includes("prefers-reduced-motion")),
      media: query,
      onchange: null,
      addEventListener() {},
      removeEventListener() {},
      addListener() {},
      removeListener() {},
      dispatchEvent() {
        return false;
      }
    }));

  const trackedTimers = new Set();
  const trackedIntervals = new Set();

  const rafFn = (cb) => {
    const id = globalThis.setTimeout(() => {
      trackedTimers.delete(id);
      cb(Date.now());
    }, 16);
    trackedTimers.add(id);
    return id;
  };
  const cancelRafFn = (id) => {
    trackedTimers.delete(id);
    globalThis.clearTimeout(id);
  };

  const windowShim = {
    innerWidth: opts.innerWidth ?? 1920,
    innerHeight: opts.innerHeight ?? 1080,
    location: { origin: opts.origin ?? "http://127.0.0.1:8765", href: opts.href ?? "http://127.0.0.1:8765/tv/" },
    localStorage: storage,
    document: documentShim,
    matchMedia: matchMediaFn,
    performance: globalThis.performance,
    requestAnimationFrame: rafFn,
    cancelAnimationFrame: cancelRafFn,
    setTimeout: (fn, ms, ...args) => {
      const id = globalThis.setTimeout((...a) => {
        trackedTimers.delete(id);
        fn(...a);
      }, ms, ...args);
      trackedTimers.add(id);
      return id;
    },
    clearTimeout: (id) => {
      trackedTimers.delete(id);
      globalThis.clearTimeout(id);
    },
    setInterval: (fn, ms, ...args) => {
      const id = globalThis.setInterval(fn, ms, ...args);
      trackedIntervals.add(id);
      return id;
    },
    clearInterval: (id) => {
      trackedIntervals.delete(id);
      globalThis.clearInterval(id);
    },
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      winListeners.get(type)?.delete(fn);
    },
    dispatchEvent(ev) {
      const e = ev && typeof ev === "object" ? ev : { type: String(ev) };
      if (!e.preventDefault) e.preventDefault = () => {};
      if (!e.stopPropagation) e.stopPropagation = () => {};
      const set = winListeners.get(e.type);
      if (set) {
        for (const fn of set) fn(e);
      }
      return true;
    }
  };

  class FakeNode {}
  class FakeElement extends FakeNode {}
  class FakeHTMLElement extends FakeElement {}
  class FakeSVGElement extends FakeElement {}
  class FakeHTMLInputElement extends FakeHTMLElement {}
  class FakeHTMLTextAreaElement extends FakeHTMLElement {}
  class FakeHTMLIFrameElement extends FakeHTMLElement {}
  windowShim.HTMLIFrameElement = FakeHTMLIFrameElement;
  class FakeEvent {
    constructor(type, init = {}) {
      this.type = type;
      this.bubbles = Boolean(init.bubbles);
      this.cancelable = Boolean(init.cancelable);
      this.target = init.target || null;
      this.defaultPrevented = false;
    }
    preventDefault() {
      this.defaultPrevented = true;
    }
    stopPropagation() {}
  }
  class FakeKeyboardEvent extends FakeEvent {
    constructor(type, init = {}) {
      super(type, init);
      this.key = init.key ?? "";
      this.code = init.code ?? "";
      this.keyCode = init.keyCode ?? 0;
      this.repeat = Boolean(init.repeat);
      this.ctrlKey = Boolean(init.ctrlKey);
      this.metaKey = Boolean(init.metaKey);
      this.altKey = Boolean(init.altKey);
      this.shiftKey = Boolean(init.shiftKey);
    }
  }

  Object.defineProperty(globalThis, "localStorage", { value: storage, configurable: true, writable: true });
  Object.defineProperty(globalThis, "document", { value: documentShim, configurable: true, writable: true });
  Object.defineProperty(globalThis, "window", { value: windowShim, configurable: true, writable: true });
  Object.defineProperty(globalThis, "matchMedia", { value: matchMediaFn, configurable: true, writable: true });
  Object.defineProperty(globalThis, "navigator", { value: { userAgent: "CoraOS-E2E", language: "zh-CN" }, configurable: true, writable: true });
  Object.defineProperty(globalThis, "Node", { value: FakeNode, configurable: true, writable: true });
  Object.defineProperty(globalThis, "Element", { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, "HTMLElement", { value: FakeHTMLElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, "SVGElement", { value: FakeSVGElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, "HTMLInputElement", { value: FakeHTMLInputElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, "HTMLTextAreaElement", { value: FakeHTMLTextAreaElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, "HTMLIFrameElement", { value: FakeHTMLIFrameElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", { value: true, configurable: true, writable: true });
  Object.defineProperty(globalThis, "Event", { value: FakeEvent, configurable: true, writable: true });
  Object.defineProperty(globalThis, "KeyboardEvent", { value: FakeKeyboardEvent, configurable: true, writable: true });
  Object.defineProperty(globalThis, "getComputedStyle", {
    value: () => ({ overflowX: "visible", overflowY: "visible" }),
    configurable: true,
    writable: true
  });
  Object.defineProperty(globalThis, "requestAnimationFrame", {
    value: rafFn,
    configurable: true,
    writable: true
  });
  Object.defineProperty(globalThis, "cancelAnimationFrame", {
    value: cancelRafFn,
    configurable: true,
    writable: true
  });
  Object.defineProperty(globalThis, "MutationObserver", {
    value: class FakeMutationObserver {
      observe() {}
      disconnect() {}
      takeRecords() { return []; }
    },
    configurable: true,
    writable: true
  });

  function restore() {
    for (const id of trackedTimers) globalThis.clearTimeout(id);
    for (const id of trackedIntervals) globalThis.clearInterval(id);
    trackedTimers.clear();
    trackedIntervals.clear();
    for (const [key, val] of Object.entries(prev)) {
      if (val === undefined) {
        delete globalThis[key];
      } else {
        Object.defineProperty(globalThis, key, { value: val, configurable: true, writable: true });
      }
    }
  }

  return {
    window: windowShim,
    document: documentShim,
    localStorage: storage,
    createElement: createFakeElement,
    restore
  };
}

/**
 * Installs a spy `window.coraHost` bridge and callback dispatchers for testing NativeBridge.
 */
export function installMockCoraHost(opts = {}) {
  const calls = [];
  const listeners = new Map();
  const win = typeof globalThis.window === "object" && globalThis.window ? globalThis.window : (globalThis.window = {});
  const prevCoraHost = win.coraHost;
  const prevReceive = win.__CORA_RECEIVE__;

  function register(channel, fn) {
    if (!listeners.has(channel)) listeners.set(channel, new Set());
    listeners.get(channel).add(fn);
    return () => listeners.get(channel)?.delete(fn);
  }

  const coraHost = {
    postMessage(msg) {
      calls.push(msg);
      opts.onPostMessage?.(msg);
    },
    onRemote: (fn) => register("remote", fn),
    onPlayerTick: (fn) => register("playerTick", fn),
    onDrmTick: (fn) => register("drmTick", fn),
    onDrmAuth: (fn) => register("drmAuth", fn),
    onLocalFolder: (fn) => register("localFolder", fn),
    onFallbackVideo: (fn) => register("fallbackVideo", fn),
    onAIEvent: (fn) => register("aiEvent", fn),
    onUIRpcRequest: (fn) => register("uiRpcRequest", fn),
    sendUIRpcResponse(resp) {
      calls.push({ type: "uiRpcResponse", ...resp });
    },
    invokeChannelRpc: opts.invokeChannelRpc ?? (async () => ({}))
  };

  function emit(channel, payload) {
    const set = listeners.get(channel);
    if (set) {
      for (const fn of set) fn(payload);
    }
    if (channel === "remote") win.__CORA_ON_REMOTE__?.(payload);
    if (channel === "playerTick") win.__CORA_ON_PLAYER_TICK__?.(payload);
    if (channel === "localFolder") win.__CORA_ON_LOCAL_FOLDER__?.(payload);
    if (channel === "fallbackVideo") win.__CORA_FALLBACK_VIDEO__?.(payload);
    if (channel === "aiEvent") win.__CORA_ON_AI_EVENT__?.(payload);
  }

  win.coraHost = coraHost;
  win.__CORA_RECEIVE__ = emit;

  return {
    calls,
    emit,
    cleanup() {
      listeners.clear();
      if (prevCoraHost === undefined) delete win.coraHost;
      else win.coraHost = prevCoraHost;
      if (prevReceive === undefined) delete win.__CORA_RECEIVE__;
      else win.__CORA_RECEIVE__ = prevReceive;
    }
  };
}

export function renderMarkup(element) {
  return renderToStaticMarkup(element);
}

/**
 * Mounts a React element into a fake DOM container with React 18 createRoot + React.act,
 * enabling real useEffect, useState, and event testing in Vitest node environment.
 */
export async function mountReact(element) {
  const container = globalThis.document.createElement("div");
  globalThis.document.body.appendChild(container);
  let root;
  await React.act(async () => {
    root = createRoot(container);
    root.render(element);
  });
  return {
    container,
    html() {
      return container.toHTML();
    },
    async update(nextEl) {
      await React.act(async () => {
        root.render(nextEl);
      });
    },
    async act(fn) {
      await React.act(async () => {
        await fn();
      });
    },
    async unmount() {
      await React.act(async () => {
        root?.unmount();
      });
      container.remove();
    }
  };
}

export async function flushAsync(ms = 0) {
  await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, ms));
}
