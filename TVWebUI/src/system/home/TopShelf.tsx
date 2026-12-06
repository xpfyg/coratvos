import React, { useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { Play } from "lucide-react";
import type { AppManifest, ShelfHeroItem, TopShelfContent } from "../apps/types";
import type { WallpaperTopShelfMode } from "../bridge/types";
import { Focusable, FocusGroup } from "../focus/react";
import { useSystem } from "../apps/AppManager";
import { duration, ease } from "../motion/tokens";
import { useI18n } from "../i18n";
import { hexToRgb } from "./ambient";

const contentCache = new Map<string, TopShelfContent | null>();
const decodedImageUrls = new Set<string>();
const inFlightDecodes = new Map<string, Promise<void>>();

function preDecodeImage(url: string, timeoutMs = 420): Promise<void> {
  if (!url || typeof Image === "undefined" || decodedImageUrls.has(url)) {
    return Promise.resolve();
  }
  const existing = inFlightDecodes.get(url);
  if (existing) return existing;

  const p = new Promise<void>((resolve) => {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      inFlightDecodes.delete(url);
      resolve();
    };
    const timer = window.setTimeout(done, timeoutMs);
    const img = new Image();
    img.decoding = "async";
    img.src = url;
    if (typeof img.decode === "function") {
      img
        .decode()
        .then(() => {
          decodedImageUrls.add(url);
          done();
        })
        .catch(() => done());
    } else {
      img.onload = () => {
        decodedImageUrls.add(url);
        done();
      };
      img.onerror = done;
    }
  });
  inFlightDecodes.set(url, p);
  return p;
}

function firstBackdropOf(content: TopShelfContent | null | undefined): string | undefined {
  if (!content) return undefined;
  if (content.style === "carousel") return content.items[0]?.image;
  if (content.style === "sectioned") return content.backdrop;
  return undefined;
}

interface ResolvedShelfState {
  displayApp: AppManifest | null;
  content: TopShelfContent | null;
}

/**
 * 原子化 TopShelf 内容加载器：
 * - 已命中缓存或无 topShelf provider 的应用 0ms 同步切换；
 * - 未命中缓存时保留上一帧视觉最多 300ms 宽限期，待 provider 返回后一次性切换，彻底消除“旧图 → 极光抢跑闪一下 → 真剧照”二段闪跳。
 */
