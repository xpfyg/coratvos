import type { GameManifestItem, GamepadButtonName, GamepadLayoutMode } from "@cora/sdk";

export type GamepadBridgeMode = "hybrid" | "gamepad" | "keyboard";
export type LeftStickKeyMode = "arrows" | "wasd" | "none";
export type RightStickMode = "gamepad" | "arrows" | "mouse";
export type KeymapPresetId = "arcade2d" | "fps3d" | "wasd_mouse" | "custom";

export interface GameKeymapProfile {
  preset: KeymapPresetId;
  mode: GamepadBridgeMode;
  gamepadLayout: GamepadLayoutMode;
  leftStickKeys: LeftStickKeyMode;
  rightStickMode: RightStickMode;
  bindings: Partial<Record<GamepadButtonName, string>>;
}

export interface RemappableButtonItem {
  btn: GamepadButtonName;
  shortLabel: string;
  title: string;
  hint: string;
}

export const REMAPPABLE_BUTTON_ITEMS: RemappableButtonItem[] = [
  { btn: "r2", shortLabel: "R2", title: "R2 右扳机", hint: "FPS 射击 / 加速" },
  { btn: "l2", shortLabel: "L2", title: "L2 左扳机", hint: "FPS 瞄准 / 刹车" },
  { btn: "r1", shortLabel: "R1", title: "R1 右肩键", hint: "近战 / 技能" },
  { btn: "l1", shortLabel: "L1", title: "L1 左肩键", hint: "切枪 / 切换道具" },
  { btn: "a", shortLabel: "A", title: "A 键 (南)", hint: "确认 / 跳跃" },
  { btn: "b", shortLabel: "B", title: "B 键 (东)", hint: "取消 / 下蹲" },
  { btn: "x", shortLabel: "X", title: "X 键 (西)", hint: "换弹 / 攻击" },
  { btn: "y", shortLabel: "Y", title: "Y 键 (北)", hint: "交互 / 拾取" },
  { btn: "l3", shortLabel: "L3", title: "L3 冲刺键", hint: "奔跑 / 摇杆下压" },
  { btn: "start", shortLabel: "START", title: "START 键", hint: "开始 / 暂停" },
  { btn: "select", shortLabel: "SELECT", title: "SELECT 键", hint: "背包 / 菜单" }
];

export interface MappingTargetOption {
  value: string;
  label: string;
  group: string;
}

