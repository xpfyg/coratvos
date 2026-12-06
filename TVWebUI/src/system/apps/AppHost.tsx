import React, { createContext, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { animate, motion, useTransform, type MotionValue } from "motion/react";
import type { AppManifest, LaunchParams } from "./types";
import type { Rect } from "../focus/spatial";
import { Focusable, FocusGroup, FocusScope } from "../focus/react";
import { launchTiming } from "../motion/tokens";
import { useSystem, type SystemPhase } from "./AppManager";
import { IconArt } from "../home/AppIcon";
import { designUnit } from "../motion/useDesignUnit";
import { getResolvedApp, preloadApp } from "./preload";
import { InstalledAppStage } from "./InstalledAppStage";
import { AppAIRegistry } from "../ai/AppAIRegistry";

const CurrentAppCtx = createContext<string | null>(null);
const AppActiveCtx = createContext<boolean>(true);

export function useCurrentAppId(): string | null {
  return useContext(CurrentAppCtx);
}

export function useIsAppActive(): boolean {
  return useContext(AppActiveCtx);
}

export const AppActiveProvider: React.FC<{ value: boolean; children: React.ReactNode }> = ({ value, children }) => (
  <AppActiveCtx.Provider value={value}>{children}</AppActiveCtx.Provider>
);

interface ErrorBoundaryState {
  error: Error | null;
  retryKey: number;
}

class AppErrorBoundary extends React.Component<
  { appName: string; onExit: () => void; children: React.ReactNode },
  ErrorBoundaryState
> {
  state: ErrorBoundaryState = { error: null, retryKey: 0 };

  static getDerivedStateFromError(error: Error): Partial<ErrorBoundaryState> {
    return { error };
  }

  componentDidCatch(error: Error) {
    console.error(`[CoraOS AppHost] ${this.props.appName} 渲染异常:`, error);
  }

  render() {
    if (this.state.error) {
      return (
        <div
          style={{
            width: "100%",
            height: "100%",
            background: "rgba(10, 12, 18, 0.96)",
            color: "#f5f7fa",
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            gap: "calc(22 * var(--u))",
            padding: "calc(64 * var(--u))",
            textAlign: "center"
          }}
        >
          <div className="t-title2">「{this.props.appName}」遇到了一点问题</div>
          <div className="t-callout t-secondary" style={{ maxWidth: "calc(760 * var(--u))" }}>
            {this.state.error.message || "应用内部状态异常，已隔离保护桌面与系统窗口。"}
          </div>
          <FocusGroup
            id="app-error-recovery"
            style={{ display: "flex", alignItems: "center", gap: "calc(16 * var(--u))" }}
          >
            <Focusable
              as="button"
              aiRole="button"
              autoFocus
              aiLabel={`重新加载 ${this.props.appName}`}
              className="tv-btn tv-btn-glass tv-btn-lg"
              onSelect={() => this.setState((s) => ({ error: null, retryKey: s.retryKey + 1 }))}
            >
              重新加载
            </Focusable>
            <Focusable
              as="button"
              aiRole="button"
              aiLabel="退出应用返回桌面"
              className="tv-btn tv-btn-glass tv-btn-lg"
              onSelect={this.props.onExit}
            >
              返回桌面
            </Focusable>
          </FocusGroup>
        </div>
      );
    }

    return <React.Fragment key={this.state.retryKey}>{this.props.children}</React.Fragment>;
  }
}

interface Props {
  app: AppManifest;
  phase: SystemPhase | "suspended";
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
 * 应用宿主（FLIP 共享元素转场 + 真状态热保活）：
 * - 前台运行时从图标矩形平滑放大至全屏；
 * - 退回桌面或切换其他应用且处于 keepAlive 池内时，保留同一 React 组件节点仅隐藏（display: none），
 *   通过 AppActiveCtx 与 FocusScope active={false} 隔离焦点、输入与 AI 上下文，彻底避免状态丢失。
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

  const isSuspended = phase === "suspended";
  const isActive = phase === "open" || phase === "launching";
  const scopeActive = !isSuspended && phase !== "closing";

  return (
    <div
      className={`app-host ${app.kind === "web" ? "is-web" : ""} ${isSuspended ? "is-suspended" : ""}`}
      style={isSuspended ? { display: "none" } : undefined}
      aria-hidden={isSuspended || undefined}
    >
      <motion.div
        className="app-host-card"
        style={isSuspended ? undefined : { x, y, scaleX, scaleY, borderRadius, originX: 0, originY: 0 }}
      >
        <motion.div className="app-host-shadow" style={isSuspended ? undefined : { opacity: shadowOpacity }} />
        {app.kind === "react" && Content && (
          <motion.div className="app-host-content" style={isSuspended ? undefined : { opacity: contentOpacity }}>
            <CurrentAppCtx.Provider value={app.id}>
              <AppActiveCtx.Provider value={isActive}>
                <FocusScope id={`app:${app.id}`} active={scopeActive}>
                  <AppErrorBoundary appName={app.name} onExit={exit}>
                    <Content launch={launch} />
                  </AppErrorBoundary>
                </FocusScope>
              </AppActiveCtx.Provider>
            </CurrentAppCtx.Provider>
          </motion.div>
        )}
        {app.kind === "installed" && (
          <motion.div className="app-host-content" style={isSuspended ? undefined : { opacity: contentOpacity }}>
            <CurrentAppCtx.Provider value={app.id}>
              <AppActiveCtx.Provider value={isActive}>
                <AppErrorBoundary appName={app.name} onExit={exit}>
                  <InstalledAppStage app={app} launch={launch} active={scopeActive} onExit={exit} />
                </AppErrorBoundary>
              </AppActiveCtx.Provider>
            </CurrentAppCtx.Provider>
          </motion.div>
        )}
        {!isSuspended && (
          <motion.div
            className="app-host-splash"
            style={{ ["--tint" as string]: app.tint, opacity: splashOpacity }}
          >
            <IconArt app={app} fill />
            {app.kind === "web" && phase === "web" && (
              <div className="app-host-web-hint t-caption">正在打开 {app.name}…</div>
            )}
          </motion.div>
        )}
      </motion.div>
    </div>
  );
};
