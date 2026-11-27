import { describe, expect, it, vi } from "vitest";
import { InputRouter } from "./InputRouter";

describe("InputRouter passthrough & command routing", () => {
  it("routes gamepad and game commands only to command handlers without triggering nav", () => {
    const received: string[] = [];
    const off = InputRouter.pushCommandHandler((cmd) => {
      if (cmd.type === "gamepad" || cmd.type === "game") {
        received.push(`${cmd.type}:${cmd.action ?? cmd.button ?? ""}`);
        return true;
      }
      return false;
    });

    InputRouter.dispatch({ type: "gamepad", playerIndex: 0, button: "a", pressed: true });
    InputRouter.dispatch({ type: "game", action: "menu" });
    expect(received).toEqual(["gamepad:a", "game:menu"]);

    off();
  });

  it("toggles passthrough mode cleanly", () => {
    const fn = vi.fn();
    const off = InputRouter.onRawKey(fn);
    InputRouter.setPassthroughMode(true);
    expect(InputRouter.isPassthroughMode()).toBe(true);
    InputRouter.setPassthroughMode(false);
    expect(InputRouter.isPassthroughMode()).toBe(false);
    off();
  });
});
