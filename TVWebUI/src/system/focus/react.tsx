import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useSyncExternalStore
} from "react";
import { FocusEngine, type Direction, type FocusHandlers } from "./FocusEngine";
import { scrollElementIntoView, type TVScrollMode } from "./scroll";

export type { TVScrollMode } from "./scroll";

const ScopeCtx = createContext<string[]>([]);
const GroupCtx = createContext<string | undefined>(undefined);

// ---------------- FocusScope ----------------
interface ScopeProps {
  id: string;
  /** false 时只建立上下文、不入栈（例如预渲染但未激活的界面） */
  active?: boolean;
  children: React.ReactNode;
}

/** 互斥焦点作用域：挂载时入栈（成为唯一可聚焦区域），卸载时出栈并恢复之前的焦点 */
export const FocusScope: React.FC<ScopeProps> = ({ id, active = true, children }) => {
  const parent = useContext(ScopeCtx);
  const chain = useMemo(() => [...parent, id], [parent, id]);
  useLayoutEffect(() => {
    if (!active) return;
    FocusEngine.pushScope(id);
    return () => FocusEngine.popScope(id);
  }, [id, active]);
  return <ScopeCtx.Provider value={chain}>{children}</ScopeCtx.Provider>;
};

// ---------------- FocusGroup ----------------
interface GroupProps extends React.HTMLAttributes<HTMLDivElement> {
  id: string;
  /** 从组外进入时恢复上次焦点 */
  rememberLast?: boolean;
  as?: keyof JSX.IntrinsicElements;
}

export const FocusGroup: React.FC<GroupProps> = ({ id, rememberLast = true, as = "div", children, ...rest }) => {
  const scopes = useContext(ScopeCtx);
  const scopedId = useMemo(() => (scopes.length > 0 ? `${scopes.join("/")}::${id}` : id), [scopes, id]);

  useLayoutEffect(() => {
    FocusEngine.registerGroup(scopedId, rememberLast);
    return () => FocusEngine.unregisterGroup(scopedId);
  }, [scopedId, rememberLast]);
  const Tag = as as React.ElementType;
  return (
    <GroupCtx.Provider value={scopedId}>
      <Tag data-focus-group={id} {...rest}>
        {children}
      </Tag>
    </GroupCtx.Provider>
  );
};

// ---------------- useFocusable ----------------
export interface FocusableOptions extends FocusHandlers {
  id?: string;
  autoFocus?: boolean;
  disabled?: boolean;
  aiLabel?: string;
  aiRole?: string;
  /** 获得焦点时的视口滚动策略（默认 "auto"：智能居中与顶部吸顶，仅滚动可滚动容器） */
  scroll?: TVScrollMode;
}

export function useIsFocused(id: string) {
  return useSyncExternalStore(
    FocusEngine.subscribe,
    () => FocusEngine.getFocused() === id,
    () => false
  );
}

export function useFocusable<T extends HTMLElement = HTMLDivElement>(opts: FocusableOptions = {}) {
  const scopes = useContext(ScopeCtx);
  const group = useContext(GroupCtx);
  const idRef = useRef<string>(opts.id || FocusEngine.nextId());
  const id = opts.id || idRef.current;
  const elRef = useRef<T | null>(null);
  const handlersRef = useRef<FocusableOptions>({});
  handlersRef.current = opts;

  const stableHandlers = useMemo<FocusHandlers>(
    () => ({
      onSelect: () => handlersRef.current.onSelect?.(),
      onLongPress: () => handlersRef.current.onLongPress?.(),
      onNav: (dir: Direction) => handlersRef.current.onNav?.(dir) ?? false,
      onFocus: () => {
        handlersRef.current.onFocus?.();
        scrollElementIntoView(elRef.current, handlersRef.current.scroll ?? "auto");
      },
      onBlur: () => handlersRef.current.onBlur?.()
    }),
    []
  );

  useLayoutEffect(() => {
    FocusEngine.register({
      id,
      el: elRef.current,
      scopes,
      group,
      autoFocus: opts.autoFocus,
      disabled: opts.disabled,
      aiLabel: opts.aiLabel,
      aiRole: opts.aiRole,
      handlers: stableHandlers
    });
    return () => FocusEngine.unregister(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, scopes, group, stableHandlers]);

  useEffect(() => {
    FocusEngine.update(id, {
      disabled: opts.disabled,
      autoFocus: opts.autoFocus,
      aiLabel: opts.aiLabel,
      aiRole: opts.aiRole
    });
  }, [id, opts.disabled, opts.autoFocus, opts.aiLabel, opts.aiRole]);

  const ref = useCallback(
    (el: T | null) => {
      elRef.current = el;
      FocusEngine.update(id, { el });
    },
    [id]
  );

  const focused = useIsFocused(id);

  // 边界回弹
  useEffect(() => {
    return FocusEngine.onNudge((nid, dir) => {
      if (nid !== id || !elRef.current) return;
      const d = 12;
      const [x, y] =
        dir === "left" ? [-d, 0] : dir === "right" ? [d, 0] : dir === "up" ? [0, -d] : [0, d];
      elRef.current.animate(
        [
          { translate: "0 0" },
          { translate: `${x}px ${y}px`, offset: 0.35 },
          { translate: "0 0" }
        ],
        { duration: 320, easing: "cubic-bezier(0.2, 0.9, 0.25, 1)" }
      );
    });
  }, [id]);

  const focusSelf = useCallback(() => FocusEngine.setFocus(id), [id]);

  return { id, ref, focused, focusSelf, elRef };
}

// ---------------- <Focusable> ----------------
interface FocusableProps extends FocusableOptions {
  as?: keyof JSX.IntrinsicElements;
  className?: string;
  style?: React.CSSProperties;
  children: React.ReactNode | ((state: { focused: boolean }) => React.ReactNode);
  /** 鼠标悬停是否抢焦点（默认 true） */
  hoverFocus?: boolean;
}

export const Focusable: React.FC<FocusableProps> = ({
  as = "div",
  className,
  style,
  children,
  hoverFocus = true,
  ...opts
}) => {
  const { ref, focused, focusSelf } = useFocusable<HTMLElement>(opts);
  const Tag = as as React.ElementType;
  return (
    <Tag
      ref={ref}
      className={`focusable ${focused ? "is-focused" : ""} ${className || ""}`}
      style={style}
      data-focused={focused || undefined}
      onMouseMove={hoverFocus ? () => !focused && focusSelf() : undefined}
      onClick={() => {
        focusSelf();
        opts.onSelect?.();
      }}
    >
      {typeof children === "function" ? children({ focused }) : children}
    </Tag>
  );
};
