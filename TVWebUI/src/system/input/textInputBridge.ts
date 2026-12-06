/**
 * textInputBridge —— TV 端系统级文本输入联动桥接（手机遥控器直弹输入 + 角落轻量提示）。
 *
 * 当系统 UI、内置应用或同源已安装应用内的任意可编辑输入框获得焦点时，
 * 保留电视端输入框原位光标激活态（绝不弹出遮挡式电视软键盘），
 * 并通过 NativeBridge.syncTextInput 通知 CrossHost，直接唤醒手机遥控器（RemoteWeb 等）
 * 自动弹出输入框实时打字上屏；外接物理键盘仍可直接盲打。
 */
import { NativeBridge } from "../bridge/nativeBridge";
import { FocusEngine } from "../focus/FocusEngine";
import { InputRouter } from "./InputRouter";

const NON_TEXT_INPUT_TYPES = new Set([
  "button",
  "checkbox",
  "color",
  "file",
  "hidden",
  "image",
  "radio",
  "range",
  "reset",
  "submit"
]);

export interface EditableElementLike {
  tagName?: string;
  type?: string;
  value?: string;
  placeholder?: string;
  readOnly?: boolean;
  disabled?: boolean;
  isContentEditable?: boolean;
  textContent?: string | null;
  getAttribute?: (name: string) => string | null;
  removeAttribute?: (name: string) => void;
  closest?: (selector: string) => { requestSubmit?: () => void; submit?: () => void } | null;
  blur?: () => void;
  focus?: () => void;
  dispatchEvent?: (ev: Event) => boolean;
}

export interface TextInputSessionSnapshot {
  active: true;
  sessionId: string;
  label: string;
  placeholder: string;
  value: string;
  secure: boolean;
}

export function isEditableTextElement(node: unknown): node is EditableElementLike {
  if (!node || typeof node !== "object") return false;
  const el = node as EditableElementLike;
  if (el.disabled || el.readOnly) return false;
  const tag = String(el.tagName || "").toUpperCase();
  if (tag === "TEXTAREA") return true;
  if (tag === "INPUT") {
    const t = String(el.type || "text").toLowerCase();
    return !NON_TEXT_INPUT_TYPES.has(t);
  }
  return Boolean(el.isContentEditable);
}

function getEditableValue(el: EditableElementLike): string {
  const tag = String(el.tagName || "").toUpperCase();
  if (tag === "INPUT" || tag === "TEXTAREA") {
    return typeof el.value === "string" ? el.value : "";
  }
  return typeof el.textContent === "string" ? el.textContent : "";
}

function getEditableLabel(el: EditableElementLike): string {
  const explicit =
    el.getAttribute?.("data-cora-label") ||
    el.getAttribute?.("aria-label") ||
    el.getAttribute?.("name");
  if (explicit && explicit.trim()) return explicit.trim().slice(0, 60);
  if (el.placeholder && el.placeholder.trim()) return el.placeholder.trim().slice(0, 60);
  return "";
}

function setEditableValue(el: EditableElementLike, nextVal: string) {
  const tag = String(el.tagName || "").toUpperCase();
  if (tag === "INPUT" || tag === "TEXTAREA") {
    const prevVal = typeof el.value === "string" ? el.value : "";
    const proto =
      tag === "TEXTAREA"
        ? typeof HTMLTextAreaElement !== "undefined"
          ? HTMLTextAreaElement.prototype
          : null
        : typeof HTMLInputElement !== "undefined"
          ? HTMLInputElement.prototype
          : null;
    const setter = proto ? Object.getOwnPropertyDescriptor(proto, "value")?.set : undefined;
    if (setter) setter.call(el, nextVal);
    else el.value = nextVal;
    const tracker = (el as { _valueTracker?: { setValue?: (v: string) => void } })._valueTracker;
    tracker?.setValue?.(prevVal);
    if (typeof Event !== "undefined") {
      el.dispatchEvent?.(new Event("input", { bubbles: true }));
    }
    return;
  }
  el.textContent = nextVal;
  if (typeof Event !== "undefined") {
    el.dispatchEvent?.(new Event("input", { bubbles: true }));
  }
}

function findFocusedFallbackInput(): EditableElementLike | null {
  try {
    const focusedEl = FocusEngine.getFocusedElement();
    if (!focusedEl) return null;
    if (isEditableTextElement(focusedEl as unknown)) return focusedEl as EditableElementLike;
    const child = focusedEl.querySelector?.(
      'input:not([disabled]):not([readonly]):not([type="hidden"]):not([type="button"]):not([type="checkbox"]):not([type="radio"]):not([type="range"]), textarea:not([disabled]):not([readonly])'
    );
    return isEditableTextElement(child) ? child : null;
  } catch {
    return null;
  }
}

let sessionSeq = 0;
let activeEl: EditableElementLike | null = null;
let activeDoc: Document | null = null;
let activeSessionId = "";
let blurTimer: number | null = null;
let suppressEcho = false;
const sessionListeners = new Set<(snap: TextInputSessionSnapshot | null) => void>();

export function getActiveTextInputSession(): TextInputSessionSnapshot | null {
  if (!activeEl || !activeSessionId || !isEditableTextElement(activeEl)) return null;
  return {
    active: true,
    sessionId: activeSessionId,
    label: getEditableLabel(activeEl),
    placeholder: String(activeEl.placeholder || "").slice(0, 80),
    value: getEditableValue(activeEl),
    secure: String(activeEl.type || "").toLowerCase() === "password"
  };
}

