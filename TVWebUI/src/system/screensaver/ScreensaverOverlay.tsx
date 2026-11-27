import React, { useEffect, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import type { SystemPhase } from "../apps/AppManager";
import { NativeBridge } from "../bridge/nativeBridge";
import { FocusEngine } from "../focus/FocusEngine";
import { ease } from "../motion/tokens";
import { onScreensaverTrigger, useSystemPrefs } from "../prefs/systemPrefs";

const WEEK = ["日", "一", "二", "三", "四", "五", "六"];
const ORBIT_OFFSETS: Array<[number, number]> = [
  [0, 0],
  [28, -14],
  [-22, -18],
  [20, 16],
  [-26, 12]
];

export const ScreensaverOverlay: React.FC<{ phase: SystemPhase }> = ({ phase }) => {
  const [prefs] = useSystemPrefs();
  const [active, setActive] = useState(false);
  const [now, setNow] = useState(() => new Date());
  const [orbitIdx, setOrbitIdx] = useState(0);

  useEffect(() => {
    return onScreensaverTrigger(() => {
      FocusEngine.markInput();
      setNow(new Date());
      setActive(true);
    });
  }, []);

  // 空闲检测：屏保 & 自动休眠（视频播放或外部频道期间绝不打断）
  useEffect(() => {
    const id = window.setInterval(() => {
      const isMediaBusy =
        document.documentElement.classList.contains("native-video-playing") || phase === "web";
      if (isMediaBusy) {
        FocusEngine.markInput();
        return;
      }

      const idleMs = performance.now() - FocusEngine.lastInputTs;
      if (prefs.autoSleepMinutes > 0 && idleMs >= prefs.autoSleepMinutes * 60_000) {
        FocusEngine.markInput();
        setActive(false);
        void NativeBridge.system.powerAction("sleep");
        return;
      }
      if (!active && prefs.screensaverMinutes > 0 && idleMs >= prefs.screensaverMinutes * 60_000) {
        setNow(new Date());
        setActive(true);
      }
    }, 5000);
    return () => window.clearInterval(id);
  }, [active, phase, prefs.screensaverMinutes, prefs.autoSleepMinutes]);

  // 屏保激活时更新时钟并每隔 30s 轻微像素偏移防 OLED 烧屏
  useEffect(() => {
    if (!active) return;
    const clockTimer = window.setInterval(() => setNow(new Date()), 10_000);
    const orbitTimer = window.setInterval(() => setOrbitIdx((i) => (i + 1) % ORBIT_OFFSETS.length), 30_000);
    return () => {
      window.clearInterval(clockTimer);
      window.clearInterval(orbitTimer);
    };
  }, [active]);

  // 任意键 / 遥控 / 指针输入唤醒并消费该事件，避免误触底层按钮
  useEffect(() => {
    if (!active) return;
    const dismiss = (e?: Event) => {
      if (e) {
        e.preventDefault();
        e.stopPropagation();
      }
      FocusEngine.markInput();
      setActive(false);
    };
    const onPointerDown = (e: Event) => dismiss(e);
    const onKeyDown = (e: Event) => dismiss(e);
    const onWheel = (e: Event) => dismiss(e);

    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("wheel", onWheel, true);
    const unsubRemote = NativeBridge.onRemoteCommand(() => {
      dismiss();
    });

    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("wheel", onWheel, true);
      unsubRemote();
    };
  }, [active]);

  const rawHour = now.getHours();
  const displayHour = prefs.clock24h ? rawHour : rawHour % 12 || 12;
  const hh = String(displayHour).padStart(2, "0");
  const mm = String(now.getMinutes()).padStart(2, "0");
  const period = prefs.clock24h ? "" : rawHour >= 12 ? "下午 " : "上午 ";
  const [ox, oy] = ORBIT_OFFSETS[orbitIdx];

  return (
    <AnimatePresence>
      {active && (
        <motion.div
          className="tv-screensaver"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.65, ease: ease.out }}
        >
          <div className="tv-ss-aurora">
            <span className="aurora-blob b0" style={{ background: "#0A84FF" }} />
            <span className="aurora-blob b1" style={{ background: "#5E5CE6" }} />
            <span className="aurora-blob b2" style={{ background: "#30D158" }} />
          </div>
          <motion.div
            className="tv-ss-clock-wrap"
            animate={{ x: ox, y: oy }}
            transition={{ duration: 2.4, ease: ease.inOut }}
          >
            <div className="tv-ss-time t-num">
              {period && <span className="tv-ss-period t-title3">{period}</span>}
              {hh}:{mm}
            </div>
            <div className="tv-ss-date t-headline">
              {now.getMonth() + 1}月{now.getDate()}日 星期{WEEK[now.getDay()]}
            </div>
            <div className="tv-ss-hint t-footnote">按任意键或轻触遥控器返回</div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
