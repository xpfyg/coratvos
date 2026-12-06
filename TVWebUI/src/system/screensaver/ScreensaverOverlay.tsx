import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { Compass, Disc3, Film, Moon, Sparkles } from "lucide-react";
import { useAudioSession } from "../audio/AudioSession";
import type { SystemPhase } from "../apps/AppManager";
import { NativeBridge } from "../bridge/nativeBridge";
import type { AerialPlaylistResponse, ScreensaverStyle, SystemStatusSnapshot } from "../bridge/types";
import { FocusEngine } from "../focus/FocusEngine";
import { InputRouter } from "../input/InputRouter";
import { ease } from "../motion/tokens";
import { onScreensaverTrigger, useSystemPrefs } from "../prefs/systemPrefs";
import { useCommercialEntitlement } from "../commercial/entitlements";
import { useI18n, type TranslationKey } from "../i18n";
import { loadLocalStore, resolveArtworkURL } from "../../system-apps/nas-cinema/store";
import "./screensaver.css";

interface ScreensaverScene {
  id: string;
  kicker: string;
  title: string;
  subtitle: string;
  image: string;
  videoUrl?: string;
  cached?: boolean;
  source?: "builtin-cache" | "local-dir" | "remote";
}

const ORBIT_OFFSETS: Array<[number, number]> = [
  [0, 0],
  [28, -14],
  [-22, -18],
  [20, 16],
  [-26, 12]
];

