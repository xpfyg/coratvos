import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  Check,
  Folder,
  FolderMinus,
  FolderPlus,
  Move,
  Pencil,
  RotateCcw,
  Trash2,
  X
} from "lucide-react";
import type { AppManifest } from "../apps/types";
import { useSystem } from "../apps/AppManager";
import {
  buildHomeGridItems,
  createFolderWithApp,
  dissolveFolder,
  moveAppInOrder,
  moveAppToFolder,
  removeAppFromFolder,
  renameFolder,
  reorderAppToTarget,
  type HomeFolderItem
} from "../apps/appLayout";
import { NativeBridge } from "../bridge/nativeBridge";
import { FocusEngine } from "../focus/FocusEngine";
import { Focusable, FocusGroup, FocusScope } from "../focus/react";
import { InputRouter } from "../input/InputRouter";
import { spring } from "../motion/tokens";
import { useDesignUnit, useViewportHeight } from "../motion/useDesignUnit";
import { useSystemPrefs } from "../prefs/systemPrefs";
import { Sheet, TVButton, TVListRow, TVTextField } from "../../sdk/components";
import { useI18n } from "../i18n";
import { AppIcon, FolderIcon, IconArt } from "./AppIcon";
import { HomeWallpaper } from "./HomeWallpaper";
import { TopShelf } from "./TopShelf";
import { StatusBar } from "./StatusBar";
import "./home.css";

const COLS = 5;
/** 设计画布中各行位置（px @1920×1080）。Dock 以视口底部为锚：距底 376（= 1080 − 704） */
const DOCK_FROM_BOTTOM = 376;
const ROW_PITCH = 192 + 88;
const SCROLLED_ROW_TOP = 330;

type ContextTarget =
  | { kind: "app"; app: AppManifest }
  | { kind: "folder"; folder: HomeFolderItem; apps: AppManifest[] };

const FolderModalAppTile: React.FC<{
  app: AppManifest;
  autoFocus?: boolean;
  onLaunch: () => void;
}> = ({ app, autoFocus, onLaunch }) => {
  const { registerIcon } = useSystem();
  const artRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    registerIcon(app.id, artRef.current);
    return () => registerIcon(app.id, null);
  }, [app.id, registerIcon]);

  return (
    <Focusable
      id={`folder-app:${app.id}`}
      autoFocus={autoFocus}
      className="home-folder-modal-tile"
      aiLabel={app.name}
      aiRole="app-icon"
      onSelect={onLaunch}
    >
      <div className="home-folder-modal-art" ref={artRef}>
        <IconArt app={app} />
        <div className="specular" />
      </div>
      <div className="home-folder-modal-name t-caption t-ellipsis">{app.name}</div>
    </Focusable>
  );
};

