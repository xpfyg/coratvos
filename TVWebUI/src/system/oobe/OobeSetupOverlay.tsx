import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle2,
  Globe,
  Monitor,
  RefreshCw,
  Sparkles,
  Speaker,
  Wifi
} from "lucide-react";
import { useSystem } from "../apps/AppManager";
import { NativeBridge, isNativeHost } from "../bridge/nativeBridge";
import type {
  AIConfigSnapshot,
  ApHotspotInfo,
  DisplayModeInfo,
  ResolvedLocale,
  SystemStatusSnapshot
} from "../bridge/types";
import { FocusEngine } from "../focus/FocusEngine";
import { Focusable, FocusGroup, FocusScope } from "../focus/react";
import { InputRouter } from "../input/InputRouter";
import { ease, spring } from "../motion/tokens";
import { getSystemPrefs, onOobeTrigger, updateSystemPrefs } from "../prefs/systemPrefs";
import { useI18n } from "../i18n";
import { TVButton, TVListRow, TVTextField, TVToggleRow } from "../../sdk/components";
import { QRCodeSVG } from "../home/QRCodeSVG";
import "./oobe.css";

const OOBE_DONE_KEY = "coraos.oobe.done";

export type OobeStep = 1 | 2 | 3 | 4;

const LANGUAGE_CHOICES: ReadonlyArray<{ code: ResolvedLocale; nativeName: string; region: string }> = [
  { code: "zh-CN", nativeName: "简体中文", region: "中国大陆" },
  { code: "zh-TW", nativeName: "繁體中文", region: "台灣 / 香港" },
  { code: "en", nativeName: "English", region: "United States / Global" },
  { code: "ja", nativeName: "日本語", region: "日本" }
];

export function isOobeDismissed(): boolean {
  try {
    if (getSystemPrefs().oobeCompleted === true) return true;
    return typeof localStorage !== "undefined" && localStorage.getItem(OOBE_DONE_KEY) === "1";
  } catch {
    return false;
  }
}

export function markOobeDismissed(): void {
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(OOBE_DONE_KEY, "1");
    }
  } catch {
    /* ignore */
  }
  updateSystemPrefs({ oobeCompleted: true });
}

function hasOobeQueryParam(): boolean {
  try {
    if (typeof window === "undefined" || !window.location?.search) return false;
    return new URLSearchParams(window.location.search).get("oobe") === "1";
  } catch {
    return false;
  }
}

function appendOobeParam(rawUrl: string): string {
  const clean = String(rawUrl || "").trim();
  if (!clean) return "";
  try {
    const u = new URL(clean);
    u.searchParams.set("oobe", "1");
    return u.toString();
  } catch {
    return clean.includes("?") ? `${clean}&oobe=1` : `${clean}?oobe=1`;
  }
}

export interface OobeSetupOverlayProps {
  forceOpen?: boolean;
  initialStep?: OobeStep;
}

/**
 * 全屏沉浸式 tvOS 开箱向导（OOBE）：
 * 1. 语言选择（实时切换系统语言）
 * 2. 手机扫码连热点配网 + 同步 LLM API Key
 * 3. 自动检测 4K HDR 显示模式与硬件音频直通能力
 * 4. 丝滑进入桌面
 */
