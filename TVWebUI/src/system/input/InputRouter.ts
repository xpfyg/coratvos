/**
 * InputRouter —— 把键盘与手机遥控/手柄指令统一成一条输入流。
 *
 * 分发顺序：
 *   1. 指令处理栈（useRemoteCommand，栈顶优先，返回 true 即消费）—— 例如播放器快进、游戏手柄透传
 *   2. touch → FocusEngine 视差
 *   3. nav 方向 → FocusEngine.move；select → FocusEngine.select；back → 返回处理栈
 *   4. home → 系统 Home
 *
 * 游戏直通态（passthroughMode = true）：
 *   - 暂停系统级方向键/Enter/Space 离散焦点拦截（避免按住奔跑或松手才跳）
 *   - 仅保留 ⌘+Esc / Ctrl+Esc / F10 呼出游戏暂停菜单
 */
import { NativeBridge, type RemoteCommand } from "../bridge/nativeBridge";
import { FocusEngine, type Direction } from "../focus/FocusEngine";

export type CommandHandler = (cmd: RemoteCommand) => boolean;
export type BackHandler = () => boolean;
export interface RawKeyEventPayload {
  type: "keydown" | "keyup";
  key: string;
  code: string;
  keyCode: number;
}
export type RawKeyListener = (ev: RawKeyEventPayload) => void;

const commandStack: CommandHandler[] = [];
const backStack: BackHandler[] = [];
const rawKeyListeners = new Set<RawKeyListener>();
let passthroughMode = false;

let systemHandlers: { home: () => void; back: () => void; command: (cmd: RemoteCommand) => boolean } = {
  home: () => {},
  back: () => {},
  command: () => false
};

const DIRS = new Set(["up", "down", "left", "right"]);

export const InputRouter = {
  setPassthroughMode(active: boolean) {
    passthroughMode = active;
    if (active && longPressTimer) {
      window.clearTimeout(longPressTimer);
      longPressTimer = null;
      selectDownAt = 0;
      longPressFired = false;
    }
  },

  isPassthroughMode() {
    return passthroughMode;
  },

  onRawKey(fn: RawKeyListener) {
    rawKeyListeners.add(fn);
    return () => {
      rawKeyListeners.delete(fn);
    };
  },

  pushCommandHandler(fn: CommandHandler) {
    commandStack.push(fn);
    return () => {
      const i = commandStack.lastIndexOf(fn);
      if (i >= 0) commandStack.splice(i, 1);
    };
  },

  pushBackHandler(fn: BackHandler) {
    backStack.push(fn);
    return () => {
      const i = backStack.lastIndexOf(fn);
      if (i >= 0) backStack.splice(i, 1);
    };
  },

  setSystemHandlers(h: typeof systemHandlers) {
    systemHandlers = h;
  },

  back() {
    FocusEngine.markInput();
    for (let i = backStack.length - 1; i >= 0; i--) {
      if (backStack[i]()) {
        NativeBridge.sound("back");
        return;
      }
    }
    systemHandlers.back();
  },

  dispatch(cmd: RemoteCommand) {
    if (cmd.type === "touch") {
      FocusEngine.setTilt(cmd.dx ?? 0, cmd.dy ?? 0, cmd.action !== "end");
      return;
    }
    for (let i = commandStack.length - 1; i >= 0; i--) {
      if (commandStack[i](cmd)) {
        if (cmd.type !== "gamepad") FocusEngine.markInput();
        return;
      }
    }
    if (cmd.type === "gamepad" || cmd.type === "game") return;
    if (systemHandlers.command(cmd)) return;

    if (cmd.type === "home") {
      systemHandlers.home();
      return;
    }
    if (cmd.type === "nav" && cmd.key) {
      if (DIRS.has(cmd.key)) FocusEngine.move(cmd.key as Direction);
      else if (cmd.key === "select") FocusEngine.select();
      else if (cmd.key === "back") InputRouter.back();
      else if (cmd.key === "longpress") FocusEngine.longPress();
    }
  }
};

// ---------------- 键盘 ----------------
const KEYMAP: Record<string, string> = {
  ArrowUp: "up",
  ArrowDown: "down",
  ArrowLeft: "left",
  ArrowRight: "right",
  Escape: "back",
  Backspace: "back"
};

let selectDownAt = 0;
let longPressTimer: number | null = null;
let longPressFired = false;

function isTextInput(t: EventTarget | null) {
  const el = t as HTMLElement | null;
  return !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable);
}

export function installKeyboard() {
  const onKeyDown = (e: KeyboardEvent) => {
    if (passthroughMode) {
      if (((e.metaKey || e.ctrlKey) && e.key === "Escape") || e.key === "F10") {
        e.preventDefault();
        InputRouter.dispatch({ type: "game", action: "menu" });
        return;
      }
      const payload: RawKeyEventPayload = {
        type: "keydown",
        key: e.key,
        code: e.code,
        keyCode: e.keyCode
      };
      for (const fn of rawKeyListeners) fn(payload);
      return;
    }

    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
      e.preventDefault();
      InputRouter.dispatch({ type: "ai", action: "toggle" });
      return;
    }

    if (isTextInput(e.target)) {
      if (e.key === "Escape") (e.target as HTMLElement).blur();
      return;
    }
    if (e.key === "Tab") {
      e.preventDefault();
      InputRouter.dispatch({ type: "ai", action: "toggle" });
      return;
    }
    if ((e.metaKey || e.ctrlKey) && e.key === "Escape") {
      e.preventDefault();
      InputRouter.dispatch({ type: "home" });
      return;
    }
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      if (e.repeat || selectDownAt) return;
      selectDownAt = performance.now();
      longPressFired = false;
      longPressTimer = window.setTimeout(() => {
        longPressFired = true;
        InputRouter.dispatch({ type: "nav", key: "longpress" });
      }, 550);
      return;
    }
    const key = KEYMAP[e.key];
    if (key) {
      e.preventDefault();
      InputRouter.dispatch({ type: "nav", key });
    }
  };
  const onKeyUp = (e: KeyboardEvent) => {
    if (passthroughMode) {
      const payload: RawKeyEventPayload = {
        type: "keyup",
        key: e.key,
        code: e.code,
        keyCode: e.keyCode
      };
      for (const fn of rawKeyListeners) fn(payload);
      return;
    }

    if (e.key !== "Enter" && e.key !== " ") return;
    if (!selectDownAt) return;
    selectDownAt = 0;
    if (longPressTimer) window.clearTimeout(longPressTimer);
    if (!longPressFired) InputRouter.dispatch({ type: "nav", key: "select" });
  };
  window.addEventListener("keydown", onKeyDown);
  window.addEventListener("keyup", onKeyUp);
  const offRemote = NativeBridge.onRemoteCommand((cmd) => InputRouter.dispatch(cmd));
  return () => {
    window.removeEventListener("keydown", onKeyDown);
    window.removeEventListener("keyup", onKeyUp);
    offRemote();
  };
}
