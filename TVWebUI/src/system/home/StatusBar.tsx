import React, { useCallback, useEffect, useState } from "react";
import { Baby, Check, RefreshCw, Smartphone, Sparkles, User } from "lucide-react";
import { FocusGroup, Focusable } from "../focus/react";
import { Sheet, TVButton } from "../../sdk/components";
import { useSystem } from "../apps/AppManager";
import { NativeBridge, type SystemStatusSnapshot } from "../bridge/nativeBridge";
import { PinPadSheet } from "../prefs/PinPadSheet";
import { getActiveProfile, useSystemPrefs } from "../prefs/systemPrefs";
import type { TVUserProfile } from "../bridge/types";
import { QRCodeSVG } from "./QRCodeSVG";

const WEEK = ["日", "一", "二", "三", "四", "五", "六"];

export const StatusBar: React.FC = () => {
  const { toast, toggleAi } = useSystem();
  const [prefs, setPrefs] = useSystemPrefs();
  const [now, setNow] = useState(() => new Date());
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pairOpen, setPairOpen] = useState(false);
  const [pendingProfile, setPendingProfile] = useState<TVUserProfile | null>(null);
  const [netStatus, setNetStatus] = useState<SystemStatusSnapshot | null>(null);

  const fetchNetStatus = useCallback(async () => {
    try {
      const s = await NativeBridge.system.getStatus();
      setNetStatus(s);
    } catch {
      /* ignore in standalone browser mode */
    }
  }, []);

  useEffect(() => {
    const id = window.setInterval(() => setNow(new Date()), 10_000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    void fetchNetStatus();
    return NativeBridge.onRemoteCommand((cmd) => {
      if (cmd.type === "network_changed") {
        void fetchNetStatus();
        toast("网络已切换，遥控地址已自动更新");
      }
    });
  }, [fetchNetStatus, toast]);

  useEffect(() => {
    if (!pairOpen) return;
    void fetchNetStatus();
    const id = window.setInterval(() => void fetchNetStatus(), 2000);
    return () => window.clearInterval(id);
  }, [pairOpen, fetchNetStatus]);

  const rawHour = now.getHours();
  const displayHour = prefs.clock24h ? rawHour : rawHour % 12 || 12;
  const hh = String(displayHour).padStart(2, "0");
  const mm = String(now.getMinutes()).padStart(2, "0");
  const period = prefs.clock24h ? "" : rawHour >= 12 ? "下午 " : "上午 ";
  const activeProfile = getActiveProfile(prefs);
  const connectedCount = netStatus?.connectedClients ?? 0;
  const qrTarget = netStatus?.qrURL || netStatus?.serverURL || window.location.origin;
  const mdnsTarget = netStatus?.mdnsURL || "http://coraos.local:8765";
  const serverTarget = netStatus?.serverURL || window.location.origin;

  const switchProfile = (target: TVUserProfile) => {
    if (target.id === activeProfile.id) {
      setPickerOpen(false);
      return;
    }
    if (activeProfile.isKids && !target.isKids && prefs.pinCode) {
      setPickerOpen(false);
      setPendingProfile(target);
      return;
    }
    setPrefs({ activeProfileId: target.id });
    setPickerOpen(false);
    toast(`已切换成员档案：${target.name}`);
  };

  return (
    <>
      <div className="status-bar">
        <Focusable
          as="button"
          aiLabel="打开手机扫码配对"
          aiRole="button"
          className="focusable status-profile-pill glass-thin t-footnote"
          onSelect={() => setPairOpen(true)}
        >
          {connectedCount > 0 && <span className="status-online-dot" />}
          <Smartphone className="status-profile-icon" />
          <span>{connectedCount > 0 ? `手机遥控 · ${connectedCount}` : "手机遥控"}</span>
        </Focusable>
        <Focusable
          as="button"
          aiLabel="唤出 Cora AI 智能体"
          aiRole="button"
          className="focusable status-profile-pill status-ai-pill glass-thin t-footnote"
          onSelect={toggleAi}
        >
          <Sparkles className="status-profile-icon" />
          <span>Cora AI</span>
        </Focusable>
        <Focusable
          as="button"
          className="focusable status-profile-pill glass-thin t-footnote"
          onSelect={() => setPickerOpen(true)}
        >
          <span className="status-profile-dot" style={{ background: activeProfile.color }} />
          {activeProfile.isKids ? <Baby className="status-profile-icon" /> : <User className="status-profile-icon" />}
          <span>{activeProfile.name}</span>
        </Focusable>
        <span className="status-date t-footnote">
          {now.getMonth() + 1}月{now.getDate()}日 星期{WEEK[now.getDay()]}
        </span>
        <span className="status-clock t-num">
          {period}
          {hh}
          <span className="status-colon">:</span>
          {mm}
        </span>
      </div>

      <Sheet
        id="quick-remote-pair"
        open={pairOpen}
        onClose={() => setPairOpen(false)}
        title="手机扫码快速配对"
        subtitle="同一 Wi-Fi 下扫码即可秒连遥控与 P1–P4 手柄，电视换网时手机自动跟随重连"
      >
        <div className="quick-pair-wrap">
          <div className="quick-pair-qr">
            <QRCodeSVG value={qrTarget} className="quick-pair-qr-svg" />
          </div>
          <div className="quick-pair-info">
            <div className="quick-pair-row">
              <span className="t-footnote t-secondary">固定域名（换 Wi-Fi 免重扫）</span>
              <span className="quick-pair-pill t-callout t-num">{mdnsTarget}</span>
            </div>
            <div className="quick-pair-row">
              <span className="t-footnote t-secondary">当前局域网地址</span>
              <span className="quick-pair-pill t-callout t-num">{serverTarget}</span>
            </div>
            {netStatus?.lanIPs && netStatus.lanIPs.length > 1 && (
              <div className="t-footnote t-secondary t-num">
                备用网卡：{netStatus.lanIPs.slice(1).join(" · ")}
              </div>
            )}
            <div className="quick-pair-players">
              <span className="quick-pair-badge t-footnote">
                已连 {connectedCount} 台设备
              </span>
              {(netStatus?.players || []).map((p) => (
                <span key={p.clientId} className="quick-pair-badge t-footnote">
                  P{p.playerIndex + 1} · {p.label}
                </span>
              ))}
            </div>
            <FocusGroup id="quick-pair-actions" className="quick-pair-actions">
              <TVButton autoFocus icon={<RefreshCw />} onSelect={() => void fetchNetStatus()}>
                刷新地址
              </TVButton>
              <TVButton onSelect={() => setPairOpen(false)}>完成</TVButton>
            </FocusGroup>
          </div>
        </div>
      </Sheet>

      <Sheet
        id="profile-switcher"
        open={pickerOpen}
        onClose={() => setPickerOpen(false)}
        title="切换家庭成员"
        subtitle="各成员拥有独立的继续观看进度，儿童模式自动过滤非少儿片源"
      >
        <FocusGroup id="profile-switcher-list" className="profile-switch-list">
          {prefs.profiles.map((p, idx) => (
            <Focusable
              key={p.id}
              as="button"
              autoFocus={p.id === activeProfile.id || idx === 0}
              className="focusable profile-switch-row t-callout"
              onSelect={() => switchProfile(p)}
            >
              <span className="profile-switch-left">
                <span className="profile-switch-avatar" style={{ background: p.color }}>
                  {p.isKids ? <Baby /> : <User />}
                </span>
                <span>{p.name}</span>
                {p.isKids && <span className="profile-kids-tag t-footnote">少儿内容保护</span>}
              </span>
              {p.id === activeProfile.id && <Check />}
            </Focusable>
          ))}
        </FocusGroup>
      </Sheet>

      <PinPadSheet
        id="profile-exit-kids-pin"
        open={!!pendingProfile}
        mode="verify"
        title="退出儿童模式"
        subtitle={`请输入 4 位安全锁密码以切换至「${pendingProfile?.name || ""}」`}
        expectedPin={prefs.pinCode}
        onClose={() => setPendingProfile(null)}
        onSuccess={() => {
          if (pendingProfile) {
            setPrefs({ activeProfileId: pendingProfile.id });
            toast(`已切换成员档案：${pendingProfile.name}`);
          }
          setPendingProfile(null);
        }}
      />
    </>
  );
};
