import React, { useEffect, useState } from "react";
import { Baby, SlidersHorizontal } from "lucide-react";
import { useAudioSession } from "../audio/AudioSession";
import { Focusable } from "../focus/react";
import { useSystem } from "../apps/AppManager";
import { getActiveProfile, useSystemPrefs } from "../prefs/systemPrefs";
import { useI18n } from "../i18n";

export const StatusBar: React.FC = () => {
  const { setControlCenterOpen } = useSystem();
  const [prefs] = useSystemPrefs();
  const { t, localizeProfile } = useI18n();
  const audio = useAudioSession();
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    const id = window.setInterval(() => {
      const next = new Date();
      setNow((prev) =>
        prev.getMinutes() === next.getMinutes() && prev.getHours() === next.getHours() ? prev : next
      );
    }, 10_000);
    return () => window.clearInterval(id);
  }, []);

  const rawHour = now.getHours();
  const displayHour = prefs.clock24h ? rawHour : rawHour % 12 || 12;
  const hh = String(displayHour).padStart(2, "0");
  const mm = String(now.getMinutes()).padStart(2, "0");
  const period = prefs.clock24h ? "" : rawHour >= 12 ? t("clock.pm") : t("clock.am");
  const activeProfile = getActiveProfile(prefs);
  const profileName = localizeProfile(activeProfile);

  return (
    <div className="status-bar">
      <Focusable
        as="button"
        aiLabel={t("home.openControlCenter")}
        aiRole="button"
        scroll="none"
        className="focusable cc-status-pill glass-thin"
        onSelect={() => setControlCenterOpen(true)}
      >
        <span className="cc-status-avatar" style={{ background: activeProfile.color }}>
          {activeProfile.isKids ? <Baby size="0.8em" /> : profileName.slice(0, 1)}
        </span>

        {audio.currentTrack && (
          <span className="cc-status-music">
            <span className={`cc-eq ${audio.isPlaying ? "is-playing" : ""}`} aria-hidden>
              <i />
              <i />
              <i />
            </span>
            <span className="cc-status-track t-footnote">{audio.currentTrack.title}</span>
          </span>
        )}

        <SlidersHorizontal className="cc-status-glyph" />

        <span className="status-clock t-num">
          {period}
          {hh}
          <span className="status-colon">:</span>
          {mm}
        </span>
      </Focusable>
    </div>
  );
};
