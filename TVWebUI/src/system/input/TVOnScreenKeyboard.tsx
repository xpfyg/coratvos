import React, { useEffect, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { Check, Delete, Eye, EyeOff, Smartphone, Trash2 } from "lucide-react";
import { Focusable, FocusGroup, FocusScope } from "../focus/react";
import { spring } from "../motion/tokens";
import { InputRouter } from "./InputRouter";
import {
  dismissOsk,
  getOskSession,
  submitOsk,
  subscribeOskSession,
  updateOskValue,
  type OskSessionSnapshot
} from "./textInputBridge";
import "./tv-osk.css";

const LOWER_ROWS = [
  ["1", "2", "3", "4", "5", "6", "7", "8", "9", "0"],
  ["q", "w", "e", "r", "t", "y", "u", "i", "o", "p"],
  ["a", "s", "d", "f", "g", "h", "j", "k", "l", "."],
  ["z", "x", "c", "v", "b", "n", "m", ":", "/", "-"]
];

const UPPER_ROWS = [
  ["1", "2", "3", "4", "5", "6", "7", "8", "9", "0"],
  ["Q", "W", "E", "R", "T", "Y", "U", "I", "O", "P"],
  ["A", "S", "D", "F", "G", "H", "J", "K", "L", "_"],
  ["Z", "X", "C", "V", "B", "N", "M", "@", "?", "&"]
];

const SYMBOL_ROWS = [
  ["1", "2", "3", "4", "5", "6", "7", "8", "9", "0"],
  ["!", "@", "#", "$", "%", "^", "&", "*", "(", ")"],
  ["-", "_", "=", "+", "[", "]", "{", "}", "|", "\\"],
  [":", ";", "/", "?", ".", ",", "~", "`", "'", '"']
];

const QUICK_CHIPS = ["http://", "https://", "192.168.", ":5244/dav", ".com", "/"];

/**
 * CoraOS 十尺屏幕软键盘：
 * - 按遥控器 OK 确认键进入任意 TVTextField 时自动弹出；
 * - 与手机控制器（RemoteWeb）实时双向同步，同时支持遥控器点选、手机直输与外接物理键盘盲打。
 */
export const TVOnScreenKeyboard: React.FC = () => {
  const [session, setSession] = useState<OskSessionSnapshot | null>(() => getOskSession());
  const [mode, setMode] = useState<"lower" | "upper" | "symbol">("lower");
  const [revealPassword, setRevealPassword] = useState(false);

  useEffect(() => subscribeOskSession(setSession), []);

  useEffect(() => {
    if (!session?.open) {
      setRevealPassword(false);
      return;
    }
    return InputRouter.pushBackHandler(() => {
      dismissOsk();
      return true;
    });
  }, [session?.open]);

  // 软键盘打开期间，外接物理键盘仍可直接高速打字/退格/回车确认
  useEffect(() => {
    if (!session?.open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA")) return;
      if (e.key === "Backspace") {
        e.preventDefault();
        e.stopPropagation();
        updateOskValue(session.value.slice(0, -1));
        return;
      }
      if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
        // Space/Enter 仍留给遥控器焦点选择当前软键盘按键；其余字母数字标点直接输入
        if (e.key === " ") return;
        e.preventDefault();
        e.stopPropagation();
        updateOskValue(session.value + e.key);
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [session]);

  const rows = mode === "lower" ? LOWER_ROWS : mode === "upper" ? UPPER_ROWS : SYMBOL_ROWS;
  const displayValue = session
    ? session.secure && !revealPassword
      ? "•".repeat(session.value.length)
      : session.value
    : "";

  return (
    <AnimatePresence>
      {session?.open && (
        <motion.div
          className="tv-osk-backdrop"
          data-cora-osk-root="true"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.2 }}
        >
          <motion.div
            className="tv-osk-panel glass-thick"
            initial={{ y: "100%" }}
            animate={{ y: 0 }}
            exit={{ y: "100%" }}
            transition={spring.sheet}
          >
            <FocusScope id="tv-osk">
              <div className="tv-osk-head">
                <div className="tv-osk-title-wrap">
                  <span className="tv-osk-label t-callout">{session.label || "文本输入"}</span>
                  <span className="tv-osk-phone-hint t-footnote">
                    <Smartphone size="0.95em" />
                    <span>手机遥控器已自动联动弹窗 · 支持遥控器、手机或键盘同时输入</span>
                  </span>
                </div>
                <div className="tv-osk-preview">
                  <span className={`tv-osk-preview-text ${displayValue ? "" : "is-placeholder"}`}>
                    {displayValue || session.placeholder || "请输入内容…"}
                  </span>
                  <span className="tv-osk-caret" aria-hidden />
                </div>
              </div>

              <FocusGroup id="tv-osk-chips" className="tv-osk-chips">
                {QUICK_CHIPS.map((chip) => (
                  <Focusable
                    key={chip}
                    as="button"
                    className="tv-osk-chip t-footnote"
                    aiLabel={`快捷输入 ${chip}`}
                    onSelect={() => updateOskValue(session.value + chip)}
                  >
                    {chip}
                  </Focusable>
                ))}
              </FocusGroup>

              <FocusGroup id="tv-osk-grid" className="tv-osk-rows">
                {rows.map((row, rIdx) => (
                  <div key={rIdx} className="tv-osk-row">
                    {row.map((ch) => (
                      <Focusable
                        key={`${rIdx}-${ch}`}
                        as="button"
                        className="tv-osk-key"
                        autoFocus={rIdx === 1 && ch.toLowerCase() === "q"}
                        aiLabel={`按键 ${ch}`}
                        onSelect={() => updateOskValue(session.value + ch)}
                      >
                        {ch}
                      </Focusable>
                    ))}
                  </div>
                ))}
              </FocusGroup>

              <FocusGroup id="tv-osk-actions" className="tv-osk-actions">
                <Focusable
                  as="button"
                  className="tv-osk-act"
                  aiLabel="切换大小写"
                  onSelect={() => setMode((m) => (m === "upper" ? "lower" : "upper"))}
                >
                  {mode === "upper" ? "abc" : "ABC"}
                </Focusable>
                <Focusable
                  as="button"
                  className="tv-osk-act"
                  aiLabel="切换符号"
                  onSelect={() => setMode((m) => (m === "symbol" ? "lower" : "symbol"))}
                >
                  {mode === "symbol" ? "字母" : "#+="}
                </Focusable>
                <Focusable
                  as="button"
                  className="tv-osk-act is-space"
                  aiLabel="空格"
                  onSelect={() => updateOskValue(session.value + " ")}
                >
                  空格
                </Focusable>
                <Focusable
                  as="button"
                  className="tv-osk-act"
                  aiLabel="退格删除"
                  onSelect={() => updateOskValue(session.value.slice(0, -1))}
                >
                  <Delete size="1em" />
                  <span>退格</span>
                </Focusable>
                <Focusable
                  as="button"
                  className="tv-osk-act"
                  aiLabel="清空输入"
                  onSelect={() => updateOskValue("")}
                >
                  <Trash2 size="0.95em" />
                  <span>清空</span>
                </Focusable>
                {session.secure && (
                  <Focusable
                    as="button"
                    className="tv-osk-act"
                    aiLabel="显示或隐藏密码"
                    onSelect={() => setRevealPassword((v) => !v)}
                  >
                    {revealPassword ? <EyeOff size="0.95em" /> : <Eye size="0.95em" />}
                  </Focusable>
                )}
                <Focusable
                  as="button"
                  className="tv-osk-act is-primary"
                  aiLabel="完成输入"
                  onSelect={submitOsk}
                >
                  <Check size="1.05em" />
                  <span>完成</span>
                </Focusable>
              </FocusGroup>
            </FocusScope>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
