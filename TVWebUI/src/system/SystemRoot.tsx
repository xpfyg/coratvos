import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion, useMotionValue, useTransform } from "motion/react";
import type { AppManifest, LaunchParams } from "./apps/types";
import { SystemProvider, useSystemState } from "./apps/AppManager";
import { AppHost } from "./apps/AppHost";
import { AppSwitcher } from "./apps/AppSwitcher";
import { TopEdgeSystemBar } from "./apps/TopEdgeSystemBar";
import { CastingPlayerOverlay } from "./casting/CastingPlayerOverlay";
import { ControlCenter } from "./control-center/ControlCenter";
import { FocusScope } from "./focus/react";
import { installKeyboard } from "./input/InputRouter";
import { installTextInputBridge } from "./input/textInputBridge";
import { TVInputHintPill } from "./input/TVOnScreenKeyboard";
import { HomeScreen } from "./home/HomeScreen";
import { FallbackVideoSurface } from "./player/FallbackVideoSurface";
import { hydrateSystemPrefsFromHost } from "./prefs/systemPrefs";
import { ScreensaverOverlay } from "./screensaver/ScreensaverOverlay";
import { CoraAgentHUD } from "./ai/CoraAgentHUD";
import { CoraSpirit } from "./ai/CoraSpirit";
import { VolumeHUD } from "./hud/VolumeHUD";
import { OobeSetupOverlay } from "./oobe/OobeSetupOverlay";
import { spring } from "./motion/tokens";

interface MountedHostEntry {
  app: AppManifest;
  launch: LaunchParams;
  mountKey: number;
  isForeground: boolean;
}

