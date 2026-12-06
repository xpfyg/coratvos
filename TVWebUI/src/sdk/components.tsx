import React, { useEffect, useLayoutEffect, useRef } from "react";
import { AnimatePresence, motion } from "motion/react";
import { Check, ChevronRight } from "lucide-react";
import { Focusable, FocusGroup, FocusScope, useFocusable, type TVScrollMode } from "../system/focus/react";
import { InputRouter } from "../system/input/InputRouter";
import { useParallax } from "../system/motion/useParallax";
import { ease, spring } from "../system/motion/tokens";
import { NativeBridge } from "../system/bridge/nativeBridge";
import { useBack } from "./hooks";
import "./components.css";

const useSyncLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;

// ---------------- TVScrollView ----------------
interface TVScrollViewProps extends React.HTMLAttributes<HTMLDivElement> {
  direction?: "vertical" | "horizontal";
  maskTop?: boolean;
  children: React.ReactNode;
}

export const TVScrollView = React.forwardRef<HTMLDivElement, TVScrollViewProps>(
  ({ direction = "vertical", maskTop = false, className, children, ...rest }, ref) => (
    <div
      ref={ref}
      className={`tv-scroll is-${direction} ${maskTop ? "has-mask-top" : ""} ${className || ""}`}
      {...rest}
    >
      {children}
    </div>
  )
);
TVScrollView.displayName = "TVScrollView";

// ---------------- TVButton ----------------
export interface TVButtonProps {
  icon?: React.ReactNode;
  children?: React.ReactNode;
  variant?: "glass" | "plain" | "solid";
  size?: "md" | "lg";
  active?: boolean;
  autoFocus?: boolean;
  id?: string;
  disabled?: boolean;
  aiLabel?: string;
  scroll?: TVScrollMode;
  onSelect?: () => void;
  onFocus?: () => void;
  className?: string;
}

export const TVButton: React.FC<TVButtonProps> = ({
  icon,
  children,
  variant = "glass",
  size = "md",
  active,
  className,
  ...opts
}) => (
  <Focusable
    as="button"
    aiRole="button"
    className={`tv-btn tv-btn-${variant} tv-btn-${size} ${active ? "is-active" : ""} ${className || ""}`}
    {...opts}
  >
    {icon && <span className="tv-btn-icon">{icon}</span>}
    {children && <span>{children}</span>}
  </Focusable>
);

// ---------------- TVTabs ----------------
export interface TVTabItem<T extends string = string> {
  id: T;
  label: string;
  icon?: React.ReactNode;
  badge?: string | number;
}

interface TVTabsProps<T extends string> {
  id: string;
  items: ReadonlyArray<TVTabItem<T>>;
  value: T;
  onChange: (id: T) => void;
  variant?: "pill" | "glass";
  scroll?: TVScrollMode;
  className?: string;
}

export function TVTabs<T extends string>({
  id,
  items,
  value,
  onChange,
  variant = "pill",
  scroll = "auto",
  className
}: TVTabsProps<T>): React.ReactElement {
  return (
    <FocusGroup id={id} className={`tv-tabs is-${variant} ${className || ""}`}>
      {items.map((item) => (
        <TVButton
          key={item.id}
          variant={variant === "pill" ? "plain" : "glass"}
          active={value === item.id}
          icon={item.icon}
          scroll={scroll}
          aiLabel={item.label}
          onSelect={() => onChange(item.id)}
        >
          {item.label}
          {item.badge !== undefined && item.badge !== "" ? ` (${item.badge})` : ""}
        </TVButton>
      ))}
    </FocusGroup>
  );
}

// ---------------- Poster ----------------
export interface PosterProps {
  id?: string;
  image?: string;
  title: string;
  subtitle?: string;
  aspect?: "poster" | "landscape" | "square";
  progress?: number;
  badge?: string;
  autoFocus?: boolean;
  showTitle?: boolean;
  scroll?: TVScrollMode;
  onSelect?: () => void;
  onFocus?: () => void;
}

