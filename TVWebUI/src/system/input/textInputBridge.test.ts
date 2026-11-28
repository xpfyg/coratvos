import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { attachTextInputDocument, applyRemoteTextCommand, isEditableTextElement } from "./textInputBridge";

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

describe("textInputBridge", () => {
  const posted: Array<Record<string, unknown>> = [];
  const origWindow = (globalThis as any).window;

  beforeEach(() => {
    posted.length = 0;
    (globalThis as any).window = {
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
      coraHost: {
        postMessage: (msg: Record<string, unknown>) => posted.push(msg)
      }
    };
  });

  afterEach(() => {
    (globalThis as any).window = origWindow;
  });

  it("identifies editable inputs while ignoring buttons and readonly inputs", () => {
    expect(isEditableTextElement({ tagName: "INPUT", type: "text" })).toBe(true);
    expect(isEditableTextElement({ tagName: "INPUT", type: "password" })).toBe(true);
    expect(isEditableTextElement({ tagName: "TEXTAREA" })).toBe(true);
    expect(isEditableTextElement({ tagName: "INPUT", type: "checkbox" })).toBe(false);
    expect(isEditableTextElement({ tagName: "INPUT", type: "text", readOnly: true })).toBe(false);
    expect(isEditableTextElement({ tagName: "BUTTON" })).toBe(false);
  });

  it("syncs active session on focusin, applies remote updates/submit, and clears on dismiss", () => {
    const doc = createFakeDocument();
    const detach = attachTextInputDocument(doc as unknown as Document);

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

    expect(applyRemoteTextCommand({ type: "text_input", action: "submit", target: sid, text: "secret123!" })).toBe(true);
    expect(inputEl.value).toBe("secret123!");
    expect(setTrackerValue).toHaveBeenCalledWith("secret123");
    expect(requestSubmit).toHaveBeenCalledTimes(1);
    expect(blurred).toHaveBeenCalledTimes(1);
    expect(posted[posted.length - 1]).toEqual({
      type: "textInput.sync",
      active: false,
      sessionId: ""
    });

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
});
