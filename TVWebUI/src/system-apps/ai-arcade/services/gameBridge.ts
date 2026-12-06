import type { GamepadButtonName, RemoteCommand } from "@cora/sdk";
import { createPresetProfile, type GameKeymapProfile } from "./keymapStore";

/**
 * 标准 W3C Gamepad 按钮索引映射（17 键位）：
 *  0: A, 1: B, 2: X, 3: Y, 4: L1, 5: R1, 6: L2, 7: R2, 8: Select, 9: Start,
 *  10: L3, 11: R3, 12: Up, 13: Down, 14: Left, 15: Right
 */
const BUTTON_INDEX: Record<GamepadButtonName, number> = {
  a: 0,
  b: 1,
  x: 2,
  y: 3,
  l1: 4,
  r1: 5,
  l2: 6,
  r2: 7,
  select: 8,
  start: 9,
  l3: 10,
  r3: 11,
  up: 12,
  down: 13,
  left: 14,
  right: 15
};

interface KeySpec {
  key: string;
  code: string;
  keyCode: number;
}

const DEFAULT_P1_KEYS: Record<GamepadButtonName, KeySpec> = {
  up: { key: "ArrowUp", code: "ArrowUp", keyCode: 38 },
  down: { key: "ArrowDown", code: "ArrowDown", keyCode: 40 },
  left: { key: "ArrowLeft", code: "ArrowLeft", keyCode: 37 },
  right: { key: "ArrowRight", code: "ArrowRight", keyCode: 39 },
  a: { key: " ", code: "Space", keyCode: 32 },
  b: { key: "z", code: "KeyZ", keyCode: 90 },
  x: { key: "x", code: "KeyX", keyCode: 88 },
  y: { key: "c", code: "KeyC", keyCode: 67 },
  start: { key: "Enter", code: "Enter", keyCode: 13 },
  select: { key: "Escape", code: "Escape", keyCode: 27 },
  l1: { key: "q", code: "KeyQ", keyCode: 81 },
  r1: { key: "e", code: "KeyE", keyCode: 69 },
  l2: { key: "Shift", code: "ShiftLeft", keyCode: 16 },
  r2: { key: "Enter", code: "Enter", keyCode: 13 },
  l3: { key: "Shift", code: "ShiftLeft", keyCode: 16 },
  r3: { key: "f", code: "KeyF", keyCode: 70 }
};

const DEFAULT_P2_KEYS: Record<GamepadButtonName, KeySpec> = {
  up: { key: "w", code: "KeyW", keyCode: 87 },
  down: { key: "s", code: "KeyS", keyCode: 83 },
  left: { key: "a", code: "KeyA", keyCode: 65 },
  right: { key: "d", code: "KeyD", keyCode: 68 },
  a: { key: "j", code: "KeyJ", keyCode: 74 },
  b: { key: "k", code: "KeyK", keyCode: 75 },
  x: { key: "u", code: "KeyU", keyCode: 85 },
  y: { key: "i", code: "KeyI", keyCode: 73 },
  start: { key: "2", code: "Digit2", keyCode: 50 },
  select: { key: "1", code: "Digit1", keyCode: 49 },
  l1: { key: "o", code: "KeyO", keyCode: 79 },
  r1: { key: "p", code: "KeyP", keyCode: 80 },
  l2: { key: "7", code: "Digit7", keyCode: 55 },
  r2: { key: "8", code: "Digit8", keyCode: 56 },
  l3: { key: "9", code: "Digit9", keyCode: 57 },
  r3: { key: "0", code: "Digit0", keyCode: 48 }
};

const WASD_KEYS: Record<"up" | "down" | "left" | "right", KeySpec> = {
  up: { key: "w", code: "KeyW", keyCode: 87 },
  down: { key: "s", code: "KeyS", keyCode: 83 },
  left: { key: "a", code: "KeyA", keyCode: 65 },
  right: { key: "d", code: "KeyD", keyCode: 68 }
};

const ARROW_KEYS: Record<"up" | "down" | "left" | "right", KeySpec> = {
  up: { key: "ArrowUp", code: "ArrowUp", keyCode: 38 },
  down: { key: "ArrowDown", code: "ArrowDown", keyCode: 40 },
  left: { key: "ArrowLeft", code: "ArrowLeft", keyCode: 37 },
  right: { key: "ArrowRight", code: "ArrowRight", keyCode: 39 }
};

