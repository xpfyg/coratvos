import React, { useEffect } from "react";
import { AnimatePresence, motion, useMotionValue, useTransform } from "motion/react";
import type { AppManifest } from "./apps/types";
import { SystemProvider, useSystemState } from "./apps/AppManager";
import { AppHost } from "./apps/AppHost";
import { FocusScope } from "./focus/react";
import { installKeyboard } from "./input/InputRouter";
import { HomeScreen } from "./home/HomeScreen";
import { FallbackVideoSurface } from "./player/FallbackVideoSurface";
import { hydrateSystemPrefsFromHost } from "./prefs/systemPrefs";
import { ScreensaverOverlay } from "./screensaver/ScreensaverOverlay";
import { CoraAgentHUD } from "./ai/CoraAgentHUD";
import { CoraSpirit } from "./ai/CoraSpirit";
import { spring } from "./motion/tokens";

/** CoraOS 桌面系统根：首页层 + 应用宿主层 + 系统浮层 + 全局 Cora AI 浮层 */
export const SystemRoot: React.FC<{ apps: AppManifest[] }> = ({ apps }) => {
  const { api, session, toasts, onLaunchSettled, onCloseSettled } = useSystemState(apps);

  useEffect(() => installKeyboard(), []);
  useEffect(() => {
    void hydrateSystemPrefsFromHost();
  }, []);

  const phase = session.phase;
  const homeHidden = phase === "open" || phase === "web";

  const progress = useMotionValue(0);
  const homeScale = useTransform(progress, [0, 1], [1, 0.94]);
  const homeDim = useTransform(progress, [0, 1], [0, 0.6]);

  return (
    <SystemProvider value={api}>
      <FallbackVideoSurface />
      <div className="system-root">
        <motion.div className="home-layer" style={{ scale: homeScale }}>
          <FocusScope id="home">
            <HomeScreen paused={homeHidden} />
          </FocusScope>
          <motion.div className="home-dim" style={{ opacity: homeDim }} />
        </motion.div>

        {session.app && (
          <AppHost
            key={session.key}
            app={session.app}
            phase={phase}
            origin={session.origin}
            launch={session.launch}
            progress={progress}
            onLaunchSettled={onLaunchSettled}
            onCloseSettled={onCloseSettled}
          />
        )}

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
        <CoraSpirit />
        <CoraAgentHUD open={api.aiOpen} onClose={() => api.setAiOpen(false)} />
        <ScreensaverOverlay phase={phase} />
      </div>
    </SystemProvider>
  );
};
