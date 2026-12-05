/**
 * textInputBridge —— TV 端系统级文本输入联动桥接（支持手机遥控器联动 + 电视屏幕软键盘 OSK）。
 *
 * 当系统 UI、内置应用或同源已安装应用内的任意可编辑输入框获得焦点时，
 * 自动通过 NativeBridge.syncTextInput 通知 CrossHost，进而唤起手机遥控器 /
 * iOS 控制端的联动软键盘弹窗；若由遥控器 OK 确认键触发（data-cora-open-osk="1"），
 * 同步唤起电视端屏幕软键盘（TVOnScreenKeyboard），三端（电视软键盘 / 手机 / 物理键盘）实时双向同步。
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

export interface OskSessionSnapshot {
  open: boolean;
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
let oskOpen = false;
const oskListeners = new Set<(snap: OskSessionSnapshot | null) => void>();

export function getOskSession(): OskSessionSnapshot | null {
  if (!oskOpen || !activeEl || !isEditableTextElement(activeEl)) return null;
  return {
    open: true,
    sessionId: activeSessionId,
    label: getEditableLabel(activeEl),
    placeholder: String(activeEl.placeholder || "").slice(0, 80),
    value: getEditableValue(activeEl),
    secure: String(activeEl.type || "").toLowerCase() === "password"
  };
}

function notifyOskListeners() {
  const snap = getOskSession();
  for (const fn of oskListeners) fn(snap);
}

export function subscribeOskSession(fn: (snap: OskSessionSnapshot | null) => void): () => void {
  oskListeners.add(fn);
  fn(getOskSession());
  return () => {
    oskListeners.delete(fn);
  };
}

function emitActiveSync() {
  if (!activeEl || !isEditableTextElement(activeEl)) return;
  NativeBridge.syncTextInput({
    active: true,
    sessionId: activeSessionId,
    label: getEditableLabel(activeEl),
    placeholder: String(activeEl.placeholder || "").slice(0, 80),
    value: getEditableValue(activeEl),
    secure: String(activeEl.type || "").toLowerCase() === "password"
  });
  notifyOskListeners();
}

function clearActiveSync() {
  if (blurTimer !== null) {
    window.clearTimeout(blurTimer);
    blurTimer = null;
  }
  activeEl = null;
  activeDoc = null;
  activeSessionId = "";
  oskOpen = false;
  notifyOskListeners();
  NativeBridge.syncTextInput({
    active: false,
    sessionId: ""
  });
}

export function updateOskValue(nextVal: string) {
  if (!activeEl || !isEditableTextElement(activeEl)) return;
  suppressEcho = true;
  try {
    setEditableValue(activeEl, nextVal);
  } finally {
    suppressEcho = false;
  }
  emitActiveSync();
}

export function submitOsk() {
  const el = activeEl;
  if (!el || !isEditableTextElement(el)) {
    clearActiveSync();
    return;
  }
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

export function dismissOsk() {
  activeEl?.blur?.();
  clearActiveSync();
}

function handleDocumentFocusIn(doc: Document, target: EventTarget | null) {
  if (!isEditableTextElement(target)) return;
  if (blurTimer !== null) {
    window.clearTimeout(blurTimer);
    blurTimer = null;
  }
  const shouldOpenOsk = target.getAttribute?.("data-cora-open-osk") === "1";
  if (shouldOpenOsk) {
    target.removeAttribute?.("data-cora-open-osk");
  }
  if (activeEl !== target) {
    sessionSeq += 1;
    activeSessionId = `tv-input-${Date.now()}-${sessionSeq}`;
    activeEl = target;
    activeDoc = doc;
    oskOpen = shouldOpenOsk;
  } else if (shouldOpenOsk) {
    oskOpen = true;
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
  if (oskOpen) return;
  if (blurTimer !== null) window.clearTimeout(blurTimer);
  blurTimer = window.setTimeout(() => {
    blurTimer = null;
    if (oskOpen) return;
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
  notifyOskListeners();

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
