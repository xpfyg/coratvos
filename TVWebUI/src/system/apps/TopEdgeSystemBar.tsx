import React, { useEffect, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { Home, Layers, SlidersHorizontal, XCircle } from "lucide-react";
import { useSystem } from "./AppManager";
import { useI18n } from "../i18n";
import "./app-switcher.css";

/**
 * 鼠标移至屏幕顶部边缘（y <= 14px）时自动轻现的控制胶囊，
 * 可快速打开控制中心、返回桌面、进入多任务或退出当前应用。
 */
export const TopEdgeSystemBar: React.FC = () => {
  const { activeApp, phase, exit, quitApp, setSwitcherOpen, switcherOpen, setControlCenterOpen, controlCenterOpen } =
    useSystem();
  const { t } = useI18n();
  const [hoverOpen, setHoverOpen] = useState(false);

  const visibleInApp = !!activeApp && (phase === "open" || phase === "launching") && !switcherOpen && !controlCenterOpen;

  useEffect(() => {
    if (!visibleInApp) {
      setHoverOpen(false);
      return;
    }
    let hideTimer: number | null = null;
    const onMove = (e: MouseEvent) => {
      if (e.clientY <= 14) {
        if (hideTimer) window.clearTimeout(hideTimer);
        setHoverOpen(true);
      } else if (e.clientY > 72) {
        if (hideTimer) window.clearTimeout(hideTimer);
        hideTimer = window.setTimeout(() => setHoverOpen(false), 180);
      }
    };
    window.addEventListener("mousemove", onMove, { passive: true });
    return () => {
      window.removeEventListener("mousemove", onMove);
      if (hideTimer) window.clearTimeout(hideTimer);
    };
  }, [visibleInApp]);

  if (!visibleInApp || !activeApp) return null;

  return (
    <div className="top-edge-bar-zone">
      <AnimatePresence>
        {hoverOpen && (
          <motion.div
            className="top-edge-pill"
            initial={{ opacity: 0, y: -26 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -26 }}
            transition={{ duration: 0.2, ease: [0.32, 0.72, 0, 1] }}
            onMouseEnter={() => setHoverOpen(true)}
            onMouseLeave={() => setHoverOpen(false)}
          >
            <span className="t-footnote t-secondary" style={{ paddingInline: "calc(6 * var(--u))" }}>
              {activeApp.name}
            </span>
            <button
              type="button"
              className="top-edge-btn"
              onClick={() => {
                setHoverOpen(false);
                setControlCenterOpen(true);
              }}
            >
              <SlidersHorizontal size="1em" />
              <span>{t("topBar.controlCenter")}</span>
            </button>
            <button
              type="button"
              className="top-edge-btn"
              onClick={() => {
                setHoverOpen(false);
                exit();
              }}
            >
              <Home size="1em" />
              <span>{t("topBar.home")}</span>
            </button>
            <button
              type="button"
              className="top-edge-btn"
              onClick={() => {
                setHoverOpen(false);
                exit();
                setSwitcherOpen(true);
              }}
            >
              <Layers size="1em" />
              <span>{t("topBar.multitask")}</span>
            </button>
            <button
              type="button"
              className="top-edge-btn is-danger"
              onClick={() => {
                setHoverOpen(false);
                quitApp(activeApp.id);
              }}
            >
              <XCircle size="1em" />
              <span>{t("topBar.quit")}</span>
            </button>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
};
