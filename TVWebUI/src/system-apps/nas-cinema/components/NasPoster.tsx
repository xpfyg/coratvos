import React, { useRef, useState } from "react";
import { useFocusable, useParallax, type TVScrollMode } from "@cora/sdk";
import type { WebDAVServerConfig } from "../types";
import { ArtworkImg } from "./ArtworkImg";

export interface NasPosterProps {
  id?: string;
  image?: string;
  fallbackImage?: string;
  servers?: WebDAVServerConfig[];
  serverId?: string;
  title: string;
  subtitle?: string;
  aspect?: "poster" | "landscape" | "square";
  progress?: number;
  badge?: string;
  autoFocus?: boolean;
  showTitle?: boolean;
  scroll?: TVScrollMode;
  onSelect?: () => void;
  onLongPress?: () => void;
  onFocus?: () => void;
}

/** NAS 影院海报卡：复用 Cinema Noir .tv-poster 样式，支持 onSelect 与 onLongPress（遥控长按 / 指针长按 / 右键） */
export const NasPoster: React.FC<NasPosterProps> = ({
  id,
  image,
  fallbackImage,
  servers,
  serverId,
  title,
  subtitle,
  aspect = "poster",
  progress,
  badge,
  autoFocus,
  showTitle = true,
  scroll = "center",
  onSelect,
  onLongPress,
  onFocus
}) => {
  const artRef = useRef<HTMLDivElement>(null);
  const holdTimerRef = useRef<number | null>(null);
  const longPressFiredRef = useRef(false);
  const [imgDead, setImgDead] = useState(false);

  const { ref, focused, focusSelf } = useFocusable<HTMLDivElement>({
    id,
    autoFocus,
    scroll,
    aiLabel: title,
    aiRole: "poster",
    onSelect,
    onLongPress,
    onFocus
  });

  useParallax(artRef, focused);

  const clearHold = () => {
    if (holdTimerRef.current !== null) {
      window.clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
    }
  };

  return (
    <div
      ref={ref}
      className={`focusable tv-poster is-${aspect} ${focused ? "is-focused" : ""}`}
      onMouseMove={() => !focused && focusSelf()}
      onPointerDown={() => {
        longPressFiredRef.current = false;
        if (!onLongPress) return;
        clearHold();
        holdTimerRef.current = window.setTimeout(() => {
          holdTimerRef.current = null;
          longPressFiredRef.current = true;
          focusSelf();
          onLongPress();
        }, 550);
      }}
      onPointerUp={clearHold}
      onPointerCancel={clearHold}
      onPointerLeave={clearHold}
      onContextMenu={(e) => {
        if (!onLongPress) return;
        e.preventDefault();
        clearHold();
        focusSelf();
        onLongPress();
      }}
      onClick={() => {
        if (longPressFiredRef.current) {
          longPressFiredRef.current = false;
          return;
        }
        focusSelf();
        onSelect?.();
      }}
    >
      <div className="tv-poster-art" ref={artRef}>
        {(image || fallbackImage) && !imgDead ? (
          <ArtworkImg
            src={image}
            fallbackSrc={fallbackImage}
            servers={servers}
            serverId={serverId}
            alt={title}
            onFinalError={() => setImgDead(true)}
          />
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
