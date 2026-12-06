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
const modalOverlays = new Map<symbol, string>();
const modalOverlayListeners = new Set<() => void>();
let passthroughMode = false;
let screensaverHandler: CommandHandler | null = null;

let systemHandlers: { home: () => void; back: () => void; command: (cmd: RemoteCommand) => boolean } = {
  home: () => {},
  back: () => {},
  command: () => false
};

const DIRS = new Set(["up", "down", "left", "right"]);

function notifyModalOverlayListeners() {
  for (const fn of modalOverlayListeners) fn();
}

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
    return passthroughMode && modalOverlays.size === 0;
  },

  pushModalOverlay(kind = "generic") {
    const token = Symbol("modal-overlay");
    const wasEmpty = modalOverlays.size === 0;
    modalOverlays.set(token, kind);
    if (wasEmpty) {
      if (longPressTimer) {
        window.clearTimeout(longPressTimer);
        longPressTimer = null;
      }
      selectDownAt = 0;
      longPressFired = false;
      if (typeof document !== "undefined") {
        const ae = document.activeElement as HTMLElement | null;
        if (ae && ae.tagName === "IFRAME") {
          ae.blur?.();
        }
      }
      if (typeof window !== "undefined" && typeof window.focus === "function") {
        window.focus();
      }
      notifyModalOverlayListeners();
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      modalOverlays.delete(token);
      if (modalOverlays.size === 0) {
        notifyModalOverlayListeners();
      }
    };
  },

  isModalOverlayActive() {
    return modalOverlays.size > 0;
  },

  hasModalOverlayKind(...kinds: string[]) {
    for (const kind of modalOverlays.values()) {
      if (kinds.includes(kind)) return true;
    }
    return false;
  },

  subscribeModalOverlay(fn: () => void) {
    modalOverlayListeners.add(fn);
    return () => {
      modalOverlayListeners.delete(fn);
    };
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

  setScreensaverHandler(fn: CommandHandler | null) {
    screensaverHandler = fn;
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
    if (screensaverHandler && screensaverHandler(cmd)) {
      FocusEngine.markInput();
      return;
    }
    const skipNavCommandHandlers = modalOverlays.size > 0 && cmd.type === "nav";
    if (!skipNavCommandHandlers) {
      for (let i = commandStack.length - 1; i >= 0; i--) {
        if (commandStack[i](cmd)) {
          if (cmd.type !== "gamepad") FocusEngine.markInput();
          return;
        }
      }
    }
    if (cmd.type === "gamepad" || cmd.type === "game") return;
    if (systemHandlers.command(cmd)) return;

    if (cmd.type === "home") {
      systemHandlers.home();
      return;
    }
    if (cmd.type === "nav" && cmd.key) {
      if (typeof document !== "undefined" && isTextInput(document.activeElement)) {
        (document.activeElement as HTMLElement).blur();
      }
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
  BrowserBack: "back",
  Backspace: "back"
};

let selectDownAt = 0;
let longPressTimer: number | null = null;
let longPressFired = false;

let escapeDownAt = 0;
let escapeLongTimer: number | null = null;
let escapeLongFired = false;

let homeDownAt = 0;
let homeLongTimer: number | null = null;
let homeLongFired = false;

function isTextInput(t: EventTarget | null) {
  const el = t as HTMLElement | null;
  return !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable);
}

export function installKeyboard() {
  const onKeyDown = (e: KeyboardEvent) => {
    if (
      e.key === "AudioVolumeUp" ||
      e.key === "VolumeUp" ||
      e.key === "AudioVolumeDown" ||
      e.key === "VolumeDown" ||
      e.key === "AudioVolumeMute" ||
      e.key === "VolumeMute"
    ) {
      e.preventDefault();
      if (e.key === "AudioVolumeUp" || e.key === "VolumeUp") {
        void NativeBridge.system.setVolume({ delta: 6 }).catch(() => {});
      } else if (e.key === "AudioVolumeDown" || e.key === "VolumeDown") {
        void NativeBridge.system.setVolume({ delta: -6 }).catch(() => {});
      } else {
        void NativeBridge.system.setVolume({ toggleMute: true }).catch(() => {});
      }
      return;
    }
    if ((e.key === "Home" || e.key === "BrowserHome") && !isTextInput(e.target) && !e.metaKey && !e.ctrlKey && !e.altKey) {
      e.preventDefault();
      if (!e.repeat && !homeDownAt) {
        homeDownAt = performance.now();
        homeLongFired = false;
        homeLongTimer = window.setTimeout(() => {
          homeLongFired = true;
          InputRouter.dispatch({ type: "control_center", action: "toggle" });
        }, 550);
      }
      return;
    }
    if (e.key === "MediaPlayPause" || e.key === "MediaTrackNext" || e.key === "MediaTrackPrevious") {
      e.preventDefault();
      const action = e.key === "MediaPlayPause" ? "toggle" : e.key === "MediaTrackNext" ? "next" : "prev";
      InputRouter.dispatch({ type: "audio", action });
      return;
    }
    if (e.key === "F8" || ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === "c")) {
      e.preventDefault();
      InputRouter.dispatch({ type: "control_center", action: "toggle" });
      return;
    }
    if (((e.metaKey || e.ctrlKey) && e.shiftKey && e.key === "Escape") || e.key === "F9" || (e.altKey && e.key === "Tab")) {
      e.preventDefault();
      InputRouter.dispatch({ type: "multitask", action: "toggle" });
      return;
    }

    if (e.key === "Escape" && !isTextInput(e.target) && !e.metaKey && !e.ctrlKey && !e.shiftKey) {
      if (!e.repeat && !escapeDownAt) {
        escapeDownAt = performance.now();
        escapeLongFired = false;
        escapeLongTimer = window.setTimeout(() => {
          escapeLongFired = true;
          InputRouter.dispatch({ type: "home", action: "force_quit" });
        }, 580);
      }
      if (InputRouter.isPassthroughMode()) {
        e.preventDefault();
        return;
      }
    }

    if (InputRouter.isPassthroughMode()) {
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
      const el = e.target as HTMLElement;
      if (e.key === "Escape" || (e.key === "Enter" && el.tagName !== "TEXTAREA")) {
        e.preventDefault();
        el.blur();
        return;
      }
      if ((e.key === "ArrowUp" || e.key === "ArrowDown") && el.tagName !== "TEXTAREA") {
        e.preventDefault();
        el.blur();
        InputRouter.dispatch({ type: "nav", key: e.key === "ArrowUp" ? "up" : "down" });
        return;
      }
      return;
    }

    // 焦点停在含可编辑输入框的 TVTextField 上时，物理键盘直接打字/退格/粘贴立即切入原生输入，不再被 Backspace 误判为返回
    const focusedEl = FocusEngine.getFocusedElement();
    const childInput = focusedEl?.querySelector<HTMLInputElement | HTMLTextAreaElement>(
      'input:not([disabled]):not([readonly]):not([type="hidden"]):not([type="button"]):not([type="checkbox"]):not([type="radio"]):not([type="range"]), textarea:not([disabled]):not([readonly])'
    );
    if (childInput) {
      const isDirectTyping =
        (e.key.length === 1 && e.key !== " " && !e.ctrlKey && !e.metaKey && !e.altKey) ||
        e.key === "Backspace" ||
        e.key === "Delete" ||
        ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "v");
      if (isDirectTyping) {
        childInput.focus({ preventScroll: true });
        return;
      }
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
      if (key === "back" && e.key === "Escape") {
        // Wait for keyup to distinguish short press (back) from 580ms long press (force quit/home)
        return;
      }
      InputRouter.dispatch({ type: "nav", key });
    }
  };
  const onKeyUp = (e: KeyboardEvent) => {
    if ((e.key === "Home" || e.key === "BrowserHome") && homeDownAt) {
      homeDownAt = 0;
      if (homeLongTimer) {
        window.clearTimeout(homeLongTimer);
        homeLongTimer = null;
      }
      if (!homeLongFired && !isTextInput(e.target)) {
        InputRouter.dispatch({ type: "home" });
      }
      return;
    }
    if (e.key === "Escape" && escapeDownAt) {
      escapeDownAt = 0;
      if (escapeLongTimer) {
        window.clearTimeout(escapeLongTimer);
        escapeLongTimer = null;
      }
      if (!escapeLongFired && !isTextInput(e.target)) {
        if (InputRouter.isPassthroughMode()) {
          InputRouter.dispatch({ type: "game", action: "menu" });
        } else {
          InputRouter.dispatch({ type: "nav", key: "back" });
        }
      }
      return;
    }

    if (InputRouter.isPassthroughMode()) {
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
  const onBlur = () => {
    if (longPressTimer) {
      window.clearTimeout(longPressTimer);
      longPressTimer = null;
    }
    if (escapeLongTimer) {
      window.clearTimeout(escapeLongTimer);
      escapeLongTimer = null;
    }
    if (homeLongTimer) {
      window.clearTimeout(homeLongTimer);
      homeLongTimer = null;
    }
    selectDownAt = 0;
    escapeDownAt = 0;
    homeDownAt = 0;
    longPressFired = false;
    escapeLongFired = false;
    homeLongFired = false;
  };
  window.addEventListener("keydown", onKeyDown);
  window.addEventListener("keyup", onKeyUp);
  window.addEventListener("blur", onBlur);
  const offRemote = NativeBridge.onRemoteCommand((cmd) => InputRouter.dispatch(cmd));
  return () => {
    window.removeEventListener("keydown", onKeyDown);
    window.removeEventListener("keyup", onKeyUp);
    window.removeEventListener("blur", onBlur);
    onBlur();
    offRemote();
  };
}
