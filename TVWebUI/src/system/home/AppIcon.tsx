import React, { useEffect, useRef } from "react";
import type { AppManifest } from "../apps/types";
import { Focusable } from "../focus/react";
import { useParallax } from "../motion/useParallax";
import { useSystem } from "../apps/AppManager";
import { preloadApp } from "../apps/preload";

/** 图标画面（分层），也用于启动闪屏（fill 模式铺满） */
export const IconArt: React.FC<{ app: AppManifest; fill?: boolean }> = ({ app, fill }) => (
  <div className={`icon-art ${fill ? "is-fill" : ""}`}>
    {app.icon.layers.map((l, i) => (
      <img
        key={i}
        className="icon-layer"
        src={l.src}
        alt=""
        draggable={false}
        style={{ ["--depth" as string]: l.depth }}
      />
    ))}
  </div>
);

interface Props {
  app: AppManifest;
  onFocus?: () => void;
  onSelect: () => void;
}

/**
 * 5:3 分层视差图标。焦点时：放大 1.12、抬升阴影、随遥控器手指倾斜、
 * 各图层按深度位移、镜面高光跟随，名称从下方淡入。
 */
export const AppIcon: React.FC<Props> = ({ app, onFocus, onSelect }) => {
  const artRef = useRef<HTMLDivElement>(null);
  const { registerIcon } = useSystem();

  useEffect(() => {
    registerIcon(app.id, artRef.current);
    return () => registerIcon(app.id, null);
  }, [app.id, registerIcon]);

  return (
    <Focusable
      className="app-icon-cell"
      aiLabel={app.name}
      aiRole="app-icon"
      onFocus={() => {
        if (app.kind === "react") void preloadApp(app);
        onFocus?.();
      }}
      onSelect={onSelect}
      id={`icon:${app.id}`}
    >
      {({ focused }) => <AppIconInner app={app} focused={focused} artRef={artRef} />}
    </Focusable>
  );
};

const AppIconInner: React.FC<{
  app: AppManifest;
  focused: boolean;
  artRef: React.RefObject<HTMLDivElement>;
}> = ({ app, focused, artRef }) => {
  useParallax(artRef, focused);
  return (
    <>
      <div className="app-icon" ref={artRef}>
        <IconArt app={app} />
        <div className="specular" />
      </div>
      <div className="app-icon-label t-caption">{app.name}</div>
    </>
  );
};
