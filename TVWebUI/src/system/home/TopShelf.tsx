import React, { useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { Play } from "lucide-react";
import type { AppManifest, ShelfHeroItem, TopShelfContent } from "../apps/types";
import type { WallpaperTopShelfMode } from "../bridge/types";
import { Focusable, FocusGroup } from "../focus/react";
import { useSystem } from "../apps/AppManager";
import { duration, ease, stagger } from "../motion/tokens";
import { useI18n } from "../i18n";
import { hexToRgb } from "./ambient";

const contentCache = new Map<string, TopShelfContent | null>();

function useShelfContent(app: AppManifest | null) {
  const [content, setContent] = useState<TopShelfContent | null>(() =>
    app ? contentCache.get(app.id) ?? null : null
  );
  useEffect(() => {
    if (!app) return;
    let alive = true;
    setContent(contentCache.get(app.id) ?? null);
    if (!app.topShelf) return;
    const t = window.setTimeout(async () => {
      try {
        const provider = await app.topShelf!();
        const c = await provider.load();
        contentCache.set(app.id, c);
        if (alive) setContent(c);
      } catch {
        /* provider 失败时保留缓存 */
      }
    }, 220);
    return () => {
      alive = false;
      window.clearTimeout(t);
    };
  }, [app]);
  return content;
}

interface Props {
  app: AppManifest | null;
  allApps: AppManifest[];
  dimmed: boolean;
  paused: boolean;
  wallpaperActive?: boolean;
  coexistMode?: WallpaperTopShelfMode;
}

/**
 * Top Shelf：首行（Dock）焦点应用提供的全幅内容。
 * carousel：剧照轮播 + Ken Burns + 交叉淡入；sectioned：海报行。
 * 无内容时展示由应用 tint 组成的流动极光与应用介绍。
 * 当启用了动态壁纸时，根据 coexistMode 智能融合/让位，避免与动态壁纸互相遮挡冲突。
 */
export const TopShelf: React.FC<Props> = ({
  app,
  allApps,
  dimmed,
  paused,
  wallpaperActive = false,
  coexistMode = "smart"
}) => {
  const content = useShelfContent(app);
  const { launch } = useSystem();
  const { t } = useI18n();
  const [page, setPage] = useState(0);
  const [ambient, setAmbient] = useState<string>(() => hexToRgb(app?.tint || "#1c2030", 0.5));
  const [failedLogo, setFailedLogo] = useState<string | null>(null);
  const heroFocusedRef = useRef(false);

  const heroItems: ShelfHeroItem[] = content?.style === "carousel" ? content.items : [];
  const hero = heroItems.length > 0 ? heroItems[page % heroItems.length] : null;
  const backdrop = hero?.image || (content?.style === "sectioned" ? content.backdrop : undefined);

  useEffect(() => setPage(0), [app?.id, content]);

  // 自动轮播
  useEffect(() => {
    if (paused || heroItems.length < 2) return;
    const id = window.setInterval(() => {
      if (!heroFocusedRef.current) setPage((p) => (p + 1) % heroItems.length);
    }, duration.shelfAutoAdvance * 1000);
    return () => window.clearInterval(id);
  }, [paused, heroItems.length]);

  // 环境光：有剧照时用剧照自身的高斯模糊版本（无需跨域读像素），否则用应用 tint
  useEffect(() => {
    setAmbient(hexToRgb(app?.tint || "#1c2030", backdrop ? 0.18 : 0.55));
  }, [backdrop, app?.tint]);

  const wallpaperOnly = wallpaperActive && coexistMode === "wallpaper_only";
  const smartCoexist = wallpaperActive && coexistMode === "smart";
  const shelfPriorityWithWallpaper = wallpaperActive && coexistMode === "shelf_priority";

  const showFullBackdrop =
    !wallpaperOnly &&
    !smartCoexist &&
    Boolean(backdrop) &&
    !(shelfPriorityWithWallpaper && dimmed);
  const showAurora = !wallpaperActive && !backdrop;

  const auroraTints = useMemo(() => {
    const idx = app ? allApps.findIndex((a) => a.id === app.id) : 0;
    const pick = (o: number) => allApps[(idx + o + allApps.length) % allApps.length]?.tint || "#334";
    return [app?.tint || "#0A84FF", pick(1), pick(-1)];
  }, [app, allApps]);

  if (wallpaperOnly) {
    return (
      <section className={`top-shelf is-wallpaper-only ${paused ? "is-paused" : ""}`} aria-hidden>
        <div className="shelf-dock-vignette" />
      </section>
    );
  }

  return (
    <motion.section
      className={`top-shelf ${paused ? "is-paused" : ""} ${smartCoexist ? "is-smart-coexist" : ""}`}
      animate={{
        opacity: dimmed ? (wallpaperActive ? 0.14 : 0.28) : 1,
        filter: dimmed ? "blur(24px)" : "blur(0px)"
      }}
      transition={{ duration: 0.5, ease: ease.out }}
    >
      {/* 环境光（未开启全局动态壁纸或全幅剧照模式下生效） */}
      {(!wallpaperActive || showFullBackdrop) && (
        <motion.div
          className="shelf-ambient"
          animate={{ backgroundColor: ambient }}
          transition={{ duration: duration.ambient, ease: ease.inOut }}
        />
      )}

      {/* 背景：剧照 或 极光 */}
      <AnimatePresence initial={false}>
        {showFullBackdrop && backdrop ? (
          <motion.div
            key={backdrop}
            className="shelf-backdrop"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: duration.shelfCrossfade, ease: ease.out }}
          >
            <img src={backdrop} alt="" className="kenburns" />
          </motion.div>
        ) : showAurora ? (
          <motion.div
            key={`aurora-${app?.id}`}
            className="shelf-aurora"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.9, ease: ease.out }}
          >
            {auroraTints.map((c, i) => (
              <span
                key={i}
                className={`aurora-blob b${i}`}
                style={{ background: `radial-gradient(circle, ${c} 0%, transparent 68%)` }}
              />
            ))}
          </motion.div>
        ) : null}
      </AnimatePresence>
      <div className={`shelf-scrim ${smartCoexist ? "is-smart-scrim" : ""}`} />

      {/* 内容环境光：剧照模糊后从底部漫上来，给 Dock 区域染上画面的颜色 */}
      <AnimatePresence initial={false}>
        {showFullBackdrop && backdrop && (
          <motion.div
            key={`glow-${backdrop}`}
            className="shelf-glow"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: duration.ambient, ease: ease.inOut }}
          >
            <img src={backdrop} alt="" />
          </motion.div>
        )}
      </AnimatePresence>

      {/* 智能融合模式：右侧悬浮 16:9 毛玻璃推荐卡，不遮挡动态壁纸 */}
      <AnimatePresence initial={false}>
        {smartCoexist && hero?.image && (
          <motion.div
            key={`smart-card-${hero.id}`}
            className="shelf-smart-preview"
            initial={{ opacity: 0, y: 12, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -8, scale: 0.96 }}
            transition={{ duration: 0.38, ease: ease.out }}
          >
            <img src={hero.image} alt={hero.title} />
            <div className="shelf-smart-preview-badge t-footnote">
              {app?.name} · {hero.title}
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* 文案 + 操作 */}
      <div className="shelf-copy">
        <AnimatePresence mode="wait" initial={false}>
          <motion.div
            key={hero ? hero.id : `intro-${app?.id}`}
            className="shelf-copy-inner"
            initial="hidden"
            animate="show"
            exit="exit"
            variants={{
              hidden: {},
              show: { transition: { staggerChildren: stagger } },
              exit: { opacity: 0, transition: { duration: 0.18 } }
            }}
          >
            {hero ? (
              <>
                {hero.meta && hero.meta.length > 0 && (
                  <Line className="shelf-meta t-caption">{hero.meta.join("  ·  ")}</Line>
                )}
                {hero.logo && failedLogo !== hero.logo ? (
                  <Line className="shelf-logo-wrap">
                    <img
                      src={hero.logo}
                      alt={hero.title}
                      className="shelf-logo"
                      onError={() => setFailedLogo(hero.logo || null)}
                    />
                  </Line>
                ) : (
                  <Line className="shelf-title t-title1">{hero.title}</Line>
                )}
                {hero.overview && <Line className="shelf-overview t-callout t-clamp2">{hero.overview}</Line>}
              </>
            ) : app ? (
              <>
                <Line className="shelf-meta t-caption">
                  {app.tier === "external"
                    ? `${t("home.tierExternalTag")}${app.category ? ` · ${app.category}` : ""}`
                    : `${t("home.tierSystemTag")}${app.category ? ` · ${app.category}` : ""}`}
                </Line>
                <Line className="shelf-title t-title1">{app.name}</Line>
                {app.description && <Line className="shelf-overview t-callout">{app.description}</Line>}
              </>
            ) : null}
          </motion.div>
        </AnimatePresence>

        {hero && (
          <FocusGroup id="shelf" className="shelf-actions">
            <Focusable
              className="shelf-play"
              onFocus={() => (heroFocusedRef.current = true)}
              onBlur={() => (heroFocusedRef.current = false)}
              onSelect={() => launch(hero.action.appId, { route: hero.action.route, params: hero.action.params })}
              onNav={(dir) => {
                if (heroItems.length < 2) return false;
                if (dir === "right") {
                  setPage((p) => (p + 1) % heroItems.length);
                  return true;
                }
                if (dir === "left") {
                  setPage((p) => (p - 1 + heroItems.length) % heroItems.length);
                  return true;
                }
                return false;
              }}
            >
              <Play size="1em" fill="currentColor" strokeWidth={0} />
              <span>{hero.actionLabel || (hero.progress && hero.progress > 0.01 ? t("topShelf.defaultResume") : t("topShelf.defaultOpen"))}</span>
              {hero.progress !== undefined && hero.progress > 0.01 && (
                <span className="shelf-play-progress">
                  <span style={{ width: `${Math.min(100, hero.progress * 100)}%` }} />
                </span>
              )}
            </Focusable>
            {heroItems.length > 1 && (
              <div className="shelf-dots">
                {heroItems.map((h, i) => (
                  <span key={h.id} className={i === page % heroItems.length ? "on" : ""} />
                ))}
              </div>
            )}
          </FocusGroup>
        )}

        {content?.style === "sectioned" && (
          <FocusGroup id="shelf" className="shelf-sections">
            {content.sections.slice(0, 1).map((sec) => (
              <div key={sec.title} className="shelf-section">
                <div className="t-caption t-secondary">{sec.title}</div>
                <div className="shelf-section-row">
                  {sec.items.slice(0, 6).map((it) => (
                    <Focusable
                      key={it.id}
                      className={`shelf-poster ${it.aspect === "landscape" ? "is-landscape" : ""}`}
                      onSelect={() => launch(it.action.appId, { route: it.action.route, params: it.action.params })}
                    >
                      <img src={it.image} alt={it.title} />
                      <div className="specular" />
                    </Focusable>
                  ))}
                </div>
              </div>
            ))}
          </FocusGroup>
        )}
      </div>
    </motion.section>
  );
};

const Line: React.FC<{ className?: string; children: React.ReactNode }> = ({ className, children }) => (
  <motion.div
    className={className}
    variants={{
      hidden: { opacity: 0, y: 14 },
      show: { opacity: 1, y: 0, transition: { duration: 0.5, ease: ease.out } }
    }}
  >
    {children}
  </motion.div>
);