/** 海报卡：焦点时放大 + 视差倾斜 + 镜面高光；标题仅在焦点时高亮 */
export const Poster: React.FC<PosterProps> = ({
  image,
  title,
  subtitle,
  aspect = "poster",
  progress,
  badge,
  showTitle = true,
  scroll = "center",
  ...opts
}) => {
  const artRef = useRef<HTMLDivElement>(null);
  const { ref, focused, focusSelf } = useFocusable<HTMLDivElement>({
    ...opts,
    scroll,
    aiLabel: title,
    aiRole: "poster"
  });
  useParallax(artRef, focused);
  return (
    <div
      ref={ref}
      className={`focusable tv-poster is-${aspect} ${focused ? "is-focused" : ""}`}
      onMouseMove={() => !focused && focusSelf()}
      onClick={() => {
        focusSelf();
        opts.onSelect?.();
      }}
    >
      <div className="tv-poster-art" ref={artRef}>
        {image ? (
          <img src={image} alt={title} loading="lazy" draggable={false} />
        ) : (
          <div className="tv-poster-fallback t-caption">{title}</div>
        )}
        {badge && <span className="tv-poster-badge t-footnote">{badge}</span>}
        {progress !== undefined && progress > 0.01 && (
          <div className="tv-poster-progress">
            <div style={{ width: `${Math.min(100, progress * 100)}%` }} />
          </div>
        )}
        <div className="specular" />
      </div>
      {showTitle && (
        <div className="tv-poster-caption">
          <div className="tv-poster-title t-caption t-ellipsis">{title}</div>
          {subtitle && <div className="tv-poster-sub t-footnote t-ellipsis">{subtitle}</div>}
        </div>
      )}
    </div>
  );
};

// ---------------- Shelf（横向内容行） ----------------
interface ShelfProps {
  id: string;
  title?: string;
  children: React.ReactNode;
  className?: string;
}

export const Shelf: React.FC<ShelfProps> = ({ id, title, children, className }) => (
  <section className={`tv-shelf ${className || ""}`}>
    {title && <h2 className="tv-shelf-title t-headline">{title}</h2>}
    <FocusGroup id={id} className="tv-shelf-row">
      {children}
    </FocusGroup>
  </section>
);

// ---------------- PosterGrid（标准海报网格） ----------------
interface PosterGridProps {
  id: string;
  columns?: 4 | 5 | 6;
  children: React.ReactNode;
  className?: string;
}

export const PosterGrid: React.FC<PosterGridProps> = ({ id, columns = 6, children, className }) => (
  <FocusGroup id={id} className={`tv-poster-grid is-cols-${columns} ${className || ""}`}>
    {children}
  </FocusGroup>
);

// ---------------- TVCard（通用非海报可聚焦卡片） ----------------
export interface TVCardProps {
  id?: string;
  variant?: "surface" | "glass" | "media";
  padding?: "none" | "sm" | "md";
  aiLabel: string;
  autoFocus?: boolean;
  disabled?: boolean;
  active?: boolean;
  scroll?: TVScrollMode;
  onSelect?: () => void;
  onFocus?: () => void;
  className?: string;
  children: React.ReactNode | ((state: { focused: boolean }) => React.ReactNode);
}

export const TVCard: React.FC<TVCardProps> = ({
  variant = "surface",
  padding = "md",
  active,
  className,
  children,
  scroll = "auto",
  ...opts
}) => (
  <Focusable
    as="button"
    aiRole="card"
    scroll={scroll}
    className={`tv-card is-${variant} is-pad-${padding} ${active ? "is-active" : ""} ${className || ""}`}
    {...opts}
  >
    {children}
  </Focusable>
);

// ---------------- TVTextField（标准十尺遥控输入框） ----------------
export interface TVTextFieldProps {
  id?: string;
  label?: string;
  subtitle?: string;
  value: string;
  onChange: (v: string) => void;
  onSubmit?: (v: string) => void;
  placeholder?: string;
  type?: string;
  icon?: React.ReactNode;
  layout?: "stacked" | "inline";
  wide?: boolean;
  autoFocus?: boolean;
  scroll?: TVScrollMode;
  aiLabel?: string;
  className?: string;
}

