import React, { useEffect, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { Smartphone } from "lucide-react";
import { useI18n } from "../i18n";
import { ease, prefersReducedMotion, spring } from "../motion/tokens";
import {
  getActiveTextInputSession,
  subscribeTextInputSession,
  type TextInputSessionSnapshot
} from "./textInputBridge";
import "./tv-osk.css";

/**
 * CoraOS 非遮挡角落轻量输入提示胶囊：
 * 电视端输入框获焦后，不弹出屏幕软键盘面板，仅在右下角安全区提示可使用手机遥控器或物理键盘输入；
 * 不挂载任何 FocusScope/Focusable 或按键拦截器，零焦点抢占、零遮挡。
 */
export const TVInputHintPill: React.FC = () => {
  const [session, setSession] = useState<TextInputSessionSnapshot | null>(() => getActiveTextInputSession());
  const { t } = useI18n();

  useEffect(() => subscribeTextInputSession(setSession), []);

  const reduceMotion =
    prefersReducedMotion() ||
    (typeof document !== "undefined" && document.documentElement?.dataset?.reduceMotion === "true");

  return (
    <AnimatePresence>
      {session?.active && (
        <motion.div
          className="tv-input-hint-pill glass-regular"
          data-cora-input-hint="true"
          aria-live="polite"
          initial={reduceMotion ? { opacity: 0 } : { opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          exit={reduceMotion ? { opacity: 0 } : { opacity: 0, y: 8 }}
          transition={
            reduceMotion
              ? { duration: 0.01 }
              : {
                  opacity: { duration: 0.22, ease: ease.out },
                  y: spring.sheet
                }
          }
        >
          <Smartphone className="tv-input-hint-icon" size="1em" aria-hidden />
          <span className="t-footnote">{t("input.phoneHint")}</span>
          {session.label && (
            <span className="tv-input-hint-label t-footnote t-secondary t-ellipsis">{session.label}</span>
          )}
        </motion.div>
      )}
    </AnimatePresence>
  );
};

export const TVOnScreenKeyboard = TVInputHintPill;
