import React, { useCallback, useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { Check, Move, Trash2 } from "lucide-react";
import type { AppManifest } from "../apps/types";
import { useSystem } from "../apps/AppManager";
import { reorderAppToTarget } from "../apps/appLayout";
import { NativeBridge } from "../bridge/nativeBridge";
import { FocusEngine } from "../focus/FocusEngine";
import { FocusGroup } from "../focus/react";
import { InputRouter } from "../input/InputRouter";
import { spring } from "../motion/tokens";
import { useDesignUnit, useViewportHeight } from "../motion/useDesignUnit";
import { Sheet, TVButton } from "../../sdk/components";
import { useI18n } from "../i18n";
import { AppIcon } from "./AppIcon";
import { TopShelf } from "./TopShelf";
import { StatusBar } from "./StatusBar";
import "./home.css";

const COLS = 5;
/** 设计画布中各行位置（px @1920×1080）。Dock 以视口底部为锚：距底 376（= 1080 − 704） */
const DOCK_FROM_BOTTOM = 376;
const ROW_PITCH = 192 + 88;
const SCROLLED_ROW_TOP = 330;

export const HomeScreen: React.FC<{ paused: boolean }> = ({ paused }) => {
  const {
    apps,
    systemApps,
    launch,
    phase,
    swapOrMoveApp,
    reorderApps,
    deleteExternalApp,
    toast
  } = useSystem();
  const { t } = useI18n();
  const [shelfApp, setShelfApp] = useState<AppManifest | null>(systemApps[0] ?? apps[0] ?? null);
  const [row, setRow] = useState(0);
  const [editing, setEditing] = useState(false);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const draggingRef = useRef<string | null>(null);
  const [uninstallTarget, setUninstallTarget] = useState<AppManifest | null>(null);

  // 首行 Dock 固定为系统核心应用；下方网格区展示全部已挂载的外部应用（5 个一行）
  const externalApps = apps.filter((a) => a.tier !== "system");
  const rows: AppManifest[][] = [];
  if (systemApps.length > 0) {
    rows.push(systemApps);
  }
  for (let i = 0; i < externalApps.length; i += COLS) {
    rows.push(externalApps.slice(i, i + COLS));
  }

  const exitEditMode = useCallback(() => {
    setEditing(false);
    setDraggingId(null);
    draggingRef.current = null;
    NativeBridge.sound("select");
  }, []);

  const enterEditMode = useCallback(() => {
    if (phase !== "home") return;
    setEditing(true);
    NativeBridge.sound("select");
    toast(t("home.editBannerToast"));
  }, [phase, toast, t]);

  const requestUninstall = useCallback(
    (app: AppManifest) => {
      if (app.tier === "system") {
        NativeBridge.sound("boundary");
        toast(t("home.systemAppLockedToast"));
        return;
      }
      NativeBridge.sound("select");
      setUninstallTarget(app);
    },
    [toast, t]
  );

  // 切出首页时自动收起编辑态
  useEffect(() => {
    if (phase !== "home" && editing) {
      setEditing(false);
      setUninstallTarget(null);
    }
  }, [phase, editing]);

  // 编辑态下拦截 Back 与 Delete/Backspace 按键
  useEffect(() => {
    if (!editing || uninstallTarget) return;
    const offBack = InputRouter.pushBackHandler(() => {
      exitEditMode();
      return true;
    });
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Delete" || e.key === "Backspace") {
        const fid = FocusEngine.getFocused() || "";
        if (fid.startsWith("icon:")) {
          const targetId = fid.slice(5);
          const hit = apps.find((a) => a.id === targetId);
          if (hit) {
            e.preventDefault();
            e.stopPropagation();
            requestUninstall(hit);
          }
        }
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      offBack();
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [editing, uninstallTarget, apps, exitEditMode, requestUninstall]);

  // 首页：Back 从网格回到 Dock；Home 回到 Dock 首个应用
  const focusDock = useCallback(() => {
    const firstDock = systemApps[0] ?? apps[0];
    const target = shelfApp ? `icon:${shelfApp.id}` : firstDock ? `icon:${firstDock.id}` : null;
    if (target) FocusEngine.setFocus(target);
  }, [shelfApp, systemApps, apps]);

  useEffect(() => {
    return InputRouter.pushBackHandler(() => {
      if (phase !== "home") return false;
      if (row > 0 || FocusEngine.getFocused()?.startsWith("icon:") === false) {
        focusDock();
        return true;
      }
      return false;
    });
  }, [phase, row, focusDock]);

  useEffect(() => {
    return InputRouter.pushCommandHandler((cmd) => {
      if (cmd.type !== "home" || phase !== "home") return false;
      if (editing) {
        exitEditMode();
        return true;
      }
      const firstDock = systemApps[0] ?? apps[0];
      if (firstDock) FocusEngine.setFocus(`icon:${firstDock.id}`);
      return true;
    });
  }, [phase, editing, exitEditMode, systemApps, apps]);

  const handleDropOnApp = useCallback(
    (targetApp: AppManifest) => {
      const dragId = draggingRef.current;
      setDraggingId(null);
      draggingRef.current = null;
      if (!dragId || dragId === targetApp.id) return;

      const dragIsSystem = systemApps.some((a) => a.id === dragId);
      const targetIsSystem = targetApp.tier === "system";
      if (dragIsSystem !== targetIsSystem) {
        NativeBridge.sound("boundary");
        toast(t("home.dockZoneToast"));
        return;
      }
      const listIds = (dragIsSystem ? systemApps : externalApps).map((a) => a.id);
      const nextOrder = reorderAppToTarget(listIds, dragId, targetApp.id);
      if (!nextOrder) return;
      reorderApps(dragIsSystem ? "system" : "external", nextOrder);
      NativeBridge.sound("select");
    },
    [externalApps, reorderApps, systemApps, toast, t]
  );

  const unit = useDesignUnit();
  const vh = useViewportHeight();
  const dockTop = vh - DOCK_FROM_BOTTOM * unit;
  const offset = row === 0 ? 0 : SCROLLED_ROW_TOP * unit - (dockTop + row * ROW_PITCH * unit);

  return (
    <div className={`home ${paused ? "is-paused" : ""} ${row > 0 ? "is-scrolled" : ""} ${editing ? "is-editing" : ""}`}>
      <TopShelf app={shelfApp} allApps={apps} dimmed={row > 0 || editing} paused={paused} />
      <StatusBar />

      <AnimatePresence>
        {editing && (
          <motion.div
            className="home-edit-banner"
            initial={{ opacity: 0, y: -22 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -18 }}
            transition={spring.sheet}
          >
            <Move size="1em" />
            <span>{t("home.editBannerText")}</span>
            <button type="button" className="home-edit-done" onClick={exitEditMode}>
              <Check size="0.95em" /> {t("common.done")}
            </button>
          </motion.div>
        )}
      </AnimatePresence>

      <motion.div
        className="home-grid"
        style={{ top: dockTop }}
        animate={{ y: offset }}
        transition={spring.move}
      >
        {rows.map((r, ri) => (
          <FocusGroup
            key={ri === 0 ? "dock" : `grid-${ri}`}
            id={ri === 0 ? "dock" : `grid-${ri}`}
            className={`home-row ${ri === 0 ? "is-dock" : ""}`}
          >
            {r.map((app, ci) => (
              <AppIcon
                key={app.id}
                app={app}
                index={ri * COLS + ci}
                editing={editing}
                dragging={draggingId === app.id}
                onFocus={() => {
                  setRow(ri);
                  if (ri === 0) setShelfApp(app);
                }}
                onLongPress={enterEditMode}
                onSelect={() => {
                  if (editing) {
                    exitEditMode();
                  } else {
                    launch(app.id);
                  }
                }}
                onNav={(dir) => {
                  if (!editing) return false;
                  const moved = swapOrMoveApp(app.id, dir, COLS);
                  if (moved) {
                    NativeBridge.sound("focus", { dir });
                  } else {
                    NativeBridge.sound("boundary", { dir });
                  }
                  return true;
                }}
                onRequestUninstall={requestUninstall}
                onDragStartApp={(dragged) => {
                  draggingRef.current = dragged.id;
                  setDraggingId(dragged.id);
                }}
                onDragEndApp={() => {
                  draggingRef.current = null;
                  setDraggingId(null);
                }}
                onDropOnApp={handleDropOnApp}
              />
            ))}
          </FocusGroup>
        ))}
      </motion.div>

      <Sheet
        id="home-uninstall-sheet"
        open={!!uninstallTarget}
        onClose={() => setUninstallTarget(null)}
        title={t("home.uninstallTitle", { name: uninstallTarget?.name || "" })}
        subtitle={
          uninstallTarget?.kind === "installed"
            ? t("home.uninstallDescInstalled")
            : t("home.uninstallDescExternal")
        }
      >
        {uninstallTarget && (
          <FocusGroup id="home-uninstall-actions" className="home-uninstall-actions">
            {uninstallTarget.kind === "installed" && (
              <TVButton
                icon={<Trash2 />}
                onSelect={() => {
                  const target = uninstallTarget;
                  setUninstallTarget(null);
                  void deleteExternalApp(target.id, { removePackage: true });
                }}
              >
                {t("home.uninstallConfirm")}
              </TVButton>
            )}
            <TVButton
              icon={<Trash2 />}
              onSelect={() => {
                const target = uninstallTarget;
                setUninstallTarget(null);
                void deleteExternalApp(target.id, { removePackage: false });
              }}
            >
              {t("home.uninstallConfirm")}
            </TVButton>
            <TVButton autoFocus onSelect={() => setUninstallTarget(null)}>
              {t("home.uninstallCancel")}
            </TVButton>
          </FocusGroup>
        )}
      </Sheet>
    </div>
  );
};