/** CoraOS 桌面系统根：首页层 + 应用宿主层（真热保活池）+ 系统浮层 + 全局 Cora AI 浮层 */
export const SystemRoot: React.FC<{ systemApps: AppManifest[]; devExternalApps?: AppManifest[] }> = ({
  systemApps,
  devExternalApps = []
}) => {
  const [screensaverActive, setScreensaverActive] = useState(false);
  const [castingActive, setCastingActive] = useState(false);
  const [castStopSeq, setCastStopSeq] = useState(0);

  const handleStopCastingForLaunch = useCallback(() => {
    setCastingActive(false);
    setCastStopSeq((n) => n + 1);
  }, []);

  const { api, session, toasts, onLaunchSettled, onCloseSettled } = useSystemState(systemApps, devExternalApps, {
    suppressLauncherRemoteSync: castingActive,
    onStopCasting: handleStopCastingForLaunch
  });

  useLayoutEffect(() => installKeyboard(), []);
  useLayoutEffect(() => installTextInputBridge(), []);
  useEffect(() => {
    void hydrateSystemPrefsFromHost();
  }, []);

  // 电视/桌面智能光标管理：遥控器与键盘导航时立即隐藏指针；普通桌面窗口仅在真实鼠标移动时短暂显露
  useEffect(() => {
    const root = document.documentElement;
    if (!root) return;
    if (root.classList.contains("cora-tvos")) return;
    root.classList.add("cora-cursor-hidden");
    let hideTimer = 0;
    let lastX = -1;
    let lastY = -1;
    const hide = () => {
      if (hideTimer) window.clearTimeout(hideTimer);
      hideTimer = 0;
      root.classList.add("cora-cursor-hidden");
    };
    const onPointerMove = (e: MouseEvent) => {
      if (lastX < 0) {
        lastX = e.clientX;
        lastY = e.clientY;
        return;
      }
      if (Math.hypot(e.clientX - lastX, e.clientY - lastY) < 8) return;
      lastX = e.clientX;
      lastY = e.clientY;
      root.classList.remove("cora-cursor-hidden");
      if (hideTimer) window.clearTimeout(hideTimer);
      hideTimer = window.setTimeout(hide, 2500);
    };
    window.addEventListener("mousemove", onPointerMove, { passive: true });
    window.addEventListener("keydown", hide, { passive: true });
    return () => {
      if (hideTimer) window.clearTimeout(hideTimer);
      window.removeEventListener("mousemove", onPointerMove);
      window.removeEventListener("keydown", hide);
      root.classList.remove("cora-cursor-hidden");
    };
  }, []);

  const phase = session.phase;
  const phaseRef = useRef(phase);
  phaseRef.current = phase;
  const apiRef = useRef(api);
  apiRef.current = api;

  const handleCastStart = useCallback(() => {
    setScreensaverActive(false);
    apiRef.current.setControlCenterOpen(false);
    apiRef.current.setSwitcherOpen(false);
    apiRef.current.setAiOpen(false);
    if (phaseRef.current !== "home") {
      apiRef.current.exit();
    }
  }, []);

  const homeHidden = phase === "open" || phase === "web" || screensaverActive || castingActive;
  const homeTransitioning = phase === "launching" || phase === "closing";

  const progress = useMotionValue(0);
  const homeScale = useTransform(progress, [0, 1], [1, 0.94]);
  const homeDim = useTransform(progress, [0, 1], [0, 0.6]);

  const mountedReactEntries = useMemo(() => {
    const map = new Map<string, MountedHostEntry>();
    for (const entry of api.recentEntries) {
      if (entry.keepAlive && entry.app.kind !== "web") {
        const isFront = session.app?.id === entry.app.id && phase !== "home";
        map.set(entry.app.id, {
          app: entry.app,
          launch: isFront ? session.launch : entry.launch,
          mountKey: entry.mountKey,
          isForeground: isFront
        });
      }
    }
    if (session.app && session.app.kind !== "web" && phase !== "home" && !map.has(session.app.id)) {
      map.set(session.app.id, {
        app: session.app,
        launch: session.launch,
        mountKey: session.key,
        isForeground: true
      });
    }
    // 按稳定 app.id 排序渲染，确保前后台切换时 React 节点位置与 key 恒定，不发生卸载重建
    return Array.from(map.values()).sort((a, b) => a.app.id.localeCompare(b.app.id));
  }, [api.recentEntries, session.app, session.launch, session.key, phase]);

  return (
    <SystemProvider value={api}>
      <div className="cora-window-canvas" aria-hidden />
      <FallbackVideoSurface />
      <div className="system-root">
        <motion.div
          className={`home-layer ${homeHidden ? "is-hidden" : ""} ${homeTransitioning ? "is-transitioning" : ""}`}
          style={{ scale: homeScale }}
        >
          <FocusScope id="home">
            <HomeScreen paused={homeHidden} />
          </FocusScope>
          {phase !== "home" && <motion.div className="home-dim" style={{ opacity: homeDim }} />}
        </motion.div>

        {mountedReactEntries.map((entry) => (
          <AppHost
            key={`host-${entry.app.id}-${entry.mountKey}`}
            app={entry.app}
            phase={entry.isForeground ? phase : "suspended"}
            origin={entry.isForeground ? session.origin : null}
            launch={entry.launch}
            progress={progress}
            onLaunchSettled={onLaunchSettled}
            onCloseSettled={onCloseSettled}
          />
        ))}

        {session.app && session.app.kind === "web" && (
          <AppHost
            key={`web-${session.key}`}
            app={session.app}
            phase={phase}
            origin={session.origin}
            launch={session.launch}
            progress={progress}
            onLaunchSettled={onLaunchSettled}
            onCloseSettled={onCloseSettled}
          />
        )}

        <TopEdgeSystemBar />
        <CastingPlayerOverlay
          phase={phase}
          stopSignal={castStopSeq}
          onCastStart={handleCastStart}
          onCastActiveChange={setCastingActive}
        />
        <ControlCenter castingActive={castingActive} />
        <AppSwitcher />

        <div className="toast-layer">
          <AnimatePresence>
            {toasts.map((t) => (
              <motion.div
                key={t.id}
                className="toast glass-regular t-callout"
                initial={{ opacity: 0, y: -40, scale: 0.92 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: -24, scale: 0.96 }}
                transition={spring.sheet}
                layout
              >
                {t.icon && <span className="toast-icon">{t.icon}</span>}
                <span>{t.title}</span>
              </motion.div>
            ))}
          </AnimatePresence>
        </div>
        <CoraSpirit suppressed={screensaverActive || castingActive} />
        <CoraAgentHUD open={api.aiOpen} onClose={() => api.setAiOpen(false)} />
        <TVInputHintPill />
        <VolumeHUD />
        <OobeSetupOverlay />
        <ScreensaverOverlay
          phase={phase}
          suppressed={castingActive}
          onActiveChange={setScreensaverActive}
        />
      </div>
    </SystemProvider>
  );
};
