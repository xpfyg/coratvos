import React, { useEffect, useRef } from "react";
import { motion } from "motion/react";
import { Film, FolderTree, Home, Search, Settings, Tv } from "lucide-react";
import { FocusGroup, spring, useFocusable } from "@cora/sdk";
import { useNasI18n } from "../i18n";
import type { NasTabId } from "../types";

interface CapsuleNavbarProps {
  activeTab: NasTabId;
  hidden: boolean;
  focusSignal?: number;
  isScanning?: boolean;
  scanProgress?: string;
  onChangeTab: (tab: NasTabId) => void;
  onFocusNavbar: () => void;
}

type TabDef = {
  id: NasTabId;
  i18nKey: string;
  fallback: string;
  icon: React.ReactNode;
};

const CONTENT_TAB_DEFS: ReadonlyArray<TabDef> = [
  { id: "home", i18nKey: "nav.home", fallback: "主页", icon: <Home size="1em" /> },
  { id: "movies", i18nKey: "nav.movies", fallback: "电影", icon: <Film size="1em" /> },
  { id: "series", i18nKey: "nav.series", fallback: "剧集", icon: <Tv size="1em" /> },
  { id: "files", i18nKey: "nav.files", fallback: "文件直览", icon: <FolderTree size="1em" /> }
];

const UTILITY_TAB_DEFS: ReadonlyArray<TabDef> = [
  { id: "search", i18nKey: "nav.search", fallback: "搜索", icon: <Search size="1em" /> },
  { id: "settings", i18nKey: "nav.settings", fallback: "设置", icon: <Settings size="1em" /> }
];

const CapsuleNavTab: React.FC<{
  tabId: NasTabId;
  label: string;
  icon: React.ReactNode;
  active: boolean;
  focusSignal: number;
  onFocusNavbar: () => void;
  onSelect: () => void;
}> = ({ tabId, label, icon, active, focusSignal, onFocusNavbar, onSelect }) => {
  const { ref, focused, focusSelf } = useFocusable<HTMLButtonElement>({
    id: `nas-nav-${tabId}`,
    aiLabel: label,
    aiRole: "button",
    onFocus: onFocusNavbar,
    onSelect
  });

  const prevSignalRef = useRef(focusSignal);
  useEffect(() => {
    if (focusSignal > prevSignalRef.current) {
      prevSignalRef.current = focusSignal;
      if (active) focusSelf();
    } else {
      prevSignalRef.current = focusSignal;
    }
  }, [focusSignal, active, focusSelf]);

  return (
    <button
      ref={ref}
      type="button"
      className={`focusable ${focused ? "is-focused" : ""} tv-btn tv-btn-plain tv-btn-md ${active ? "is-active" : ""}`}
      data-focused={focused || undefined}
      onMouseMove={() => !focused && focusSelf()}
      onClick={() => {
        focusSelf();
        onSelect();
      }}
    >
      <span className="tv-btn-icon">{icon}</span>
      <span>{label}</span>
    </button>
  );
};

export const CapsuleNavbar: React.FC<CapsuleNavbarProps> = ({
  activeTab,
  hidden,
  focusSignal = 0,
  isScanning,
  scanProgress,
  onChangeTab,
  onFocusNavbar
}) => {
  const { ta } = useNasI18n();

  return (
    <motion.header
      role="navigation"
      aria-label={ta("nav.landmark", "主导航")}
      className={`nas-capsule-wrap ${hidden ? "is-hidden" : ""}`}
      initial={false}
      animate={{
        y: hidden ? "-140%" : "0%",
        opacity: hidden ? 0 : 1
      }}
      transition={spring.move}
    >
      <FocusGroup id="nas-navbar" className="nas-capsule-nav glass-regular tv-glass-tabbar">
        {CONTENT_TAB_DEFS.map((tab) => {
          const label = ta(tab.i18nKey, tab.fallback);
          return (
            <CapsuleNavTab
              key={tab.id}
              tabId={tab.id}
              label={label}
              icon={tab.icon}
              active={activeTab === tab.id}
              focusSignal={focusSignal}
              onFocusNavbar={onFocusNavbar}
              onSelect={() => {
                onFocusNavbar();
                onChangeTab(tab.id);
              }}
            />
          );
        })}
        <span className="nas-capsule-divider" aria-hidden="true" />
        {UTILITY_TAB_DEFS.map((tab) => {
          const label = ta(tab.i18nKey, tab.fallback);
          return (
            <CapsuleNavTab
              key={tab.id}
              tabId={tab.id}
              label={label}
              icon={tab.icon}
              active={activeTab === tab.id}
              focusSignal={focusSignal}
              onFocusNavbar={onFocusNavbar}
              onSelect={() => {
                onFocusNavbar();
                onChangeTab(tab.id);
              }}
            />
          );
        })}
      </FocusGroup>

      {isScanning && !hidden && (
        <div className="nas-nav-scan-hint t-footnote t-secondary">
          <span className="nas-spinner is-small" />
          <span className="t-ellipsis">{scanProgress}</span>
        </div>
      )}
    </motion.header>
  );
};