function svgData(svg: string): string {
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

const AERIAL_SCENES: ScreensaverScene[] = [
  {
    id: "iceland-fjord",
    kicker: "AERIAL · ICELAND",
    title: "冰岛基尔丘山 · 极光峡湾",
    subtitle: "64°56'N  23°18'W · 左右方向键切换下一处风光 · 上键切换主题",
    image: svgData(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1920 1080">
      <defs>
        <linearGradient id="sky" x1="0" y1="0" x2="0.4" y2="1"><stop offset="0%" stop-color="#020817"/><stop offset="48%" stop-color="#0B2447"/><stop offset="100%" stop-color="#040B16"/></linearGradient>
        <linearGradient id="aur1" x1="0" y1="0" x2="1" y2="0.6"><stop offset="0%" stop-color="#00FFA3" stop-opacity="0"/><stop offset="42%" stop-color="#22D3EE" stop-opacity="0.58"/><stop offset="70%" stop-color="#34D399" stop-opacity="0.48"/><stop offset="100%" stop-color="#6366F1" stop-opacity="0"/></linearGradient>
        <linearGradient id="mt" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#0F2942"/><stop offset="100%" stop-color="#030712"/></linearGradient>
      </defs>
      <rect width="1920" height="1080" fill="url(#sky)"/>
      <path d="M-80 420 Q420 110 920 310 T1980 220 L1980 620 L-80 620 Z" fill="url(#aur1)"/>
      <path d="M0 720 L340 460 L660 640 L1080 390 L1460 580 L1920 420 L1920 1080 L0 1080 Z" fill="url(#mt)"/>
      <path d="M0 780 L520 620 L980 760 L1480 600 L1920 740 L1920 1080 L0 1080 Z" fill="#050B14" opacity="0.88"/>
      <circle cx="320" cy="180" r="2.2" fill="#FFF" opacity="0.7"/><circle cx="710" cy="140" r="1.8" fill="#FFF" opacity="0.55"/>
      <circle cx="1290" cy="160" r="2.4" fill="#FFF" opacity="0.75"/><circle cx="1640" cy="210" r="1.6" fill="#FFF" opacity="0.5"/>
    </svg>`)
  },
  {
    id: "dolomites-dawn",
    kicker: "AERIAL · ITALY",
    title: "多洛米蒂 · 三尖峰晨雾云海",
    subtitle: "46°37'N  12°18'E · 左右方向键切换下一处风光 · 上键切换主题",
    image: svgData(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1920 1080">
      <defs>
        <linearGradient id="dsky" x1="0" y1="0" x2="0.8" y2="1"><stop offset="0%" stop-color="#1E1B4B"/><stop offset="45%" stop-color="#7C2D12"/><stop offset="100%" stop-color="#111827"/></linearGradient>
        <radialGradient id="dsun" cx="68%" cy="32%" r="48%"><stop offset="0%" stop-color="#FDBA74" stop-opacity="0.75"/><stop offset="55%" stop-color="#F43F5E" stop-opacity="0.24"/><stop offset="100%" stop-color="#1E1B4B" stop-opacity="0"/></radialGradient>
      </defs>
      <rect width="1920" height="1080" fill="url(#dsky)"/>
      <rect width="1920" height="1080" fill="url(#dsun)"/>
      <path d="M0 740 L310 510 L560 660 L860 360 L1140 610 L1420 430 L1760 650 L1920 560 L1920 1080 L0 1080 Z" fill="#181825"/>
      <ellipse cx="780" cy="790" rx="1100" ry="110" fill="#FDE68A" opacity="0.1"/>
      <path d="M0 860 Q480 790 960 850 T1920 820 L1920 1080 L0 1080 Z" fill="#090B12"/>
    </svg>`)
  },
  {
    id: "patagonia-glacier",
    kicker: "AERIAL · PATAGONIA",
    title: "巴塔哥尼亚 · 莫雷诺蓝冰川",
    subtitle: "50°29'S  73°03'W · 左右方向键切换下一处风光 · 上键切换主题",
    image: svgData(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1920 1080">
      <defs>
        <linearGradient id="psky" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="#04152D"/><stop offset="55%" stop-color="#0E4A7B"/><stop offset="100%" stop-color="#051B2E"/></linearGradient>
        <linearGradient id="ice" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#7DD3FC" stop-opacity="0.6"/><stop offset="100%" stop-color="#0369A1" stop-opacity="0.85"/></linearGradient>
      </defs>
      <rect width="1920" height="1080" fill="url(#psky)"/>
      <path d="M0 640 L420 440 L760 580 L1220 350 L1660 550 L1920 460 L1920 1080 L0 1080 Z" fill="#0A2847"/>
      <path d="M120 790 L520 610 L860 710 L1320 560 L1760 690 L1920 650 L1920 1080 L0 1080 Z" fill="url(#ice)"/>
      <rect y="830" width="1920" height="250" fill="#020B17" opacity="0.72"/>
    </svg>`)
  },
  {
    id: "tokyo-midnight",
    kicker: "AERIAL · TOKYO BAY",
    title: "东京湾 · 午夜都会星轨",
    subtitle: "35°39'N  139°46'E · 左右方向键切换下一处风光 · 上键切换主题",
    image: svgData(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1920 1080">
      <defs>
        <linearGradient id="tsky" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#09071A"/><stop offset="55%" stop-color="#1E103D"/><stop offset="100%" stop-color="#050814"/></linearGradient>
        <radialGradient id="tglow" cx="52%" cy="68%" r="55%"><stop offset="0%" stop-color="#EC4899" stop-opacity="0.38"/><stop offset="50%" stop-color="#38BDF8" stop-opacity="0.2"/><stop offset="100%" stop-color="#09071A" stop-opacity="0"/></radialGradient>
      </defs>
      <rect width="1920" height="1080" fill="url(#tsky)"/>
      <rect width="1920" height="1080" fill="url(#tglow)"/>
      <g fill="#0A0E1C" opacity="0.92">
        <rect x="140" y="540" width="110" height="540"/><rect x="280" y="470" width="140" height="610"/>
        <rect x="460" y="580" width="120" height="500"/><rect x="860" y="400" width="160" height="680"/>
        <rect x="1080" y="510" width="130" height="570"/><rect x="1440" y="450" width="150" height="630"/>
      </g>
      <path d="M0 910 Q960 830 1920 920" stroke="#38BDF8" stroke-width="5" fill="none" opacity="0.5"/>
    </svg>`)
  },
  {
    id: "sahara-cosmos",
    kicker: "AERIAL · NAMIB DESERT",
    title: "纳米布红沙丘 · 银河静夜",
    subtitle: "24°44'S  15°22'E · 左右方向键切换下一处风光 · 上键切换主题",
    image: svgData(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1920 1080">
      <defs>
        <linearGradient id="nsky" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="#04050F"/><stop offset="50%" stop-color="#1B143B"/><stop offset="100%" stop-color="#2D1622"/></linearGradient>
        <linearGradient id="dune" x1="0" y1="0" x2="1" y2="0.6"><stop offset="0%" stop-color="#9A3412"/><stop offset="100%" stop-color="#1C0E14"/></linearGradient>
      </defs>
      <rect width="1920" height="1080" fill="url(#nsky)"/>
      <path d="M-60 220 Q720 40 1960 440" stroke="#A78BFA" stroke-width="110" stroke-opacity="0.12" fill="none"/>
      <path d="M0 780 Q540 540 1040 720 T1920 660 L1920 1080 L0 1080 Z" fill="url(#dune)"/>
      <path d="M0 880 Q680 710 1320 840 T1920 790 L1920 1080 L0 1080 Z" fill="#12080D" opacity="0.88"/>
    </svg>`)
  }
];

const COSMOS_SCENE_IMAGE = svgData(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1920 1080">
  <defs>
    <radialGradient id="cbg" cx="46%" cy="44%" r="72%">
      <stop offset="0%" stop-color="#1E1042"/>
      <stop offset="38%" stop-color="#09071A"/>
      <stop offset="100%" stop-color="#010206"/>
    </radialGradient>
    <radialGradient id="neb1" cx="62%" cy="38%" r="46%">
      <stop offset="0%" stop-color="#38BDF8" stop-opacity="0.45"/>
      <stop offset="45%" stop-color="#818CF8" stop-opacity="0.22"/>
      <stop offset="100%" stop-color="#000" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="neb2" cx="32%" cy="66%" r="44%">
      <stop offset="0%" stop-color="#F472B6" stop-opacity="0.34"/>
      <stop offset="55%" stop-color="#7C3AED" stop-opacity="0.16"/>
      <stop offset="100%" stop-color="#000" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="1920" height="1080" fill="url(#cbg)"/>
  <rect width="1920" height="1080" fill="url(#neb1)"/>
  <rect width="1920" height="1080" fill="url(#neb2)"/>
  <g fill="#FFF">
    <circle cx="260" cy="190" r="2.2" opacity="0.8"/><circle cx="520" cy="130" r="1.4" opacity="0.6"/>
    <circle cx="880" cy="240" r="2.8" opacity="0.9"/><circle cx="1180" cy="170" r="1.6" opacity="0.7"/>
    <circle cx="1560" cy="280" r="2.5" opacity="0.85"/><circle cx="1740" cy="160" r="1.5" opacity="0.5"/>
    <circle cx="420" cy="540" r="1.8" opacity="0.65"/><circle cx="1320" cy="640" r="2.2" opacity="0.75"/>
    <circle cx="690" cy="790" r="1.5" opacity="0.5"/><circle cx="1040" cy="480" r="3.2" opacity="0.95"/>
  </g>
</svg>`);

function detectWeakNetworkClient(
  aerialData: AerialPlaylistResponse | null,
  status: SystemStatusSnapshot | null
): boolean {
  if (typeof navigator !== "undefined") {
    if (navigator.onLine === false) return true;
    const conn = (navigator as Navigator & {
      connection?: { effectiveType?: string; saveData?: boolean };
    }).connection;
    if (conn) {
      if (conn.saveData) return true;
      if (conn.effectiveType === "slow-2g" || conn.effectiveType === "2g") return true;
    }
  }
  if (aerialData) {
    if (!aerialData.networkOnline || aerialData.lowBandwidthHint) return true;
  }
  if (status?.networkQuality) {
    if (!status.networkQuality.online || status.networkQuality.weakNetwork) return true;
  }
  return false;
}

export const ScreensaverOverlay: React.FC<{
  phase: SystemPhase;
  suppressed?: boolean;
  onActiveChange?: (active: boolean) => void;
  initialActive?: boolean;
  videoLoadTimeoutMs?: number;
}> = ({ phase, suppressed = false, onActiveChange, initialActive = false, videoLoadTimeoutMs = 4500 }) => {
  const [prefs, setPrefs] = useSystemPrefs();
  const { isPro } = useCommercialEntitlement();
  const { t } = useI18n();
  const audio = useAudioSession();
  const [active, setActive] = useState(initialActive && !suppressed);
  const activeRef = useRef(active);
  activeRef.current = active;

  useEffect(() => {
    if (suppressed && active) {
      setActive(false);
    }
  }, [suppressed, active]);

  useEffect(() => {
    onActiveChange?.(active);
    return () => {
      if (active) onActiveChange?.(false);
    };
  }, [active, onActiveChange]);

  const [now, setNow] = useState(() => new Date());
  const [orbitIdx, setOrbitIdx] = useState(0);
  const [sceneIdx, setSceneIdx] = useState(0);
  const [themeBanner, setThemeBanner] = useState<string | null>(null);
  const [sysStatus, setSysStatus] = useState<SystemStatusSnapshot | null>(null);
  const [aerialData, setAerialData] = useState<AerialPlaylistResponse | null>(null);
  const [failedVideoIds, setFailedVideoIds] = useState<Set<string>>(() => new Set());
  const [loadedVideoIds, setLoadedVideoIds] = useState<Set<string>>(() => new Set());
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const rawStyle: ScreensaverStyle = prefs.screensaverStyle || "aerial";
  const style: ScreensaverStyle = rawStyle === "cosmos" && !isPro ? "aerial" : rawStyle;

  useEffect(() => {
    if (!active || style !== "aerial") return;
    let cancelled = false;
    void Promise.all([
      NativeBridge.system.getStatus().catch(() => null),
      NativeBridge.screensaver.getAerials().catch(() => null)
    ]).then(([st, aer]) => {
      if (cancelled || !mountedRef.current) return;
      if (st) setSysStatus(st);
      if (aer) setAerialData(aer);
    });
    return () => {
      cancelled = true;
    };
  }, [active, style, prefs.aerialVideoDirs]);

  const isLowFx =
    typeof document !== "undefined" && document.documentElement.classList.contains("cora-low-fx");
  const isCompact =
    sysStatus?.memoryTier === "compact" || aerialData?.memoryTier === "compact" || isLowFx;
  const isWeakNetwork = detectWeakNetworkClient(aerialData, sysStatus);

  const fallbackAerialScenes = useMemo<ScreensaverScene[]>(
    () => [
      { ...AERIAL_SCENES[0], title: t("screensaver.scene1.title"), subtitle: t("screensaver.scene1.sub") },
      { ...AERIAL_SCENES[1], title: t("screensaver.scene2.title"), subtitle: t("screensaver.scene2.sub") },
      { ...AERIAL_SCENES[2], title: t("screensaver.scene3.title"), subtitle: t("screensaver.scene3.sub") },
      { ...AERIAL_SCENES[3], title: t("screensaver.scene4.title"), subtitle: t("screensaver.scene4.sub") },
      { ...AERIAL_SCENES[4], title: t("screensaver.scene5.title"), subtitle: t("screensaver.scene5.sub") }
    ],
    [t]
  );

  const aerialScenes = useMemo<ScreensaverScene[]>(() => {
    if (isCompact) {
      return fallbackAerialScenes;
    }
    const items = aerialData?.items;
    if (!items || items.length === 0) {
      return fallbackAerialScenes;
    }
    const fallbackById = new Map(fallbackAerialScenes.map((s) => [s.id, s]));
    return items.map((item, idx) => {
      const fb = fallbackById.get(item.id) || fallbackAerialScenes[idx % fallbackAerialScenes.length];
      const isLocallyAvailable = Boolean(item.cached || item.ready);
      const rawUrl = item.videoUrl || item.url;
      const allowVideo = Boolean(rawUrl) && (isLocallyAvailable || !isWeakNetwork);
      return {
        id: item.id,
        kicker: item.source === "local-dir" ? t("screensaver.localAerialKicker") : item.kicker || fb.kicker,
        title: fb && item.source !== "local-dir" && fallbackById.has(item.id) ? fb.title : item.title || fb.title,
        subtitle:
          fb && item.source !== "local-dir" && fallbackById.has(item.id)
            ? fb.subtitle
            : item.subtitle || fb.subtitle,
        image: fb.image,
        videoUrl: allowVideo ? rawUrl : undefined,
        cached: isLocallyAvailable,
        source: item.source
      };
    });
  }, [aerialData?.items, fallbackAerialScenes, isCompact, isWeakNetwork, t]);

  const cosmosScene = useMemo<ScreensaverScene>(
    () => ({
      id: "cosmos-m42",
      kicker: "CORAOS PRO · DEEP COSMOS 4K",
      title: t("screensaver.cosmos.title"),
      subtitle: t("screensaver.cosmos.sub"),
      image: COSMOS_SCENE_IMAGE
    }),
    [t]
  );

  useEffect(() => {
    if (FocusEngine.lastInputTs === 0) {
      FocusEngine.markInput();
    }
  }, []);

  useEffect(() => {
    return onScreensaverTrigger(() => {
      if (suppressed) return;
      FocusEngine.markInput();
      setNow(new Date());
      setFailedVideoIds(new Set());
      setLoadedVideoIds(new Set());
      setActive(true);
    });
  }, [suppressed]);

  // 构建影院海报画廊列表（读取 NAS 影院已刮削高清剧照，无剧照则回退航拍库）
  const galleryScenes = useMemo<ScreensaverScene[]>(() => {
    if (!active) return fallbackAerialScenes;
    try {
      const store = loadLocalStore();
      const hits = store.items
        .filter((it) => Boolean(it.backdropURL || it.posterURL))
        .slice(0, 14)
        .map((it) => ({
          id: `nas-${it.id}`,
          kicker: t("screensaver.galleryKicker"),
          title: it.title,
          subtitle: [it.year, it.genres?.slice(0, 2).join(" / "), it.rating ? `★ ${it.rating.toFixed(1)}` : ""]
            .filter(Boolean)
            .join("  ·  "),
          image: resolveArtworkURL(it.backdropURL || it.posterURL) || ""
        }))
        .filter((s) => Boolean(s.image));
      return hits.length > 0 ? hits : fallbackAerialScenes;
    } catch {
      return fallbackAerialScenes;
    }
  }, [active, fallbackAerialScenes, t]);

  const activeScenes = style === "cosmos" ? [cosmosScene] : style === "gallery" ? galleryScenes : aerialScenes;
  const currentScene = activeScenes[sceneIdx % activeScenes.length] || fallbackAerialScenes[0];

  const markVideoFailed = useCallback((sceneId: string) => {
    setFailedVideoIds((prev) => {
      if (prev.has(sceneId)) return prev;
      const next = new Set(prev);
      next.add(sceneId);
      return next;
    });
  }, []);

  const markVideoLoaded = useCallback((sceneId: string) => {
    setLoadedVideoIds((prev) => {
      if (prev.has(sceneId)) return prev;
      const next = new Set(prev);
      next.add(sceneId);
      return next;
    });
  }, []);

  const shouldRenderVideo =
    active &&
    style === "aerial" &&
    !isCompact &&
    Boolean(currentScene.videoUrl) &&
    !failedVideoIds.has(currentScene.id);

  // Watchdog: fall back smoothly to SVG illustration if 4K video stalls before first frame
  useEffect(() => {
    if (!shouldRenderVideo || loadedVideoIds.has(currentScene.id)) return;
    const targetId = currentScene.id;
    const timer = window.setTimeout(() => {
      markVideoFailed(targetId);
    }, videoLoadTimeoutMs);
    return () => window.clearTimeout(timer);
  }, [shouldRenderVideo, currentScene.id, loadedVideoIds, markVideoFailed, videoLoadTimeoutMs]);

  const showThemeHint = useCallback(
    (nextStyle: ScreensaverStyle) => {
      const label = t(`screensaver.style.${nextStyle}` as TranslationKey);
      setThemeBanner(t("screensaver.themeToast", { label }));
    },
    [t]
  );

  useEffect(() => {
    if (!themeBanner) return;
    const timer = window.setTimeout(() => setThemeBanner(null), 2000);
    return () => window.clearTimeout(timer);
  }, [themeBanner]);

  const cycleStyle = useCallback(() => {
    const order: ScreensaverStyle[] = isPro
      ? ["aerial", "gallery", "aurora", "minimal", "cosmos"]
      : ["aerial", "gallery", "aurora", "minimal"];
    const idx = order.indexOf(style);
    const next = order[(idx + 1) % order.length];
    NativeBridge.sound("select");
    setPrefs({ screensaverStyle: next });
    showThemeHint(next);
  }, [isPro, setPrefs, showThemeHint, style]);

  const stepScene = useCallback(
    (delta: 1 | -1) => {
      NativeBridge.sound("focus", { dir: delta > 0 ? "right" : "left" });
      setSceneIdx((prev) => (prev + delta + activeScenes.length) % activeScenes.length);
    },
    [activeScenes.length]
  );

  // 空闲检测：屏保 & 自动休眠（视频播放、投屏或外部频道期间绝不打断）
  useEffect(() => {
    const id = window.setInterval(() => {
      const isMediaBusy =
        suppressed || document.documentElement.classList.contains("native-video-playing") || phase === "web";
      if (isMediaBusy) {
        FocusEngine.markInput();
        return;
      }

      const idleMs = performance.now() - FocusEngine.lastInputTs;
      if (prefs.autoSleepMinutes > 0 && idleMs >= prefs.autoSleepMinutes * 60_000) {
        FocusEngine.markInput();
        setActive(false);
        void NativeBridge.system.powerAction("sleep");
        return;
      }
      if (!active && prefs.screensaverMinutes > 0 && idleMs >= prefs.screensaverMinutes * 60_000) {
        setNow(new Date());
        setFailedVideoIds(new Set());
        setLoadedVideoIds(new Set());
        setActive(true);
      }
    }, 5000);
    return () => window.clearInterval(id);
  }, [active, phase, suppressed, prefs.screensaverMinutes, prefs.autoSleepMinutes]);

  // 屏保激活时：更新时钟、每 30s 防烧屏位移、每 26s 自动轮播下一幅风光
  useEffect(() => {
    if (!active) return;
    const clockTimer = window.setInterval(() => setNow(new Date()), 10_000);
    const orbitTimer = window.setInterval(() => setOrbitIdx((i) => (i + 1) % ORBIT_OFFSETS.length), 30_000);
    const slideTimer = window.setInterval(() => setSceneIdx((s) => s + 1), 26_000);
    return () => {
      window.clearInterval(clockTimer);
      window.clearInterval(orbitTimer);
      window.clearInterval(slideTimer);
    };
  }, [active]);

  // 屏保内交互：左/右键切图、上键切主题、确认/返回/点击/远程控制命令唤醒退出（禁止透传到 AppManager）
  useLayoutEffect(() => {
    if (!active) return;
    const offModal = InputRouter.pushModalOverlay("screensaver");
    const handledCmds = new WeakSet<object>();
    const dismiss = (e?: Event) => {
      if (e) {
        e.preventDefault();
        e.stopPropagation();
      }
      if (!activeRef.current) return;
      activeRef.current = false;
      FocusEngine.markInput();
      NativeBridge.sound("back");
      setActive(false);
    };
    const handleRemoteCmd = (cmd: Parameters<Parameters<typeof NativeBridge.onRemoteCommand>[0]>[0]): boolean => {
      if (!activeRef.current || !cmd || typeof cmd !== "object") return false;
      if (cmd.type === "audio" || cmd.type === "volume_hud" || cmd.type === "cast") return false;
      handledCmds.add(cmd);
      if (cmd.type === "nav") {
        if (cmd.key === "right") {
          stepScene(1);
          return true;
        }
        if (cmd.key === "left") {
          stepScene(-1);
          return true;
        }
        if (cmd.key === "up") {
          cycleStyle();
          return true;
        }
        dismiss();
        return true;
      }
      dismiss();
      return true;
    };
    InputRouter.setScreensaverHandler(handleRemoteCmd);
    const offBack = InputRouter.pushBackHandler(() => {
      dismiss();
      return true;
    });
    const onPointerDown = (e: Event) => dismiss(e);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "MediaPlayPause" || e.key === "MediaTrackNext" || e.key === "MediaTrackPrevious") return;
      if (e.key === "ArrowRight") {
        e.preventDefault();
        e.stopPropagation();
        stepScene(1);
        return;
      }
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        e.stopPropagation();
        stepScene(-1);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        e.stopPropagation();
        cycleStyle();
        return;
      }
      dismiss(e);
    };
    const onWheel = (e: Event) => dismiss(e);

    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("wheel", onWheel, true);
    const unsubRemote = NativeBridge.onRemoteCommand((cmd) => {
      if (!cmd || (typeof cmd === "object" && handledCmds.has(cmd))) return;
      handleRemoteCmd(cmd);
    });

    return () => {
      offModal();
      offBack();
      InputRouter.setScreensaverHandler(null);
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("wheel", onWheel, true);
      unsubRemote();
    };
  }, [active, cycleStyle, stepScene]);

  const rawHour = now.getHours();
  const displayHour = prefs.clock24h ? rawHour : rawHour % 12 || 12;
  const hh = String(displayHour).padStart(2, "0");
  const mm = String(now.getMinutes()).padStart(2, "0");
  const period = prefs.clock24h ? "" : rawHour >= 12 ? t("clock.pm") : t("clock.am");
  const [ox, oy] = ORBIT_OFFSETS[orbitIdx];
  const weekdayStr = t(`clock.weekday.${now.getDay()}` as TranslationKey);
  const dateText = t("clock.dateFormat", {
    month: now.getMonth() + 1,
    day: now.getDate(),
    weekday: weekdayStr
  });

  const captionSubtitle =
    style === "aerial" && isCompact
      ? `${currentScene.subtitle} · ${t("screensaver.compactFallback")}`
      : style === "aerial" && !shouldRenderVideo && currentScene.videoUrl === undefined && isWeakNetwork
        ? `${currentScene.subtitle} · ${t("screensaver.weakNetFallback")}`
        : currentScene.subtitle;

  return (
    <AnimatePresence>
      {active && (
        <motion.div
          className={`tv-screensaver ${style === "minimal" ? "is-minimal" : ""}`}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.65, ease: ease.out }}
        >
          {(style === "aerial" || style === "gallery" || style === "cosmos") && (
            <div className="tv-ss-stage">
              <AnimatePresence mode="sync" initial={false}>
                <motion.div
                  key={`${currentScene.id}-${shouldRenderVideo ? "video" : "img"}`}
                  className={`tv-ss-backdrop ${shouldRenderVideo ? "is-video" : ""}`}
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  transition={{ duration: 1.1, ease: ease.inOut }}
                >
                  {shouldRenderVideo ? (
                    <video
                      key={currentScene.id}
                      className="tv-ss-backdrop-video"
                      src={currentScene.videoUrl}
                      poster={currentScene.image}
                      autoPlay
                      loop
                      muted
                      playsInline
                      preload="auto"
                      onCanPlay={() => markVideoLoaded(currentScene.id)}
                      onLoadedData={() => markVideoLoaded(currentScene.id)}
                      onError={() => markVideoFailed(currentScene.id)}
                    />
                  ) : (
                    <img className="tv-ss-backdrop-media" src={currentScene.image} alt={currentScene.title} />
                  )}
                </motion.div>
              </AnimatePresence>
              <div className="tv-ss-vignette" />

              <motion.div
                className="tv-ss-caption-wrap"
                animate={{ x: ox * 0.45, y: oy * 0.45 }}
                transition={{ duration: 2.4, ease: ease.inOut }}
              >
                <motion.div
                  key={currentScene.id}
                  initial={{ opacity: 0, y: 12 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.5, ease: ease.out }}
                >
                  <div className="tv-ss-kicker">
                    {style === "gallery" ? <Film size="1em" /> : <Compass size="1em" />}
                    <span>{currentScene.kicker}</span>
                  </div>
                  <div className="tv-ss-loc-title">{currentScene.title}</div>
                  <div className="tv-ss-loc-sub">{captionSubtitle}</div>
                </motion.div>
              </motion.div>

              <motion.div
                className="tv-ss-corner-clock"
                animate={{ x: -ox * 0.45, y: oy * 0.45 }}
                transition={{ duration: 2.4, ease: ease.inOut }}
              >
                <div className="tv-ss-corner-time">
                  {period && <span className="tv-ss-period t-title3">{period}</span>}
                  {hh}:{mm}
                </div>
                <div className="tv-ss-corner-date">{dateText}</div>
              </motion.div>
            </div>
          )}

          {style === "aurora" && (
            <div className="tv-ss-center-stage">
              <div className="tv-ss-aurora">
                <span className="aurora-blob b0" style={{ background: "#0A84FF" }} />
                <span className="aurora-blob b1" style={{ background: "#5E5CE6" }} />
                <span className="aurora-blob b2" style={{ background: "#30D158" }} />
              </div>
              <motion.div
                className="tv-ss-clock-wrap"
                animate={{ x: ox, y: oy }}
                transition={{ duration: 2.4, ease: ease.inOut }}
              >
                <div className="tv-ss-time t-num">
                  {period && <span className="tv-ss-period t-title3">{period}</span>}
                  {hh}:{mm}
                </div>
                <div className="tv-ss-date t-headline">{dateText}</div>
                <div className="tv-ss-hint t-footnote">{t("screensaver.wakeHint")}</div>
              </motion.div>
            </div>
          )}

          {style === "minimal" && (
            <div className="tv-ss-center-stage">
              <motion.div
                className="tv-ss-clock-wrap"
                animate={{ x: ox * 1.4, y: oy * 1.4 }}
                transition={{ duration: 2.4, ease: ease.inOut }}
              >
                <div className="tv-ss-minimal-time">
                  {period && <span className="tv-ss-period t-title3">{period}</span>}
                  {hh}:{mm}
                </div>
                <div className="tv-ss-minimal-date">{dateText}</div>
              </motion.div>
            </div>
          )}

          <AnimatePresence>
            {themeBanner && (
              <motion.div
                className="tv-ss-theme-toast"
                initial={{ opacity: 0, y: -16 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -12 }}
              >
                {style === "minimal" ? <Moon size="1em" /> : <Sparkles size="1em" />}
                <span>{themeBanner}</span>
              </motion.div>
            )}
          </AnimatePresence>

          {audio.currentTrack && (
            <div className="tv-ss-now-playing">
              <div className="tv-ss-np-cover">
                {audio.currentTrack.coverUrl ? (
                  <img src={audio.currentTrack.coverUrl} alt={audio.currentTrack.title} />
                ) : (
                  <Disc3 size="1.4em" />
                )}
              </div>
              <div className="tv-ss-np-meta">
                <div className="tv-ss-np-title">{audio.currentTrack.title}</div>
                <div className="tv-ss-np-artist">{audio.currentTrack.artist}</div>
              </div>
            </div>
          )}
        </motion.div>
      )}
    </AnimatePresence>
  );
};
