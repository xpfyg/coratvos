import React, { createContext, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { animate, motion, useTransform, type MotionValue } from "motion/react";
import type { AppManifest, LaunchParams } from "./types";
import type { Rect } from "../focus/spatial";
import { FocusScope } from "../focus/react";
import { launchTiming } from "../motion/tokens";
import { useSystem, type SystemPhase } from "./AppManager";
import { IconArt } from "../home/AppIcon";
import { designUnit } from "../motion/useDesignUnit";
import { getResolvedApp, preloadApp } from "./preload";
import { InstalledAppStage } from "./InstalledAppStage";
import { AppAIRegistry } from "../ai/AppAIRegistry";

const CurrentAppCtx = createContext<string | null>(null);

export function useCurrentAppId(): string | null {
  return useContext(CurrentAppCtx);
}

interface Props {
  app: AppManifest;
  phase: SystemPhase;
  origin: Rect | null;
  launch: LaunchParams;
  /** 0 = 图标位置，1 = 全屏。首页缩放/压暗与本组件共用这一条时间轴 */
  progress: MotionValue<number>;
  onLaunchSettled: () => void;
  onCloseSettled: () => void;
}

function fallbackRect(): Rect {
  const u = designUnit();
  const w = 320 * u;
  const h = 192 * u;
  return { left: (window.innerWidth - w) / 2, top: (window.innerHeight - h) / 2, width: w, height: h };
}

/**
 * 应用宿主（FLIP 共享元素转场）：
 * 一张全屏卡片用 transform 从图标矩形放大到全屏（纯 GPU 合成，不触发重绘），
 * 闪屏 → 应用内容的交叉淡入与首页缩放压暗全部绑定在同一条 progress 时间轴上。
 */
export const AppHost: React.FC<Props> = ({ app, phase, origin, launch, progress, onLaunchSettled, onCloseSettled }) => {
  const { exit } = useSystem();
  const W = window.innerWidth;
  const H = window.innerHeight;
  const o = origin ?? fallbackRect();
  const r0 = 24 * designUnit();

  const x = useTransform(progress, (p) => o.left * (1 - p));
  const y = useTransform(progress, (p) => o.top * (1 - p));
  const scaleX = useTransform(progress, (p) => (o.width + (W - o.width) * p) / W);
  const scaleY = useTransform(progress, (p) => (o.height + (H - o.height) * p) / H);
  const borderRadius = useTransform(progress, (p) => {
    const sx = (o.width + (W - o.width) * p) / W;
    const sy = (o.height + (H - o.height) * p) / H;
    const r = r0 * (1 - p);
    return `${r / sx}px / ${r / sy}px`;
  });
  const shadowOpacity = useTransform(progress, [0, 0.15, 1], [0, 1, 0]);
  const splashOpacity = useTransform(progress, [0.3, 0.72], [1, app.kind === "web" ? 1 : 0]);
  const contentOpacity = useTransform(progress, [0.38, 0.8], [0, 1]);

  const [Content, setContent] = useState(() => (app.kind === "react" ? getResolvedApp(app.id) : undefined));
  useEffect(() => {
    if (app.kind !== "react" || Content) return;
    let alive = true;
    preloadApp(app).then((C) => alive && setContent(() => C));
    return () => {
      alive = false;
    };
  }, [app, Content]);

  useEffect(() => {
    return () => {
      AppAIRegistry.clearAppRuntime(app.id);
    };
  }, [app.id]);

  const cbs = useRef({ onLaunchSettled, onCloseSettled });
  cbs.current = { onLaunchSettled, onCloseSettled };

  const ready = app.kind === "web" || app.kind === "installed" || !!Content;
  useLayoutEffect(() => {
    if (phase === "launching") {
      if (!ready) return;
      let ctrl: ReturnType<typeof animate> | null = null;
      let raf2 = 0;
      const raf1 = requestAnimationFrame(() => {
        raf2 = requestAnimationFrame(() => {
          ctrl = animate(progress, 1, { ...launchTiming.open, onComplete: () => cbs.current.onLaunchSettled() });
        });
      });
      return () => {
        cancelAnimationFrame(raf1);
        cancelAnimationFrame(raf2);
        ctrl?.stop();
      };
    }
    if (phase === "closing") {
      const ctrl = animate(progress, 0, { ...launchTiming.close, onComplete: () => cbs.current.onCloseSettled() });
      return () => ctrl.stop();
    }
  }, [phase, ready, progress]);

  return (
    <div className={`app-host ${app.kind === "web" ? "is-web" : ""}`}>
      <motion.div
        className="app-host-card"
        style={{ x, y, scaleX, scaleY, borderRadius, originX: 0, originY: 0 }}
      >
        <motion.div className="app-host-shadow" style={{ opacity: shadowOpacity }} />
        {app.kind === "react" && Content && (
          <motion.div className="app-host-content" style={{ opacity: contentOpacity }}>
            <CurrentAppCtx.Provider value={app.id}>
              <FocusScope id={`app:${app.id}`}>
                <Content launch={launch} />
              </FocusScope>
            </CurrentAppCtx.Provider>
          </motion.div>
        )}
        {app.kind === "installed" && (
          <motion.div className="app-host-content" style={{ opacity: contentOpacity }}>
            <CurrentAppCtx.Provider value={app.id}>
              <InstalledAppStage app={app} launch={launch} onExit={exit} />
            </CurrentAppCtx.Provider>
          </motion.div>
        )}
        <motion.div
          className="app-host-splash"
          style={{ ["--tint" as string]: app.tint, opacity: splashOpacity }}
        >
          <IconArt app={app} fill />
          {app.kind === "web" && phase === "web" && (
            <div className="app-host-web-hint t-caption">正在打开 {app.name}…</div>
          )}
        </motion.div>
      </motion.div>
    </div>
  );
};
