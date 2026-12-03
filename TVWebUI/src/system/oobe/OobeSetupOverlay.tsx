import React, { useCallback, useEffect, useState } from "react";
import { Bluetooth, CheckCircle2, QrCode, Wifi } from "lucide-react";
import { useSystem } from "../apps/AppManager";
import { NativeBridge, isNativeHost } from "../bridge/nativeBridge";
import type { ApHotspotInfo, SystemStatusSnapshot } from "../bridge/types";
import { Sheet, TVButton } from "../../sdk/components";
import { QRCodeSVG } from "../home/QRCodeSVG";

const OOBE_DONE_KEY = "coraos.oobe.done";

function isOobeDismissed(): boolean {
  try {
    return typeof localStorage !== "undefined" && localStorage.getItem(OOBE_DONE_KEY) === "1";
  } catch {
    return false;
  }
}

function markOobeDismissed(): void {
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(OOBE_DONE_KEY, "1");
    }
  } catch {
    /* ignore */
  }
}

/**
 * 独立 TVOS 首次开机 / 无网 AP 热点开箱引导浮层（OOBE）：
 * - 当主机因无有线/Wi-Fi 自动开启 `CoraOS-Setup-XXXX` 热点时自动弹出，
 *   无需外接键盘或鼠标，手机连热点扫码即可操控电视完成家庭 Wi-Fi 与云账号配置；
 * - 也可直接通过遥控器/方向键跳转网络、蓝牙或云端激活设置。
 */
export const OobeSetupOverlay: React.FC = () => {
  const { launch } = useSystem();
  const [open, setOpen] = useState(false);
  const [hotspot, setHotspot] = useState<ApHotspotInfo | null>(null);
  const [hostname, setHostname] = useState("CoraOS");

  const pollStatus = useCallback(async () => {
    if (!isNativeHost()) return;
    try {
      const status: SystemStatusSnapshot | null = await NativeBridge.system.getStatus();
      if (!status) return;
      if (status.hostname) setHostname(status.hostname);
      const ap = status.apHotspot?.active ? status.apHotspot : null;
      setHotspot(ap);

      const hasLan =
        (Array.isArray(status.lanIPs) && status.lanIPs.some((ip) => ip && !ip.startsWith("10.42.0."))) ||
        (Array.isArray(status.networkInfo?.interfaces) &&
          status.networkInfo.interfaces.some((i) => i.address && !i.address.startsWith("10.42.0.")));

      if (ap) {
        if (!isOobeDismissed()) setOpen(true);
      } else if (status.tvosMode && !hasLan && !isOobeDismissed()) {
        setOpen(true);
      } else if (hasLan && !ap) {
        setOpen(false);
      }
    } catch {
      /* ignore polling error */
    }
  }, []);

  useEffect(() => {
    void pollStatus();
    const timer = window.setInterval(() => {
      void pollStatus();
    }, 8000);
    return () => window.clearInterval(timer);
  }, [pollStatus]);

  const dismiss = useCallback(() => {
    markOobeDismissed();
    setOpen(false);
  }, []);

  const openSettingsTab = useCallback(
    (tab: "network" | "controllers" | "ai") => {
      markOobeDismissed();
      setOpen(false);
      launch("tv-settings", { params: { tab } });
    },
    [launch]
  );

  if (!open) return null;

  return (
    <Sheet
      id="coraos-oobe-sheet"
      open={open}
      onClose={dismiss}
      title={hotspot ? "欢迎使用 CoraOS TVOS · 零外设开箱配网" : `欢迎使用 ${hostname} · 首次开箱设置`}
      subtitle={
        hotspot
          ? "未检测到家庭网络，主机已自动开启临时配网热点。用手机连接热点并扫码即可直接遥控电视连接家庭 Wi-Fi。"
          : "建议先连接家庭 Wi-Fi、配对蓝牙遥控器并登录 Cora Cloud 激活 Pro 与 AI 语音算力。"
      }
    >
      <div style={{ display: "grid", gridTemplateColumns: hotspot ? "1fr 300px" : "1fr", gap: 28, alignItems: "center" }}>
        <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
          {hotspot && (
            <div
              style={{
                borderRadius: 18,
                border: "1px solid rgba(139, 92, 246, 0.35)",
                background: "rgba(139, 92, 246, 0.12)",
                padding: "16px 20px",
                display: "flex",
                flexDirection: "column",
                gap: 8,
                fontSize: 18
              }}
            >
              <div style={{ fontWeight: 700, color: "#fff" }}>步骤 1：手机连接电视配网 Wi-Fi</div>
              <div style={{ color: "rgba(255,255,255,0.88)" }}>
                热点名称：<strong style={{ color: "#38bdf8" }}>{hotspot.ssid}</strong>
                {"  ·  "}
                密码：<strong style={{ color: "#fbbf24" }}>{hotspot.password}</strong>
              </div>
              <div style={{ color: "rgba(255,255,255,0.72)", fontSize: 15 }}>
                连上热点后扫描右侧二维码（或浏览器打开 {hotspot.portalUrl}），手机即刻变为电视触控遥控器与输入键盘。
              </div>
            </div>
          )}

          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 14 }}>
            <TVButton
              id="oobe-btn-wifi"
              variant="solid"
              icon={<Wifi size={20} />}
              onSelect={() => openSettingsTab("network")}
            >
              连接家庭 Wi-Fi
            </TVButton>
            <TVButton
              id="oobe-btn-bt"
              variant="glass"
              icon={<Bluetooth size={20} />}
              onSelect={() => openSettingsTab("controllers")}
            >
              配对蓝牙遥控器
            </TVButton>
            <TVButton
              id="oobe-btn-cloud"
              variant="glass"
              icon={<QrCode size={20} />}
              onSelect={() => openSettingsTab("ai")}
            >
              扫码激活 Cora Cloud
            </TVButton>
            <TVButton
              id="oobe-btn-skip"
              variant="plain"
              icon={<CheckCircle2 size={20} />}
              onSelect={dismiss}
            >
              稍后设置，进入桌面
            </TVButton>
          </div>
        </div>

        {hotspot && (
          <div
            style={{
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              gap: 12,
              padding: 20,
              borderRadius: 20,
              background: "rgba(255,255,255,0.06)",
              border: "1px solid rgba(255,255,255,0.14)"
            }}
          >
            <div style={{ width: 210, height: 210, borderRadius: 14, overflow: "hidden", background: "#fff", padding: 8 }}>
              <QRCodeSVG value={hotspot.portalUrl} />
            </div>
            <div style={{ fontSize: 14, color: "rgba(255,255,255,0.78)", textAlign: "center" }}>
              连接热点后扫码打开手机遥控器
            </div>
          </div>
        )}
      </div>
    </Sheet>
  );
};
