import React, { useCallback, useState } from "react";
import { motion } from "motion/react";
import { FocusScope } from "../system/focus/react";
import { AppActiveProvider, useCurrentAppId, useIsAppActive } from "../system/apps/AppHost";
import { ease } from "../system/motion/tokens";
import { useBack } from "./hooks";

export interface TVRouteBase {
  key: string;
}

export interface NavigationStackController<R extends TVRouteBase> {
  stack: R[];
  current: R;
  depth: number;
  canPop: boolean;
  push: (route: R) => void;
  pop: () => boolean;
  replace: (route: R) => void;
  reset: (route: R) => void;
}

/**
 * 标准 tvOS 页面路由栈控制器：
 * 支持入栈、出栈、替换与重置，配合 `<TVNavigationStack>` 自动保持历史页面 DOM、滚动条与焦点记忆。
 */
export function useNavigationStack<R extends TVRouteBase>(initialRoute: R): NavigationStackController<R> {
  const [stack, setStack] = useState<R[]>([initialRoute]);

  const push = useCallback((route: R) => {
    setStack((prev) => [...prev, route]);
  }, []);

  const pop = useCallback(() => {
    let popped = false;
    setStack((prev) => {
      if (prev.length <= 1) return prev;
      popped = true;
      return prev.slice(0, -1);
    });
    return popped;
  }, []);

  const replace = useCallback((route: R) => {
    setStack((prev) => [...prev.slice(0, -1), route]);
  }, []);

  const reset = useCallback((route: R) => {
    setStack([route]);
  }, []);

  return {
    stack,
    current: stack[stack.length - 1] ?? initialRoute,
    depth: stack.length,
    canPop: stack.length > 1,
    push,
    pop,
    replace,
    reset
  };
}

interface StackProps<R extends TVRouteBase> {
  stack: R[];
  onPop: () => void;
  renderScreen: (route: R, index: number, meta: { isTop: boolean; pop: () => void }) => React.ReactNode;
  className?: string;
}

/**
 * `<TVNavigationStack>` —— 带 FocusScope 隔离、下层 DOM/滚动条保活与返回键自动出栈的 tvOS 页面栈容器。
 * 下层页面退居后台时仅隐藏（visibility: hidden），出栈返回时 100% 瞬时恢复原滚动位置与原获焦元素。
 */
export function TVNavigationStack<R extends TVRouteBase>({
  stack,
  onPop,
  renderScreen,
  className
}: StackProps<R>): React.ReactElement {
  const appId = useCurrentAppId() || "app";
  const appActive = useIsAppActive();

  useBack(() => {
    if (stack.length > 1) {
      onPop();
      return true;
    }
    return false;
  }, stack.length > 1);

  return (
    <div className={`tv-nav-stack ${className || ""}`}>
      {stack.map((route, index) => {
        const isTop = index === stack.length - 1;
        return (
          <motion.div
            key={`${index}:${route.key}`}
            className={`tv-nav-layer ${isTop ? "is-top" : "is-under"}`}
            initial={index === 0 ? false : { opacity: 0, y: 8 }}
            animate={isTop ? { opacity: 1, y: 0 } : { opacity: 0, y: 0 }}
            transition={{ duration: 0.24, ease: ease.out }}
            style={{
              position: "absolute",
              inset: 0,
              zIndex: index + 1,
              visibility: isTop ? "visible" : "hidden",
              pointerEvents: isTop ? "auto" : "none"
            }}
            aria-hidden={!isTop || undefined}
          >
            <AppActiveProvider value={isTop && appActive}>
              <FocusScope id={`nav:${appId}:${index}:${route.key}`} active={isTop && appActive}>
                {renderScreen(route, index, { isTop, pop: onPop })}
              </FocusScope>
            </AppActiveProvider>
          </motion.div>
        );
      })}
    </div>
  );
}
