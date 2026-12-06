import React, { useEffect, useLayoutEffect, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { ArrowUp, Cpu, Layers, Trash2, X } from "lucide-react";
import { FocusGroup, FocusScope, Focusable } from "../focus/react";
import { IconArt } from "../home/AppIcon";
import { useSystem } from "./AppManager";
import { NativeBridge, type HostChannelLifecycleInfo, type HostLifecycleSnapshot } from "../bridge/nativeBridge";
import { InputRouter } from "../input/InputRouter";
import { spring } from "../motion/tokens";
import { useI18n } from "../i18n";
import "./app-switcher.css";

interface SwitcherCardItem {
  appId: string;
  title: string;
  badge: string;
  warm: boolean;
  memoryMB: number;
  previewUrl: string | null;
  lastActiveAt: number;
}

export const AppSwitcher: React.FC = () => {
  const {
    apps,
    activeApp,
    phase,
    recentEntries,
    switcherOpen,
    setSwitcherOpen,
    launch,
    quitApp,
    quitAllApps,
    evictUnderMemoryPressure
  } = useSystem();
  const { t } = useI18n();

  const [hostSnap, setHostSnap] = useState<HostLifecycleSnapshot | null>(null);
  const [quittingIds, setQuittingIds] = useState<Set<string>>(() => new Set());

  useEffect(() => {
    if (!switcherOpen) return;
    let alive = true;
    const pull = async () => {
      const snap = await NativeBridge.lifecycle.getSnapshot();
      if (!alive) return;
      setHostSnap(snap);
      if (snap.lowMemory) {
        evictUnderMemoryPressure();
      }
    };
    void pull();
    const id = window.setInterval(() => void pull(), 2500);
    return () => {
      alive = false;
      window.clearInterval(id);
    };
  }, [switcherOpen, evictUnderMemoryPressure]);

  useLayoutEffect(() => {
    if (!switcherOpen) return;
    const offModal = InputRouter.pushModalOverlay("app-switcher");
    const offBack = InputRouter.pushBackHandler(() => {
      setSwitcherOpen(false);
      return true;
    });
    return () => {
      offBack();
      offModal();
    };
  }, [switcherOpen, setSwitcherOpen]);

  const channelMap = new Map<string, HostChannelLifecycleInfo>();
  for (const ch of hostSnap?.channels || []) {
    channelMap.set(ch.id, ch);
  }

  const cards: SwitcherCardItem[] = recentEntries.map((entry) => {
    const ch = entry.app.kind === "web" ? channelMap.get(entry.app.channelId) : undefined;
    const isFront = activeApp?.id === entry.app.id && phase !== "home" && phase !== "closing";
    const warm = entry.app.kind === "web" ? !!ch : entry.keepAlive;
    return {
      appId: entry.app.id,
      title: entry.app.name,
      badge: isFront ? t("switcher.badgeRunning") : warm ? t("switcher.badgeWarm") : t("switcher.badgeSuspended"),
      warm: isFront || warm,
      memoryMB: ch?.memoryMB || 0,
      previewUrl: ch?.snapshotDataUrl || null,
      lastActiveAt: Math.max(entry.lastActiveAt, ch?.lastActiveAt || 0)
    };
  });

  // 合并宿主机仍在池中但未记录在前端条目中的网页频道
  for (const ch of hostSnap?.channels || []) {
    const matchingApp = apps.find((a) => a.kind === "web" && a.channelId === ch.id);
    const appId = matchingApp?.id || ch.id;
    if (!cards.some((c) => c.appId === appId)) {
      cards.push({
        appId,
        title: ch.title,
        badge: ch.state === "active" ? t("switcher.badgeRunning") : t("switcher.badgeWarm"),
        warm: true,
        memoryMB: ch.memoryMB,
        previewUrl: ch.snapshotDataUrl,
        lastActiveAt: ch.lastActiveAt
      });
    }
  }

  cards.sort((a, b) => b.lastActiveAt - a.lastActiveAt);

  const handleQuitCard = (appId: string) => {
    NativeBridge.sound("back");
    setQuittingIds((prev) => new Set(prev).add(appId));
    window.setTimeout(() => {
      quitApp(appId);
      setQuittingIds((prev) => {
        const next = new Set(prev);
        next.delete(appId);
        return next;
      });
    }, 220);
  };

  const freeGB = hostSnap?.systemFreeMB ? (hostSnap.systemFreeMB / 1024).toFixed(1) : null;

  return (
    <AnimatePresence>
      {switcherOpen && (
        <motion.div
          className="app-switcher-backdrop"
          initial={{ opacity: 0, scale: 0.98 }}
          animate={{ opacity: 1, scale: 1 }}
          exit={{ opacity: 0, scale: 0.98 }}
          transition={spring.sheet}
        >
          <FocusScope id="app-switcher">
            <div className="app-switcher-header">
              <div className="app-switcher-title-wrap">
                <div className="t-title2">{t("switcher.title")}</div>
                <div className="t-caption t-secondary">
                  {t("switcher.hint")}
                </div>
              </div>

              <div className="app-switcher-actions">
                {hostSnap && hostSnap.hostMemoryMB > 0 && (
                  <div className="app-switcher-ram-pill glass-thin t-footnote t-num">
                    <span className={`app-switcher-ram-dot ${hostSnap.lowMemory ? "is-low" : ""}`} />
                    <Cpu size={15} />
                    <span>
                      {t("switcher.ramHost", { mb: hostSnap.hostMemoryMB })}
                      {freeGB ? t("switcher.ramFree", { gb: freeGB }) : ""}
                    </span>
                  </div>
                )}

                {cards.length > 0 && (
                  <Focusable
                    as="button"
                    aiLabel={t("switcher.clearAll")}
                    aiRole="button"
                    className="app-switcher-clear-btn t-footnote"
                    onSelect={() => {
                      NativeBridge.sound("back");
                      quitAllApps();
                      setSwitcherOpen(false);
                    }}
                  >
                    <Trash2 size={15} />
                    <span>{t("switcher.clearAll")}</span>
                  </Focusable>
                )}

                <Focusable
                  as="button"
                  aiLabel={t("common.close")}
                  aiRole="button"
                  className="app-switcher-ram-pill glass-thin t-footnote"
                  onSelect={() => setSwitcherOpen(false)}
                >
                  <X size={15} />
                  <span>{t("common.close")}</span>
                </Focusable>
              </div>
            </div>

            {cards.length === 0 ? (
              <div className="app-switcher-track">
                <div className="app-switcher-empty">
                  <Layers size={48} strokeWidth={1.5} />
                  <div className="t-headline">{t("switcher.empty")}</div>
                </div>
              </div>
            ) : (
              <FocusGroup id="app-switcher-cards" className="app-switcher-track">
                <AnimatePresence mode="popLayout">
                  {cards.map((card, idx) => {
                      const manifest = apps.find((a) => a.id === card.appId);
                      const isQuitting = quittingIds.has(card.appId);
                      return (
                        <motion.div
                          key={card.appId}
                          layout
                          initial={{ opacity: 0, y: 24, scale: 0.94 }}
                          animate={
                            isQuitting
                              ? { opacity: 0, y: -320, scale: 0.85 }
                              : { opacity: 1, y: 0, scale: 1 }
                          }
                          exit={{ opacity: 0, y: -280, scale: 0.86 }}
                          transition={{ duration: 0.24, ease: [0.32, 0.72, 0, 1] }}
                          className="app-switcher-card-wrap"
                        >
                          <div className="app-switcher-card-meta">
                            <span className="app-switcher-card-name t-headline">
                              <span>{card.title}</span>
                            </span>
                            <span className={`app-switcher-badge t-num ${card.warm ? "is-warm" : ""}`}>
                              {card.badge}
                              {card.memoryMB > 0 ? ` · ${card.memoryMB} MB` : ""}
                            </span>
                          </div>

                          <Focusable
                            as="div"
                            autoFocus={idx === 0}
                            scroll="center"
                            aiLabel={`多任务卡片 ${card.title}`}
                            aiRole="button"
                            className="app-switcher-card"
                            onNav={(dir) => {
                              if (dir === "up") {
                                handleQuitCard(card.appId);
                                return true;
                              }
                              return false;
                            }}
                            onSelect={() => {
                              setSwitcherOpen(false);
                              launch(card.appId);
                            }}
                          >
                            {card.previewUrl ? (
                              <img src={card.previewUrl} alt={card.title} className="app-switcher-preview" />
                            ) : manifest ? (
                              <IconArt app={manifest} fill />
                            ) : null}

                            <div className="app-switcher-card-scrim" />
                            <div className="app-switcher-card-footer">
                              <span className="t-caption" style={{ color: "rgba(255,255,255,0.88)" }}>
                                {t("switcher.cardHint")}
                              </span>
                              <button
                                type="button"
                                className="app-switcher-quit-chip"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleQuitCard(card.appId);
                                }}
                              >
                                <ArrowUp size={13} />
                                <span>{t("topBar.quit")}</span>
                              </button>
                            </div>
                          </Focusable>
                        </motion.div>
                      );
                    })}
                  </AnimatePresence>
                </FocusGroup>
            )}

            <div className="app-switcher-hints t-footnote">
              <span>← / → 切换应用卡片</span>
              <span>↑ 上推卡片彻底退出并回收内存</span>
              <span>确认键 / 回车 返回应用 · 返回键退出视图</span>
            </div>
          </FocusScope>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