export const HomeScreen: React.FC<{ paused: boolean }> = ({ paused }) => {
  const {
    apps,
    launch,
    phase,
    controlCenterOpen,
    switcherOpen,
    aiOpen,
    reorderApps,
    resetAppOrder,
    deleteExternalApp,
    toast
  } = useSystem();
  const [prefs, updatePrefs] = useSystemPrefs();
  const { t } = useI18n();
  const [shelfApp, setShelfApp] = useState<AppManifest | null>(apps[0] ?? null);
  const [row, setRow] = useState(0);
  const [editing, setEditing] = useState(false);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const draggingRef = useRef<string | null>(null);
  const [uninstallTarget, setUninstallTarget] = useState<AppManifest | null>(null);
  const [contextTarget, setContextTarget] = useState<ContextTarget | null>(null);
  const [moveToFolderPicker, setMoveToFolderPicker] = useState(false);
  const [openFolderId, setOpenFolderId] = useState<string | null>(null);
  const [renamingFolder, setRenamingFolder] = useState(false);
  const [folderNameDraft, setFolderNameDraft] = useState("");
  const pendingFocusIdRef = useRef<string | null>(null);

  const flushPendingFocus = useCallback(() => {
    const target = pendingFocusIdRef.current;
    if (!target) return;
    if (FocusEngine.topScope === "home-context-menu" || FocusEngine.topScope === "home-folder-modal") {
      return;
    }
    pendingFocusIdRef.current = null;
    window.setTimeout(() => {
      FocusEngine.setFocus(target, { silent: true });
    }, 0);
  }, []);

  const homeFolders = prefs.homeFolders ?? [];
  const gridItems = useMemo(
    () => buildHomeGridItems(apps, homeFolders, prefs.homeAppOrder ?? []),
    [apps, homeFolders, prefs.homeAppOrder]
  );

  const openFolder = useMemo(
    () =>
      openFolderId
        ? gridItems.find(
            (item): item is Extract<typeof item, { kind: "folder" }> =>
              item.kind === "folder" && item.id === openFolderId
          ) ?? null
        : null,
    [gridItems, openFolderId]
  );

  const wallpaperActive = Boolean(prefs.wallpaperStyle && prefs.wallpaperStyle !== "off");

  // 当应用/文件夹位置变化时，实时同步当前行号与首行 TopShelf 焦点应用
  useEffect(() => {
    const firstRow = gridItems.slice(0, COLS);
    const resolveShelf = (item: (typeof gridItems)[number] | undefined): AppManifest | null => {
      if (!item) return apps[0] ?? null;
      return item.kind === "app" ? item.app : item.apps[0] ?? apps[0] ?? null;
    };

    const focused = FocusEngine.getFocused() || "";
    if (focused.startsWith("icon:")) {
      const id = focused.slice(5);
      const idx = gridItems.findIndex((a) => a.id === id);
      if (idx >= 0) {
        const ri = Math.floor(idx / COLS);
        setRow(ri);
        if (ri === 0) setShelfApp(resolveShelf(gridItems[idx]));
        return;
      }
    }
    setShelfApp((prev) => {
      if (
        prev &&
        firstRow.some((item) =>
          item.kind === "app" ? item.app.id === prev.id : item.apps.some((a) => a.id === prev.id)
        )
      ) {
        return prev;
      }
      return resolveShelf(firstRow[0]);
    });
  }, [gridItems, apps]);

  const exitEditMode = useCallback(() => {
    setEditing(false);
    setDraggingId(null);
    draggingRef.current = null;
    NativeBridge.sound("select");
  }, []);

  const enterEditMode = useCallback((focusId?: string) => {
    if (phase !== "home") return;
    setEditing(true);
    if (focusId) FocusEngine.setFocus(`icon:${focusId}`, { silent: true });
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

  useEffect(() => {
    flushPendingFocus();
    return FocusEngine.subscribe(flushPendingFocus);
  }, [contextTarget, openFolder, gridItems, flushPendingFocus]);

  // 切出首页时自动收起编辑态与浮层
  useEffect(() => {
    if (phase !== "home") {
      pendingFocusIdRef.current = null;
      if (editing) setEditing(false);
      setUninstallTarget(null);
      setContextTarget(null);
      setMoveToFolderPicker(false);
      setOpenFolderId(null);
      setRenamingFolder(false);
    }
  }, [phase, editing]);

  // 编辑态下拦截 Back 与 Delete/Backspace 按键
  useLayoutEffect(() => {
    if (!editing || uninstallTarget || contextTarget || openFolderId) return;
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
  }, [editing, uninstallTarget, contextTarget, openFolderId, apps, exitEditMode, requestUninstall]);

  // 上下文菜单 Back 拦截
  const moveToFolderPickerRef = useRef(moveToFolderPicker);
  moveToFolderPickerRef.current = moveToFolderPicker;
  useLayoutEffect(() => {
    if (!contextTarget) return;
    return InputRouter.pushBackHandler(() => {
      if (moveToFolderPickerRef.current) {
        setMoveToFolderPicker(false);
        return true;
      }
      setContextTarget(null);
      return true;
    });
  }, [contextTarget]);

  // 文件夹展开弹窗 Back 拦截
  const renamingFolderRef = useRef(renamingFolder);
  renamingFolderRef.current = renamingFolder;
  useLayoutEffect(() => {
    if (!openFolder) return;
    return InputRouter.pushBackHandler(() => {
      if (renamingFolderRef.current) {
        setRenamingFolder(false);
        return true;
      }
      setOpenFolderId(null);
      return true;
    });
  }, [openFolder]);

  // 首页：Back 从网格回到首行 Dock；Home 回到首行首个应用（但不吞掉双击 Home 与 force_quit）
  const focusDock = useCallback(() => {
    const firstRow = gridItems.slice(0, COLS);
    const firstDock = firstRow[0] ?? gridItems[0];
    const matchInFirstRow =
      shelfApp &&
      firstRow.find((item) =>
        item.kind === "app" ? item.app.id === shelfApp.id : item.apps.some((a) => a.id === shelfApp.id)
      );
    const target = matchInFirstRow ? `icon:${matchInFirstRow.id}` : firstDock ? `icon:${firstDock.id}` : null;
    if (target) FocusEngine.setFocus(target);
  }, [shelfApp, gridItems]);

  const homeBackHandlerRef = useRef<() => boolean>(() => false);
  homeBackHandlerRef.current = () => {
    if (phase !== "home" || paused) return false;
    if (controlCenterOpen || switcherOpen || aiOpen) return false;
    if (contextTarget || openFolder || uninstallTarget || editing) return false;
    if (row > 0 || FocusEngine.getFocused()?.startsWith("icon:") === false) {
      focusDock();
      return true;
    }
    return false;
  };

  useLayoutEffect(() => {
    return InputRouter.pushBackHandler(() => homeBackHandlerRef.current());
  }, []);

  const homeCommandHandlerRef = useRef<(cmd: Parameters<Parameters<typeof InputRouter.pushCommandHandler>[0]>[0]) => boolean>(() => false);
  homeCommandHandlerRef.current = (cmd) => {
    if (cmd.type !== "home" || phase !== "home") return false;
    if (cmd.action === "force_quit" || cmd.action === "force_home") {
      pendingFocusIdRef.current = null;
      setContextTarget(null);
      setMoveToFolderPicker(false);
      setOpenFolderId(null);
      setRenamingFolder(false);
      setUninstallTarget(null);
      if (editing) setEditing(false);
      return false;
    }
    if (controlCenterOpen || switcherOpen || aiOpen) {
      return false;
    }
    pendingFocusIdRef.current = null;
    setContextTarget(null);
    setMoveToFolderPicker(false);
    setOpenFolderId(null);
    setRenamingFolder(false);
    setUninstallTarget(null);
    if (editing) {
      setEditing(false);
    }
    const firstItem = gridItems[0];
    if (firstItem) FocusEngine.setFocus(`icon:${firstItem.id}`);
    // Return false so AppManager.lastHomeTapAtRef still sees consecutive Home taps for double-tap AppSwitcher
    return false;
  };

  useLayoutEffect(() => {
    return InputRouter.pushCommandHandler((cmd) => homeCommandHandlerRef.current(cmd));
  }, []);

  const handleDropOnItem = useCallback(
    (targetId: string) => {
      const dragId = draggingRef.current;
      setDraggingId(null);
      draggingRef.current = null;
      if (!dragId || dragId === targetId) return;

      const listIds = gridItems.map((item) => item.id);
      const nextOrder = reorderAppToTarget(listIds, dragId, targetId);
      if (!nextOrder) return;
      reorderApps(nextOrder);
      NativeBridge.sound("select");
    },
    [gridItems, reorderApps]
  );

  const currentGridOrder = useMemo(() => gridItems.map((g) => g.id), [gridItems]);

  const commitFolderRename = useCallback(() => {
    if (!openFolder) return;
    const clean = folderNameDraft.trim();
    if (clean) {
      updatePrefs({ homeFolders: renameFolder(homeFolders, openFolder.id, clean) });
      NativeBridge.sound("select");
    }
    setRenamingFolder(false);
  }, [openFolder, folderNameDraft, homeFolders, updatePrefs]);

  const unit = useDesignUnit();
  const vh = useViewportHeight();
  const dockTop = vh - DOCK_FROM_BOTTOM * unit;
  const offset = row === 0 ? 0 : SCROLLED_ROW_TOP * unit - (dockTop + row * ROW_PITCH * unit);

  return (
    <div className={`home ${paused ? "is-paused" : ""} ${row > 0 ? "is-scrolled" : ""} ${editing ? "is-editing" : ""}`}>
      <HomeWallpaper dimmed={row > 0 || editing} paused={paused} />
      <TopShelf
        app={shelfApp}
        allApps={apps}
        dimmed={row > 0 || editing}
        paused={paused}
        wallpaperActive={wallpaperActive}
        coexistMode={prefs.wallpaperTopShelfMode || "smart"}
      />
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
            <button
              type="button"
              className="home-edit-reset"
              onClick={() => {
                resetAppOrder();
                NativeBridge.sound("select");
                toast(t("home.resetLayoutToast"));
              }}
            >
              <RotateCcw size="0.9em" /> {t("home.resetLayoutBtn")}
            </button>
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
        <FocusGroup id="dock" className="home-grid-items">
          {gridItems.map((item, idx) =>
            item.kind === "app" ? (
              <AppIcon
                key={item.id}
                app={item.app}
                index={idx}
                editing={editing}
                dragging={draggingId === item.id}
                onFocus={() => {
                  const ri = Math.floor(idx / COLS);
                  setRow(ri);
                  if (ri === 0) setShelfApp(item.app);
                }}
                onLongPress={() => {
                  if (editing) {
                    exitEditMode();
                    return;
                  }
                  NativeBridge.sound("select");
                  setMoveToFolderPicker(false);
                  setContextTarget({ kind: "app", app: item.app });
                }}
                onSelect={() => {
                  if (editing) {
                    exitEditMode();
                  } else {
                    launch(item.app.id);
                  }
                }}
                onNav={(dir) => {
                  if (!editing) return false;
                  const next = moveAppInOrder(currentGridOrder, item.id, dir, COLS);
                  if (next) {
                    reorderApps(next);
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
                onDropOnApp={(targetApp) => handleDropOnItem(targetApp.id)}
              />
            ) : (
              <FolderIcon
                key={item.id}
                folder={item.folder}
                apps={item.apps}
                index={idx}
                editing={editing}
                dragging={draggingId === item.id}
                onFocus={() => {
                  const ri = Math.floor(idx / COLS);
                  setRow(ri);
                  if (ri === 0 && item.apps[0]) setShelfApp(item.apps[0]);
                }}
                onLongPress={() => {
                  if (editing) {
                    exitEditMode();
                    return;
                  }
                  NativeBridge.sound("select");
                  setMoveToFolderPicker(false);
                  setContextTarget({ kind: "folder", folder: item.folder, apps: item.apps });
                }}
                onSelect={() => {
                  if (editing) {
                    exitEditMode();
                  } else {
                    NativeBridge.sound("select");
                    setRenamingFolder(false);
                    setOpenFolderId(item.id);
                  }
                }}
                onNav={(dir) => {
                  if (!editing) return false;
                  const next = moveAppInOrder(currentGridOrder, item.id, dir, COLS);
                  if (next) {
                    reorderApps(next);
                    NativeBridge.sound("focus", { dir });
                  } else {
                    NativeBridge.sound("boundary", { dir });
                  }
                  return true;
                }}
                onDragStartItem={(fid) => {
                  draggingRef.current = fid;
                  setDraggingId(fid);
                }}
                onDragEndItem={() => {
                  draggingRef.current = null;
                  setDraggingId(null);
                }}
                onDropOnItem={handleDropOnItem}
              />
            )
          )}
        </FocusGroup>
      </motion.div>

      {/* ==================== 长按毛玻璃上下文菜单 ==================== */}
      <AnimatePresence onExitComplete={flushPendingFocus}>
        {contextTarget && (
          <div className="home-modal-layer">
            <motion.div
              className="home-modal-backdrop"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => {
                setContextTarget(null);
                setMoveToFolderPicker(false);
              }}
            />
            <FocusScope id="home-context-menu">
              <motion.div
                data-testid="home-context-menu"
                className="home-context-menu glass-thick"
                initial={{ opacity: 0, scale: 0.94, y: 18 }}
                animate={{ opacity: 1, scale: 1, y: 0 }}
                exit={{ opacity: 0, scale: 0.96, y: 12 }}
                transition={spring.sheet}
              >
                <div className="home-context-head">
                  <div className="t-title3">
                    {contextTarget.kind === "app" ? contextTarget.app.name : contextTarget.folder.name}
                  </div>
                  <div className="t-footnote t-secondary">
                    {contextTarget.kind === "app"
                      ? contextTarget.app.category || t("home.tierExternalTag")
                      : t("home.folderCount", { count: contextTarget.apps.length })}
                  </div>
                </div>

                {contextTarget.kind === "app" ? (
                  moveToFolderPicker ? (
                    <FocusGroup id="home-ctx-folder-picker" className="home-context-list">
                      <div className="t-footnote t-secondary">{t("home.ctxChooseFolder")}</div>
                      {homeFolders.map((f, idx) => (
                        <TVListRow
                          key={f.id}
                          autoFocus={idx === 0}
                          icon={<Folder size="1em" />}
                          title={f.name}
                          value={t("home.folderCount", { count: f.appIds.length })}
                          onSelect={() => {
                            const res = moveAppToFolder(homeFolders, currentGridOrder, contextTarget.app.id, f.id);
                            updatePrefs({ homeFolders: res.nextFolders, homeAppOrder: res.nextOrder });
                            pendingFocusIdRef.current = `icon:${f.id}`;
                            setContextTarget(null);
                            setMoveToFolderPicker(false);
                            NativeBridge.sound("select");
                          }}
                        />
                      ))}
                      <TVListRow
                        icon={<X size="1em" />}
                        title={t("common.cancel")}
                        onSelect={() => setMoveToFolderPicker(false)}
                      />
                    </FocusGroup>
                  ) : (
                    <FocusGroup id="home-ctx-app-actions" className="home-context-list">
                      <TVListRow
                        autoFocus
                        icon={<Move size="1em" />}
                        title={t("home.ctxMovePosition")}
                        onSelect={() => {
                          const targetId = contextTarget.app.id;
                          setContextTarget(null);
                          enterEditMode(targetId);
                        }}
                      />
                      <TVListRow
                        icon={<FolderPlus size="1em" />}
                        title={t("home.ctxNewFolder")}
                        onSelect={() => {
                          const res = createFolderWithApp(
                            homeFolders,
                            currentGridOrder,
                            contextTarget.app.id,
                            t("home.folderDefaultName")
                          );
                          updatePrefs({ homeFolders: res.nextFolders, homeAppOrder: res.nextOrder });
                          pendingFocusIdRef.current = `icon:${res.folder.id}`;
                          setContextTarget(null);
                          NativeBridge.sound("select");
                          toast(t("home.folderCreatedToast", { name: res.folder.name }));
                        }}
                      />
                      {homeFolders.length > 0 && (
                        <TVListRow
                          icon={<Folder size="1em" />}
                          title={t("home.ctxMoveToFolder")}
                          chevron
                          onSelect={() => setMoveToFolderPicker(true)}
                        />
                      )}
                      <TVListRow
                        icon={<Trash2 size="1em" />}
                        title={t("home.ctxUninstall")}
                        subtitle={contextTarget.app.tier === "system" ? t("home.iconLockedTitle") : undefined}
                        tone={contextTarget.app.tier === "system" ? "normal" : "destructive"}
                        disabled={contextTarget.app.tier === "system"}
                        onSelect={() => {
                          const app = contextTarget.app;
                          if (app.tier === "system") {
                            requestUninstall(app);
                            return;
                          }
                          setContextTarget(null);
                          requestUninstall(app);
                        }}
                      />
                    </FocusGroup>
                  )
                ) : (
                  <FocusGroup id="home-ctx-folder-actions" className="home-context-list">
                    <TVListRow
                      autoFocus
                      icon={<Move size="1em" />}
                      title={t("home.ctxMovePosition")}
                      onSelect={() => {
                        const targetId = contextTarget.folder.id;
                        setContextTarget(null);
                        enterEditMode(targetId);
                      }}
                    />
                    <TVListRow
                      icon={<Pencil size="1em" />}
                      title={t("home.ctxRenameFolder")}
                      onSelect={() => {
                        const f = contextTarget.folder;
                        setContextTarget(null);
                        setFolderNameDraft(f.name);
                        setRenamingFolder(true);
                        setOpenFolderId(f.id);
                      }}
                    />
                    <TVListRow
                      icon={<FolderMinus size="1em" />}
                      title={t("home.ctxDissolveFolder")}
                      tone="destructive"
                      onSelect={() => {
                        const f = contextTarget.folder;
                        const res = dissolveFolder(homeFolders, currentGridOrder, f.id);
                        updatePrefs({ homeFolders: res.nextFolders, homeAppOrder: res.nextOrder });
                        pendingFocusIdRef.current = f.appIds[0] ? `icon:${f.appIds[0]}` : null;
                        setContextTarget(null);
                        NativeBridge.sound("select");
                        toast(t("home.folderDissolvedToast", { name: f.name }));
                      }}
                    />
                  </FocusGroup>
                )}
              </motion.div>
            </FocusScope>
          </div>
        )}
      </AnimatePresence>

      {/* ==================== 文件夹展开毛玻璃弹窗 ==================== */}
      <AnimatePresence onExitComplete={flushPendingFocus}>
        {openFolder && (
          <div className="home-modal-layer">
            <motion.div
              className="home-modal-backdrop"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={() => {
                setOpenFolderId(null);
                setRenamingFolder(false);
              }}
            />
            <FocusScope id="home-folder-modal">
              <motion.div
                data-testid="home-folder-modal"
                className="home-folder-modal glass-thick"
                initial={{ opacity: 0, scale: 0.93, y: 20 }}
                animate={{ opacity: 1, scale: 1, y: 0 }}
                exit={{ opacity: 0, scale: 0.95, y: 14 }}
                transition={spring.sheet}
              >
                <div className="home-folder-modal-head">
                  {renamingFolder ? (
                    <FocusGroup id="home-folder-rename-row" className="home-folder-rename-row">
                      <TVTextField
                        id="home-folder-rename-input"
                        autoFocus
                        value={folderNameDraft}
                        onChange={setFolderNameDraft}
                        onSubmit={commitFolderRename}
                        placeholder={t("home.folderRenamePlaceholder")}
                        wide
                      />
                      <TVButton variant="solid" icon={<Check size="1em" />} onSelect={commitFolderRename}>
                        {t("home.folderSaveName")}
                      </TVButton>
                      <TVButton onSelect={() => setRenamingFolder(false)}>{t("common.cancel")}</TVButton>
                    </FocusGroup>
                  ) : (
                    <>
                      <div>
                        <div className="t-title3">{openFolder.folder.name}</div>
                        <div className="t-footnote t-secondary">
                          {t("home.folderCount", { count: openFolder.apps.length })}
                        </div>
                      </div>
                      <div className="home-folder-modal-head-actions">
                        <TVButton
                          icon={<Pencil size="1em" />}
                          aiLabel={t("home.ctxRenameFolder")}
                          onSelect={() => {
                            setFolderNameDraft(openFolder.folder.name);
                            setRenamingFolder(true);
                          }}
                        >
                          {t("home.ctxRenameFolder")}
                        </TVButton>
                        <TVButton
                          icon={<X size="1em" />}
                          aiLabel={t("common.close")}
                          onSelect={() => setOpenFolderId(null)}
                        >
                          {t("common.close")}
                        </TVButton>
                      </div>
                    </>
                  )}
                </div>

                <FocusGroup id="home-folder-apps" className="home-folder-modal-grid">
                  {openFolder.apps.map((app, idx) => (
                    <div key={app.id} className="home-folder-modal-item">
                      <FolderModalAppTile
                        app={app}
                        autoFocus={!renamingFolder && idx === 0}
                        onLaunch={() => {
                          launch(app.id);
                          setOpenFolderId(null);
                        }}
                      />
                      <div className="home-folder-modal-item-actions">
                        <TVButton
                          size="md"
                          icon={<FolderMinus size="0.9em" />}
                          aiLabel={`${app.name} · ${t("home.folderRemoveApp")}`}
                          onSelect={() => {
                            const res = removeAppFromFolder(homeFolders, currentGridOrder, app.id, openFolder.id);
                            updatePrefs({ homeFolders: res.nextFolders, homeAppOrder: res.nextOrder });
                            NativeBridge.sound("select");
                            toast(t("home.folderMovedOutToast"));
                            if (res.dissolved) {
                              pendingFocusIdRef.current = `icon:${app.id}`;
                              setOpenFolderId(null);
                            }
                          }}
                        >
                          {t("home.folderRemoveApp")}
                        </TVButton>
                        {app.tier !== "system" && (
                          <TVButton
                            size="md"
                            icon={<Trash2 size="0.9em" />}
                            aiLabel={`${app.name} · ${t("home.ctxUninstall")}`}
                            onSelect={() => {
                              setOpenFolderId(null);
                              requestUninstall(app);
                            }}
                          >
                            {t("home.ctxUninstall")}
                          </TVButton>
                        )}
                      </div>
                    </div>
                  ))}
                </FocusGroup>
              </motion.div>
            </FocusScope>
          </div>
        )}
      </AnimatePresence>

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
