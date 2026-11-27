import type { GamepadButtonName, RemoteCommand } from "@cora/sdk";

/**
 * 标准 W3C Gamepad 按钮索引映射（17 键位）：
 *  0: A, 1: B, 2: X, 3: Y, 4: L1, 5: R1, 8: Select, 9: Start,
 *  12: Up, 13: Down, 14: Left, 15: Right
 */
const BUTTON_INDEX: Record<GamepadButtonName, number> = {
  a: 0,
  b: 1,
  x: 2,
  y: 3,
  l1: 4,
  r1: 5,
  select: 8,
  start: 9,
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
  r1: { key: "e", code: "KeyE", keyCode: 69 }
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
  r1: { key: "p", code: "KeyP", keyCode: 80 }
};

function keySpecFromString(name: string): KeySpec {
  const trimmed = name.trim();
  if (trimmed === "Space" || trimmed === " ") return { key: " ", code: "Space", keyCode: 32 };
  if (trimmed === "Enter") return { key: "Enter", code: "Enter", keyCode: 13 };
  if (trimmed === "Escape") return { key: "Escape", code: "Escape", keyCode: 27 };
  if (trimmed.startsWith("Arrow")) {
    const map: Record<string, number> = { ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40 };
    return { key: trimmed, code: trimmed, keyCode: map[trimmed] ?? 0 };
  }
  const ch = trimmed.slice(0, 1).toUpperCase();
  const codeNum = ch.charCodeAt(0);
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
 * 零侵入 AI JS 游戏兼容桥接器：
 *  1. 维护 P1–P4 虚拟标准手柄槽位，合并宿主物理蓝牙手柄注入到 iframe.contentWindow.navigator.getGamepads()
 *  2. 将手机虚拟摇杆与 A/B/X/Y/Start 实时翻译为标准 keydown / keyup 合成键盘事件
 *  3. 对跨域网页游戏自动降级为 Electron 主进程硬件级输入事件
 */
export function createVirtualGamepadController(): VirtualGamepadController {
  const slots: VirtualGamepadSlot[] = [0, 1, 2, 3].map(makeSlot);
  const stickDirState: Array<{ up: boolean; down: boolean; left: boolean; right: boolean }> = [
    { up: false, down: false, left: false, right: false },
    { up: false, down: false, left: false, right: false },
    { up: false, down: false, left: false, right: false },
    { up: false, down: false, left: false, right: false }
  ];

  let attachedWindow: Window | null = null;
  let attachedDoc: Document | null = null;
  let crossOriginFallback: ((ev: { type: "keyDown" | "keyUp"; keyCode: string }) => void) | undefined;
  let customP1Map: Partial<Record<GamepadButtonName, KeySpec>> = {};

  function resolveKey(playerIndex: number, btn: GamepadButtonName): KeySpec | null {
    if (playerIndex === 0) {
      return customP1Map[btn] ?? DEFAULT_P1_KEYS[btn] ?? null;
    }
    if (playerIndex === 1) {
      return DEFAULT_P2_KEYS[btn] ?? null;
    }
    return null;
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

  function ensureConnected(slotIdx: number) {
    const slot = slots[slotIdx];
    if (!slot || slot.connected) return;
    slot.connected = true;
    slot.timestamp = performance.now();
    if (attachedWindow) {
      try {
        const ev = new Event("gamepadconnected") as Event & { gamepad?: VirtualGamepadSlot };
        Object.defineProperty(ev, "gamepad", { value: slot });
        attachedWindow.dispatchEvent(ev);
      } catch {
        /* cross-origin ignore */
      }
    }
  }

  function setButtonState(playerIndex: number, btn: GamepadButtonName, pressed: boolean, emitKey = true) {
    const slot = slots[playerIndex];
    if (!slot) return;
    ensureConnected(playerIndex);
    const idx = BUTTON_INDEX[btn];
    if (idx !== undefined) {
      const prev = slot.buttons[idx].pressed;
      slot.buttons[idx] = { pressed, touched: pressed, value: pressed ? 1 : 0 };
      slot.timestamp = performance.now();
      if (emitKey && prev !== pressed) {
        const spec = resolveKey(playerIndex, btn);
        if (spec) dispatchSyntheticKey(pressed ? "keydown" : "keyup", spec);
      }
    }
  }

  function applyCommand(cmd: RemoteCommand) {
    if (cmd.type !== "gamepad") return;
    const pIdx = Math.max(0, Math.min(3, cmd.playerIndex ?? 0));
    const slot = slots[pIdx];
    ensureConnected(pIdx);

    if (cmd.axes && Array.isArray(cmd.axes)) {
      const ax = Math.max(-1, Math.min(1, Number(cmd.axes[0]) || 0));
      const ay = Math.max(-1, Math.min(1, Number(cmd.axes[1]) || 0));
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
      (["left", "right", "up", "down"] as const).forEach((d) => {
        if (prev[d] !== next[d]) {
          prev[d] = next[d];
          setButtonState(pIdx, d, next[d], true);
        }
      });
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

  function installIntoIframe(
    iframe: HTMLIFrameElement,
    keymapOverride?: Partial<Record<GamepadButtonName, string>>,
    onCrossOriginKey?: (ev: { type: "keyDown" | "keyUp"; keyCode: string }) => void
  ) {
    crossOriginFallback = onCrossOriginKey;
    customP1Map = {};
    if (keymapOverride) {
      for (const [k, v] of Object.entries(keymapOverride)) {
        if (v) customP1Map[k as GamepadButtonName] = keySpecFromString(v);
      }
    }

    try {
      const win = iframe.contentWindow;
      const doc = iframe.contentDocument;
      if (!win || !doc) return () => {};
      attachedWindow = win;
      attachedDoc = doc;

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
              if (slots[i].connected) {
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
      // External cross-origin game URL
      attachedWindow = iframe.contentWindow;
      attachedDoc = null;
    }

    return () => {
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
    installIntoIframe,
    forwardRawKey
  };
}
