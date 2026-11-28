import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createVirtualGamepadController } from "./gameBridge";
import {
  createPresetProfile,
  inferDefaultPreset,
  loadGameKeymapProfile,
  resetGameKeymapProfile,
  saveGameKeymapProfile
} from "./keymapStore";

class MockKeyboardEvent extends Event {
  key: string;
  code: string;
  keyCode: number;
  which: number;
  constructor(type: string, init: KeyboardEventInit & { keyCode?: number; which?: number } = {}) {
    super(type, init);
    this.key = init.key || "";
    this.code = init.code || "";
    this.keyCode = init.keyCode || 0;
    this.which = init.which || 0;
  }
}

class MockMouseEvent extends Event {
  button: number;
  buttons: number;
  clientX: number;
  clientY: number;
  movementX: number;
  movementY: number;
  constructor(
    type: string,
    init: MouseEventInit & { movementX?: number; movementY?: number } = {}
  ) {
    super(type, init);
    this.button = init.button ?? 0;
    this.buttons = init.buttons ?? 0;
    this.clientX = init.clientX ?? 0;
    this.clientY = init.clientY ?? 0;
    this.movementX = init.movementX ?? 0;
    this.movementY = init.movementY ?? 0;
  }
}

function makeMockIframe() {
  const events: Array<{ type: string; key: string; code: string; keyCode: number }> = [];
  const mouseEvents: Array<{ type: string; button: number; buttons: number }> = [];

  const mockWin = new EventTarget() as unknown as Window & {
    navigator: { getGamepads: () => Array<Gamepad | null> };
    postMessage: (msg: unknown) => void;
  };
  (mockWin as unknown as { navigator: { getGamepads: () => Array<Gamepad | null> } }).navigator = {
    getGamepads: () => [null, null, null, null]
  };
  mockWin.postMessage = () => {};
  mockWin.addEventListener("keydown", (e) => {
    const ke = e as KeyboardEvent;
    events.push({ type: "keydown", key: ke.key, code: ke.code, keyCode: ke.keyCode });
  });
  mockWin.addEventListener("keyup", (e) => {
    const ke = e as KeyboardEvent;
    events.push({ type: "keyup", key: ke.key, code: ke.code, keyCode: ke.keyCode });
  });

  const mockCanvas = new EventTarget() as unknown as HTMLElement;
  mockCanvas.getBoundingClientRect = () =>
    ({ left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
  for (const t of ["mousedown", "mouseup", "click", "mousemove"]) {
    mockCanvas.addEventListener(t, (e) => {
      const me = e as MockMouseEvent;
      mouseEvents.push({ type: t, button: me.button, buttons: me.buttons });
    });
  }

  const mockDoc = new EventTarget() as unknown as Document;
  (mockDoc as unknown as { querySelector: (sel: string) => Element | null }).querySelector = (sel: string) =>
    sel === "canvas" ? mockCanvas : null;

  const mockIframe = {
    contentWindow: mockWin,
    contentDocument: mockDoc
  } as unknown as HTMLIFrameElement;

  return { mockWin, mockDoc, mockIframe, events, mouseEvents };
}

describe("createVirtualGamepadController & keymapStore", () => {
  const origKeyboardEvent = globalThis.KeyboardEvent;
  const origMouseEvent = globalThis.MouseEvent;

  beforeEach(() => {
    if (typeof globalThis.KeyboardEvent === "undefined") {
      (globalThis as unknown as { KeyboardEvent: typeof MockKeyboardEvent }).KeyboardEvent = MockKeyboardEvent;
    }
    if (typeof globalThis.MouseEvent === "undefined") {
      (globalThis as unknown as { MouseEvent: typeof MockMouseEvent }).MouseEvent = MockMouseEvent;
    }
  });

  afterEach(() => {
    vi.useRealTimers();
    (globalThis as unknown as { KeyboardEvent: typeof KeyboardEvent | undefined }).KeyboardEvent = origKeyboardEvent;
    (globalThis as unknown as { MouseEvent: typeof MouseEvent | undefined }).MouseEvent = origMouseEvent;
  });

  it("activates slots, updates L2/R2/L3 and independent rightAxes for P1-P4", () => {
    const ctrl = createVirtualGamepadController();
    expect(ctrl.slots).toHaveLength(4);
    expect(ctrl.slots[0].connected).toBe(false);

    ctrl.applyCommand({ type: "gamepad", playerIndex: 0, button: "r2", pressed: true });
    expect(ctrl.slots[0].connected).toBe(true);
    expect(ctrl.slots[0].buttons[7].pressed).toBe(true);
    expect(ctrl.slots[0].buttons[7].value).toBe(1);

    ctrl.applyCommand({ type: "gamepad", playerIndex: 0, button: "l2", pressed: true });
    expect(ctrl.slots[0].buttons[6].pressed).toBe(true);

    ctrl.applyCommand({ type: "gamepad", playerIndex: 0, button: "l3", pressed: true });
    expect(ctrl.slots[0].buttons[10].pressed).toBe(true);

    ctrl.applyCommand({ type: "gamepad", playerIndex: 0, axes: [-0.7, 0.2] });
    ctrl.applyCommand({ type: "gamepad", playerIndex: 0, rightAxes: [0.85, -0.4] });
    expect(ctrl.slots[0].axes[0]).toBeCloseTo(-0.7, 2);
    expect(ctrl.slots[0].axes[1]).toBeCloseTo(0.2, 2);
    expect(ctrl.slots[0].axes[2]).toBeCloseTo(0.85, 2);
    expect(ctrl.slots[0].axes[3]).toBeCloseTo(-0.4, 2);

    ctrl.applyCommand({ type: "gamepad", playerIndex: 2, axes: [-0.85, 0.2] });
    expect(ctrl.slots[2].buttons[14].pressed).toBe(true);
    ctrl.applyCommand({ type: "gamepad", playerIndex: 2, axes: [0, 0] });
    expect(ctrl.slots[2].buttons[14].pressed).toBe(false);
  });

  it("synthesizes KeyboardEvent and patches navigator.getGamepads into same-origin iframe", () => {
    const ctrl = createVirtualGamepadController();
    const { mockWin, mockIframe, events } = makeMockIframe();

    const cleanup = ctrl.installIntoIframe(mockIframe);
    ctrl.applyCommand({ type: "gamepad", playerIndex: 0, button: "a", pressed: true });
    ctrl.applyCommand({ type: "gamepad", playerIndex: 0, button: "a", pressed: false });

    const pads = mockWin.navigator.getGamepads();
    expect(pads[0]?.id).toContain("P1");
    expect(events).toEqual([
      { type: "keydown", key: " ", code: "Space", keyCode: 32 },
      { type: "keyup", key: " ", code: "Space", keyCode: 32 }
    ]);

    cleanup();
  });

  it("supports fps3d native gamepad mode without leaking Arrow keys on left stick and allows KeyQ & pad remaps", () => {
    const ctrl = createVirtualGamepadController();
    const { mockWin, mockIframe, events } = makeMockIframe();
    const fps = createPresetProfile("fps3d");
    fps.bindings.r1 = "pad:r2";
    ctrl.setProfile(fps);

    const cleanup = ctrl.installIntoIframe(mockIframe);

    // Left stick move updates axes & d-pad buttons without emitting ArrowUp/ArrowLeft keyboard events
    ctrl.applyCommand({ type: "gamepad", playerIndex: 0, axes: [-0.9, 0] });
    expect(ctrl.slots[0].buttons[14].pressed).toBe(true);
    expect(events).toEqual([]);

    // Explicit l1 -> KeyQ emits exact KeyQ (not KeyK)
    ctrl.applyCommand({ type: "gamepad", playerIndex: 0, button: "l1", pressed: true });
    ctrl.applyCommand({ type: "gamepad", playerIndex: 0, button: "l1", pressed: false });
    expect(events).toEqual([
      { type: "keydown", key: "q", code: "KeyQ", keyCode: 81 },
      { type: "keyup", key: "q", code: "KeyQ", keyCode: 81 }
    ]);

    // Remapped r1 -> pad:r2 triggers buttons[7]
    ctrl.applyCommand({ type: "gamepad", playerIndex: 0, button: "r1", pressed: true });
    expect(mockWin.navigator.getGamepads()[0]?.buttons[7].pressed).toBe(true);
    ctrl.applyCommand({ type: "gamepad", playerIndex: 0, button: "r1", pressed: false });
    expect(mockWin.navigator.getGamepads()[0]?.buttons[7].pressed).toBe(false);

    cleanup();
  });

  it("supports wasd_mouse keyboard mode hiding virtual gamepad and firing mouse clicks & WASD", () => {
    const ctrl = createVirtualGamepadController();
    const { mockWin, mockIframe, events, mouseEvents } = makeMockIframe();
    ctrl.setProfile(createPresetProfile("wasd_mouse"));

    const cleanup = ctrl.installIntoIframe(mockIframe);

    ctrl.applyCommand({ type: "gamepad", playerIndex: 0, axes: [0, -0.95] });
    ctrl.applyCommand({ type: "gamepad", playerIndex: 0, button: "r2", pressed: true });
    ctrl.applyCommand({ type: "gamepad", playerIndex: 0, button: "r2", pressed: false });

    expect(mockWin.navigator.getGamepads()[0]).toBeNull();
    expect(events).toEqual([{ type: "keydown", key: "w", code: "KeyW", keyCode: 87 }]);
    expect(mouseEvents.map((m) => m.type)).toEqual(["mousedown", "mouseup", "click"]);

    cleanup();
  });

  it("infers fps3d preset for 3A/3D games like 几猫3A大作 and persists custom profiles", () => {
    const jimao = {
      id: "custom-jimao",
      title: "几猫3A大作",
      url: "/games/imported/custom-jimao/index.html"
    };
    expect(inferDefaultPreset(jimao)).toBe("fps3d");

    const initial = loadGameKeymapProfile(jimao);
    expect(initial.preset).toBe("fps3d");
    expect(initial.mode).toBe("gamepad");
    expect(initial.gamepadLayout).toBe("fps");
    expect(initial.leftStickKeys).toBe("none");

    const customized = { ...initial, preset: "custom" as const, bindings: { ...initial.bindings, r1: "pad:r2" } };
    saveGameKeymapProfile(jimao.id, customized);
    expect(loadGameKeymapProfile(jimao).bindings.r1).toBe("pad:r2");

    const reset = resetGameKeymapProfile(jimao);
    expect(reset.preset).toBe("fps3d");
    expect(reset.bindings.r1).toBeUndefined();
  });

  it("handles iOS direct touch-swipe look with virtual pointer lock, WASD move, and arbitrary direct actions", () => {
    const ctrl = createVirtualGamepadController();
    const { mockWin, mockDoc, mockIframe, events, mouseEvents } = makeMockIframe();
    const lookDeltas: Array<{ mx: number; my: number }> = [];
    let pointerLockEvents = 0;

    const canvas = mockDoc.querySelector("canvas")!;
    canvas.addEventListener("mousemove", (e) => {
      const me = e as MockMouseEvent;
      lookDeltas.push({ mx: me.movementX, my: me.movementY });
    });
    mockDoc.addEventListener("pointerlockchange", () => {
      pointerLockEvents += 1;
    });

    const cleanup = ctrl.installIntoIframe(mockIframe);

    // 1. Touch-swipe look activates virtual pointerLockElement on canvas and emits 1:1 mousemove delta
    ctrl.applyCommand({ type: "gamepad", playerIndex: 0, action: "look", lookMode: "mouse", dx: 14.5, dy: -6.25 });
    expect((mockDoc as Document).pointerLockElement).toBe(canvas);
    expect(pointerLockEvents).toBe(1);
    expect(lookDeltas).toEqual([{ mx: 14.5, my: -6.25 }]);

    // 2. Direct mouse/key/pad actions route cleanly without interfering with each other
    ctrl.applyCommand({ type: "gamepad", playerIndex: 0, action: "direct", target: "mouse:left", pressed: true });
    ctrl.applyCommand({ type: "gamepad", playerIndex: 0, action: "direct", target: "mouse:left", pressed: false });
    ctrl.applyCommand({ type: "gamepad", playerIndex: 0, action: "direct", target: "key:KeyR", pressed: true });
    ctrl.applyCommand({ type: "gamepad", playerIndex: 0, action: "direct", target: "pad:r2", pressed: true });

    expect(mouseEvents.map((m) => m.type)).toEqual(["mousemove", "mousedown", "mouseup", "click"]);
    expect(events).toEqual([{ type: "keydown", key: "r", code: "KeyR", keyCode: 82 }]);
    expect(mockWin.navigator.getGamepads()[0]?.buttons[7].pressed).toBe(true);

    // 3. Direct WASD stick move triggers KeyW without leaking Arrow keys
    ctrl.applyCommand({ type: "gamepad", playerIndex: 0, action: "move", moveMode: "wasd", axes: [0, -0.8] });
    expect(events[1]).toEqual({ type: "keydown", key: "w", code: "KeyW", keyCode: 87 });

    cleanup();
    expect((mockDoc as Document).pointerLockElement).toBeNull();
  });

  it("suspends active inputs, media playback, and posts cora:lifecycle when setSuspended(true) is called", () => {
    const ctrl = createVirtualGamepadController();
    const { mockWin, mockIframe } = makeMockIframe();
    const lifecycleMsgs: Array<{ type: string; suspended: boolean }> = [];
    mockWin.postMessage = (msg: unknown) => {
      const m = msg as { type?: string; suspended?: boolean };
      if (m?.type === "cora:lifecycle") {
        lifecycleMsgs.push({ type: m.type, suspended: !!m.suspended });
      }
    };

    const cleanup = ctrl.installIntoIframe(mockIframe);
    ctrl.applyCommand({ type: "gamepad", playerIndex: 0, button: "r2", pressed: true });
    expect(mockWin.navigator.getGamepads()[0]?.buttons[7].pressed).toBe(true);

    ctrl.setSuspended(true);
    expect(mockWin.navigator.getGamepads()[0]?.buttons[7].pressed).toBe(false);
    expect(lifecycleMsgs).toEqual([{ type: "cora:lifecycle", suspended: true }]);

    ctrl.setSuspended(false);
    expect(lifecycleMsgs).toEqual([
      { type: "cora:lifecycle", suspended: true },
      { type: "cora:lifecycle", suspended: false }
    ]);

    cleanup();
  });
});
