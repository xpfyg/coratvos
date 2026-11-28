import React, { useMemo, useState } from "react";
import { ArrowLeft, Gamepad2, RotateCcw, Sliders, Check } from "lucide-react";
import {
  FocusGroup,
  FocusScope,
  TVButton,
  TVScrollView,
  useBack,
  useI18n,
  type GameManifestItem,
  type GamepadButtonName
} from "@cora/sdk";
import {
  createPresetProfile,
  formatBindingLabel,
  MAPPING_TARGET_OPTIONS,
  REMAPPABLE_BUTTON_ITEMS,
  type GameKeymapProfile,
  type GamepadBridgeMode,
  type LeftStickKeyMode,
  type RightStickMode
} from "../services/keymapStore";

interface Props {
  game: GameManifestItem;
  profile: GameKeymapProfile;
  onChange: (next: GameKeymapProfile) => void;
  onReset: () => void;
  onClose: () => void;
}

const MODE_LABELS: Record<GamepadBridgeMode, string> = {
  gamepad: "原生手柄 (防冲突)",
  hybrid: "双模兼容 (手柄+键盘)",
  keyboard: "纯键鼠映射"
};

const LEFT_STICK_LABELS: Record<LeftStickKeyMode, string> = {
  none: "关闭 (仅摇杆)",
  arrows: "方向键 (↑↓←→)",
  wasd: "键盘 WASD"
};

const RIGHT_STICK_LABELS: Record<RightStickMode, string> = {
  gamepad: "原生右摇杆视角",
  mouse: "模拟鼠标视角",
  arrows: "方向键视角"
};

function nextInCycle<T>(list: readonly T[], current: T): T {
  const idx = list.indexOf(current);
  return list[(idx + 1) % list.length];
}