export function keySpecFromString(name: string): KeySpec {
  const trimmed = name.trim();
  if (trimmed === "Space" || trimmed === " ") return { key: " ", code: "Space", keyCode: 32 };
  if (trimmed === "Enter" || trimmed === "NumpadEnter") return { key: "Enter", code: "Enter", keyCode: 13 };
  if (trimmed === "Escape" || trimmed === "Esc") return { key: "Escape", code: "Escape", keyCode: 27 };
  if (trimmed === "Tab") return { key: "Tab", code: "Tab", keyCode: 9 };
  if (trimmed === "ShiftLeft" || trimmed === "ShiftRight" || trimmed === "Shift") {
    return { key: "Shift", code: trimmed === "ShiftRight" ? "ShiftRight" : "ShiftLeft", keyCode: 16 };
  }
  if (trimmed === "ControlLeft" || trimmed === "ControlRight" || trimmed === "Control" || trimmed === "Ctrl") {
    return { key: "Control", code: trimmed === "ControlRight" ? "ControlRight" : "ControlLeft", keyCode: 17 };
  }
  if (trimmed === "AltLeft" || trimmed === "AltRight" || trimmed === "Alt") {
    return { key: "Alt", code: trimmed === "AltRight" ? "AltRight" : "AltLeft", keyCode: 18 };
  }
  if (trimmed.startsWith("Arrow")) {
    const map: Record<string, number> = { ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40 };
    return { key: trimmed, code: trimmed, keyCode: map[trimmed] ?? 0 };
  }
  const keyMatch = trimmed.match(/^Key([A-Z])$/i);
  if (keyMatch) {
    const upper = keyMatch[1].toUpperCase();
    return { key: upper.toLowerCase(), code: `Key${upper}`, keyCode: upper.charCodeAt(0) };
  }
  const digitMatch = trimmed.match(/^Digit([0-9])$/);
  if (digitMatch) {
    return { key: digitMatch[1], code: `Digit${digitMatch[1]}`, keyCode: 48 + Number(digitMatch[1]) };
  }
  const ch = trimmed.slice(0, 1).toUpperCase();
  const codeNum = ch.charCodeAt(0);
  if (/^[A-Z]$/.test(ch) && trimmed.length === 1) {
    return { key: ch.toLowerCase(), code: `Key${ch}`, keyCode: codeNum };
  }
  if (/^[0-9]$/.test(ch) && trimmed.length === 1) {
    return { key: ch, code: `Digit${ch}`, keyCode: codeNum };
  }
  return {
    key: trimmed.length === 1 ? trimmed : ch.toLowerCase(),
    code: codeNum >= 65 && codeNum <= 90 ? `Key${ch}` : trimmed,
    keyCode: Number.isFinite(codeNum) ? codeNum : 0
  };
}

export interface VirtualGamepadSlot {
  index: number;
  id: string;
  connected: boolean;
  mapping: "standard";
  timestamp: number;
  axes: [number, number, number, number];
  buttons: Array<{ pressed: boolean; touched: boolean; value: number }>;
}

export interface VirtualGamepadController {
  slots: VirtualGamepadSlot[];
  applyCommand: (cmd: RemoteCommand) => void;
  setProfile: (profile: GameKeymapProfile) => void;
  getProfile: () => GameKeymapProfile;
  setSuspended: (suspended: boolean) => void;
  installIntoIframe: (
    iframe: HTMLIFrameElement,
    keymapOverride?: Partial<Record<GamepadButtonName, string>>,
    onCrossOriginKey?: (ev: { type: "keyDown" | "keyUp"; keyCode: string }) => void
  ) => () => void;
  forwardRawKey: (ev: { type: "keydown" | "keyup"; key: string; code: string; keyCode: number }) => void;
}

function makeSlot(index: number): VirtualGamepadSlot {
  return {
    index,
    id: `CoraOS Wireless Controller P${index + 1} (STANDARD GAMEPAD)`,
    connected: false,
    mapping: "standard",
    timestamp: performance.now(),
    axes: [0, 0, 0, 0],
    buttons: Array.from({ length: 17 }, () => ({ pressed: false, touched: false, value: 0 }))
  };
}

/**
 * 零侵入 AI JS / 3D WebGL 游戏兼容桥接器：
 *  1. 支持 iOS 手机端自定义触控直通协议（action: direct / move / look），独立透传 WASD、1:1 鼠标视角与任意按键
 *  2. 内置 WebGL 虚拟 Pointer Lock 垫片，无需真实鼠标点击即可让 3D FPS 游戏进入锁鼠并响应首枪开火与滑屏视角
 *  3. 兼容传统 W3C Gamepad API（P1-P4）与电视端自定义预设映射
 */
