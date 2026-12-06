import React, { useEffect, useRef } from "react";
import { motion } from "motion/react";
import { Folder, Lock, X } from "lucide-react";
import type { HomeFolderItem } from "../apps/appLayout";
import type { AppManifest } from "../apps/types";
import type { Direction } from "../focus/FocusEngine";
import { Focusable } from "../focus/react";
import { useParallax } from "../motion/useParallax";
import { spring } from "../motion/tokens";
import { useSystem } from "../apps/AppManager";
import { preloadApp } from "../apps/preload";
import { useI18n } from "../i18n";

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
  index?: number;
  editing?: boolean;
  dragging?: boolean;
  onFocus?: () => void;
  onSelect: () => void;
  onLongPress?: () => void;
  onNav?: (dir: Direction) => boolean;
  onRequestUninstall?: (app: AppManifest) => void;
  onDragStartApp?: (app: AppManifest) => void;
  onDragEndApp?: () => void;
  onDropOnApp?: (targetApp: AppManifest) => void;
}

/**
 * 5:3 分层视差图标：
 * - 正常态：焦点放大 1.12、抬升阴影、随遥控器手指倾斜、名称从下方淡入。
 * - 编辑态（Jiggle Mode）：轻柔抖动、支持方向键与鼠标拖拽换位、外部应用显示卸载角标。
 */
export const AppIcon: React.FC<Props> = ({
  app,
  index = 0,
  editing = false,
  dragging = false,
  onFocus,
  onSelect,
  onLongPress,
  onNav,
  onRequestUninstall,
  onDragStartApp,
  onDragEndApp,
  onDropOnApp
}) => {
  const artRef = useRef<HTMLDivElement>(null);
  const { registerIcon } = useSystem();
  const { t } = useI18n();
  const isSystem = app.tier === "system";

  useEffect(() => {
    registerIcon(app.id, artRef.current);
    return () => registerIcon(app.id, null);
  }, [app.id, registerIcon]);

  return (
    <motion.div
      layout
      transition={spring.move}
      className={`app-icon-motion ${editing ? "is-jiggling" : ""} ${dragging ? "is-dragging" : ""}`}
      style={{ ["--jiggle-delay" as string]: `${-(index % 5) * 0.06}s` }}
    >
      <div
        draggable={editing}
        onDragStart={(e) => {
          if (!editing) return;
          e.dataTransfer.effectAllowed = "move";
          e.dataTransfer.setData("text/plain", app.id);
          onDragStartApp?.(app);
        }}
        onDragEnd={() => onDragEndApp?.()}
        onDragOver={(e) => {
          if (!editing) return;
          e.preventDefault();
        }}
        onDrop={(e) => {
          if (!editing) return;
          e.preventDefault();
          onDropOnApp?.(app);
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          onLongPress?.();
        }}
      >
        <Focusable
          className={`app-icon-cell ${editing ? "is-editing" : ""}`}
          aiLabel={app.name}
          aiRole="app-icon"
          onFocus={() => {
            if (!editing && app.kind === "react") void preloadApp(app);
            onFocus?.();
          }}
          onSelect={onSelect}
          onLongPress={onLongPress}
          onNav={onNav}
          id={`icon:${app.id}`}
        >
          {({ focused }) => (
            <>
              <AppIconInner app={app} focused={focused} editing={editing} artRef={artRef} />
              {editing && (
                isSystem ? (
                  <span className="app-edit-badge is-locked" title={t("home.iconLockedTitle")} aria-hidden>
                    <Lock size="0.8em" />
                  </span>
                ) : (
                  <button
                    type="button"
                    className="app-edit-badge is-delete"
                    title={t("home.iconDeleteTitle", { name: app.name })}
                    onClick={(e) => {
                      e.stopPropagation();
                      onRequestUninstall?.(app);
                    }}
                  >
                    <X size="0.9em" strokeWidth={2.6} />
                  </button>
                )
              )}
            </>
          )}
        </Focusable>
      </div>
    </motion.div>
  );
};