function useShelfState(app: AppManifest | null, allApps: AppManifest[]): ResolvedShelfState {
  const [state, setState] = useState<ResolvedShelfState>(() => ({
    displayApp: app,
    content: app ? contentCache.get(app.id) ?? null : null
  }));

  // 启动后空闲静默预热首行（Dock 前 5 个应用）的 TopShelf 数据与首张剧照解码
  useEffect(() => {
    const dockApps = allApps.slice(0, 5).filter((a) => Boolean(a.topShelf) && !contentCache.has(a.id));
    if (dockApps.length === 0) return;
    let alive = true;
    const timers: number[] = [];
    dockApps.forEach((dockApp, idx) => {
      const t = window.setTimeout(async () => {
        if (!alive || contentCache.has(dockApp.id) || !dockApp.topShelf) return;
        try {
          const provider = await dockApp.topShelf();
          const c = await provider.load();
          contentCache.set(dockApp.id, c);
          const bg = firstBackdropOf(c);
          if (bg) void preDecodeImage(bg, 800);
        } catch {
          /* ignore prewarm error */
        }
      }, 350 + idx * 180);
      timers.push(t);
    });
    return () => {
      alive = false;
      timers.forEach((t) => window.clearTimeout(t));
    };
  }, [allApps]);

  useEffect(() => {
    if (!app) {
      setState({ displayApp: null, content: null });
      return;
    }

    let alive = true;
    const hasCached = contentCache.has(app.id);

    // 情况 1：无 topShelf provider，直接切换展示应用简介与极光
    if (!app.topShelf) {
      contentCache.set(app.id, null);
      setState({ displayApp: app, content: null });
      return;
    }

    // 情况 2：已命中缓存，0ms 立即提交并在后台静默刷新
    if (hasCached) {
      const cached = contentCache.get(app.id) ?? null;
      setState({ displayApp: app, content: cached });
      const bgTimer = window.setTimeout(async () => {
        try {
          const provider = await app.topShelf!();
          const fresh = await provider.load();
          contentCache.set(app.id, fresh);
          if (!alive) return;
          const prevKey = firstBackdropOf(cached) || "";
          const nextKey = firstBackdropOf(fresh) || "";
          const prevCount = cached?.style === "carousel" ? cached.items.length : 0;
          const nextCount = fresh?.style === "carousel" ? fresh.items.length : 0;
          if (prevKey !== nextKey || prevCount !== nextCount || Boolean(cached) !== Boolean(fresh)) {
            setState({ displayApp: app, content: fresh });
          }
        } catch {
          /* 刷新失败保留缓存 */
        }
      }, 450);
      return () => {
        alive = false;
        window.clearTimeout(bgTimer);
      };
    }

    // 情况 3：首次加载未缓存应用——短防抖 + 宽限期内保留上一帧，避免先闪极光再跳剧照
    let committed = false;
    const graceTimer = window.setTimeout(() => {
      if (alive && !committed) {
        committed = true;
        setState({ displayApp: app, content: null });
      }
    }, 320);

    const loadTimer = window.setTimeout(async () => {
      try {
        const provider = await app.topShelf!();
        const fresh = await provider.load();
        contentCache.set(app.id, fresh);
        const bg = firstBackdropOf(fresh);
        if (bg) await preDecodeImage(bg, 260);
        if (!alive) return;
        committed = true;
        window.clearTimeout(graceTimer);
        setState({ displayApp: app, content: fresh });
      } catch {
        if (!alive) return;
        if (!committed) {
          committed = true;
          window.clearTimeout(graceTimer);
          setState({ displayApp: app, content: null });
        }
      }
    }, 90);

    return () => {
      alive = false;
      window.clearTimeout(graceTimer);
      window.clearTimeout(loadTimer);
    };
  }, [app]);

  return state;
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
 * carousel：剧照轮播 + 预解码零黑底双缓冲淡入 + 单次 Ken Burns 停靠；sectioned：海报行。
 * 无内容时展示由应用 tint 组成的静息极光与应用介绍。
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
  const { displayApp, content } = useShelfState(app, allApps);
  const { launch } = useSystem();
  const { t } = useI18n();
  const [page, setPage] = useState(0);
  const [failedLogos, setFailedLogos] = useState<Record<string, true>>({});
  const heroFocusedRef = useRef(false);

  // 双缓冲剧照状态：baseBackdrop 底层常驻 opacity=1，incomingBackdrop 预解码完成后顶层 0→1 覆盖，杜绝交叉淡入漏黑底
  const [baseBackdrop, setBaseBackdrop] = useState<string | null>(null);
  const [incomingBackdrop, setIncomingBackdrop] = useState<string | null>(null);

  const heroItems: ShelfHeroItem[] = content?.style === "carousel" ? content.items : [];
  const hero = heroItems.length > 0 ? heroItems[page % heroItems.length] : null;
  const backdrop = hero?.image || (content?.style === "sectioned" ? content.backdrop : undefined);

  useEffect(() => setPage(0), [displayApp?.id, content]);

  // 自动轮播（提前预解码下一张剧照）
  useEffect(() => {
    if (paused || heroItems.length < 2) return;
    const nextImg = heroItems[(page + 1) % heroItems.length]?.image;
    if (nextImg) void preDecodeImage(nextImg, 800);
    const id = window.setInterval(() => {
      if (!heroFocusedRef.current) setPage((p) => (p + 1) % heroItems.length);
    }, duration.shelfAutoAdvance * 1000);
    return () => window.clearInterval(id);
  }, [paused, heroItems, page]);

  const wallpaperOnly = wallpaperActive && coexistMode === "wallpaper_only";
  const smartCoexist = wallpaperActive && coexistMode === "smart";
  const shelfPriorityWithWallpaper = wallpaperActive && coexistMode === "shelf_priority";

  const showFullBackdrop =
    !wallpaperOnly &&
    !smartCoexist &&
    Boolean(backdrop) &&
    !(shelfPriorityWithWallpaper && dimmed);
  const showAurora = !wallpaperActive && !showFullBackdrop;

  // 后台预解码目标剧照后再切入顶层淡入
  useEffect(() => {
    if (!showFullBackdrop || !backdrop) {
      setIncomingBackdrop(null);
      setBaseBackdrop(null);
      return;
    }
    if (backdrop === baseBackdrop) {
      if (incomingBackdrop !== null) {
        setIncomingBackdrop(null);
      }
      return;
    }
    if (backdrop === incomingBackdrop) return;

    let alive = true;
    void preDecodeImage(backdrop, 420).then(() => {
      if (!alive) return;
      if (!baseBackdrop) {
        setBaseBackdrop(backdrop);
        setIncomingBackdrop(null);
      } else {
        setIncomingBackdrop(backdrop);
      }
    });
    return () => {
      alive = false;
    };
  }, [showFullBackdrop, backdrop, baseBackdrop, incomingBackdrop]);

  // 兜底提交定时器：若 motion onAnimationComplete 被中断或跳过，560ms 后仍稳定提交并卸载 incomingBackdrop
  useEffect(() => {
    if (!incomingBackdrop) return;
    const timer = window.setTimeout(() => {
      setBaseBackdrop(incomingBackdrop);
      setIncomingBackdrop(null);
    }, 560);
    return () => window.clearTimeout(timer);
  }, [incomingBackdrop]);

  const ambientColor = useMemo(
    () => hexToRgb(displayApp?.tint || "#1c2030", showFullBackdrop ? 0.18 : 0.55),
    [displayApp?.tint, showFullBackdrop]
  );

  const auroraTints = useMemo(() => {
    const idx = displayApp ? allApps.findIndex((a) => a.id === displayApp.id) : 0;
    const pick = (o: number) => allApps[(idx + o + allApps.length) % allApps.length]?.tint || "#334";
    return [displayApp?.tint || "#0A84FF", pick(1), pick(-1)];
  }, [displayApp, allApps]);

  if (wallpaperOnly) {
    return (
      <section className={`top-shelf is-wallpaper-only ${paused ? "is-paused" : ""} ${dimmed ? "is-dimmed" : ""}`} aria-hidden>
        <div className="shelf-dock-vignette" />
      </section>
    );
  }

  const copyKey = hero
    ? `hero-${displayApp?.id}-${hero.id}`
    : content?.style === "sectioned"
      ? `sec-${displayApp?.id}`
      : `intro-${displayApp?.id || "none"}`;

  return (
    <motion.section
      className={`top-shelf ${paused ? "is-paused" : ""} ${dimmed ? "is-dimmed" : ""} ${smartCoexist ? "is-smart-coexist" : ""}`}
      animate={{
        opacity: dimmed ? (wallpaperActive ? 0.12 : 0.22) : 1
      }}
      transition={{ duration: 0.45, ease: ease.out }}
    >
      {/* 环境光（零 mask-image 纯单层径向渐变） */}
      {(!wallpaperActive || showFullBackdrop) && (
        <div
          className="shelf-ambient"
          style={{ ["--shelf-ambient" as string]: ambientColor }}
        />
      )}

      {/* 背景：双缓冲零黑底剧照 或 静息极光 */}
      {showFullBackdrop && baseBackdrop && (
        <div key={`base-${baseBackdrop}`} className="shelf-backdrop">
          <img src={baseBackdrop} alt="" className="kenburns" decoding="async" />
        </div>
      )}

      {showFullBackdrop && incomingBackdrop && (
        <motion.div
          key={`in-${incomingBackdrop}`}
          className="shelf-backdrop is-incoming"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ duration: 0.46, ease: ease.out }}
          onAnimationComplete={() => {
            setBaseBackdrop(incomingBackdrop);
            setIncomingBackdrop(null);
          }}
        >
          <img src={incomingBackdrop} alt="" className="kenburns" decoding="async" />
        </motion.div>
      )}

      <AnimatePresence initial={false}>
        {showAurora && (
          <motion.div
            key={`aurora-${displayApp?.id || "default"}`}
            className="shelf-aurora"
            initial={{ opacity: 0 }}
            animate={{ opacity: 0.72 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.65, ease: ease.out }}
          >
            {auroraTints.map((c, i) => (
              <span
                key={i}
                className={`aurora-blob b${i}`}
                style={{ background: `radial-gradient(circle, ${c} 0%, transparent 68%)` }}
              />
            ))}
          </motion.div>
        )}
      </AnimatePresence>

      <div className={`shelf-scrim ${smartCoexist ? "is-smart-scrim" : ""}`} />

      {/* 内容环境光：零遮罩单层径向渐变给 Dock 区域染上主色调 */}
      {showFullBackdrop && (baseBackdrop || incomingBackdrop) && <div className="shelf-glow" />}

      {/* 智能融合模式：右侧悬浮 16:9 推荐卡，不遮挡动态壁纸 */}
      <AnimatePresence initial={false}>
        {smartCoexist && hero?.image && (
          <motion.div
            key={`smart-card-${hero.id}`}
            className="shelf-smart-preview"
            initial={{ opacity: 0, y: 12, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -8, scale: 0.96 }}
            transition={{ duration: 0.36, ease: ease.out }}
          >
            <img src={hero.image} alt={hero.title} decoding="async" />
            <div className="shelf-smart-preview-badge t-footnote">
              {displayApp?.name} · {hero.title}
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* 文案 + 操作（统一单实例过渡，消除 mode="wait" 180ms 空白断档与按钮 0ms 上下跳动） */}
      <div className="shelf-copy">
        <motion.div
          key={copyKey}
          className="shelf-copy-inner"
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.34, ease: ease.out }}
        >
          {hero ? (
            <>
              {hero.meta && hero.meta.length > 0 && (
                <div className="shelf-meta t-caption">{hero.meta.join("  ·  ")}</div>
              )}
              {hero.logo && !failedLogos[hero.logo] ? (
                <div className="shelf-logo-wrap">
                  <img
                    src={hero.logo}
                    alt={hero.title}
                    className="shelf-logo"
                    decoding="async"
                    onError={() => {
                      const logoUrl = hero.logo;
                      if (!logoUrl) return;
                      setFailedLogos((prev) => (prev[logoUrl] ? prev : { ...prev, [logoUrl]: true }));
                    }}
                  />
                </div>
              ) : (
                <div className="shelf-title t-title1">{hero.title}</div>
              )}
              {hero.overview && <div className="shelf-overview t-callout t-clamp2">{hero.overview}</div>}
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
                  <span>
                    {hero.actionLabel ||
                      (hero.progress && hero.progress > 0.01 ? t("topShelf.defaultResume") : t("topShelf.defaultOpen"))}
                  </span>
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
            </>
          ) : displayApp ? (
            <>
              <div className="shelf-meta t-caption">
                {displayApp.tier === "external"
                  ? `${t("home.tierExternalTag")}${displayApp.category ? ` · ${displayApp.category}` : ""}`
                  : `${t("home.tierSystemTag")}${displayApp.category ? ` · ${displayApp.category}` : ""}`}
              </div>
              <div className="shelf-title t-title1">{displayApp.name}</div>
              {displayApp.description && <div className="shelf-overview t-callout">{displayApp.description}</div>}
            </>
          ) : null}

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
                        <img src={it.image} alt={it.title} decoding="async" />
                        <div className="specular" />
                      </Focusable>
                    ))}
                  </div>
                </div>
              ))}
            </FocusGroup>
          )}
        </motion.div>
      </div>
    </motion.section>
  );
};
