import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createVirtualGamepadController } from "./gameBridge";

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

describe("createVirtualGamepadController", () => {
  const origKeyboardEvent = globalThis.KeyboardEvent;

  beforeEach(() => {
    if (typeof globalThis.KeyboardEvent === "undefined") {
      (globalThis as unknown as { KeyboardEvent: typeof MockKeyboardEvent }).KeyboardEvent = MockKeyboardEvent;
    }
  });

  afterEach(() => {
    (globalThis as unknown as { KeyboardEvent: typeof KeyboardEvent | undefined }).KeyboardEvent = origKeyboardEvent;
  });
  it("activates slots and updates standard buttons and axes for P1-P4", () => {
    const ctrl = createVirtualGamepadController();
    expect(ctrl.slots).toHaveLength(4);
    expect(ctrl.slots[0].connected).toBe(false);

    ctrl.applyCommand({ type: "gamepad", playerIndex: 0, button: "a", pressed: true });
    expect(ctrl.slots[0].connected).toBe(true);
    expect(ctrl.slots[0].buttons[0].pressed).toBe(true);
    expect(ctrl.slots[0].buttons[0].value).toBe(1);

    ctrl.applyCommand({ type: "gamepad", playerIndex: 2, axes: [-0.85, 0.2] });
    expect(ctrl.slots[2].connected).toBe(true);
    expect(ctrl.slots[2].axes[0]).toBeCloseTo(-0.85, 2);
    // Analog threshold crossing (-0.85 < -0.45) maps to standard D-pad left (button 14)
    expect(ctrl.slots[2].buttons[14].pressed).toBe(true);
    expect(ctrl.slots[2].buttons[15].pressed).toBe(false);

    ctrl.applyCommand({ type: "gamepad", playerIndex: 2, axes: [0, 0] });
    expect(ctrl.slots[2].buttons[14].pressed).toBe(false);
  });

  it("synthesizes KeyboardEvent and patches navigator.getGamepads into same-origin iframe", () => {
    const ctrl = createVirtualGamepadController();
    const events: Array<{ type: string; key: string; code: string; keyCode: number }> = [];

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

    const mockDoc = new EventTarget() as unknown as Document;
    const mockIframe = {
      contentWindow: mockWin,
      contentDocument: mockDoc
    } as unknown as HTMLIFrameElement;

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
});