const AppIconInner: React.FC<{
  app: AppManifest;
  focused: boolean;
  editing: boolean;
  artRef: React.RefObject<HTMLDivElement>;
}> = ({ app, focused, editing, artRef }) => {
  useParallax(artRef, focused && !editing);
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

interface FolderProps {
  folder: HomeFolderItem;
  apps: AppManifest[];
  index?: number;
  editing?: boolean;
  dragging?: boolean;
  onFocus?: () => void;
  onSelect: () => void;
  onLongPress?: () => void;
  onNav?: (dir: Direction) => boolean;
  onDragStartItem?: (folderId: string) => void;
  onDragEndItem?: () => void;
  onDropOnItem?: (targetId: string) => void;
}

/** 5:3 文件夹图标：暗场玻璃微缩宫格预览（无额外 backdrop-filter） */
export const FolderIcon: React.FC<FolderProps> = ({
  folder,
  apps,
  index = 0,
  editing = false,
  dragging = false,
  onFocus,
  onSelect,
  onLongPress,
  onNav,
  onDragStartItem,
  onDragEndItem,
  onDropOnItem
}) => {
  const artRef = useRef<HTMLDivElement>(null);
  const { t } = useI18n();
  const previewApps = apps.slice(0, 6);
  const dense = previewApps.length > 4;

  return (
    <motion.div
      layout
      transition={spring.move}
      className={`app-icon-motion ${editing ? "is-jiggling" : ""} ${dragging ? "is-dragging" : ""}`}
      style={{ ["--jiggle-delay" as string]: `${-(index % 5) * 0.06}s` }}
    >
      <div
        draggable={editing}
        onDragStart={(e) => {
          if (!editing) return;
          e.dataTransfer.effectAllowed = "move";
          e.dataTransfer.setData("text/plain", folder.id);
          onDragStartItem?.(folder.id);
        }}
        onDragEnd={() => onDragEndItem?.()}
        onDragOver={(e) => {
          if (!editing) return;
          e.preventDefault();
        }}
        onDrop={(e) => {
          if (!editing) return;
          e.preventDefault();
          onDropOnItem?.(folder.id);
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          onLongPress?.();
        }}
      >
        <Focusable
          className={`app-icon-cell ${editing ? "is-editing" : ""}`}
          aiLabel={`${folder.name} (${t("home.folderCount", { count: apps.length })})`}
          aiRole="folder"
          onFocus={onFocus}
          onSelect={onSelect}
          onLongPress={onLongPress}
          onNav={onNav}
          id={`icon:${folder.id}`}
        >
          {({ focused }) => (
            <FolderIconInner
              folder={folder}
              previewApps={previewApps}
              dense={dense}
              focused={focused}
              editing={editing}
              artRef={artRef}
              badgeText={String(apps.length)}
            />
          )}
        </Focusable>
      </div>
    </motion.div>
  );
};

const FolderIconInner: React.FC<{
  folder: HomeFolderItem;
  previewApps: AppManifest[];
  dense: boolean;
  focused: boolean;
  editing: boolean;
  artRef: React.RefObject<HTMLDivElement>;
  badgeText: string;
}> = ({ folder, previewApps, dense, focused, editing, artRef, badgeText }) => {
  useParallax(artRef, focused && !editing);
  return (
    <>
      <div className="app-icon app-folder-icon" ref={artRef}>
        <div className={`app-folder-grid ${dense ? "is-dense" : ""}`}>
          {previewApps.map((a) => {
            const thumb = a.icon.layers[0]?.src;
            return (
              <div
                key={a.id}
                className="app-folder-mini"
                style={{ backgroundColor: a.tint || "#1a1a1f" }}
              >
                {thumb ? <img src={thumb} alt="" draggable={false} /> : null}
              </div>
            );
          })}
        </div>
        <span className="app-folder-badge t-num" aria-hidden>
          <Folder size="0.8em" /> {badgeText}
        </span>
        <div className="specular" />
      </div>
      <div className="app-icon-label t-caption">{folder.name}</div>
    </>
  );
};