export const TVTextField: React.FC<TVTextFieldProps> = ({
  id,
  label,
  subtitle,
  value,
  onChange,
  onSubmit,
  placeholder,
  type = "text",
  icon,
  layout = "stacked",
  wide,
  autoFocus,
  scroll = "auto",
  aiLabel,
  className
}) => {
  const inputRef = useRef<HTMLInputElement>(null);
  const resolvedLabel = aiLabel || label || placeholder || "文本输入框";
  const { ref, focused, focusSelf } = useFocusable<HTMLLabelElement>({
    id,
    autoFocus,
    scroll,
    aiLabel: resolvedLabel,
    aiRole: "input",
    onSelect: () => {
      const inp = inputRef.current;
      if (!inp) return;
      inp.focus();
    }
  });

  if (layout === "inline") {
    return (
      <label
        ref={ref}
        className={`focusable tv-row tv-input-row ${focused ? "is-focused" : ""} ${className || ""}`}
        onClick={() => {
          focusSelf();
          inputRef.current?.focus();
        }}
        onMouseMove={() => !focused && focusSelf()}
      >
        <span className="tv-row-left">
          {icon && <span className="tv-row-icon">{icon}</span>}
          <span className="tv-row-text">
            {label && <span className="tv-row-title">{label}</span>}
            {subtitle && <span className="tv-row-sub">{subtitle}</span>}
          </span>
        </span>
        <span className="tv-row-right">
          <input
            ref={inputRef}
            className="tv-field-input is-inline"
            type={type}
            value={value}
            placeholder={placeholder}
            data-cora-label={resolvedLabel}
            onChange={(e) => onChange(e.target.value)}
            onFocus={focusSelf}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                onSubmit?.(e.currentTarget.value);
                e.currentTarget.blur();
              }
            }}
          />
        </span>
      </label>
    );
  }

  return (
    <label
      ref={ref}
      className={`focusable tv-field ${wide ? "is-wide" : ""} ${focused ? "is-focused" : ""} ${className || ""}`}
      onClick={() => {
        focusSelf();
        inputRef.current?.focus();
      }}
      onMouseMove={() => !focused && focusSelf()}
    >
      {label && <span className="tv-field-label t-footnote">{label}</span>}
      <div className="tv-field-control">
        {icon && <span className="tv-field-icon">{icon}</span>}
        <input
          ref={inputRef}
          className="tv-field-input"
          type={type}
          value={value}
          placeholder={placeholder}
          data-cora-label={resolvedLabel}
          onChange={(e) => onChange(e.target.value)}
          onFocus={focusSelf}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              onSubmit?.(e.currentTarget.value);
              e.currentTarget.blur();
            }
          }}
        />
      </div>
    </label>
  );
};

// ---------------- Apple tvOS 分组列表控件 ----------------
export const TVSection: React.FC<{
  title?: string;
  footer?: string;
  children: React.ReactNode;
  className?: string;
}> = ({ title, footer, children, className }) => (
  <div className={`tv-section-wrap ${className || ""}`}>
    {title && <div className="tv-section-header">{title}</div>}
    <div className="tv-section">{children}</div>
    {footer && <div className="tv-section-footer">{footer}</div>}
  </div>
);

export const TVListRow: React.FC<{
  title: string;
  subtitle?: string;
  value?: string;
  icon?: React.ReactNode;
  chevron?: boolean;
  checked?: boolean;
  tone?: "normal" | "primary" | "destructive";
  disabled?: boolean;
  autoFocus?: boolean;
  scroll?: TVScrollMode;
  aiLabel?: string;
  onSelect: () => void;
}> = ({
  title,
  subtitle,
  value,
  icon,
  chevron,
  checked,
  tone = "normal",
  disabled,
  autoFocus,
  scroll = "auto",
  aiLabel,
  onSelect
}) => {
  const { ref, focused, focusSelf } = useFocusable<HTMLButtonElement>({
    autoFocus,
    disabled,
    scroll,
    aiLabel: aiLabel || title,
    aiRole: "button",
    onSelect
  });

  const toneCls = tone === "destructive" ? "is-destructive" : tone === "primary" ? "is-primary" : "";

  return (
    <button
      ref={ref}
      type="button"
      disabled={disabled}
      className={`focusable tv-row ${toneCls} ${focused ? "is-focused" : ""} ${disabled ? "is-disabled" : ""}`}
      onMouseMove={() => !focused && !disabled && focusSelf()}
      onClick={() => !disabled && onSelect()}
    >
      <span className="tv-row-left">
        {icon && <span className="tv-row-icon">{icon}</span>}
        <span className="tv-row-text">
          <span className="tv-row-title">{title}</span>
          {subtitle && <span className="tv-row-sub">{subtitle}</span>}
        </span>
      </span>
      <span className="tv-row-right">
        {value && <span className="tv-row-value">{value}</span>}
        {checked && <Check className="tv-row-check" />}
        {chevron && <ChevronRight className="tv-row-chevron" />}
      </span>
    </button>
  );
};

export const TVToggleRow: React.FC<{
  title: string;
  subtitle?: string;
  icon?: React.ReactNode;
  checked: boolean;
  disabled?: boolean;
  autoFocus?: boolean;
  scroll?: TVScrollMode;
  onToggle: () => void;
}> = ({ title, subtitle, icon, checked, disabled, autoFocus, scroll = "auto", onToggle }) => {
  const triggerToggle = () => {
    if (disabled) return;
    NativeBridge.sound(checked ? "toggle_off" : "toggle_on");
    onToggle();
  };

  const { ref, focused, focusSelf } = useFocusable<HTMLButtonElement>({
    autoFocus,
    disabled,
    scroll,
    aiLabel: `${title} (${checked ? "已开启" : "已关闭"})`,
    aiRole: "switch",
    onSelect: triggerToggle
  });

  return (
    <button
      ref={ref}
      type="button"
      disabled={disabled}
      className={`focusable tv-row ${focused ? "is-focused" : ""} ${disabled ? "is-disabled" : ""}`}
      onMouseMove={() => !focused && !disabled && focusSelf()}
      onClick={triggerToggle}
    >
      <span className="tv-row-left">
        {icon && <span className="tv-row-icon">{icon}</span>}
        <span className="tv-row-text">
          <span className="tv-row-title">{title}</span>
          {subtitle && <span className="tv-row-sub">{subtitle}</span>}
        </span>
      </span>
      <span className="tv-row-right">
        <span className={`tv-switch ${checked ? "is-on" : ""}`} aria-hidden>
          <span className="tv-switch-thumb" />
        </span>
      </span>
    </button>
  );
};

