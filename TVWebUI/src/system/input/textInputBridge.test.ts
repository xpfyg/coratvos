import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TVTextField } from "../../sdk/components";
import { FocusEngine } from "../focus/FocusEngine";
import { installKeyboard } from "./InputRouter";
import { TVInputHintPill, TVOnScreenKeyboard } from "./TVOnScreenKeyboard";
import {
  attachTextInputDocument,
  applyRemoteTextCommand,
  getActiveTextInputSession,
  isEditableTextElement,
  subscribeTextInputSession
} from "./textInputBridge";

interface ListenerEntry {
  fn: (ev: any) => void;
}

function createFakeDocument() {
  const listeners = new Map<string, ListenerEntry[]>();
  const doc: any = {
    activeElement: null,
    addEventListener(type: string, fn: (ev: any) => void) {
      const list = listeners.get(type) ?? [];
      list.push({ fn });
      listeners.set(type, list);
    },
    removeEventListener(type: string, fn: (ev: any) => void) {
      const list = listeners.get(type) ?? [];
      listeners.set(
        type,
        list.filter((item) => item.fn !== fn)
      );
    },
    emit(type: string, target: any) {
      for (const item of listeners.get(type) ?? []) {
        item.fn({ target });
      }
    }
  };
  return doc;
}

describe("textInputBridge & phone-linked input (no OSK)", () => {
  const posted: Array<Record<string, unknown>> = [];
  const origWindow = (globalThis as any).window;
  const origDocument = (globalThis as any).document;

  beforeEach(() => {
    posted.length = 0;
    (globalThis as any).window = {
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      matchMedia: () => ({ matches: false }),
      coraHost: {
        postMessage: (msg: Record<string, unknown>) => posted.push(msg)
      }
    };
  });

  afterEach(() => {
    vi.restoreAllMocks();
    (globalThis as any).window = origWindow;
    (globalThis as any).document = origDocument;
  });

  it("identifies editable inputs while ignoring buttons and readonly inputs", () => {
    expect(isEditableTextElement({ tagName: "INPUT", type: "text" })).toBe(true);
    expect(isEditableTextElement({ tagName: "INPUT", type: "password" })).toBe(true);
    expect(isEditableTextElement({ tagName: "TEXTAREA" })).toBe(true);
    expect(isEditableTextElement({ tagName: "INPUT", type: "checkbox" })).toBe(false);
    expect(isEditableTextElement({ tagName: "INPUT", type: "text", readOnly: true })).toBe(false);
    expect(isEditableTextElement({ tagName: "BUTTON" })).toBe(false);
  });

  it("activates session on focusin, notifies subscribers & NativeBridge without data-cora-open-osk, and clears on focusout", async () => {
    const doc = createFakeDocument();
    const detach = attachTextInputDocument(doc as unknown as Document);
    const seenStates: Array<boolean> = [];
    const unsub = subscribeTextInputSession((snap) => {
      seenStates.push(Boolean(snap?.active));
    });

    const requestSubmit = vi.fn();
    const setTrackerValue = vi.fn();
    const blurred = vi.fn(() => {
      doc.activeElement = null;
    });
    const inputEl = {
      tagName: "INPUT",
      type: "password",
      value: "",
      placeholder: "输入密码",
      _valueTracker: { setValue: setTrackerValue },
      getAttribute: (k: string) => (k === "data-cora-label" ? "Wi-Fi 密码" : null),
      closest: () => ({ requestSubmit }),
      blur: blurred,
      dispatchEvent: vi.fn()
    };

    doc.activeElement = inputEl;
    doc.emit("focusin", inputEl);

    expect(getActiveTextInputSession()).toMatchObject({
      active: true,
      label: "Wi-Fi 密码",
      placeholder: "输入密码",
      value: "",
      secure: true
    });
    expect(seenStates).toEqual([false, true]);

    expect(posted.length).toBe(1);
    expect(posted[0]).toMatchObject({
      type: "textInput.sync",
      active: true,
      label: "Wi-Fi 密码",
      placeholder: "输入密码",
      value: "",
      secure: true
    });
    const sid = String(posted[0].sessionId);
    expect(sid).toBeTruthy();

    expect(applyRemoteTextCommand({ type: "text_input", action: "update", target: sid, text: "secret123" })).toBe(true);
    expect(inputEl.value).toBe("secret123");
    expect(setTrackerValue).toHaveBeenCalledWith("");
    expect(getActiveTextInputSession()?.value).toBe("secret123");

    expect(applyRemoteTextCommand({ type: "text_input", action: "submit", target: sid, text: "secret123!" })).toBe(true);
    expect(inputEl.value).toBe("secret123!");
    expect(setTrackerValue).toHaveBeenCalledWith("secret123");
    expect(requestSubmit).toHaveBeenCalledTimes(1);
    expect(blurred).toHaveBeenCalledTimes(1);
    expect(getActiveTextInputSession()).toBeNull();
    expect(posted[posted.length - 1]).toEqual({
      type: "textInput.sync",
      active: false,
      sessionId: ""
    });

    // Re-focus and verify focusout clears session after debounce (no OSK lock keeps it stuck)
    doc.activeElement = inputEl;
    doc.emit("focusin", inputEl);
    expect(getActiveTextInputSession()?.active).toBe(true);
    doc.activeElement = null;
    doc.emit("focusout", inputEl);
    await new Promise((r) => setTimeout(r, 110));
    expect(getActiveTextInputSession()).toBeNull();

    unsub();
    detach();
  });

  it("supports dismiss action without submitting the form", () => {
    const doc = createFakeDocument();
    const detach = attachTextInputDocument(doc as unknown as Document);
    const requestSubmit = vi.fn();
    const inputEl = {
      tagName: "INPUT",
      type: "search",
      value: "abc",
      placeholder: "搜索影视",
      getAttribute: () => null,
      closest: () => ({ requestSubmit }),
      blur: vi.fn(() => {
        doc.activeElement = null;
      })
    };

    doc.activeElement = inputEl;
    doc.emit("focusin", inputEl);
    const sid = String(posted[0].sessionId);

    expect(applyRemoteTextCommand({ type: "text_input", action: "dismiss", target: sid })).toBe(true);
    expect(requestSubmit).not.toHaveBeenCalled();
    expect(inputEl.blur).toHaveBeenCalledTimes(1);
    expect(posted[posted.length - 1]).toEqual({
      type: "textInput.sync",
      active: false,
      sessionId: ""
    });

    detach();
  });

  it("renders TVTextField without data-cora-open-osk and renders lightweight non-occluding corner hint pill instead of 4x10 OSK", () => {
    const fieldHtml = renderToStaticMarkup(
      React.createElement(TVTextField, {
        label: "WebDAV 地址",
        value: "http://192.168.2.114:5244/dav",
        onChange: vi.fn(),
        placeholder: "输入地址"
      })
    );
    expect(fieldHtml).toContain("<input");
    expect(fieldHtml).toContain('data-cora-label="WebDAV 地址"');
    expect(fieldHtml).not.toContain("data-cora-open-osk");

    // Idle state (no active input session) -> renders nothing
    expect(renderToStaticMarkup(React.createElement(TVInputHintPill))).toBe("");

    // Active input session -> renders corner hint pill with lucide icon & no 4x10 OSK or emoji
    const doc = createFakeDocument();
    const detach = attachTextInputDocument(doc as unknown as Document);
    const inputEl = {
      tagName: "INPUT",
      type: "text",
      value: "",
      placeholder: "输入服务器地址",
      getAttribute: (k: string) => (k === "data-cora-label" ? "WebDAV 地址" : null),
      blur: vi.fn(() => {
        doc.activeElement = null;
      })
    };
    doc.activeElement = inputEl;
    doc.emit("focusin", inputEl);

    const hintHtml = renderToStaticMarkup(React.createElement(TVOnScreenKeyboard));
    expect(hintHtml).toContain('data-cora-input-hint="true"');
    expect(hintHtml).toContain("tv-input-hint-pill");
    expect(hintHtml).toContain("glass-regular");
    expect(hintHtml).toContain("WebDAV 地址");
    expect(hintHtml).toContain("<svg");
    expect(hintHtml).not.toContain("tv-osk-panel");
    expect(hintHtml).not.toContain("tv-osk-backdrop");
    expect(hintHtml).not.toContain("tv-osk-key");
    expect(hintHtml).not.toMatch(/[\u{1F300}-\u{1FAFF}]/u);

    expect(applyRemoteTextCommand({ type: "text_input", action: "dismiss" })).toBe(true);
    detach();
  });

  it("supports direct physical keyboard typing on focused TVTextField wrapper without triggering Back", () => {
    const winListeners = new Map<string, Array<(ev: any) => void>>();
    const childFocus = vi.fn();
    const childInput = {
      tagName: "INPUT",
      type: "text",
      focus: childFocus
    };
    const wrapperEl = {
      querySelector: vi.fn(() => childInput)
    } as unknown as HTMLElement;

    (globalThis as any).window = {
      ...(globalThis as any).window,
      addEventListener: (type: string, fn: (ev: any) => void) => {
        const list = winListeners.get(type) ?? [];
        list.push(fn);
        winListeners.set(type, list);
      },
      removeEventListener: vi.fn()
    };
    (globalThis as any).document = {
      activeElement: null
    };
    vi.spyOn(FocusEngine, "getFocusedElement").mockReturnValue(wrapperEl);

    const stopKeyboard = installKeyboard();
    const keydownHandlers = winListeners.get("keydown") ?? [];
    expect(keydownHandlers.length).toBeGreaterThan(0);

    const preventDefault = vi.fn();
    keydownHandlers[0]({
      key: "a",
      code: "KeyA",
      keyCode: 65,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      repeat: false,
      target: { tagName: "LABEL" },
      preventDefault
    });

    expect(childFocus).toHaveBeenCalledWith({ preventScroll: true });
    expect(preventDefault).not.toHaveBeenCalled();

    stopKeyboard();
  });
});
