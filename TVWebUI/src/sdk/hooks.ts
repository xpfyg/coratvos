import { useEffect, useLayoutEffect, useRef } from "react";

const useSyncLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;
import { InputRouter, type RawKeyListener } from "../system/input/InputRouter";
import { NativeBridge, type RemoteCommand, type RemoteSyncParams } from "../system/bridge/nativeBridge";
import { AppAIRegistry, type LiveToolHandler } from "../system/ai/AppAIRegistry";
import { useCurrentAppId, useIsAppActive } from "../system/apps/AppHost";

/**
 * 注册返回键处理（栈式，后注册先处理）。
 * handler 返回 false 表示不消费，继续交给下层；返回其他值（含 undefined）视为已消费。
 * 没有任何处理器消费时，系统会退出当前应用回到首页。
 */
export function useBack(handler: () => boolean | void, enabled = true) {
  const appActive = useIsAppActive();
  const active = enabled && appActive;
  const ref = useRef(handler);
  ref.current = handler;
  useSyncLayoutEffect(() => {
    if (!active) return;
    return InputRouter.pushBackHandler(() => ref.current() !== false);
  }, [active]);
}

/** 在焦点引擎之前拦截遥控/键盘指令（例如播放器接管左右快进）。返回 true 表示已消费。 */
export function useRemoteCommand(handler: (cmd: RemoteCommand) => boolean, enabled = true) {
  const appActive = useIsAppActive();
  const active = enabled && appActive;
  const ref = useRef(handler);
  ref.current = handler;
  useSyncLayoutEffect(() => {
    if (!active) return;
    return InputRouter.pushCommandHandler((cmd) => ref.current(cmd));
  }, [active]);
}

/** 声明当前遥控器布局（browse / media / game）及播放元数据，自动同步到手机遥控器 */
export function useRemoteProfile(params: RemoteSyncParams | null) {
  const appActive = useIsAppActive();
  const key = params ? JSON.stringify(params) : "";
  useEffect(() => {
    if (params && appActive) NativeBridge.syncRemoteState(params);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, appActive]);
}

/** 启用游戏输入直通模式（关闭方向键/空格离散拦截，仅保留 ⌘+Esc / F10 呼出菜单） */
export function useInputPassthrough(enabled: boolean) {
  const appActive = useIsAppActive();
  const active = enabled && appActive;
  useEffect(() => {
    if (!active) return;
    InputRouter.setPassthroughMode(true);
    return () => InputRouter.setPassthroughMode(false);
  }, [active]);
}

/** 在输入直通模式下监听原生键盘按压/抬起事件 */
export function useRawKey(handler: RawKeyListener, enabled = true) {
  const appActive = useIsAppActive();
  const active = enabled && appActive;
  const ref = useRef(handler);
  ref.current = handler;
  useEffect(() => {
    if (!active) return;
    return InputRouter.onRawKey((ev) => ref.current(ev));
  }, [active]);
}

/**
 * 向 CoraOS 系统 AI 实时上报当前应用的语义状态快照。
 * 组件卸载时自动清理，无需手动维护。
 */
export function useAIContext(context: Record<string, unknown> | null, appIdOverride?: string) {
  const ctxAppId = useCurrentAppId();
  const appActive = useIsAppActive();
  const appId = appIdOverride || ctxAppId;
  const serialized = context ? JSON.stringify(context) : "";
  useEffect(() => {
    if (!appId) return;
    if (!appActive && !appIdOverride) {
      AppAIRegistry.setLiveContext(appId, null);
      return;
    }
    AppAIRegistry.setLiveContext(appId, context);
    return () => {
      AppAIRegistry.setLiveContext(appId, null);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [appId, appActive, appIdOverride, serialized]);
}

/**
 * 在已挂载的应用组件内注册 AI 可直接调用的交互动作（与 manifest.ai.tools 对应）。
 * 后台保活挂起期间自动暂停注册，恢复前台时自动重新接管。
 */
export function useAIAction(toolName: string, handler: LiveToolHandler, appIdOverride?: string) {
  const ctxAppId = useCurrentAppId();
  const appActive = useIsAppActive();
  const appId = appIdOverride || ctxAppId;
  const ref = useRef(handler);
  ref.current = handler;
  useEffect(() => {
    if (!appId || !toolName) return;
    if (!appActive && !appIdOverride) return;
    return AppAIRegistry.registerLiveHandler(appId, toolName, (args) => ref.current(args));
  }, [appId, appActive, appIdOverride, toolName]);
}
