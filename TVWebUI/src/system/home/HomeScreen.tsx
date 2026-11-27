import React, { useCallback, useEffect, useState } from "react";
import { motion } from "motion/react";
import type { AppManifest } from "../apps/types";
import { useSystem } from "../apps/AppManager";
import { FocusEngine } from "../focus/FocusEngine";
import { FocusGroup } from "../focus/react";
import { InputRouter } from "../input/InputRouter";
import { spring } from "../motion/tokens";
import { useDesignUnit, useViewportHeight } from "../motion/useDesignUnit";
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
  const { apps, launch, phase } = useSystem();
  const [shelfApp, setShelfApp] = useState<AppManifest | null>(apps[0] ?? null);
  const [row, setRow] = useState(0);

  const rows: AppManifest[][] = [];
  for (let i = 0; i < apps.length; i += COLS) rows.push(apps.slice(i, i + COLS));

  // 首页：Back 从网格回到 Dock；Home 回到 Dock 首个应用
  const focusDock = useCallback(() => {
    const target = shelfApp ? `icon:${shelfApp.id}` : apps[0] ? `icon:${apps[0].id}` : null;
    if (target) FocusEngine.setFocus(target);
  }, [shelfApp, apps]);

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
      if (apps[0]) FocusEngine.setFocus(`icon:${apps[0].id}`);
      return true;
    });
  }, [phase, apps]);

  const unit = useDesignUnit();
  const vh = useViewportHeight();
  const dockTop = vh - DOCK_FROM_BOTTOM * unit;
  const offset = row === 0 ? 0 : SCROLLED_ROW_TOP * unit - (dockTop + row * ROW_PITCH * unit);

  return (
    <div className={`home ${paused ? "is-paused" : ""} ${row > 0 ? "is-scrolled" : ""}`}>
      <TopShelf app={shelfApp} allApps={apps} dimmed={row > 0} paused={paused} />
      <StatusBar />

      <motion.div
        className="home-grid"
        style={{ top: dockTop }}
        animate={{ y: offset }}
        transition={spring.move}
      >
        {rows.map((r, ri) => (
          <FocusGroup
            key={ri}
            id={ri === 0 ? "dock" : `grid-${ri}`}
            className={`home-row ${ri === 0 ? "is-dock" : ""}`}
          >
            {r.map((app) => (
              <AppIcon
                key={app.id}
                app={app}
                onFocus={() => {
                  setRow(ri);
                  if (ri === 0) setShelfApp(app);
                }}
                onSelect={() => launch(app.id)}
              />
            ))}
          </FocusGroup>
        ))}
      </motion.div>
    </div>
  );
};