function notifySessionListeners() {
  const snap = getActiveTextInputSession();
  for (const fn of sessionListeners) fn(snap);
}

export function subscribeTextInputSession(fn: (snap: TextInputSessionSnapshot | null) => void): () => void {
  sessionListeners.add(fn);
  fn(getActiveTextInputSession());
  return () => {
    sessionListeners.delete(fn);
  };
}

function emitActiveSync() {
  const snap = getActiveTextInputSession();
  if (!snap) return;
  NativeBridge.syncTextInput({
    active: true,
    sessionId: snap.sessionId,
    label: snap.label,
    placeholder: snap.placeholder,
    value: snap.value,
    secure: snap.secure
  });
  notifySessionListeners();
}

function clearActiveSync() {
  if (blurTimer !== null) {
    window.clearTimeout(blurTimer);
    blurTimer = null;
  }
  activeEl = null;
  activeDoc = null;
  activeSessionId = "";
  notifySessionListeners();
  NativeBridge.syncTextInput({
    active: false,
    sessionId: ""
  });
}

function handleDocumentFocusIn(doc: Document, target: EventTarget | null) {
  if (!isEditableTextElement(target)) return;
  if (blurTimer !== null) {
    window.clearTimeout(blurTimer);
    blurTimer = null;
  }
  if (activeEl !== target) {
    sessionSeq += 1;
    activeSessionId = `tv-input-${Date.now()}-${sessionSeq}`;
    activeEl = target;
    activeDoc = doc;
  }
  emitActiveSync();
}

function handleDocumentInput(target: EventTarget | null) {
  if (suppressEcho) return;
  if (target === activeEl && isEditableTextElement(target)) {
    emitActiveSync();
  }
}

function handleDocumentFocusOut(doc: Document, target: EventTarget | null) {
  if (target !== activeEl) return;
  if (blurTimer !== null) window.clearTimeout(blurTimer);
  blurTimer = window.setTimeout(() => {
    blurTimer = null;
    const current = activeDoc?.activeElement ?? doc.activeElement;
    if (!isEditableTextElement(current)) {
      clearActiveSync();
    }
  }, 80);
}

/**
 * 为外部同源 Document（如 InstalledAppStage iframe.contentDocument）挂载联动输入监听。
 */
export function attachTextInputDocument(doc: Document | null | undefined): () => void {
  if (!doc) return () => {};
  const onFocusIn = (e: FocusEvent) => handleDocumentFocusIn(doc, e.target);
  const onInput = (e: Event) => handleDocumentInput(e.target);
  const onFocusOut = (e: FocusEvent) => handleDocumentFocusOut(doc, e.target);

  doc.addEventListener("focusin", onFocusIn, true);
  doc.addEventListener("input", onInput, true);
  doc.addEventListener("focusout", onFocusOut, true);

  return () => {
    doc.removeEventListener("focusin", onFocusIn, true);
    doc.removeEventListener("input", onInput, true);
    doc.removeEventListener("focusout", onFocusOut, true);
    if (activeDoc === doc) {
      clearActiveSync();
    }
  };
}

export function applyRemoteTextCommand(cmd: {
  type: string;
  action?: string;
  target?: string;
  text?: string;
}): boolean {
  const isTextCmd = cmd.type === "text_input" || cmd.type === "type_text";
  const isSearchIntoFocusedInput = cmd.type === "search" && typeof cmd.text === "string";
  if (!isTextCmd && !isSearchIntoFocusedInput) return false;

  const docActive = typeof document !== "undefined" ? document.activeElement : null;
  const el =
    activeEl && isEditableTextElement(activeEl)
      ? activeEl
      : isEditableTextElement(docActive)
        ? docActive
        : findFocusedFallbackInput();
  if (!el) return false;

  if (cmd.target && activeSessionId && cmd.target !== activeSessionId) {
    // Allow fallback when target matches or is omitted; ignore stale sessions from previous fields
    return false;
  }

  const action =
    cmd.action || (cmd.type === "type_text" || cmd.type === "search" ? "submit" : "update");
  if (action === "dismiss" || action === "close" || action === "cancel") {
    el.blur?.();
    clearActiveSync();
    return true;
  }

  const nextVal = typeof cmd.text === "string" ? cmd.text : "";
  suppressEcho = true;
  try {
    setEditableValue(el, nextVal);
  } finally {
    suppressEcho = false;
  }
  notifySessionListeners();

  if (action === "submit") {
    if (typeof KeyboardEvent !== "undefined") {
      el.dispatchEvent?.(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true }));
      el.dispatchEvent?.(new KeyboardEvent("keyup", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true }));
    }
    const form = el.closest?.("form");
    if (form) {
      if (typeof form.requestSubmit === "function") form.requestSubmit();
      else form.submit?.();
    }
    el.blur?.();
    clearActiveSync();
  }
  return true;
}

/**
 * 安装系统全局文本输入联动桥接（含 FocusEngine / TVTextField / 系统应用 / 控制中心）。
 */
export function installTextInputBridge(): () => void {
  const detachDoc = typeof document !== "undefined" ? attachTextInputDocument(document) : () => {};
  const offCmd = InputRouter.pushCommandHandler((cmd) => applyRemoteTextCommand(cmd));
  return () => {
    offCmd();
    detachDoc();
    clearActiveSync();
  };
}