export const MAPPING_TARGET_OPTIONS: MappingTargetOption[] = [
  { value: "auto", label: "默认行为 (跟随通道)", group: "默认与禁用" },
  { value: "none", label: "禁用此按键", group: "默认与禁用" },

  { value: "pad:r2", label: "手柄原生 R2 (射击/右扳机)", group: "W3C 标准手柄" },
  { value: "pad:l2", label: "手柄原生 L2 (瞄准/左扳机)", group: "W3C 标准手柄" },
  { value: "pad:r1", label: "手柄原生 R1", group: "W3C 标准手柄" },
  { value: "pad:l1", label: "手柄原生 L1", group: "W3C 标准手柄" },
  { value: "pad:a", label: "手柄原生 A", group: "W3C 标准手柄" },
  { value: "pad:b", label: "手柄原生 B", group: "W3C 标准手柄" },
  { value: "pad:x", label: "手柄原生 X", group: "W3C 标准手柄" },
  { value: "pad:y", label: "手柄原生 Y", group: "W3C 标准手柄" },
  { value: "pad:l3", label: "手柄原生 L3 (冲刺)", group: "W3C 标准手柄" },
  { value: "pad:r3", label: "手柄原生 R3", group: "W3C 标准手柄" },
  { value: "pad:start", label: "手柄原生 START", group: "W3C 标准手柄" },
  { value: "pad:select", label: "手柄原生 SELECT", group: "W3C 标准手柄" },

  { value: "mouse:left", label: "鼠标左键点击 (射击)", group: "鼠标按键" },
  { value: "mouse:right", label: "鼠标右键点击 (瞄准)", group: "鼠标按键" },

  { value: "Enter", label: "键盘 Enter", group: "常用键盘按键" },
  { value: "Space", label: "键盘 Space (空格)", group: "常用键盘按键" },
  { value: "KeyQ", label: "键盘 Q", group: "常用键盘按键" },
  { value: "KeyE", label: "键盘 E", group: "常用键盘按键" },
  { value: "KeyR", label: "键盘 R", group: "常用键盘按键" },
  { value: "KeyF", label: "键盘 F", group: "常用键盘按键" },
  { value: "KeyC", label: "键盘 C", group: "常用键盘按键" },
  { value: "ShiftLeft", label: "键盘 Shift", group: "常用键盘按键" },
  { value: "ControlLeft", label: "键盘 Ctrl", group: "常用键盘按键" },
  { value: "Tab", label: "键盘 Tab", group: "常用键盘按键" },
  { value: "Escape", label: "键盘 Esc", group: "常用键盘按键" },
  { value: "KeyZ", label: "键盘 Z", group: "常用键盘按键" },
  { value: "KeyX", label: "键盘 X", group: "常用键盘按键" },
  { value: "KeyW", label: "键盘 W", group: "常用键盘按键" },
  { value: "KeyA", label: "键盘 A", group: "常用键盘按键" },
  { value: "KeyS", label: "键盘 S", group: "常用键盘按键" },
  { value: "KeyD", label: "键盘 D", group: "常用键盘按键" },
  { value: "ArrowUp", label: "方向键 ↑", group: "常用键盘按键" },
  { value: "ArrowDown", label: "方向键 ↓", group: "常用键盘按键" },
  { value: "ArrowLeft", label: "方向键 ←", group: "常用键盘按键" },
  { value: "ArrowRight", label: "方向键 →", group: "常用键盘按键" }
];

const DEFAULT_PAD_LABELS: Partial<Record<GamepadButtonName, string>> = {
  r2: "原生 R2 (射击/右扳机)",
  l2: "原生 L2 (瞄准/左扳机)",
  r1: "原生 R1",
  l1: "原生 L1",
  a: "原生 A",
  b: "原生 B",
  x: "原生 X",
  y: "原生 Y",
  l3: "原生 L3 (冲刺)",
  r3: "原生 R3",
  start: "原生 START",
  select: "原生 SELECT"
};

const DEFAULT_KEY_LABELS: Partial<Record<GamepadButtonName, string>> = {
  r2: "Enter",
  l2: "Shift",
  r1: "E",
  l1: "Q",
  a: "Space",
  b: "Z",
  x: "X",
  y: "C",
  l3: "Shift",
  r3: "F",
  start: "Enter",
  select: "Esc"
};

const STORAGE_PREFIX = "coraos.arcade.keymap.v1:";
const memoryFallback = new Map<string, GameKeymapProfile>();

export function createPresetProfile(preset: Exclude<KeymapPresetId, "custom">): GameKeymapProfile {
  if (preset === "fps3d") {
    return {
      preset: "fps3d",
      mode: "gamepad",
      gamepadLayout: "fps",
      leftStickKeys: "none",
      rightStickMode: "gamepad",
      bindings: {
        l1: "KeyQ"
      }
    };
  }
  if (preset === "wasd_mouse") {
    return {
      preset: "wasd_mouse",
      mode: "keyboard",
      gamepadLayout: "fps",
      leftStickKeys: "wasd",
      rightStickMode: "mouse",
      bindings: {
        r2: "mouse:left",
        l2: "mouse:right",
        a: "Space",
        b: "KeyC",
        x: "KeyR",
        y: "KeyE",
        r1: "KeyF",
        l1: "KeyQ",
        l3: "ShiftLeft",
        start: "Escape",
        select: "Tab"
      }
    };
  }
  return {
    preset: "arcade2d",
    mode: "hybrid",
    gamepadLayout: "classic",
    leftStickKeys: "arrows",
    rightStickMode: "gamepad",
    bindings: {
      r2: "Enter",
      l2: "ShiftLeft"
    }
  };
}

