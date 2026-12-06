import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  Cast,
  Disc3,
  Headphones,
  Layers,
  LogOut,
  Moon,
  Pause,
  Play,
  Power,
  RefreshCw,
  Repeat,
  Repeat1,
  Shuffle,
  SkipBack,
  SkipForward,
  Sliders,
  Smartphone,
  Sparkles,
  Speaker,
  Volume2,
  VolumeX
} from "lucide-react";
import { AudioSession, useAudioSession } from "../audio/AudioSession";
import { useSystem } from "../apps/AppManager";
import { NativeBridge, type SystemStatusSnapshot } from "../bridge/nativeBridge";
import { Focusable, FocusGroup, FocusScope } from "../focus/react";
import { QRCodeSVG } from "../home/QRCodeSVG";
import { InputRouter } from "../input/InputRouter";
import { ease, spring } from "../motion/tokens";
import { triggerScreensaverNow, useSystemPrefs } from "../prefs/systemPrefs";
import { useI18n, type TranslationKey } from "../i18n";
import { ProgressBar, Sheet, TVButton, TVListRow } from "../../sdk/components";
import "./control-center.css";

function formatSec(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return "0:00";
  const total = Math.floor(sec);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

/**
 * Apple tvOS 风格控制中心浮层：
 * 收纳正在播放（音乐全局播控卡片）、Cora AI、多任务、手机遥控配对、系统音量、屏保与设置入口。
 */
export const ControlCenter: React.FC<{ castingActive?: boolean }> = ({ castingActive = false }) => {
  const {
    apps,
    controlCenterOpen,
    setControlCenterOpen,
    setAiOpen,
    setSwitcherOpen,
    activeApp,
    phase,
    exit,
    launch,
    recentEntries,
    toast
  } = useSystem();
  const [prefs] = useSystemPrefs();
  const { t } = useI18n();
  const audio = useAudioSession();

  const [now, setNow] = useState(() => new Date());
  const [pairOpen, setPairOpen] = useState(false);
  const [audioSheetOpen, setAudioSheetOpen] = useState(false);
  const [netStatus, setNetStatus] = useState<SystemStatusSnapshot | null>(null);
  const [volume, setVolume] = useState(50);
  const [muted, setMuted] = useState(false);

  const fetchStatus = useCallback(async (refreshAudio = false) => {
    try {
      const s = await NativeBridge.system.getStatus(refreshAudio);
      setNetStatus(s);
      if (typeof s.volume === "number") setVolume(s.volume);
      if (typeof s.isMuted === "boolean") setMuted(s.isMuted);
    } catch {
      /* ignore */
    }
  }, []);

  useEffect(() => {
    if (!controlCenterOpen && !pairOpen && !audioSheetOpen) return;
    setNow(new Date());
    void fetchStatus(controlCenterOpen || audioSheetOpen);
    const t = window.setInterval(() => setNow(new Date()), 10_000);
    return () => window.clearInterval(t);
  }, [controlCenterOpen, pairOpen, audioSheetOpen, fetchStatus]);

  useEffect(() => {
    return NativeBridge.onRemoteCommand((cmd) => {
      if (cmd.type === "volume_hud") {
        if (typeof cmd.volume === "number") setVolume(cmd.volume);
        if (typeof cmd.isMuted === "boolean") setMuted(cmd.isMuted);
      } else if (cmd.type === "home") {
        setAudioSheetOpen(false);
        setPairOpen(false);
      } else if (cmd.type === "cast" && cmd.action === "open") {
        setAudioSheetOpen(false);
        setPairOpen(false);
      }
    });
  }, []);

  const prevCastingActiveRef = useRef(castingActive);
  useLayoutEffect(() => {
    const wasActive = prevCastingActiveRef.current;
    prevCastingActiveRef.current = castingActive;
    if (!wasActive && castingActive) {
      setAudioSheetOpen(false);
      setPairOpen(false);
    }
  }, [castingActive]);

  const pairOpenRef = useRef(pairOpen);
  pairOpenRef.current = pairOpen;
  const audioSheetOpenRef = useRef(audioSheetOpen);
  audioSheetOpenRef.current = audioSheetOpen;

  useLayoutEffect(() => {
    if (!audioSheetOpen && !pairOpen) return;
    return InputRouter.pushCommandHandler((cmd) => {
      if (cmd.type === "home" || (cmd.type === "cast" && cmd.action === "open")) {
        setAudioSheetOpen(false);
        setPairOpen(false);
      }
      return false;
    });
  }, [audioSheetOpen, pairOpen]);

  useEffect(() => {
    if (!pairOpen) return;
    const id = window.setInterval(() => void fetchStatus(), 2500);
    return () => window.clearInterval(id);
  }, [pairOpen, fetchStatus]);

  useLayoutEffect(() => {
    if (!controlCenterOpen && !pairOpen && !audioSheetOpen) return;
    return InputRouter.pushModalOverlay(controlCenterOpen ? "control-center" : "sheet");
  }, [controlCenterOpen, pairOpen, audioSheetOpen]);

  useLayoutEffect(() => {
    if (!controlCenterOpen) return;
    return InputRouter.pushBackHandler(() => {
      if (pairOpenRef.current || audioSheetOpenRef.current) return false;
      setControlCenterOpen(false);
      return true;
    });
  }, [controlCenterOpen, setControlCenterOpen]);

  const rawHour = now.getHours();
  const displayHour = prefs.clock24h ? rawHour : rawHour % 12 || 12;
  const hh = String(displayHour).padStart(2, "0");
  const mm = String(now.getMinutes()).padStart(2, "0");
  const period = prefs.clock24h ? "" : rawHour >= 12 ? t("clock.pm") : t("clock.am");
  const weekdayStr = t(`clock.weekday.${now.getDay()}` as TranslationKey);
  const formattedDate = t("clock.dateFormat", {
    month: now.getMonth() + 1,
    day: now.getDate(),
    weekday: weekdayStr
  });
  const connectedCount = netStatus?.connectedClients ?? 0;
  const qrTarget = netStatus?.qrURL || netStatus?.serverURL || (typeof window !== "undefined" ? window.location.origin : "");
  const mdnsTarget = netStatus?.mdnsURL || "http://coraos.local:8765";
  const serverTarget = netStatus?.serverURL || (typeof window !== "undefined" ? window.location.origin : "");

  const adjustVolume = async (delta: number) => {
    try {
      const res = await NativeBridge.system.setVolume({ delta });
      if (res.ok) {
        setVolume(res.volume);
        setMuted(res.isMuted);
      }
    } catch {
      setVolume((v) => Math.max(0, Math.min(100, v + delta)));
      setMuted(false);
    }
  };

  const toggleMute = async () => {
    try {
      const res = await NativeBridge.system.setVolume({ toggleMute: true });
      if (res.ok) {
        setVolume(res.volume);
        setMuted(res.isMuted);
      }
    } catch {
      setMuted((m) => !m);
    }
  };

  const repeatIcon =
    audio.repeatMode === "one" ? (
      <Repeat1 size="1em" />
    ) : audio.repeatMode === "shuffle" ? (
      <Shuffle size="1em" />
    ) : (
      <Repeat size="1em" />
    );

  const repeatLabel =
    audio.repeatMode === "one" ? t("cc.repeatOne") : audio.repeatMode === "shuffle" ? t("cc.repeatShuffle") : t("cc.repeatAll");

  const pct = audio.duration > 0 ? Math.min(1, Math.max(0, audio.currentTime / audio.duration)) : 0;
  const audioDevices = netStatus?.audioDevices ?? [];
  const activeAudioDev = audioDevices.find((d) => d.active) || audioDevices[0] || null;
  const activeAudioName = activeAudioDev?.name || t("cc.audioOutputAuto");
  const isHeadphoneLike = /airpods|headphone|earphone|buds|bluetooth|bt|sony wh|bose|beats|耳机/i.test(
    `${activeAudioDev?.id || ""} ${activeAudioName}`
  );
  const isDlnaActive =
    castingActive ||
    netStatus?.dlna?.transportState === "PLAYING" ||
    netStatus?.dlna?.transportState === "PAUSED_PLAYBACK";
  const isAirplayMirroring = Boolean(netStatus?.airplay?.mirroring);

  const audioOutputIcon = isHeadphoneLike ? (
    <Headphones size="1em" />
  ) : activeAudioDev?.isHdmi ? (
    <Speaker size="1em" />
  ) : (
    <Volume2 size="1em" />
  );

  return (
    <>
      <AnimatePresence>
        {controlCenterOpen && (
          <>
            <motion.div
              className="cc-backdrop"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.2, ease: ease.out }}
              onClick={() => setControlCenterOpen(false)}
            />
            <FocusScope id="control-center">
              <motion.aside
                className="cc-panel glass-thick"
                data-tv-scroll="none"
                initial={{ opacity: 0, x: 40, scale: 0.96 }}
                animate={{ opacity: 1, x: 0, scale: 1 }}
                exit={{ opacity: 0, x: 28, scale: 0.97 }}
                transition={spring.sheet}
              >
                {/* Header: 系统标题 & 系统时钟 */}
                <div className="cc-head">
                  <div className="cc-head-title t-headline">{t("cc.title")}</div>

                  <div className="cc-clock-block">
                    <div className="cc-clock-big t-num">
                      {period}
                      {hh}:{mm}
                    </div>
                    <div className="cc-date-sub">{formattedDate}</div>
                  </div>
                </div>

                {/* Apple tvOS Now Playing 音乐卡片 */}
                <div className="cc-now-playing">
                  {audio.currentTrack ? (
                    <>
                      <Focusable
                        as="button"
                        autoFocus
                        scroll="none"
                        className="focusable cc-np-card"
                        aiLabel={`打开正在播放：${audio.currentTrack.title} - ${audio.currentTrack.artist}`}
                        aiRole="button"
                        onSelect={() => {
                          if (!audio.ownerAppId) return;
                          setControlCenterOpen(false);
                          launch(audio.ownerAppId, { route: "now-playing" });
                        }}
                      >
                        <div className="cc-np-art">
                          {audio.currentTrack.coverUrl ? (
                            <img src={audio.currentTrack.coverUrl} alt={audio.currentTrack.title} />
                          ) : (
                            <Disc3 size="1.4em" />
                          )}
                        </div>
                        <div className="cc-np-info">
                          <div className="cc-np-title">{audio.currentTrack.title}</div>
                          <div className="cc-np-artist">
                            {audio.currentTrack.artist} · {audio.ownerAppName || "音乐"}
                          </div>
                        </div>
                      </Focusable>

                      <div className="cc-np-progress">
                        <ProgressBar value={pct} />
                        <div className="cc-np-times t-num">
                          <span>{formatSec(audio.currentTime)}</span>
                          <span>{formatSec(audio.duration)}</span>
                        </div>
                      </div>

                      <FocusGroup id="cc-now-playing-controls" className="cc-np-controls">
                        <Focusable
                          as="button"
                          scroll="none"
                          className="focusable cc-np-btn"
                          aiLabel="上一首"
                          onSelect={() => void AudioSession.prev()}
                        >
                          <SkipBack size="1.15em" />
                        </Focusable>
                        <Focusable
                          as="button"
                          scroll="none"
                          className="focusable cc-np-btn"
                          aiLabel={audio.isPlaying ? "暂停音乐" : "继续播放音乐"}
                          onSelect={() => void AudioSession.togglePlay()}
                        >
                          {audio.isPlaying ? <Pause size="1.15em" /> : <Play size="1.15em" fill="currentColor" />}
                        </Focusable>
                        <Focusable
                          as="button"
                          scroll="none"
                          className="focusable cc-np-btn"
                          aiLabel="下一首"
                          onSelect={() => void AudioSession.next()}
                        >
                          <SkipForward size="1.15em" />
                        </Focusable>
                        <Focusable
                          as="button"
                          scroll="none"
                          className="focusable cc-np-btn"
                          aiLabel={repeatLabel}
                          onSelect={() => {
                            const nextMode = AudioSession.cycleRepeatMode();
                            toast(
                              nextMode === "one" ? t("cc.repeatOne") : nextMode === "shuffle" ? t("cc.repeatShuffle") : t("cc.repeatAll")
                            );
                          }}
                        >
                          {repeatIcon}
                        </Focusable>
                      </FocusGroup>
                    </>
                  ) : (
                    <div className="cc-np-idle">
                      <div className="cc-np-idle-text">
                        <div className="cc-tile-title">{t("cc.noMusic")}</div>
                        <div className="cc-tile-sub">{t("cc.noMusicHint")}</div>
                      </div>
                      {(() => {
                        const musicApp = apps.find((a) => a.capabilities?.includes("music-player"));
                        const label = musicApp?.name || t("store.title");
                        return (
                          <TVButton
                            scroll="none"
                            icon={<Disc3 size="1em" />}
                            aiLabel={label}
                            onSelect={() => {
                              setControlCenterOpen(false);
                              launch(musicApp ? musicApp.id : "app-store");
                            }}
                          >
                            {label}
                          </TVButton>
                        );
                      })()}
                    </div>
                  )}
                </div>

                {/* 2x3 Bento 快捷磁贴 */}
                <FocusGroup id="cc-bento" className="cc-bento">
                  <Focusable
                    as="button"
                    autoFocus={!audio.currentTrack}
                    scroll="none"
                    className="focusable cc-tile is-accent"
                    aiLabel={t("cc.tileCoraTitle")}
                    onSelect={() => {
                      setControlCenterOpen(false);
                      setAiOpen(true);
                    }}
                  >
                    <span className="cc-tile-icon">
                      <Sparkles size="1em" />
                    </span>
                    <span className="cc-tile-meta">
                      <span className="cc-tile-title">{t("cc.tileCoraTitle")}</span>
                      <span className="cc-tile-sub">{t("cc.tileCoraSub")}</span>
                    </span>
                  </Focusable>

                  <Focusable
                    as="button"
                    scroll="none"
                    className="focusable cc-tile"
                    aiLabel={t("cc.tileSwitcherTitle")}
                    onSelect={() => {
                      setControlCenterOpen(false);
                      if (activeApp && phase !== "home") exit();
                      setSwitcherOpen(true);
                    }}
                  >
                    <span className="cc-tile-icon">
                      <Layers size="1em" />
                    </span>
                    <span className="cc-tile-meta">
                      <span className="cc-tile-title">{t("cc.tileSwitcherTitle")}</span>
                      <span className="cc-tile-sub">
                        {t("cc.tileSwitcherSub", { count: recentEntries.length })}
                      </span>
                    </span>
                  </Focusable>

                  <Focusable
                    as="button"
                    scroll="none"
                    className="focusable cc-tile"
                    aiLabel={t("cc.tileRemoteTitle")}
                    onSelect={() => {
                      setControlCenterOpen(false);
                      setPairOpen(true);
                    }}
                  >
                    <span className="cc-tile-icon">
                      <Smartphone size="1em" />
                    </span>
                    <span className="cc-tile-meta">
                      <span className="cc-tile-title">{t("cc.tileRemoteTitle")}</span>
                      <span className="cc-tile-sub">
                        {t("cc.tileRemoteSub", { count: connectedCount })}
                      </span>
                    </span>
                  </Focusable>

                  <Focusable
                    as="button"
                    scroll="none"
                    className="focusable cc-tile"
                    aiLabel={`${t("cc.volumeLabel")} ${muted ? t("cc.muted") : `${volume}%`}`}
                    onNav={(dir) => {
                      if (dir === "left") {
                        void adjustVolume(-5);
                        return true;
                      }
                      if (dir === "right") {
                        void adjustVolume(5);
                        return true;
                      }
                      return false;
                    }}
                    onSelect={() => void toggleMute()}
                  >
                    <span className="cc-tile-icon">{muted ? <VolumeX size="1em" /> : <Volume2 size="1em" />}</span>
                    <span className="cc-tile-meta">
                      <span className="cc-tile-title">{muted ? t("cc.muted") : `${t("cc.volumeLabel")} ${volume}%`}</span>
                      <span className="cc-tile-sub">← / →</span>
                    </span>
                  </Focusable>

                  <Focusable
                    id="cc-tile-audio-output"
                    as="button"
                    scroll="none"
                    className="focusable cc-tile is-wide"
                    aiLabel={`${t("cc.tileAudioOutputTitle")}: ${activeAudioName}`}
                    onSelect={() => {
                      setControlCenterOpen(false);
                      setAudioSheetOpen(true);
                    }}
                  >
                    <span className="cc-tile-icon">{audioOutputIcon}</span>
                    <span className="cc-tile-meta">
                      <span className="cc-tile-title">{t("cc.tileAudioOutputTitle")}</span>
                      <span className="cc-tile-sub">{activeAudioName}</span>
                    </span>
                  </Focusable>

                  <Focusable
                    as="button"
                    scroll="none"
                    className="focusable cc-tile"
                    aiLabel={t("cc.tileScreensaverTitle")}
                    onSelect={() => {
                      setControlCenterOpen(false);
                      triggerScreensaverNow();
                    }}
                  >
                    <span className="cc-tile-icon">
                      <Moon size="1em" />
                    </span>
                    <span className="cc-tile-meta">
                      <span className="cc-tile-title">{t("cc.tileScreensaverTitle")}</span>
                      <span className="cc-tile-sub">{t("cc.tileScreensaverSub")}</span>
                    </span>
                  </Focusable>

                  <Focusable
                    as="button"
                    scroll="none"
                    className={`focusable cc-tile ${isDlnaActive ? "is-accent" : ""}`}
                    aiLabel={isDlnaActive ? t("casting.stopCast") : t("casting.ccTileTitle")}
                    onSelect={() => {
                      setControlCenterOpen(false);
                      if (isDlnaActive) {
                        void NativeBridge.casting.stopDlna();
                        toast(t("casting.stopCast"));
                      } else {
                        launch("tv-settings", { params: { tab: "network" } });
                      }
                    }}
                  >
                    <span className="cc-tile-icon">
                      <Cast size="1em" />
                    </span>
                    <span className="cc-tile-meta">
                      <span className="cc-tile-title">
                        {isDlnaActive ? t("casting.ccActiveTitle") : t("casting.ccTileTitle")}
                      </span>
                      <span className="cc-tile-sub">
                        {isDlnaActive
                          ? t("casting.ccActiveSub", { title: netStatus?.dlna?.title || t("casting.defaultTitle") })
                          : isAirplayMirroring
                            ? t("casting.mirroring", { name: netStatus?.airplay?.name || "CoraOS" })
                            : t("casting.ccTileReady")}
                      </span>
                    </span>
                  </Focusable>

                  <Focusable
                    as="button"
                    scroll="none"
                    className="focusable cc-tile"
                    aiLabel={t("cc.tileSettingsTitle")}
                    onSelect={() => {
                      setControlCenterOpen(false);
                      launch("tv-settings");
                    }}
                  >
                    <span className="cc-tile-icon">
                      <Sliders size="1em" />
                    </span>
                    <span className="cc-tile-meta">
                      <span className="cc-tile-title">{t("cc.tileSettingsTitle")}</span>
                      <span className="cc-tile-sub">{t("cc.tileSettingsSub")}</span>
                    </span>
                  </Focusable>
                </FocusGroup>

                <FocusGroup id="cc-footer" className="cc-footer">
                  {netStatus?.osAdmin?.hostRole === "nas-overlay" ? (
                    <TVButton
                      scroll="none"
                      icon={<Moon size="1em" />}
                      aiLabel="息屏待机（保持 NAS 运行）"
                      onSelect={() => {
                        setControlCenterOpen(false);
                        triggerScreensaverNow();
                        toast("已进入大屏息屏待机（NAS 后台服务继续运行）");
                      }}
                    >
                      息屏待机
                    </TVButton>
                  ) : (
                    <TVButton
                      scroll="none"
                      icon={<Power size="1em" />}
                      aiLabel={t("cc.tileSleepTitle")}
                      onSelect={() => {
                        setControlCenterOpen(false);
                        void NativeBridge.system.powerAction("sleep");
                      }}
                    >
                      {t("cc.tileSleepTitle")}
                    </TVButton>
                  )}
                  {!(netStatus?.osAdmin?.isStandaloneOs || netStatus?.osAdmin?.isKioskSession) && (
                    <TVButton
                      scroll="none"
                      icon={<LogOut size="1em" />}
                      aiLabel="退出返回桌面"
                      onSelect={() => {
                        setControlCenterOpen(false);
                        void NativeBridge.system.powerAction("quit");
                      }}
                    >
                      退出返回桌面
                    </TVButton>
                  )}
                </FocusGroup>
              </motion.aside>
            </FocusScope>
          </>
        )}
      </AnimatePresence>

      {/* ==================== 手机扫码配对 Sheet ==================== */}
      <Sheet
        id="quick-remote-pair"
        open={pairOpen}
        onClose={() => setPairOpen(false)}
        title={t("cc.pairTitle")}
        subtitle={t("cc.pairSub")}
      >
        <div className="quick-pair-wrap">
          <div className="quick-pair-qr">
            <QRCodeSVG value={qrTarget} className="quick-pair-qr-svg" />
          </div>
          <div className="quick-pair-info">
            <div className="quick-pair-row">
              <span className="t-footnote t-secondary">{t("cc.pairMdnsUrl")}</span>
              <span className="quick-pair-pill t-callout t-num">{mdnsTarget}</span>
            </div>
            <div className="quick-pair-row">
              <span className="t-footnote t-secondary">{t("cc.pairLanUrl")}</span>
              <span className="quick-pair-pill t-callout t-num">{serverTarget}</span>
            </div>
            {netStatus?.lanIPs && netStatus.lanIPs.length > 1 && (
              <div className="t-footnote t-secondary t-num">{netStatus.lanIPs.slice(1).join(" · ")}</div>
            )}
            <div className="quick-pair-players">
              <span className="quick-pair-badge t-footnote">{t("cc.pairConnectedCount", { count: connectedCount })}</span>
              {(netStatus?.players || []).map((p) => (
                <span key={p.clientId} className="quick-pair-badge t-footnote">
                  P{p.playerIndex + 1} · {p.label}
                </span>
              ))}
            </div>
            <FocusGroup id="quick-pair-actions" className="quick-pair-actions">
              <TVButton autoFocus icon={<RefreshCw size="1em" />} aiLabel={t("common.refresh")} onSelect={() => void fetchStatus()}>
                {t("common.refresh")}
              </TVButton>
              <TVButton aiLabel={t("common.done")} onSelect={() => setPairOpen(false)}>
                {t("common.done")}
              </TVButton>
            </FocusGroup>
          </div>
        </div>
      </Sheet>
      {/* ==================== 音频输出设备选择 Sheet ==================== */}
      <Sheet
        id="cc-audio-output-sheet"
        open={audioSheetOpen}
        onClose={() => setAudioSheetOpen(false)}
        title={t("cc.audioOutputTitle")}
        subtitle={t("cc.audioOutputSub")}
      >
        <FocusGroup id="cc-audio-devices" className="cc-audio-sheet-list">
          {audioDevices.length === 0 ? (
            <div className="t-body t-secondary">{t("cc.audioOutputEmpty")}</div>
          ) : (
            audioDevices.map((dev, idx) => {
              const devHeadphone = /airpods|headphone|earphone|buds|bluetooth|bt|sony wh|bose|beats|耳机/i.test(
                `${dev.id} ${dev.name}`
              );
              return (
                <TVListRow
                  key={dev.id}
                  autoFocus={dev.active || idx === 0}
                  icon={
                    devHeadphone ? (
                      <Headphones size="1em" />
                    ) : dev.isHdmi ? (
                      <Speaker size="1em" />
                    ) : (
                      <Volume2 size="1em" />
                    )
                  }
                  title={dev.name}
                  subtitle={dev.isHdmi ? t("cc.audioOutputHdmi") : dev.driver || undefined}
                  checked={dev.active}
                  onSelect={async () => {
                    try {
                      await NativeBridge.system.selectAudioDevice(dev.id);
                      await fetchStatus(true);
                      toast(t("cc.audioOutputSwitched", { name: dev.name }));
                    } finally {
                      setAudioSheetOpen(false);
                    }
                  }}
                />
              );
            })
          )}
          <div className="cc-audio-sheet-actions">
            <TVButton
              autoFocus={audioDevices.length === 0}
              icon={<RefreshCw size="1em" />}
              aiLabel={t("common.refresh")}
              onSelect={() => void fetchStatus(true)}
            >
              {t("common.refresh")}
            </TVButton>
            <TVButton aiLabel={t("common.done")} onSelect={() => setAudioSheetOpen(false)}>
              {t("common.done")}
            </TVButton>
          </div>
        </FocusGroup>
      </Sheet>
    </>
  );
};