export function TVCycleRow<T>({
  title,
  subtitle,
  icon,
  options,
  value,
  onChange,
  match = (a, b) => a === b,
  autoFocus,
  scroll = "auto"
}: {
  title: string;
  subtitle?: string;
  icon?: React.ReactNode;
  options: ReadonlyArray<{ value: T; label: string }>;
  value: T;
  onChange: (next: T) => void;
  match?: (a: T, b: T) => boolean;
  autoFocus?: boolean;
  scroll?: TVScrollMode;
}): React.ReactElement {
  const curIdx = Math.max(0, options.findIndex((o) => match(o.value, value)));
  const current = options[curIdx] || options[0];

  const cycleNext = (delta: 1 | -1 = 1) => {
    if (options.length === 0) return;
    const nextIdx = (curIdx + delta + options.length) % options.length;
    NativeBridge.sound("select");
    onChange(options[nextIdx].value);
  };

  const { ref, focused, focusSelf } = useFocusable<HTMLButtonElement>({
    autoFocus,
    scroll,
    aiLabel: `${title}: ${current?.label || ""}`,
    aiRole: "button",
    onSelect: () => cycleNext(1)
  });

  return (
    <button
      ref={ref}
      type="button"
      className={`focusable tv-row ${focused ? "is-focused" : ""}`}
      onMouseMove={() => !focused && focusSelf()}
      onClick={() => cycleNext(1)}
    >
      <span className="tv-row-left">
        {icon && <span className="tv-row-icon">{icon}</span>}
        <span className="tv-row-text">
          <span className="tv-row-title">{title}</span>
          {subtitle && <span className="tv-row-sub">{subtitle}</span>}
        </span>
      </span>
      <span className="tv-row-right">
        <span className="tv-row-value">{current?.label || "—"}</span>
        <ChevronRight className="tv-row-chevron" />
      </span>
    </button>
  );
}

// ---------------- Sheet（底部升起） ----------------
interface SheetProps {
  id: string;
  open: boolean;
  onClose: () => void;
  title?: React.ReactNode;
  subtitle?: React.ReactNode;
  children: React.ReactNode;
  size?: "auto" | "tall";
}

export const Sheet: React.FC<SheetProps> = ({ id, open, onClose, title, subtitle, children, size = "auto" }) => {
  useSyncLayoutEffect(() => {
    if (!open) return;
    return InputRouter.pushModalOverlay("sheet");
  }, [open]);

  return (
    <AnimatePresence>
      {open && (
        <SheetBody key={id} id={id} onClose={onClose} title={title} subtitle={subtitle} size={size}>
          {children}
        </SheetBody>
      )}
    </AnimatePresence>
  );
};

const SheetBody: React.FC<Omit<SheetProps, "open">> = ({ id, onClose, title, subtitle, children, size }) => {
  useBack(() => {
    onClose();
  });
  return (
    <FocusScope id={`sheet:${id}`}>
      <motion.div
        className="tv-sheet-backdrop"
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        transition={{ duration: 0.28, ease: ease.out }}
        onClick={onClose}
      />
      <motion.div
        className={`tv-sheet glass-thick is-${size}`}
        initial={{ y: "100%", opacity: 0.6 }}
        animate={{ y: 0, opacity: 1 }}
        exit={{ y: "100%", opacity: 0.6 }}
        transition={spring.sheet}
      >
        {(title || subtitle) && (
          <header className="tv-sheet-head">
            {title && <div className="t-title3">{title}</div>}
            {subtitle && <div className="t-caption t-secondary">{subtitle}</div>}
          </header>
        )}
        <TVScrollView className="tv-sheet-body">{children}</TVScrollView>
      </motion.div>
    </FocusScope>
  );
};

// ---------------- ProgressBar ----------------
export const ProgressBar: React.FC<{ value: number; className?: string }> = ({ value, className }) => (
  <div className={`tv-progress ${className || ""}`}>
    <div style={{ width: `${Math.max(0, Math.min(100, value * 100))}%` }} />
  </div>
);