export function inferDefaultPreset(game: Pick<GameManifestItem, "title" | "subtitle" | "genre">): "fps3d" | "arcade2d" {
  const text = `${game.title || ""} ${game.subtitle || ""} ${game.genre || ""}`;
  if (/3a|3d|fps|射击|枪战|webgl|shooter|doom|quake/i.test(text)) {
    return "fps3d";
  }
  return "arcade2d";
}

function buildBaseProfile(game: GameManifestItem): GameKeymapProfile {
  const base = createPresetProfile(inferDefaultPreset(game));
  if (game.keymap && Object.keys(game.keymap).length > 0) {
    return {
      ...base,
      bindings: {
        ...base.bindings,
        ...game.keymap
      }
    };
  }
  return base;
}

function getStorage(): Storage | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

export function loadGameKeymapProfile(game: GameManifestItem): GameKeymapProfile {
  const storage = getStorage();
  const key = `${STORAGE_PREFIX}${game.id}`;
  if (storage) {
    try {
      const raw = storage.getItem(key);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<GameKeymapProfile>;
        if (parsed && typeof parsed === "object" && parsed.mode) {
          const base = buildBaseProfile(game);
          return {
            preset: parsed.preset || "custom",
            mode: parsed.mode,
            gamepadLayout: parsed.gamepadLayout === "fps" ? "fps" : "classic",
            leftStickKeys: parsed.leftStickKeys || base.leftStickKeys,
            rightStickMode: parsed.rightStickMode || base.rightStickMode,
            bindings: { ...(parsed.bindings || {}) }
          };
        }
      }
    } catch {
      /* fallback to default */
    }
  } else {
    const hit = memoryFallback.get(game.id);
    if (hit) return { ...hit, bindings: { ...hit.bindings } };
  }
  return buildBaseProfile(game);
}

export function saveGameKeymapProfile(gameId: string, profile: GameKeymapProfile): void {
  const snapshot: GameKeymapProfile = {
    ...profile,
    bindings: { ...profile.bindings }
  };
  const storage = getStorage();
  if (storage) {
    try {
      storage.setItem(`${STORAGE_PREFIX}${gameId}`, JSON.stringify(snapshot));
      return;
    } catch {
      /* ignore quota errors */
    }
  }
  memoryFallback.set(gameId, snapshot);
}

export function resetGameKeymapProfile(game: GameManifestItem): GameKeymapProfile {
  const storage = getStorage();
  if (storage) {
    try {
      storage.removeItem(`${STORAGE_PREFIX}${game.id}`);
    } catch {
      /* ignore */
    }
  }
  memoryFallback.delete(game.id);
  return buildBaseProfile(game);
}

export function formatBindingLabel(target: string | undefined, mode: GamepadBridgeMode, btn: GamepadButtonName): string {
  const val = (target || "auto").trim();
  if (!val || val === "auto") {
    if (mode === "gamepad") return DEFAULT_PAD_LABELS[btn] || `原生 ${btn.toUpperCase()}`;
    if (mode === "keyboard") return `键盘 ${DEFAULT_KEY_LABELS[btn] || btn.toUpperCase()}`;
    return `${DEFAULT_PAD_LABELS[btn] || btn.toUpperCase()} + ${DEFAULT_KEY_LABELS[btn] || ""}`;
  }
  if (val === "none") return "已禁用";
  if (val === "mouse:left") return "鼠标左键点击";
  if (val === "mouse:right") return "鼠标右键点击";
  if (val.startsWith("pad:")) {
    const padKey = val.slice(4) as GamepadButtonName;
    return DEFAULT_PAD_LABELS[padKey] || `原生 ${padKey.toUpperCase()}`;
  }
  const hit = MAPPING_TARGET_OPTIONS.find((o) => o.value === val);
  return hit ? hit.label : `键盘 ${val.replace(/^Key/, "")}`;
}