export function createVirtualGamepadController(): VirtualGamepadController {
  const slots: VirtualGamepadSlot[] = [0, 1, 2, 3].map(makeSlot);
  const stickDirState: Array<{ up: boolean; down: boolean; left: boolean; right: boolean }> = [
    { up: false, down: false, left: false, right: false },
    { up: false, down: false, left: false, right: false },
    { up: false, down: false, left: false, right: false },
    { up: false, down: false, left: false, right: false }
  ];
  const rStickDirState: Array<{ up: boolean; down: boolean; left: boolean; right: boolean }> = [
    { up: false, down: false, left: false, right: false },
    { up: false, down: false, left: false, right: false },
    { up: false, down: false, left: false, right: false },
    { up: false, down: false, left: false, right: false }
  ];
  const directMoveDirState: Array<{ up: boolean; down: boolean; left: boolean; right: boolean }> = [
    { up: false, down: false, left: false, right: false },
    { up: false, down: false, left: false, right: false },
    { up: false, down: false, left: false, right: false },
    { up: false, down: false, left: false, right: false }
  ];

  let profile: GameKeymapProfile = createPresetProfile("arcade2d");
  let iframeOverrideBindings: Partial<Record<GamepadButtonName, string>> = {};
  let attachedWindow: Window | null = null;
  let attachedDoc: Document | null = null;
  let crossOriginFallback: ((ev: { type: "keyDown" | "keyUp"; keyCode: string }) => void) | undefined;
  let rightMouseTimer: ReturnType<typeof setInterval> | null = null;
  let rightStickSwipeDecayTimer: ReturnType<typeof setTimeout> | null = null;
  let virtualLockedEl: Element | null = null;
  let isSuspended = false;
  const activeButtonReleases = new Map<string, () => void>();
  const activeDirectReleases = new Map<string, () => void>();

  function postLifecycleToIframe(suspended: boolean) {
    if (!attachedWindow) return;
    try {
      attachedWindow.postMessage({ type: "cora:lifecycle", suspended }, "*");
    } catch {
      /* ignore */
    }
  }

  function setSuspended(suspended: boolean) {
    isSuspended = Boolean(suspended);
    if (isSuspended) {
      releaseAllActiveInputs();
      if (attachedDoc) {
        try {
          attachedDoc.querySelectorAll("audio, video").forEach((el) => {
            const media = el as HTMLMediaElement & { __coraWasPlaying?: boolean };
            if (!media.paused) {
              media.__coraWasPlaying = true;
              media.pause();
            }
          });
        } catch {
          /* ignore */
        }
      }
    }
    postLifecycleToIframe(isSuspended);
  }

  function effectiveBindings(): Partial<Record<GamepadButtonName, string>> {
    return {
      ...iframeOverrideBindings,
      ...profile.bindings
    };
  }

  function dispatchSyntheticKey(type: "keydown" | "keyup", spec: KeySpec) {
    if (attachedWindow && attachedDoc) {
      try {
        const eventInit: KeyboardEventInit & { keyCode?: number; which?: number } = {
          key: spec.key,
          code: spec.code,
          keyCode: spec.keyCode,
          which: spec.keyCode,
          bubbles: true,
          cancelable: true
        };
        const ev = new KeyboardEvent(type, eventInit);
        Object.defineProperty(ev, "keyCode", { get: () => spec.keyCode });
        Object.defineProperty(ev, "which", { get: () => spec.keyCode });
        attachedWindow.dispatchEvent(ev);
        attachedDoc.dispatchEvent(ev);
        return;
      } catch {
        // Cross-origin fallback below
      }
    }
    if (crossOriginFallback) {
      const electronKey = spec.key === " " ? "Space" : spec.key;
      crossOriginFallback({
        type: type === "keydown" ? "keyDown" : "keyUp",
        keyCode: electronKey
      });
    }
  }

  function resolveMouseTarget(): { target: EventTarget | null; element: Element | null; clientX: number; clientY: number } {
    if (!attachedDoc) return { target: null, element: null, clientX: 0, clientY: 0 };
    const el =
      (attachedDoc.querySelector?.("canvas") as HTMLElement | null) ||
      (attachedDoc.activeElement as HTMLElement | null) ||
      attachedDoc.body ||
      attachedDoc.documentElement;
    if (el && typeof el.getBoundingClientRect === "function") {
      const rect = el.getBoundingClientRect();
      return {
        target: el,
        element: el,
        clientX: Math.round(rect.left + rect.width / 2),
        clientY: Math.round(rect.top + rect.height / 2)
      };
    }
    return { target: el || attachedDoc, element: el, clientX: 400, clientY: 300 };
  }

  function notifyPointerLockChange() {
    if (!attachedDoc) return;
    try {
      attachedDoc.dispatchEvent(new Event("pointerlockchange"));
    } catch {
      /* ignore */
    }
  }

  function ensureVirtualPointerLock() {
    if (!attachedDoc) return;
    const { element } = resolveMouseTarget();
    if (!element) return;
    const currentNative = attachedDoc.pointerLockElement;
    if (currentNative === element || virtualLockedEl === element) return;
    virtualLockedEl = element;
    notifyPointerLockChange();
  }

  function clearVirtualPointerLock() {
    if (!virtualLockedEl) return;
    virtualLockedEl = null;
    notifyPointerLockChange();
  }

  function dispatchSyntheticMouseButton(side: "left" | "right" | "middle", pressed: boolean) {
    if (!attachedWindow || !attachedDoc) return;
    try {
      if (pressed) ensureVirtualPointerLock();
      const { target, clientX, clientY } = resolveMouseTarget();
      if (!target) return;
      const btnNum = side === "right" ? 2 : side === "middle" ? 1 : 0;
      const buttonsMask = pressed ? (side === "right" ? 2 : side === "middle" ? 4 : 1) : 0;
      const init: MouseEventInit = {
        bubbles: true,
        cancelable: true,
        button: btnNum,
        buttons: buttonsMask,
        clientX,
        clientY
      };
      const PointerCtor =
        (attachedWindow as unknown as { PointerEvent?: typeof PointerEvent }).PointerEvent ?? globalThis.PointerEvent;
      if (typeof PointerCtor === "function") {
        target.dispatchEvent(new PointerCtor(pressed ? "pointerdown" : "pointerup", { ...init, pointerId: 1, isPrimary: true }));
      }
      target.dispatchEvent(new MouseEvent(pressed ? "mousedown" : "mouseup", init));
      if (!pressed && side === "left") {
        target.dispatchEvent(new MouseEvent("click", { ...init, buttons: 0 }));
      }
    } catch {
      /* cross-origin ignore */
    }
  }

  function dispatchMouseLookDelta(mxRaw: number, myRaw: number) {
    if (!attachedWindow || !attachedDoc) return;
    try {
      ensureVirtualPointerLock();
      const { target, clientX, clientY } = resolveMouseTarget();
      if (!target) return;
      const mx = Math.round(mxRaw * 100) / 100;
      const my = Math.round(myRaw * 100) / 100;
      const ev = new MouseEvent("mousemove", {
        bubbles: true,
        cancelable: true,
        clientX,
        clientY,
        movementX: mx,
        movementY: my
      });
      if (
        typeof (ev as unknown as { movementX?: number }).movementX !== "number" ||
        (ev as unknown as { movementX: number }).movementX !== mx
      ) {
        Object.defineProperty(ev, "movementX", { get: () => mx });
        Object.defineProperty(ev, "movementY", { get: () => my });
      }
      target.dispatchEvent(ev);
      const inDoc =
        typeof (attachedDoc as Document & { contains?: (n: unknown) => boolean }).contains === "function" &&
        target !== attachedDoc &&
        attachedDoc.contains(target as Node);
      if (!inDoc) {
        attachedDoc.dispatchEvent(ev);
        attachedWindow.dispatchEvent(ev);
      }
    } catch {
      /* ignore */
    }
  }

  function stopRightMouseLoop() {
    if (rightMouseTimer !== null) {
      clearInterval(rightMouseTimer);
      rightMouseTimer = null;
    }
  }

  function syncRightMouseLoop() {
    if (profile.rightStickMode !== "mouse" || !attachedDoc) {
      stopRightMouseLoop();
      return;
    }
    const rx = slots[0].axes[2];
    const ry = slots[0].axes[3];
    if (Math.hypot(rx, ry) <= 0.08) {
      stopRightMouseLoop();
      return;
    }
    dispatchMouseLookDelta(rx * 18, ry * 14);
    if (rightMouseTimer === null) {
      rightMouseTimer = setInterval(() => {
        const ax = slots[0].axes[2];
        const ay = slots[0].axes[3];
        if (Math.hypot(ax, ay) <= 0.08 || profile.rightStickMode !== "mouse" || !attachedDoc) {
          stopRightMouseLoop();
          return;
        }
        dispatchMouseLookDelta(ax * 18, ay * 14);
      }, 16);
    }
  }

  function ensureConnected(slotIdx: number) {
    const slot = slots[slotIdx];
    if (!slot || slot.connected) return;
    slot.connected = true;
    slot.timestamp = performance.now();
    if (attachedWindow && profile.mode !== "keyboard") {
      try {
        const ev = new Event("gamepadconnected") as Event & { gamepad?: VirtualGamepadSlot };
        Object.defineProperty(ev, "gamepad", { value: slot });
        attachedWindow.dispatchEvent(ev);
      } catch {
        /* cross-origin ignore */
      }
    }
  }

  function setRawPadButton(slot: VirtualGamepadSlot, btn: GamepadButtonName, pressed: boolean) {
    const idx = BUTTON_INDEX[btn];
    if (idx === undefined) return;
    slot.buttons[idx] = { pressed, touched: pressed, value: pressed ? 1 : 0 };
    slot.timestamp = performance.now();
  }

  function applyDirectTargetInput(pIdx: number, targetRaw: string, pressed: boolean) {
    const target = targetRaw.trim();
    if (!target || target === "none") return;
    const key = `${pIdx}:${target}`;

    if (!pressed) {
      const release = activeDirectReleases.get(key);
      if (release) {
        activeDirectReleases.delete(key);
        release();
      }
      return;
    }

    if (activeDirectReleases.has(key)) return;

    if (target === "mouse:left" || target === "mouse:right" || target === "mouse:middle") {
      const side = target === "mouse:right" ? "right" : target === "mouse:middle" ? "middle" : "left";
      dispatchSyntheticMouseButton(side, true);
      activeDirectReleases.set(key, () => dispatchSyntheticMouseButton(side, false));
      return;
    }

    if (target.startsWith("pad:")) {
      const padBtn = target.slice(4) as GamepadButtonName;
      if (padBtn in BUTTON_INDEX) {
        setRawPadButton(slots[pIdx], padBtn, true);
        activeDirectReleases.set(key, () => setRawPadButton(slots[pIdx], padBtn, false));
      }
      return;
    }

    const spec = keySpecFromString(target.replace(/^key:/, ""));
    dispatchSyntheticKey("keydown", spec);
    activeDirectReleases.set(key, () => dispatchSyntheticKey("keyup", spec));
  }

  function pressMappedP1Button(btn: GamepadButtonName) {
    const releaseKey = `0:${btn}`;
    if (activeButtonReleases.has(releaseKey)) return;

    const slot = slots[0];
    const binding = (effectiveBindings()[btn] || "auto").trim();
    if (binding === "none") {
      activeButtonReleases.set(releaseKey, () => {});
      return;
    }

    if (binding.startsWith("pad:")) {
      const targetBtn = binding.slice(4) as GamepadButtonName;
      if (profile.mode !== "keyboard" && targetBtn in BUTTON_INDEX) {
        setRawPadButton(slot, targetBtn, true);
        activeButtonReleases.set(releaseKey, () => setRawPadButton(slot, targetBtn, false));
      } else {
        activeButtonReleases.set(releaseKey, () => {});
      }
      return;
    }

    if (binding === "mouse:left" || binding === "mouse:right" || binding === "mouse:middle") {
      const side = binding === "mouse:right" ? "right" : binding === "mouse:middle" ? "middle" : "left";
      dispatchSyntheticMouseButton(side, true);
      activeButtonReleases.set(releaseKey, () => dispatchSyntheticMouseButton(side, false));
      return;
    }

    if (binding && binding !== "auto") {
      const spec = keySpecFromString(binding.replace(/^key:/, ""));
      if (profile.mode === "hybrid") {
        setRawPadButton(slot, btn, true);
      }
      dispatchSyntheticKey("keydown", spec);
      activeButtonReleases.set(releaseKey, () => {
        if (profile.mode === "hybrid") {
          setRawPadButton(slot, btn, false);
        }
        dispatchSyntheticKey("keyup", spec);
      });
      return;
    }

    const usePad = profile.mode !== "keyboard";
    const useKey = profile.mode === "hybrid" || profile.mode === "keyboard";
    const spec = DEFAULT_P1_KEYS[btn] ?? null;
    if (usePad) setRawPadButton(slot, btn, true);
    if (useKey && spec) dispatchSyntheticKey("keydown", spec);
    activeButtonReleases.set(releaseKey, () => {
      if (usePad) setRawPadButton(slot, btn, false);
      if (useKey && spec) dispatchSyntheticKey("keyup", spec);
    });
  }

  function releaseMappedP1Button(btn: GamepadButtonName) {
    const releaseKey = `0:${btn}`;
    const release = activeButtonReleases.get(releaseKey);
    if (release) {
      activeButtonReleases.delete(releaseKey);
      release();
    }
  }

  function setButtonState(playerIndex: number, btn: GamepadButtonName, pressed: boolean, emitKey = true) {
    const slot = slots[playerIndex];
    if (!slot) return;
    ensureConnected(playerIndex);

    if (playerIndex === 0 && emitKey) {
      if (pressed) pressMappedP1Button(btn);
      else releaseMappedP1Button(btn);
      return;
    }

    const idx = BUTTON_INDEX[btn];
    if (idx === undefined) return;
    const prev = slot.buttons[idx].pressed;
    if (profile.mode !== "keyboard") {
      slot.buttons[idx] = { pressed, touched: pressed, value: pressed ? 1 : 0 };
      slot.timestamp = performance.now();
    }
    if (emitKey && prev !== pressed && (profile.mode === "hybrid" || profile.mode === "keyboard")) {
      const spec = playerIndex === 1 ? DEFAULT_P2_KEYS[btn] ?? null : null;
      if (spec) dispatchSyntheticKey(pressed ? "keydown" : "keyup", spec);
    }
  }

  function emitDirectionalKeyboard(
    dirMap: Record<"up" | "down" | "left" | "right", KeySpec>,
    prev: { up: boolean; down: boolean; left: boolean; right: boolean },
    next: { up: boolean; down: boolean; left: boolean; right: boolean }
  ) {
    (["left", "right", "up", "down"] as const).forEach((d) => {
      if (prev[d] !== next[d]) {
        dispatchSyntheticKey(next[d] ? "keydown" : "keyup", dirMap[d]);
      }
    });
  }

  function applyDirectMoveAxes(pIdx: number, rawX: number, rawY: number, moveMode: "wasd" | "arrows" | "pad") {
    const slot = slots[pIdx];
    const ax = Math.max(-1, Math.min(1, Number(rawX) || 0));
    const ay = Math.max(-1, Math.min(1, Number(rawY) || 0));

    if (moveMode === "pad") {
      slot.axes[0] = ax;
      slot.axes[1] = ay;
      slot.timestamp = performance.now();
      const prev = stickDirState[pIdx];
      const next = { left: ax < -0.45, right: ax > 0.45, up: ay < -0.45, down: ay > 0.45 };
      (["left", "right", "up", "down"] as const).forEach((d) => {
        if (prev[d] !== next[d]) setRawPadButton(slot, d, next[d]);
      });
      stickDirState[pIdx] = next;
      return;
    }

    const prev = directMoveDirState[pIdx];
    const next = { left: ax < -0.32, right: ax > 0.32, up: ay < -0.32, down: ay > 0.32 };
    const keyMap = moveMode === "arrows" ? ARROW_KEYS : WASD_KEYS;
    emitDirectionalKeyboard(keyMap, prev, next);
    directMoveDirState[pIdx] = next;
  }

  function applyLeftAxes(pIdx: number, rawX: number, rawY: number) {
    const slot = slots[pIdx];
    const ax = Math.max(-1, Math.min(1, Number(rawX) || 0));
    const ay = Math.max(-1, Math.min(1, Number(rawY) || 0));
    slot.axes[0] = ax;
    slot.axes[1] = ay;
    slot.timestamp = performance.now();

    const prev = stickDirState[pIdx];
    const next = {
      left: ax < -0.45,
      right: ax > 0.45,
      up: ay < -0.45,
      down: ay > 0.45
    };

    if (profile.mode !== "keyboard") {
      (["left", "right", "up", "down"] as const).forEach((d) => {
        if (prev[d] !== next[d]) {
          setRawPadButton(slot, d, next[d]);
        }
      });
    }

    if (pIdx === 0) {
      if ((profile.mode === "hybrid" || profile.mode === "keyboard") && profile.leftStickKeys !== "none") {
        const keyMap = profile.leftStickKeys === "wasd" ? WASD_KEYS : ARROW_KEYS;
        emitDirectionalKeyboard(keyMap, prev, next);
      }
    } else if (pIdx === 1 && (profile.mode === "hybrid" || profile.mode === "keyboard")) {
      emitDirectionalKeyboard(WASD_KEYS, prev, next);
    }

    stickDirState[pIdx] = next;
  }

  function applyRightAxes(pIdx: number, rawX: number, rawY: number) {
    const slot = slots[pIdx];
    const rx = Math.max(-1, Math.min(1, Number(rawX) || 0));
    const ry = Math.max(-1, Math.min(1, Number(rawY) || 0));
    slot.axes[2] = rx;
    slot.axes[3] = ry;
    slot.timestamp = performance.now();

    const prev = rStickDirState[pIdx];
    const next = {
      left: rx < -0.4,
      right: rx > 0.4,
      up: ry < -0.4,
      down: ry > 0.4
    };

    if (pIdx === 0) {
      if (profile.rightStickMode === "arrows") {
        emitDirectionalKeyboard(ARROW_KEYS, prev, next);
      } else if (profile.rightStickMode === "mouse") {
        syncRightMouseLoop();
      }
    }

    rStickDirState[pIdx] = next;
  }

  function releaseAllActiveInputs() {
    for (const release of activeButtonReleases.values()) {
      try { release(); } catch { /* ignore */ }
    }
    activeButtonReleases.clear();
    for (const release of activeDirectReleases.values()) {
      try { release(); } catch { /* ignore */ }
    }
    activeDirectReleases.clear();
    stopRightMouseLoop();
    if (rightStickSwipeDecayTimer !== null) {
      clearTimeout(rightStickSwipeDecayTimer);
      rightStickSwipeDecayTimer = null;
    }
    clearVirtualPointerLock();
    for (let i = 0; i < slots.length; i++) {
      slots[i].axes = [0, 0, 0, 0];
      slots[i].buttons = Array.from({ length: 17 }, () => ({ pressed: false, touched: false, value: 0 }));
      stickDirState[i] = { up: false, down: false, left: false, right: false };
      rStickDirState[i] = { up: false, down: false, left: false, right: false };
      directMoveDirState[i] = { up: false, down: false, left: false, right: false };
    }
  }

  function setProfile(next: GameKeymapProfile) {
    releaseAllActiveInputs();
    profile = {
      ...next,
      bindings: { ...next.bindings }
    };
  }

  function getProfile(): GameKeymapProfile {
    return {
      ...profile,
      bindings: { ...profile.bindings }
    };
  }

  function applyCommand(cmd: RemoteCommand) {
    if (cmd.type !== "gamepad") return;
    const pIdx = Math.max(0, Math.min(3, cmd.playerIndex ?? 0));
    const slot = slots[pIdx];
    ensureConnected(pIdx);

    if (cmd.action === "direct" && typeof cmd.target === "string") {
      applyDirectTargetInput(pIdx, cmd.target, cmd.pressed !== false);
      return;
    }

    if (cmd.action === "move" && Array.isArray(cmd.axes) && cmd.axes.length >= 2) {
      const moveMode = cmd.moveMode === "arrows" || cmd.moveMode === "pad" ? cmd.moveMode : "wasd";
      applyDirectMoveAxes(pIdx, cmd.axes[0], cmd.axes[1], moveMode);
      return;
    }

    if (cmd.action === "look") {
      const dx = Number(cmd.dx) || 0;
      const dy = Number(cmd.dy) || 0;
      if (cmd.lookMode === "rstick") {
        slot.axes[2] = Math.max(-1, Math.min(1, dx / 28));
        slot.axes[3] = Math.max(-1, Math.min(1, dy / 28));
        slot.timestamp = performance.now();
        if (rightStickSwipeDecayTimer !== null) clearTimeout(rightStickSwipeDecayTimer);
        rightStickSwipeDecayTimer = setTimeout(() => {
          slot.axes[2] = 0;
          slot.axes[3] = 0;
          slot.timestamp = performance.now();
        }, 75);
      } else {
        dispatchMouseLookDelta(dx, dy);
      }
      return;
    }

    if (cmd.axes && Array.isArray(cmd.axes)) {
      if (cmd.axes.length >= 2) {
        applyLeftAxes(pIdx, cmd.axes[0], cmd.axes[1]);
      }
      if (cmd.axes.length >= 4) {
        applyRightAxes(pIdx, cmd.axes[2], cmd.axes[3]);
      }
    }

    if (cmd.rightAxes && Array.isArray(cmd.rightAxes) && cmd.rightAxes.length >= 2) {
      applyRightAxes(pIdx, cmd.rightAxes[0], cmd.rightAxes[1]);
    }

    if (cmd.button && cmd.button in BUTTON_INDEX) {
      setButtonState(pIdx, cmd.button as GamepadButtonName, cmd.pressed !== false, true);
    }

    if (attachedWindow) {
      try {
        attachedWindow.postMessage(
          {
            type: "cora:gamepad",
            playerIndex: pIdx,
            axes: slot.axes,
            button: cmd.button,
            pressed: cmd.pressed
          },
          "*"
        );
      } catch {
        /* ignore */
      }
    }
  }

  function installPointerLockShim(win: Window, doc: Document) {
    const docAny = doc as Document & {
      __coraLockShim?: boolean;
      exitPointerLock?: () => void;
    };
    if (docAny.__coraLockShim) return;
    docAny.__coraLockShim = true;

    const nativeProto = (win as unknown as { Document?: typeof Document }).Document?.prototype;
    const origDesc =
      Object.getOwnPropertyDescriptor(doc, "pointerLockElement") ||
      (nativeProto ? Object.getOwnPropertyDescriptor(nativeProto, "pointerLockElement") : undefined);

    try {
      Object.defineProperty(doc, "pointerLockElement", {
        configurable: true,
        get: () => {
          const nativeVal = origDesc?.get ? origDesc.get.call(doc) : null;
          return nativeVal || virtualLockedEl;
        }
      });
    } catch {
      /* ignore if non-configurable */
    }

    const origExit = typeof doc.exitPointerLock === "function" ? doc.exitPointerLock.bind(doc) : null;
    try {
      doc.exitPointerLock = () => {
        virtualLockedEl = null;
        try { origExit?.(); } catch { /* ignore */ }
        notifyPointerLockChange();
      };
    } catch {
      /* ignore */
    }

    const ElementCtor = (win as unknown as { Element?: typeof Element }).Element;
    const proto = ElementCtor?.prototype as (Element & { __coraLockPatched?: boolean }) | undefined;
    if (proto && !proto.__coraLockPatched) {
      proto.__coraLockPatched = true;
      const origReq = typeof proto.requestPointerLock === "function" ? proto.requestPointerLock : null;
      proto.requestPointerLock = function patchedRequestPointerLock(this: Element, ...args: unknown[]) {
        if (origReq) {
          try {
            const ret = origReq.apply(this, args as []) as unknown;
            if (ret && typeof (ret as Promise<unknown>).catch === "function") {
              return (ret as Promise<unknown>).catch(() => {
                virtualLockedEl = this;
                notifyPointerLockChange();
              });
            }
            return ret;
          } catch {
            virtualLockedEl = this;
            notifyPointerLockChange();
            return undefined;
          }
        }
        virtualLockedEl = this;
        notifyPointerLockChange();
        return undefined;
      } as Element["requestPointerLock"];
    }
  }

  function installIntoIframe(
    iframe: HTMLIFrameElement,
    keymapOverride?: Partial<Record<GamepadButtonName, string>>,
    onCrossOriginKey?: (ev: { type: "keyDown" | "keyUp"; keyCode: string }) => void
  ) {
    crossOriginFallback = onCrossOriginKey;
    iframeOverrideBindings = {};
    if (keymapOverride) {
      for (const [k, v] of Object.entries(keymapOverride)) {
        if (v) iframeOverrideBindings[k as GamepadButtonName] = v;
      }
    }

    let offHotkeyBridge: (() => void) | undefined;
    try {
      const win = iframe.contentWindow;
      const doc = iframe.contentDocument;
      if (!win || !doc) return () => {};
      attachedWindow = win;
      attachedDoc = doc;

      installPointerLockShim(win, doc);

      const isSystemHotkey = (e: KeyboardEvent) =>
        e.key === "F8" ||
        e.key === "F9" ||
        e.key === "F10" ||
        e.key === "Home" ||
        e.key === "BrowserHome" ||
        e.key === "AudioVolumeUp" ||
        e.key === "VolumeUp" ||
        e.key === "AudioVolumeDown" ||
        e.key === "VolumeDown" ||
        e.key === "AudioVolumeMute" ||
        e.key === "VolumeMute" ||
        e.key === "MediaPlayPause" ||
        e.key === "MediaTrackNext" ||
        e.key === "MediaTrackPrevious" ||
        ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") ||
        ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === "c") ||
        ((e.metaKey || e.ctrlKey) && e.key === "Escape") ||
        (e.altKey && e.key === "Tab");

      const relayHotkey = (e: KeyboardEvent) => {
        if (!isSystemHotkey(e)) return;
        e.preventDefault();
        e.stopPropagation();
        window.dispatchEvent(
          new KeyboardEvent(e.type, {
            key: e.key,
            code: e.code,
            keyCode: e.keyCode,
            ctrlKey: e.ctrlKey,
            metaKey: e.metaKey,
            shiftKey: e.shiftKey,
            altKey: e.altKey,
            repeat: e.repeat,
            bubbles: true,
            cancelable: true
          })
        );
      };
      win.addEventListener("keydown", relayHotkey, true);
      win.addEventListener("keyup", relayHotkey, true);
      offHotkeyBridge = () => {
        try {
          win.removeEventListener("keydown", relayHotkey, true);
          win.removeEventListener("keyup", relayHotkey, true);
        } catch {
          /* ignore */
        }
      };

      const nav = win.navigator as Navigator & { __coraPatched?: boolean };
      if (!nav.__coraPatched) {
        const nativeGetGamepads = typeof nav.getGamepads === "function" ? nav.getGamepads.bind(nav) : () => [];
        nav.__coraPatched = true;
        Object.defineProperty(nav, "getGamepads", {
          configurable: true,
          value: () => {
            const physical = Array.from(nativeGetGamepads() || []).filter(Boolean);
            const merged: Array<Gamepad | VirtualGamepadSlot | null> = [null, null, null, null];
            for (let i = 0; i < 4; i++) {
              if (profile.mode !== "keyboard" && slots[i].connected) {
                merged[i] = slots[i];
              } else if (physical[i]) {
                merged[i] = physical[i];
              }
            }
            return merged;
          }
        });
      }
    } catch {
      attachedWindow = iframe.contentWindow;
      attachedDoc = null;
    }

    if (isSuspended) {
      postLifecycleToIframe(true);
    }

    return () => {
      offHotkeyBridge?.();
      releaseAllActiveInputs();
      attachedWindow = null;
      attachedDoc = null;
      crossOriginFallback = undefined;
    };
  }

  function forwardRawKey(ev: { type: "keydown" | "keyup"; key: string; code: string; keyCode: number }) {
    dispatchSyntheticKey(ev.type, { key: ev.key, code: ev.code, keyCode: ev.keyCode });
  }

  return {
    slots,
    applyCommand,
    setProfile,
    getProfile,
    setSuspended,
    installIntoIframe,
    forwardRawKey
  };
}