export const KeymapModal: React.FC<Props> = ({ game, profile, onChange, onReset, onClose }) => {
  const { t } = useI18n();
  const [editingBtn, setEditingBtn] = useState<GamepadButtonName | null>(null);

  useBack(() => {
    if (editingBtn) {
      setEditingBtn(null);
      return true;
    }
    onClose();
    return true;
  }, true);

  const groupedTargets = useMemo(() => {
    const groups = new Map<string, typeof MAPPING_TARGET_OPTIONS>();
    for (const opt of MAPPING_TARGET_OPTIONS) {
      const arr = groups.get(opt.group) || [];
      arr.push(opt);
      groups.set(opt.group, arr);
    }
    return Array.from(groups.entries());
  }, []);

  if (editingBtn) {
    const btnMeta = REMAPPABLE_BUTTON_ITEMS.find((b) => b.btn === editingBtn);
    const currentTarget = profile.bindings[editingBtn] || "auto";

    return (
      <div className="arcade-menu-backdrop">
        <FocusScope id="arcade-keymap-picker">
          <div className="arcade-keymap-card glass-thick">
            <div className="arcade-keymap-header">
              <div>
                <div className="t-title3">设置「{btnMeta?.title || editingBtn.toUpperCase()}」映射</div>
                <div className="t-caption t-secondary">
                  {btnMeta?.hint || "选择按下此手机手柄按键时触发的电视输入信号"}
                </div>
              </div>
              <FocusGroup id="arcade-picker-back">
                <TVButton icon={<ArrowLeft size="1em" />} aiLabel="返回键位总览" onSelect={() => setEditingBtn(null)}>
                  返回
                </TVButton>
              </FocusGroup>
            </div>

            <TVScrollView className="arcade-keymap-picker-scroll">
              <div className="arcade-keymap-groups">
                {groupedTargets.map(([groupName, options], gIdx) => (
                  <div key={groupName} className="arcade-keymap-group">
                    <div className="arcade-keymap-group-title t-footnote t-secondary">{groupName}</div>
                    <FocusGroup id={`keymap-target-group-${gIdx}`} className="arcade-keymap-target-grid">
                      {options.map((opt, oIdx) => {
                        const selected = currentTarget === opt.value;
                        return (
                          <TVButton
                            key={opt.value}
                            autoFocus={gIdx === 0 && oIdx === 0}
                            active={selected}
                            icon={selected ? <Check size="1em" /> : undefined}
                            aiLabel={`将 ${btnMeta?.shortLabel} 设为 ${opt.label}`}
                            onSelect={() => {
                              const nextBindings = { ...profile.bindings };
                              if (opt.value === "auto") {
                                delete nextBindings[editingBtn];
                              } else {
                                nextBindings[editingBtn] = opt.value;
                              }
                              onChange({
                                ...profile,
                                preset: "custom",
                                bindings: nextBindings
                              });
                              setEditingBtn(null);
                            }}
                          >
                            {opt.label}
                          </TVButton>
                        );
                      })}
                    </FocusGroup>
                  </div>
                ))}
              </div>
            </TVScrollView>
          </div>
        </FocusScope>
      </div>
    );
  }

  return (
    <div className="arcade-menu-backdrop">
      <FocusScope id="arcade-keymap-modal">
        <div className="arcade-keymap-card glass-thick">
          <div className="arcade-keymap-header">
            <div className="arcade-keymap-title">
              <div className="t-title3">
                <Sliders size="0.9em" style={{ verticalAlign: "-0.12em", marginRight: "0.35em" }} />
                {t("arcade.keymapTitle")} · {game.title}
              </div>
              <div className="t-caption t-secondary">
                {t("arcade.defaultDesc")}
              </div>
            </div>
            <FocusGroup id="arcade-keymap-top-actions" className="arcade-keymap-top-btns">
              <TVButton icon={<RotateCcw size="1em" />} aiLabel="Reset" onSelect={onReset}>
                Reset
              </TVButton>
              <TVButton autoFocus icon={<Check size="1em" />} aiLabel={t("common.done")} onSelect={onClose}>
                {t("common.done")}
              </TVButton>
            </FocusGroup>
          </div>

          <div className="arcade-keymap-section">
            <div className="arcade-keymap-group-title t-footnote t-secondary">快速预设方案</div>
            <FocusGroup id="arcade-keymap-presets" className="arcade-keymap-row">
              <TVButton
                active={profile.preset === "fps3d"}
                icon={<Gamepad2 size="1em" />}
                aiLabel="应用 3D 射击双摇杆预设"
                onSelect={() => onChange(createPresetProfile("fps3d"))}
              >
                3D 射击 · 双摇杆 (推荐)
              </TVButton>
              <TVButton
                active={profile.preset === "arcade2d"}
                aiLabel="应用经典街机 2D 预设"
                onSelect={() => onChange(createPresetProfile("arcade2d"))}
              >
                经典街机 · 2D 双模
              </TVButton>
              <TVButton
                active={profile.preset === "wasd_mouse"}
                aiLabel="应用 WASD 与鼠标射击预设"
                onSelect={() => onChange(createPresetProfile("wasd_mouse"))}
              >
                WASD + 鼠标射击
              </TVButton>
            </FocusGroup>
          </div>

          <div className="arcade-keymap-section">
            <div className="arcade-keymap-group-title t-footnote t-secondary">通道与双摇杆行为 (点击切换)</div>
            <FocusGroup id="arcade-keymap-switches" className="arcade-keymap-switches">
              <TVButton
                aiLabel="切换底层信号通道"
                onSelect={() =>
                  onChange({
                    ...profile,
                    preset: "custom",
                    mode: nextInCycle(["gamepad", "hybrid", "keyboard"] as const, profile.mode)
                  })
                }
              >
                通道：{MODE_LABELS[profile.mode]}
              </TVButton>
              <TVButton
                aiLabel="切换手机手柄面板布局"
                onSelect={() =>
                  onChange({
                    ...profile,
                    preset: "custom",
                    gamepadLayout: profile.gamepadLayout === "fps" ? "classic" : "fps"
                  })
                }
              >
                手机面板：{profile.gamepadLayout === "fps" ? "3D 双摇杆 + L2/R2" : "经典单摇杆"}
              </TVButton>
              <TVButton
                aiLabel="切换左摇杆键盘映射"
                onSelect={() =>
                  onChange({
                    ...profile,
                    preset: "custom",
                    leftStickKeys: nextInCycle(["none", "arrows", "wasd"] as const, profile.leftStickKeys)
                  })
                }
              >
                左摇杆键盘：{LEFT_STICK_LABELS[profile.leftStickKeys]}
              </TVButton>
              <TVButton
                aiLabel="切换右摇杆视角模式"
                onSelect={() =>
                  onChange({
                    ...profile,
                    preset: "custom",
                    rightStickMode: nextInCycle(["gamepad", "mouse", "arrows"] as const, profile.rightStickMode)
                  })
                }
              >
                右摇杆：{RIGHT_STICK_LABELS[profile.rightStickMode]}
              </TVButton>
            </FocusGroup>
          </div>

          <TVScrollView className="arcade-keymap-scroll">
            <div className="arcade-keymap-group-title t-footnote t-secondary">
              按键映射表 (按确认修改目标 · 含 R2 射击 / L2 瞄准)
            </div>
            <FocusGroup id="arcade-keymap-buttons" className="arcade-keymap-grid">
              {REMAPPABLE_BUTTON_ITEMS.map((item) => {
                const targetText = formatBindingLabel(profile.bindings[item.btn], profile.mode, item.btn);
                return (
                  <TVButton
                    key={item.btn}
                    aiLabel={`修改 ${item.title} 映射，当前为 ${targetText}`}
                    onSelect={() => setEditingBtn(item.btn)}
                  >
                    <span className="arcade-keymap-btn-inner">
                      <span className="arcade-keymap-btn-badge">{item.shortLabel}</span>
                      <span className="arcade-keymap-btn-arrow">→</span>
                      <span className="arcade-keymap-btn-target">{targetText}</span>
                    </span>
                  </TVButton>
                );
              })}
            </FocusGroup>
          </TVScrollView>
        </div>
      </FocusScope>
    </div>
  );
};