export const OobeSetupOverlay: React.FC<OobeSetupOverlayProps> = ({ forceOpen = false, initialStep = 1 }) => {
  const { apps, toast } = useSystem();
  const { t, locale, setLanguage } = useI18n();

  const previewQuery = hasOobeQueryParam();
  const [open, setOpen] = useState(() => Boolean(forceOpen || previewQuery));
  const [previewMode, setPreviewMode] = useState(() => Boolean(forceOpen || previewQuery));
  const previewModeRef = useRef(previewMode);
  previewModeRef.current = previewMode;
  const [step, setStep] = useState<OobeStep>(initialStep);

  const [status, setStatus] = useState<SystemStatusSnapshot | null>(null);
  const [aiConfig, setAiConfig] = useState<AIConfigSnapshot | null>(null);
  const [displayModes, setDisplayModes] = useState<DisplayModeInfo[]>([]);
  const [detectingAv, setDetectingAv] = useState(false);

  const [wifiNetworks, setWifiNetworks] = useState<SystemStatusSnapshot["wifi"]["networks"]>([]);
  const [selectedSsid, setSelectedSsid] = useState<string>("");
  const [wifiPassword, setWifiPassword] = useState<string>("");
  const [wifiConnecting, setWifiConnecting] = useState(false);
  const [wifiError, setWifiError] = useState<string>("");

  const firstAppIdRef = useRef<string | null>(null);
  firstAppIdRef.current = apps[0]?.id ?? null;

  const hotspot: ApHotspotInfo | null = status?.apHotspot?.active ? status.apHotspot : null;
  const hostname = status?.hostname || "CoraOS";

  const hasLan = useMemo(() => {
    if (!status) return false;
    const lanOk = Array.isArray(status.lanIPs) && status.lanIPs.some((ip) => ip && !ip.startsWith("10.42.0."));
    const ifaceOk =
      Array.isArray(status.networkInfo?.interfaces) &&
      status.networkInfo.interfaces.some((i) => i.address && !i.address.startsWith("10.42.0."));
    return lanOk || ifaceOk || Boolean(status.wifi?.connectedSsid);
  }, [status]);

  const pollOnboardingState = useCallback(async () => {
    try {
      const [s, ai] = await Promise.all([
        NativeBridge.system.getStatus().catch(() => null),
        NativeBridge.ai.getConfig().catch(() => null)
      ]);
      if (s) {
        setStatus(s);
        if (s.wifi?.networks?.length) {
          setWifiNetworks(s.wifi.networks);
        }
        const ap = s.apHotspot?.active ? s.apHotspot : null;
        const lanPresent =
          (Array.isArray(s.lanIPs) && s.lanIPs.some((ip) => ip && !ip.startsWith("10.42.0."))) ||
          (Array.isArray(s.networkInfo?.interfaces) &&
            s.networkInfo.interfaces.some((i) => i.address && !i.address.startsWith("10.42.0."))) ||
          Boolean(s.wifi?.connectedSsid);

        if (s.prefs?.oobeCompleted === true) {
          markOobeDismissed();
          if (!previewModeRef.current) {
            setOpen(false);
          }
        } else if (!isOobeDismissed()) {
          if (ap || (s.tvosMode && !lanPresent) || isNativeHost()) {
            setOpen(true);
          }
        }
      }
      if (ai) setAiConfig(ai);
    } catch {
      /* ignore polling error */
    }
  }, []);

  const detectAvCapabilities = useCallback(async () => {
    setDetectingAv(true);
    try {
      const [s, modes] = await Promise.all([
        NativeBridge.system.getStatus(true).catch(() => null),
        NativeBridge.system.listDisplayModes().catch(() => [])
      ]);
      if (s) setStatus(s);
      if (Array.isArray(modes)) setDisplayModes(modes);
    } finally {
      setDetectingAv(false);
    }
  }, []);

  const prevForceOpenRef = useRef(forceOpen);
  useEffect(() => {
    const wasForced = prevForceOpenRef.current;
    prevForceOpenRef.current = forceOpen;
    if (forceOpen && !wasForced) {
      previewModeRef.current = true;
      setOpen(true);
      setPreviewMode(true);
    }
  }, [forceOpen]);

  useEffect(() => {
    return onOobeTrigger(() => {
      previewModeRef.current = true;
      setPreviewMode(true);
      setStep(1);
      setOpen(true);
      void pollOnboardingState();
    });
  }, [pollOnboardingState]);

  useEffect(() => {
    void pollOnboardingState();
    const intervalMs = open && step === 2 ? 2500 : 8000;
    const timer = window.setInterval(() => {
      void pollOnboardingState();
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [open, step, pollOnboardingState]);

  useEffect(() => {
    if (open && step === 3) {
      void detectAvCapabilities();
    }
  }, [open, step, detectAvCapabilities]);

  const completeOobe = useCallback(() => {
    markOobeDismissed();
    NativeBridge.sound("launch");
    previewModeRef.current = false;
    setOpen(false);
    setPreviewMode(false);
    const targetAppId = firstAppIdRef.current;
    if (targetAppId) {
      window.setTimeout(() => {
        FocusEngine.setFocus(`icon:${targetAppId}`, { silent: true });
      }, 60);
    }
  }, []);

  // Modal isolation & Back / Home handling while OOBE is active
  useLayoutEffect(() => {
    if (!open) return;
    return InputRouter.pushModalOverlay("oobe");
  }, [open]);

  useLayoutEffect(() => {
    if (!open) return;
    const offBack = InputRouter.pushBackHandler(() => {
      if (step > 1) {
        setStep((s) => (s > 1 ? ((s - 1) as OobeStep) : 1));
        return true;
      }
      if (previewMode) {
        setOpen(false);
        return true;
      }
      return true;
    });
    const offCmd = InputRouter.pushCommandHandler((cmd) => {
      if (cmd.type === "home") {
        if (previewMode && (cmd.action === "force_quit" || cmd.action === "force_home")) {
          setOpen(false);
          return true;
        }
        return true;
      }
      return false;
    });
    return () => {
      offBack();
      offCmd();
    };
  }, [open, step, previewMode]);

  const handleScanWifi = async () => {
    try {
      const res = await NativeBridge.system.scanWifi();
      if (Array.isArray(res?.networks)) {
        setWifiNetworks(res.networks);
      }
    } catch {
      /* ignore */
    }
  };

  const handleConnectWifi = async () => {
    if (!selectedSsid) return;
    setWifiConnecting(true);
    setWifiError("");
    try {
      const res = await NativeBridge.system.connectWifi(selectedSsid, wifiPassword);
      if (res.ok) {
        setWifiPassword("");
        await pollOnboardingState();
      } else {
        setWifiError(res.error || "Wi-Fi connection failed");
      }
    } catch (err) {
      setWifiError(err instanceof Error ? err.message : String(err));
    } finally {
      setWifiConnecting(false);
    }
  };

  const activeMode = displayModes.find((m) => m.active) || displayModes[0] || null;
  const best4kMode =
    displayModes
      .filter((m) => m.width >= 3840 && m.height >= 2160)
      .sort((a, b) => b.refreshHz - a.refreshHz)[0] || null;

  const hdrSupported = Boolean(status?.hdrSupported ?? status?.hdrEnabled);
  const passthroughSupported = Boolean(status?.audioPassthroughSupported ?? status?.mpvAvailable);
  const audioDevices = status?.audioDevices ?? [];
  const activeAudioDev = audioDevices.find((d) => d.active) || audioDevices[0] || null;

  const rawQrUrl =
    hotspot?.portalUrl ||
    status?.qrURL ||
    status?.serverURL ||
    (typeof window !== "undefined" ? window.location.origin : "http://coraos.local:8765");
  const qrValue = appendOobeParam(rawQrUrl);

  const stepPills: Array<{ id: OobeStep; label: string }> = [
    { id: 1, label: t("oobe.stepLabel1") },
    { id: 2, label: t("oobe.stepLabel2") },
    { id: 3, label: t("oobe.stepLabel3") },
    { id: 4, label: t("oobe.stepLabel4") }
  ];

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          key="oobe-fullscreen-overlay"
          data-cora-oobe-fullscreen="true"
          data-oobe-step={step}
          className="oobe-overlay"
          initial={{ opacity: 0, scale: 0.985 }}
          animate={{ opacity: 1, scale: 1 }}
          exit={{ opacity: 0, scale: 1.03 }}
          transition={{ duration: 0.42, ease: ease.launch }}
        >
          <FocusScope id="oobe-wizard">
            <header className="oobe-topbar">
              <div className="oobe-brand">
                <span className="oobe-brand-dot" aria-hidden />
                <span className="t-headline">{hostname}</span>
                {status?.systemVersion && (
                  <span className="t-footnote t-secondary t-num">v{status.systemVersion}</span>
                )}
              </div>

              <div className="oobe-steps" aria-label="OOBE Steps">
                {stepPills.map((p) => (
                  <span
                    key={p.id}
                    className={`oobe-step-pill t-num ${step === p.id ? "is-active" : step > p.id ? "is-done" : ""}`}
                  >
                    <span>{p.id}.</span>
                    <span>{p.label}</span>
                  </span>
                ))}
              </div>
            </header>

            <main className="oobe-stage glass-thick">
              <AnimatePresence mode="wait">
                {step === 1 && (
                  <motion.div
                    key="oobe-step-1"
                    className="oobe-stage-inner"
                    initial={{ opacity: 0, x: 24 }}
                    animate={{ opacity: 1, x: 0 }}
                    exit={{ opacity: 0, x: -24 }}
                    transition={spring.move}
                  >
                    <div className="oobe-head">
                      <h1 className="t-title1">{t("oobe.step1Title")}</h1>
                      <p className="t-callout t-secondary">{t("oobe.step1Sub")}</p>
                    </div>

                    <FocusGroup id="oobe-lang-grid" className="oobe-lang-grid">
                      {(() => {
                        const activeLang = LANGUAGE_CHOICES.some((o) => o.code === locale) ? locale : "zh-CN";
                        return LANGUAGE_CHOICES.map((lang) => {
                          const selected = locale === lang.code;
                          return (
                            <Focusable
                              key={lang.code}
                              id={`oobe-lang:${lang.code}`}
                              as="button"
                              autoFocus={lang.code === activeLang}
                              className={`oobe-lang-card ${selected ? "is-selected" : ""}`}
                              aiLabel={`${lang.nativeName} (${lang.region})`}
                              aiRole="button"
                              onSelect={() => {
                                setLanguage(lang.code);
                                NativeBridge.sound("select");
                              }}
                            >
                              <div className="oobe-lang-meta">
                                <span className="t-title3">{lang.nativeName}</span>
                                <span className="oobe-lang-sub t-caption">{lang.region}</span>
                              </div>
                              {selected ? <Check size="1.3em" /> : <Globe size="1.2em" />}
                            </Focusable>
                          );
                        });
                      })()}
                    </FocusGroup>

                    <div className="oobe-footer">
                      <span className="t-footnote t-secondary">{hostname}</span>
                      <FocusGroup id="oobe-step1-actions" className="oobe-footer-group">
                        <TVButton
                          id="oobe-next-1"
                          variant="solid"
                          size="lg"
                          icon={<ArrowRight size="1em" />}
                          onSelect={() => setStep(2)}
                        >
                          {t("oobe.nextStep")}
                        </TVButton>
                      </FocusGroup>
                    </div>
                  </motion.div>
                )}

                {step === 2 && (
                  <motion.div
                    key="oobe-step-2"
                    className="oobe-stage-inner"
                    initial={{ opacity: 0, x: 24 }}
                    animate={{ opacity: 1, x: 0 }}
                    exit={{ opacity: 0, x: -24 }}
                    transition={spring.move}
                  >
                    <div className="oobe-head">
                      <h1 className="t-title2">{t("oobe.step2Title")}</h1>
                      <p className="t-body t-secondary">{t("oobe.step2Sub")}</p>
                    </div>

                    <div className="oobe-two-col">
                      <div className="oobe-panel-stack">
                        {hotspot && (
                          <div className="oobe-info-card">
                            <div className="t-headline">{t("oobe.hotspotTitle")}</div>
                            <div className="t-body">
                              {t("oobe.hotspotSsid")}: <strong>{hotspot.ssid}</strong> · {t("oobe.hotspotPass")}:{" "}
                              <strong className="t-num">{hotspot.password}</strong>
                            </div>
                            <div className="t-footnote t-secondary t-num">{hotspot.portalUrl}</div>
                          </div>
                        )}

                        <div className="oobe-status-row">
                          <div className={`oobe-status-chip ${hasLan ? "is-ok" : ""}`}>
                            <Wifi size="1.2em" />
                            <div>
                              <div className="t-footnote t-secondary">{t("oobe.networkStatus")}</div>
                              <div className="t-caption">
                                {hasLan
                                  ? t("oobe.networkConnected", {
                                      info: status?.wifi?.connectedSsid || status?.lanIPs?.[0] || "LAN"
                                    })
                                  : t("oobe.networkPending")}
                              </div>
                            </div>
                          </div>

                          <div className={`oobe-status-chip ${aiConfig?.hasApiKey ? "is-ok" : ""}`}>
                            <Sparkles size="1.2em" />
                            <div>
                              <div className="t-footnote t-secondary">{t("oobe.aiKeyStatus")}</div>
                              <div className="t-caption">
                                {aiConfig?.hasApiKey
                                  ? t("oobe.aiKeyReady", {
                                      info: aiConfig.maskedApiKey || aiConfig.model || aiConfig.provider
                                    })
                                  : t("oobe.aiKeyPending")}
                              </div>
                            </div>
                          </div>
                        </div>

                        <FocusGroup id="oobe-wifi-controls" className="oobe-info-card">
                          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                            <span className="t-callout">{t("oobe.networkStatus")}</span>
                            <TVButton
                              id="oobe-scan-wifi"
                              icon={<RefreshCw size="1em" />}
                              onSelect={() => void handleScanWifi()}
                            >
                              {t("oobe.scanWifiBtn")}
                            </TVButton>
                          </div>

                          {wifiNetworks.length > 0 && (
                            <div className="oobe-wifi-list">
                              {wifiNetworks.slice(0, 4).map((net) => (
                                <TVListRow
                                  key={net.ssid}
                                  icon={<Wifi size="1em" />}
                                  title={net.ssid}
                                  value={`${net.signal}%`}
                                  checked={selectedSsid === net.ssid || net.active}
                                  onSelect={() => setSelectedSsid(net.ssid)}
                                />
                              ))}
                            </div>
                          )}

                          {selectedSsid && (
                            <div className="oobe-wifi-connect-row">
                              <TVTextField
                                id="oobe-wifi-pass"
                                label={selectedSsid}
                                type="password"
                                value={wifiPassword}
                                onChange={setWifiPassword}
                                placeholder={t("oobe.wifiPassPlaceholder")}
                                wide
                              />
                              <TVButton
                                id="oobe-wifi-connect"
                                variant="solid"
                                disabled={wifiConnecting}
                                onSelect={() => void handleConnectWifi()}
                              >
                                {wifiConnecting ? t("oobe.wifiConnecting") : t("oobe.wifiConnectBtn")}
                              </TVButton>
                            </div>
                          )}
                          {wifiError && <div className="t-footnote" style={{ color: "var(--c-critical)" }}>{wifiError}</div>}
                        </FocusGroup>
                      </div>

                      <div className="oobe-qr-box">
                        <div className="oobe-qr-frame">
                          <QRCodeSVG value={qrValue} className="oobe-qr-svg" />
                        </div>
                        <div className="t-caption">{t("oobe.qrCaption")}</div>
                        <div className="t-footnote t-secondary t-num">{qrValue}</div>
                      </div>
                    </div>

                    <div className="oobe-footer">
                      <FocusGroup id="oobe-step2-back" className="oobe-footer-group">
                        <TVButton id="oobe-prev-2" icon={<ArrowLeft size="1em" />} onSelect={() => setStep(1)}>
                          {t("oobe.prevStep")}
                        </TVButton>
                      </FocusGroup>
                      <FocusGroup id="oobe-step2-next" className="oobe-footer-group">
                        <TVButton
                          id="oobe-next-2"
                          autoFocus
                          variant="solid"
                          size="lg"
                          icon={<ArrowRight size="1em" />}
                          onSelect={() => setStep(3)}
                        >
                          {hasLan || aiConfig?.hasApiKey ? t("oobe.nextStep") : t("oobe.skipForNow")}
                        </TVButton>
                      </FocusGroup>
                    </div>
                  </motion.div>
                )}

                {step === 3 && (
                  <motion.div
                    key="oobe-step-3"
                    className="oobe-stage-inner"
                    initial={{ opacity: 0, x: 24 }}
                    animate={{ opacity: 1, x: 0 }}
                    exit={{ opacity: 0, x: -24 }}
                    transition={spring.move}
                  >
                    <div className="oobe-head">
                      <h1 className="t-title2">{t("oobe.step3Title")}</h1>
                      <p className="t-body t-secondary">{t("oobe.step3Sub")}</p>
                    </div>

                    <FocusGroup id="oobe-av-controls" className="oobe-av-grid">
                      <div className="oobe-av-card">
                        <div className="oobe-av-title">
                          <Monitor size="1.3em" />
                          <span className="t-headline">{t("oobe.displayTitle")}</span>
                        </div>
                        <div className="t-title3 t-num">
                          {activeMode
                            ? `${activeMode.width} × ${activeMode.height} @ ${Math.round(activeMode.refreshHz)}Hz`
                            : "1920 × 1080 @ 60Hz"}
                        </div>
                        <span className={`oobe-badge t-footnote ${hdrSupported ? "is-ok" : ""}`}>
                          {hdrSupported ? t("oobe.hdrSupported") : t("oobe.hdrStandard")}
                        </span>
                        {best4kMode && (!activeMode || activeMode.width < 3840) && (
                          <TVButton
                            id="oobe-apply-4k"
                            variant="glass"
                            onSelect={async () => {
                              await NativeBridge.system.setDisplayMode({
                                width: best4kMode.width,
                                height: best4kMode.height,
                                refreshHz: best4kMode.refreshHz
                              });
                              await detectAvCapabilities();
                            }}
                          >
                            {t("oobe.apply4kBtn")}
                          </TVButton>
                        )}
                      </div>

                      <div className="oobe-av-card">
                        <div className="oobe-av-title">
                          <Speaker size="1.3em" />
                          <span className="t-headline">{t("oobe.audioTitle")}</span>
                        </div>
                        <div className="t-callout">{activeAudioDev?.name || t("cc.audioOutputAuto")}</div>
                        <span className={`oobe-badge t-footnote ${passthroughSupported ? "is-ok" : ""}`}>
                          {passthroughSupported ? t("oobe.passthroughSupported") : t("oobe.passthroughPcm")}
                        </span>
                        {status?.passthroughDetail && (
                          <div className="t-footnote t-secondary">{status.passthroughDetail}</div>
                        )}
                        <TVToggleRow
                          title={t("oobe.passthroughToggle")}
                          checked={Boolean(status?.audioPassthrough)}
                          onToggle={async () => {
                            const next = !status?.audioPassthrough;
                            await NativeBridge.system.setAudioPassthrough(next);
                            await detectAvCapabilities();
                            toast(next ? t("common.enabled") : t("common.disabled"));
                          }}
                        />
                      </div>
                    </FocusGroup>

                    <div className="oobe-footer">
                      <FocusGroup id="oobe-step3-left" className="oobe-footer-group">
                        <TVButton id="oobe-prev-3" icon={<ArrowLeft size="1em" />} onSelect={() => setStep(2)}>
                          {t("oobe.prevStep")}
                        </TVButton>
                        <TVButton
                          id="oobe-redetect"
                          icon={<RefreshCw size="1em" />}
                          disabled={detectingAv}
                          onSelect={() => void detectAvCapabilities()}
                        >
                          {t("oobe.redetect")}
                        </TVButton>
                      </FocusGroup>
                      <FocusGroup id="oobe-step3-next" className="oobe-footer-group">
                        <TVButton
                          id="oobe-next-3"
                          autoFocus
                          variant="solid"
                          size="lg"
                          icon={<ArrowRight size="1em" />}
                          onSelect={() => setStep(4)}
                        >
                          {t("oobe.nextStep")}
                        </TVButton>
                      </FocusGroup>
                    </div>
                  </motion.div>
                )}

                {step === 4 && (
                  <motion.div
                    key="oobe-step-4"
                    className="oobe-stage-inner"
                    initial={{ opacity: 0, x: 24 }}
                    animate={{ opacity: 1, x: 0 }}
                    exit={{ opacity: 0, x: -24 }}
                    transition={spring.move}
                  >
                    <div className="oobe-head">
                      <h1 className="t-title1">{t("oobe.step4Title", { name: hostname })}</h1>
                      <p className="t-callout t-secondary">{t("oobe.step4Sub")}</p>
                    </div>

                    <div className="oobe-summary-list">
                      <div className="oobe-summary-item">
                        <span className="t-callout">{t("oobe.summaryLang")}</span>
                        <span className="t-callout">
                          {LANGUAGE_CHOICES.find((l) => l.code === locale)?.nativeName || locale}
                        </span>
                      </div>
                      <div className="oobe-summary-item">
                        <span className="t-callout">{t("oobe.summaryNet")}</span>
                        <span className="t-callout">
                          {hasLan ? status?.wifi?.connectedSsid || status?.lanIPs?.[0] || "LAN" : t("oobe.networkPending")}
                        </span>
                      </div>
                      <div className="oobe-summary-item">
                        <span className="t-callout">{t("oobe.summaryAv")}</span>
                        <span className="t-callout t-num">
                          {activeMode ? `${activeMode.width}×${activeMode.height}@${Math.round(activeMode.refreshHz)}Hz` : "4K Ready"}
                          {" · "}
                          {activeAudioDev?.name || t("cc.audioOutputAuto")}
                        </span>
                      </div>
                    </div>

                    <div className="oobe-footer">
                      <FocusGroup id="oobe-step4-back" className="oobe-footer-group">
                        <TVButton id="oobe-prev-4" icon={<ArrowLeft size="1em" />} onSelect={() => setStep(3)}>
                          {t("oobe.prevStep")}
                        </TVButton>
                      </FocusGroup>
                      <FocusGroup id="oobe-step4-done" className="oobe-footer-group">
                        <TVButton
                          id="oobe-enter-desktop"
                          autoFocus
                          variant="solid"
                          size="lg"
                          icon={<CheckCircle2 size="1em" />}
                          onSelect={completeOobe}
                        >
                          {t("oobe.enterDesktop")}
                        </TVButton>
                      </FocusGroup>
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>
            </main>
          </FocusScope>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
