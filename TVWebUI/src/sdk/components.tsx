import React, { useRef } from "react";
import { AnimatePresence, motion } from "motion/react";
import { Focusable, FocusGroup, FocusScope, useFocusable } from "../system/focus/react";
import { useParallax } from "../system/motion/useParallax";
import { ease, spring } from "../system/motion/tokens";
import { useBack } from "./hooks";
import "./components.css";

// ---------------- TVButton ----------------
interface TVButtonProps {
  icon?: React.ReactNode;
  children?: React.ReactNode;
  variant?: "glass" | "plain";
  size?: "md" | "lg";
  active?: boolean;
  autoFocus?: boolean;
  id?: string;
  disabled?: boolean;
  aiLabel?: string;
  scrollIntoView?: boolean | ScrollIntoViewOptions;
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

// ---------------- Poster ----------------
interface PosterProps {
  id?: string;
  image?: string;
  title: string;
  subtitle?: string;
  aspect?: "poster" | "landscape";
  progress?: number;
  badge?: string;
  autoFocus?: boolean;
  showTitle?: boolean;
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
  ...opts
}) => {
  const artRef = useRef<HTMLDivElement>(null);
  const { ref, focused, focusSelf } = useFocusable<HTMLDivElement>({
    ...opts,
    aiLabel: title,
    aiRole: "poster",
    scrollIntoView: { behavior: "smooth", block: "center", inline: "nearest" }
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

export const Sheet: React.FC<SheetProps> = ({ id, open, onClose, title, subtitle, children, size = "auto" }) => (
  <AnimatePresence>
    {open && (
      <SheetBody key={id} id={id} onClose={onClose} title={title} subtitle={subtitle} size={size}>
        {children}
      </SheetBody>
    )}
  </AnimatePresence>
);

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
        <div className="tv-sheet-body">{children}</div>
      </motion.div>
    </FocusScope>
  );
};

// ---------------- Transition（页面切换） ----------------
export const PageTransition: React.FC<{ id: string; children: React.ReactNode; className?: string }> = ({
  id,
  children,
  className
}) => (
  <AnimatePresence mode="wait">
    <motion.div
      key={id}
      className={className}
      style={{ position: "absolute", inset: 0 }}
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -4 }}
      transition={{ duration: 0.32, ease: ease.out }}
    >
      {children}
    </motion.div>
  </AnimatePresence>
);

// ---------------- ProgressBar ----------------
export const ProgressBar: React.FC<{ value: number; className?: string }> = ({ value, className }) => (
  <div className={`tv-progress ${className || ""}`}>
    <div style={{ width: `${Math.max(0, Math.min(100, value * 100))}%` }} />
  </div>
);
