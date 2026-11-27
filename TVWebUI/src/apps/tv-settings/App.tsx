import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  Activity,
  ArrowUpCircle,
  Baby,
  Bluetooth,
  Check,
  Clock,
  Cpu,
  Eye,
  FileText,
  FolderPlus,
  Gamepad2,
  Gauge,
  Globe,
  HardDrive,
  Lock,
  Minus,
  Monitor,
  Plus,
  Power,
  RefreshCw,
  RotateCcw,
  Sliders,
  Smartphone,
  Sparkles,
  Subtitles,
  Trash2,
  Tv,
  User,
  UserPlus,
  Volume2,
  VolumeX,
  Wifi
} from "lucide-react";
import {
  Focusable,
  FocusGroup,
  NativeBridge,
  PinPadSheet,
  ProgressBar,
  Sheet,
  TVButton,
  getActiveProfile,
  triggerScreensaverNow,
  useAIAction,
  useAIContext,
  useFocusable,
  useRemoteProfile,
  useSystem,
  useSystemPrefs,
  type AIConfigSnapshot,
  type AIProviderType,
  type AIVisionMode,
  type AppProps,
  type CompanionConfigSnapshot,
  type CompanionConfigUpdate,
  type TTSProvider,
  CoraSpeech,
  type DisplayModeInfo,
  type ExternalDriveInfo,
  type SpeedTestResult,
  type SystemLogEntry,
  type SystemStatusSnapshot,
  type TVSystemPrefs,
  type TVUserProfile,
  type UpdateCheckResult
} from "@cora/sdk";
import { QRCodeSVG } from "./qrCode";
import "./settings.css";

type TabId = "ai" | "display" | "media" | "controllers" | "network" | "storage" | "system";

const AI_PRESETS: Array<{
  id: string;
  label: string;
  provider: AIProviderType;
  baseURL: string;
  model: string;
}> = [
  { id: "deepseek", label: "DeepSeek", provider: "openai", baseURL: "https://api.deepseek.com/v1", model: "deepseek-chat" },
  {
    id: "qwen-vl",
    label: "通义 Qwen-VL (视觉)",
    provider: "openai",
    baseURL: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    model: "qwen-vl-max"
  },
  {
    id: "qwen",
    label: "通义千问 Qwen",
    provider: "openai",
    baseURL: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    model: "qwen-plus"
  },
  {
    id: "siliconflow",
    label: "硅基流动",
    provider: "openai",
    baseURL: "https://api.siliconflow.cn/v1",
    model: "Qwen/Qwen2.5-72B-Instruct"
  },
  { id: "openai", label: "OpenAI 兼容", provider: "openai", baseURL: "https://api.openai.com/v1", model: "gpt-4o-mini" },
  {
    id: "anthropic",
    label: "Anthropic Claude",
    provider: "anthropic",
    baseURL: "https://api.anthropic.com",
    model: "claude-3-5-sonnet-latest"
  },
  {
    id: "gemini",
    label: "Google Gemini",
    provider: "gemini",
    baseURL: "https://generativelanguage.googleapis.com",
    model: "gemini-2.5-flash"
  },
  { id: "ollama", label: "本地 Ollama", provider: "openai", baseURL: "http://127.0.0.1:11434/v1", model: "qwen2.5:14b" }
];

const OVERSCAN_OPTIONS = [
  { value: 1, label: "100% 原始" },
  { value: 0.97, label: "97% 轻缩" },
  { value: 0.95, label: "95% 电视" },
  { value: 0.92, label: "92% 宽边" }
];

const SCREENSAVER_OPTIONS = [
  { value: 0, label: "关闭" },
  { value: 2, label: "2 分钟" },
  { value: 5, label: "5 分钟" },
  { value: 10, label: "10 分钟" },
  { value: 15, label: "15 分钟" }
];

const AUTO_SLEEP_OPTIONS = [
  { value: 0, label: "从不" },
  { value: 30, label: "30 分钟" },
  { value: 60, label: "1 小时" },
  { value: 120, label: "2 小时" }
];

const STARTUP_APP_OPTIONS = [
  { value: "home", label: "桌面首页" },
  { value: "nas-cinema", label: "NAS 影院" },
  { value: "ai-arcade", label: "AI 游戏工坊" },
  { value: "bilibili", label: "哔哩哔哩 TV" },
  { value: "youtube-tv", label: "YouTube TV" }
];

const AUDIO_LANG_OPTIONS: Array<{ value: TVSystemPrefs["preferredAudioLang"]; label: string }> = [
  { value: "zh", label: "中文优先" },
  { value: "orig", label: "原声优先" },
  { value: "en", label: "英语优先" }
];

const SUB_LANG_OPTIONS: Array<{ value: TVSystemPrefs["preferredSubLang"]; label: string }> = [
  { value: "zh", label: "中文" },
  { value: "en", label: "英语" },
  { value: "off", label: "默认关闭" }
];

const SUB_SCALE_OPTIONS = [
  { value: 0.85, label: "小号 85%" },
  { value: 1, label: "标准 100%" },
  { value: 1.25, label: "大号 125%" }
];

const PROFILE_COLORS = ["#0A84FF", "#30D158", "#FF9F0A", "#BF5AF2", "#FF453A", "#5AC8FA"];

const FALLBACK_STATUS: SystemStatusSnapshot = {
  platform: navigator.platform || "web",
  arch: "arm64",
  hostname: "CoraOS",
  serverURL: window.location.origin,
  tvosMode: false,
  connectedClients: 0,
  players: [],
  mpvAvailable: false,
  mpvVersion: null,
  ffmpegAvailable: false,
  hdrEnabled: false,
  audioPassthrough: true,
  volume: 50,
  isMuted: false,
  audioDevices: [],
  wifi: { supported: false, connectedSsid: null, networks: [] },
  bluetooth: { supported: false, devices: [] },
  cecSupported: false
};

function formatBytes(bytes?: number | null): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes) || bytes < 0) return "未知";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}

const TVSettingsApp: React.FC<AppProps> = ({ launch }) => {
  const { toast, setAiOpen } = useSystem();
  const [prefs, setPrefs] = useSystemPrefs();
  const initialTab =
    typeof launch.params?.tab === "string" &&
    ["ai", "display", "media", "controllers", "network", "storage", "system"].includes(launch.params.tab)
      ? (launch.params.tab as TabId)
      : "ai";
  const [tab, setTab] = useState<TabId>(initialTab);
  const [status, setStatus] = useState<SystemStatusSnapshot>(FALLBACK_STATUS);
  const [aiConfig, setAiConfig] = useState<AIConfigSnapshot | null>(null);
  const [aiProvider, setAiProvider] = useState<AIProviderType>("openai");
  const [aiBaseURL, setAiBaseURL] = useState("https://api.deepseek.com/v1");
  const [aiModel, setAiModel] = useState("deepseek-chat");
  const [aiKeyDraft, setAiKeyDraft] = useState("");
  const [aiEnableCli, setAiEnableCli] = useState(true);
  const [aiVisionMode, setAiVisionMode] = useState<AIVisionMode>("auto");
  const [aiTestMsg, setAiTestMsg] = useState<string | null>(null);
  const [displayModes, setDisplayModes] = useState<DisplayModeInfo[]>([]);
  const [drives, setDrives] = useState<ExternalDriveInfo[]>([]);
  const [speedResult, setSpeedResult] = useState<SpeedTestResult | null>(null);
  const [updateInfo, setUpdateInfo] = useState<UpdateCheckResult | null>(null);
  const [logs, setLogs] = useState<SystemLogEntry[]>([]);
  const [busy, setBusy] = useState(false);

  // Modals / Sheets
  const [wifiTarget, setWifiTarget] = useState<string | null>(null);
  const [wifiPwd, setWifiPwd] = useState("");
  const [proxyDraft, setProxyDraft] = useState(prefs.proxyURL);
  const [confirmPower, setConfirmPower] = useState<"reboot" | "poweroff" | null>(null);
  const [smbOpen, setSmbOpen] = useState(false);
  const [smbUrl, setSmbUrl] = useState("smb://192.168.1.10/Media");
  const [smbUser, setSmbUser] = useState("");
  const [smbPass, setSmbPass] = useState("");
  const [logsOpen, setLogsOpen] = useState(false);

  // Profiles & PIN modal
  const [addProfileOpen, setAddProfileOpen] = useState(false);
  const [newProfileName, setNewProfileName] = useState("");
  const [newProfileKids, setNewProfileKids] = useState(false);
  const [pinModal, setPinModal] = useState<
    | { mode: "set"; target: "set_new" }
    | { mode: "verify"; target: "clear_pin" | { switchTo: TVUserProfile } }
    | null
  >(null);

  useRemoteProfile({ scene: "settings", activeAppName: "系统设置" });

  useEffect(() => {
    setProxyDraft(prefs.proxyURL);
  }, [prefs.proxyURL]);

  const refreshStatus = useCallback(async () => {
    try {
      const [nextStatus, modes, driveList] = await Promise.all([
        NativeBridge.system.getStatus(),
        NativeBridge.system.listDisplayModes().catch(() => []),
        NativeBridge.system.listDrives().catch(() => [])
      ]);
      setStatus(nextStatus);
      setDisplayModes(modes);
      setDrives(driveList);
    } catch {
      /* 浏览器纯调试模式无宿主接口 */
    }
  }, []);

  useEffect(() => {
    void refreshStatus();
  }, [refreshStatus]);

  useEffect(() => {
    void NativeBridge.ai
      .getConfig()
      .then((cfg) => {
        setAiConfig(cfg);
        setAiProvider(cfg.provider);
        setAiBaseURL(cfg.baseURL);
        setAiModel(cfg.model);
        setAiEnableCli(cfg.enableHostCli);
        setAiVisionMode(cfg.visionMode || "auto");
      })
      .catch(() => {});
  }, []);

  useAIContext({
    activeTab: tab,
    aiConfigured: !!aiConfig?.hasApiKey,
    aiProvider,
    aiModel,
    aiEnableCli,
    hostname: status.hostname,
    audioPassthrough: status.audioPassthrough,
    volume: status.volume,
    wifiSsid: status.wifi.connectedSsid
  });

  useAIAction("open_tab", (args) => {
    const next = String(args.tab || "ai") as TabId;
    if (["ai", "display", "media", "controllers", "network", "storage", "system"].includes(next)) {
      setTab(next);
      return { ok: true, tab: next };
    }
    return { ok: false, error: `未知设置标签：${next}` };
  });

  const handleSaveAIConfig = async () => {
    setBusy(true);
    setAiTestMsg(null);
    try {
      const res = await NativeBridge.ai.saveConfig({
        provider: aiProvider,
        baseURL: aiBaseURL.trim(),
        model: aiModel.trim(),
        apiKey: aiKeyDraft.trim() ? aiKeyDraft.trim() : undefined,
        enableHostCli: aiEnableCli,
        visionMode: aiVisionMode
      });
      if (res.ok) {
        setAiConfig(res.config);
        setAiKeyDraft("");
        toast("Cora AI 配置已保存");
      } else {
        toast("保存失败");
      }
    } catch {
      toast("无法连接宿主的 AI 配置接口");
    } finally {
      setBusy(false);
    }
  };

  const handleTestAI = async () => {
    setBusy(true);
    setAiTestMsg("正在测试大模型连通性…");
    try {
      const res = await NativeBridge.ai.testConnection({
        provider: aiProvider,
        baseURL: aiBaseURL.trim(),
        model: aiModel.trim(),
        apiKey: aiKeyDraft.trim() ? aiKeyDraft.trim() : undefined
      });
      if (res.ok) {
        setAiTestMsg(`连通成功：${res.reply || "OK"}`);
        toast("AI 接口测试通过");
      } else {
        setAiTestMsg(`连接失败：${res.error || "未知错误"}`);
        toast("测试失败，请检查 Key 或地址");
      }
    } catch {
      setAiTestMsg("测试请求发送失败");
    } finally {
      setBusy(false);
    }
  };

  const activeProfile = getActiveProfile(prefs);

  const togglePassthrough = async () => {
    const next = !status.audioPassthrough;
    try {
      const res = await NativeBridge.system.setAudioPassthrough(next);
      setStatus((s) => ({ ...s, audioPassthrough: res.audioPassthrough }));
      toast(
        res.audioPassthrough
          ? "已开启硬件独占与 HDMI 源码直通（直通期间请通过功放或电视调节音量）"
          : "已切换为系统混音与通用多声道软解"
      );
    } catch {
      toast("切换失败");
    }
  };

  const adjustVolume = async (spec: { delta?: number; toggleMute?: boolean }) => {
    try {
      const res = await NativeBridge.system.setVolume(spec);
      if (res.ok) {
        setStatus((s) => ({ ...s, volume: res.volume, isMuted: res.isMuted }));
      }
    } catch {
      toast("音量控制未连接到宿主");
    }
  };

  const handleSetDisplayMode = async (m: DisplayModeInfo) => {
    setBusy(true);
    try {
      const res = await NativeBridge.system.setDisplayMode({
        width: m.width,
        height: m.height,
        refreshHz: m.refreshHz
      });
      if (res.ok) {
        toast(`已切换显示模式：${m.label}`);
        await refreshStatus();
      } else {
        toast("当前显示输出不支持切换该模式");
      }
    } finally {
      setBusy(false);
    }
  };

  const handleScanWifi = async () => {
    setBusy(true);
    try {
      const wifi = await NativeBridge.system.scanWifi();
      setStatus((s) => ({ ...s, wifi }));
      toast("无线网络列表已更新");
    } finally {
      setBusy(false);
    }
  };

  const handleConnectWifi = async () => {
    if (!wifiTarget) return;
    setBusy(true);
    try {
      const res = await NativeBridge.system.connectWifi(wifiTarget, wifiPwd);
      if (res.ok) {
        toast(`已连接 ${wifiTarget}`);
        setWifiTarget(null);
        setWifiPwd("");
        await refreshStatus();
      } else {
        toast(res.error || "连接失败");
      }
    } finally {
      setBusy(false);
    }
  };

  const handleScanBluetooth = async () => {
    setBusy(true);
    try {
      const bluetooth = await NativeBridge.system.scanBluetooth();
      setStatus((s) => ({ ...s, bluetooth }));
      toast("蓝牙设备已扫描");
    } finally {
      setBusy(false);
    }
  };

  const handlePairBluetooth = async (mac: string, connected: boolean) => {
    setBusy(true);
    try {
      const res = await NativeBridge.system.pairBluetooth(mac, connected ? "disconnect" : "connect");
      if (res.ok) {
        toast(connected ? "已断开设备" : "已配对并连接");
        await refreshStatus();
      } else {
        toast(res.error || "蓝牙操作失败");
      }
    } finally {
      setBusy(false);
    }
  };

  const handleRunSpeedTest = async () => {
    setBusy(true);
    try {
      const res = await NativeBridge.system.runSpeedTest();
      setSpeedResult(res);
      toast("链路测速完成");
    } catch {
      toast("测速失败");
    } finally {
      setBusy(false);
    }
  };

  const handleAddDrive = async (d: ExternalDriveInfo) => {
    setBusy(true);
    try {
      const res = await NativeBridge.system.addDriveToNas({ name: d.name, path: d.path });
      if (res.ok) {
        toast(res.alreadyExists ? `「${d.name}」已在 NAS 影院中` : `已将「${d.name}」加入 NAS 影院`);
      } else {
        toast("添加存储失败");
      }
    } finally {
      setBusy(false);
    }
  };

  const handleMountSmb = async () => {
    if (!smbUrl.trim()) return;
    setBusy(true);
    try {
      const res = await NativeBridge.system.mountSmb({
        url: smbUrl.trim(),
        username: smbUser.trim() || undefined,
        password: smbPass || undefined,
        addToNas: true
      });
      if (res.ok) {
        toast(`已挂载 SMB 并加入影院：${res.name || res.localPath}`);
        setSmbOpen(false);
        await refreshStatus();
      } else {
        toast(res.error || "SMB 挂载失败");
      }
    } finally {
      setBusy(false);
    }
  };

  const handleClearCache = async (target: "artwork" | "negative_scrape") => {
    setBusy(true);
    try {
      const res = await NativeBridge.system.clearCache(target);
      if (res.ok) {
        if (target === "artwork") {
          toast(`已清理海报缓存，释放 ${formatBytes(res.freedBytes || 0)}`);
        } else {
          toast(`已重置 ${res.removedEntries || 0} 条未匹配刮削记录`);
        }
        await refreshStatus();
      } else {
        toast("清理失败");
      }
    } catch {
      toast("清理失败");
    } finally {
      setBusy(false);
    }
  };

  const handlePower = async (action: "sleep" | "reboot" | "poweroff" | "fullscreen") => {
    try {
      const res = await NativeBridge.system.powerAction(action);
      if (action === "fullscreen") toast("已切换全屏状态");
      else if (!res.ok) toast("当前宿主权限不允许执行此电源指令");
    } catch {
      toast("系统指令未能执行");
    }
  };

  const handleSwitchProfile = (target: TVUserProfile) => {
    if (target.id === activeProfile.id) return;
    if (activeProfile.isKids && !target.isKids && prefs.pinCode) {
      setPinModal({ mode: "verify", target: { switchTo: target } });
      return;
    }
    setPrefs({ activeProfileId: target.id });
    toast(`已切换至「${target.name}」`);
  };

  const handleCreateProfile = () => {
    const clean = newProfileName.trim();
    if (!clean) return;
    const id = `profile-${Date.now().toString(36)}`;
    const color = PROFILE_COLORS[prefs.profiles.length % PROFILE_COLORS.length];
    const next: TVUserProfile = { id, name: clean.slice(0, 14), color, isKids: newProfileKids };
    setPrefs({ profiles: [...prefs.profiles, next], activeProfileId: id });
    setNewProfileName("");
    setNewProfileKids(false);
    setAddProfileOpen(false);
    toast(`已创建成员「${next.name}」`);
  };

  const handleOpenLogs = async () => {
    setLogsOpen(true);
    try {
      setLogs(await NativeBridge.system.getLogs());
    } catch {
      setLogs([]);
    }
  };

  const handleCheckUpdate = async () => {
    setBusy(true);
    try {
      const info = await NativeBridge.system.checkUpdate();
      setUpdateInfo(info);
      toast(info.message);
    } catch {
      toast("检查更新失败");
    } finally {
      setBusy(false);
    }
  };

  const handleApplyUpdate = async () => {
    setBusy(true);
    try {
      const res = await NativeBridge.system.applyUpdate();
      toast(res.message);
      if (res.ok) await handleCheckUpdate();
    } finally {
      setBusy(false);
    }
  };

  const activeMode = displayModes.find((m) => m.active) || displayModes[0];

  const tabs: Array<{ id: TabId; label: string; sub: string; icon: React.ReactNode }> = [
    {
      id: "ai",
      label: "Cora 智能体",
      sub: aiConfig?.hasApiKey ? `${aiModel} · 已配置` : "配置大模型 API Key",
      icon: <Sparkles />
    },
    {
      id: "display",
      label: "显示与桌面",
      sub: activeMode ? activeMode.label : `${Math.round(prefs.overscanScale * 100)}% 安全区`,
      icon: <Monitor />
    },
    {
      id: "media",
      label: "影音与杜比",
      sub: `${status.audioPassthrough ? "源码直通" : "PCM 混音"} · ${prefs.audioDelayMs >= 0 ? `+${prefs.audioDelayMs}` : prefs.audioDelayMs}ms`,
      icon: <Volume2 />
    },
    {
      id: "controllers",
      label: "遥控与 CEC",
      sub: status.cecSupported ? "CEC 已接入" : `${status.connectedClients} 台设备在线`,
      icon: <Gamepad2 />
    },
    {
      id: "network",
      label: "网络与测速",
      sub: status.wifi.connectedSsid || (prefs.proxyURL ? "已配代理" : status.networkInfo?.interfaces?.[0]?.address || "局域网"),
      icon: <Wifi />
    },
    {
      id: "storage",
      label: "存储与 SMB",
      sub: `${drives.length} 外接盘 · 缓存 ${formatBytes(status.storage?.artworkCacheBytes || 0)}`,
      icon: <HardDrive />
    },
    {
      id: "system",
      label: "账户与系统",
      sub: `${activeProfile.name} · ${prefs.openAtLogin ? "开机自启" : "手动启动"}`,
      icon: <Cpu />
    }
  ];

  const volumePct = Math.max(0, Math.min(100, status.volume ?? 50));

  return (
    <div className="settings-root">
      <header className="settings-header">
        <div>
          <h1 className="t-title2">系统设置</h1>
          <div className="t-caption t-secondary">
            {status.hostname} · {status.platform} ({status.arch}) ·{" "}
            {status.tvosMode ? "TVOS 客厅独占模式" : "桌面宿主模式"}
          </div>
        </div>
        <TVButton icon={<RefreshCw />} onSelect={() => void refreshStatus()}>
          刷新状态
        </TVButton>
      </header>

      <div className="settings-layout">
        <FocusGroup id="settings-nav" className="settings-nav">
          {tabs.map((t, i) => (
            <Focusable
              key={t.id}
              as="button"
              autoFocus={i === 0}
              className={`focusable settings-nav-item ${tab === t.id ? "is-selected" : ""}`}
              onFocus={() => setTab(t.id)}
              onSelect={() => setTab(t.id)}
            >
              <span className="settings-nav-icon">{t.icon}</span>
              <span className="settings-nav-copy">
                <span className="t-callout">{t.label}</span>
                <span className="settings-nav-sub t-footnote t-ellipsis">{t.sub}</span>
              </span>
            </Focusable>
          ))}
        </FocusGroup>

        <FocusGroup id="settings-detail" className="settings-detail">
          {/* ==================== 0. Cora 智能体与 CLI ==================== */}
          {tab === "ai" && (
            <>
              <div className="settings-card">
                <div className="settings-row">
                  <div className="settings-row-info">
                    <div className="t-headline">Cora AI 模型与 API Key</div>
                    <div className="t-caption t-secondary">
                      Key 仅保存在本机宿主安全目录；长串密钥推荐在手机遥控器「✦ Cora」页直接粘贴推送
                    </div>
                  </div>
                  <span className="settings-badge t-footnote">
                    <Sparkles />
                    <span>{aiConfig?.hasApiKey ? `已配置 (${aiConfig.maskedApiKey})` : "未配置 Key"}</span>
                  </span>
                </div>
                <div className="settings-btn-row">
                  {AI_PRESETS.map((p) => (
                    <TVButton
                      key={p.id}
                      scrollIntoView
                      active={aiProvider === p.provider && aiBaseURL === p.baseURL}
                      onSelect={() => {
                        setAiProvider(p.provider);
                        setAiBaseURL(p.baseURL);
                        setAiModel(p.model);
                      }}
                    >
                      {p.label}
                    </TVButton>
                  ))}
                </div>
                <SettingsField
                  label="接口协议（OpenAI 兼容 / Anthropic / Gemini）"
                  value={aiProvider}
                  onChange={(v) => {
                    if (v === "openai" || v === "anthropic" || v === "gemini") setAiProvider(v);
                  }}
                  placeholder="openai | anthropic | gemini"
                />
                <SettingsField
                  label="Base URL（兼容 DeepSeek / 通义 / Ollama / 中转站）"
                  value={aiBaseURL}
                  onChange={setAiBaseURL}
                  placeholder="https://api.deepseek.com/v1"
                />
                <SettingsField
                  label="模型名称 (Model)"
                  value={aiModel}
                  onChange={setAiModel}
                  placeholder="deepseek-chat"
                />
                <SettingsField
                  label={aiConfig?.hasApiKey ? `API Key（留空则保留现有 ${aiConfig.maskedApiKey}）` : "API Key"}
                  type="password"
                  value={aiKeyDraft}
                  onChange={setAiKeyDraft}
                  placeholder="sk-..."
                />
                {aiTestMsg && <div className="t-caption t-secondary">{aiTestMsg}</div>}
                <div className="settings-btn-row">
                  <TVButton scrollIntoView disabled={busy} onSelect={() => void handleSaveAIConfig()}>
                    {busy ? "保存中…" : "保存配置"}
                  </TVButton>
                  <TVButton scrollIntoView disabled={busy} onSelect={() => void handleTestAI()}>
                    测试连通性
                  </TVButton>
                  <TVButton
                    scrollIntoView
                    onSelect={() => {
                      setAiOpen(true);
                    }}
                  >
                    立即唤出 Cora
                  </TVButton>
                  <TVButton
                    scrollIntoView
                    onSelect={() => {
                      void NativeBridge.ai.clearHistory().then(() => toast("已清空 Cora 对话记忆"));
                    }}
                  >
                    清空记忆
                  </TVButton>
                </div>
              </div>

              <div className="settings-card">
                <div className="settings-row">
                  <div className="settings-row-info">
                    <div className="t-headline">原生 CLI 与系统控制权限</div>
                    <div className="t-caption t-secondary">
                      开启后，Cora 可直接调用 cora 原生 CLI、切换网络/蓝牙/音频、生成 App/游戏并写入系统目录
                    </div>
                  </div>
                  <TVButton
                    scrollIntoView
                    active={aiEnableCli}
                    onSelect={() => setAiEnableCli((v) => !v)}
                  >
                    原生 CLI：{aiEnableCli ? "已允许" : "仅安全 UI"}
                  </TVButton>
                </div>
                <div className="t-caption t-tertiary">
                  终端也可随时使用 `./cora status`、`./cora ask "..."` 原生操作当前 CoraOS 系统
                </div>
              </div>

              <div className="settings-card">
                <div className="settings-row">
                  <div className="settings-row-info">
                    <div className="t-headline">屏幕视觉感知（On-Screen Vision）</div>
                    <div className="t-caption t-secondary">
                      自动抓取当前正在播放的 mpv 电影帧、B 站网页画面或电视桌面像素帧，结合语义树一同交由多模态模型决策
                    </div>
                  </div>
                </div>
                <div className="settings-btn-row">
                  {[
                    { id: "auto" as AIVisionMode, label: "智能按需看屏（推荐）" },
                    { id: "always" as AIVisionMode, label: "每次提问附带画面" },
                    { id: "off" as AIVisionMode, label: "仅结构化语义" }
                  ].map((opt) => (
                    <TVButton
                      key={opt.id}
                      scrollIntoView
                      active={aiVisionMode === opt.id}
                      onSelect={() => setAiVisionMode(opt.id)}
                    >
                      {opt.label}
                    </TVButton>
                  ))}
                </div>
              </div>

              <CompanionSettingsCard toast={toast} />
            </>
          )}

          {/* ==================== 1. 显示与桌面 ==================== */}
          {tab === "display" && (
            <>
              <div className="settings-card">
                <div className="settings-row">
                  <div className="settings-row-info">
                    <div className="t-headline">动态内容匹配（24p 电影帧率与 HDR）</div>
                    <div className="t-caption t-secondary">
                      播放 23.976/24fps 电影时自动匹配电视刷新率，退播恢复桌面刷新率；Windows 可联动自动切换 HDR
                    </div>
                  </div>
                </div>
                <div className="settings-btn-row">
                  <TVButton
                    scrollIntoView
                    active={prefs.matchFrameRate}
                    onSelect={() => setPrefs({ matchFrameRate: !prefs.matchFrameRate })}
                  >
                    自动匹配帧率：{prefs.matchFrameRate ? "已开启" : "已关闭"}
                  </TVButton>
                  {status.platform === "win32" && (
                    <TVButton
                      scrollIntoView
                      active={prefs.matchDynamicRange}
                      onSelect={() => setPrefs({ matchDynamicRange: !prefs.matchDynamicRange })}
                    >
                      Windows 自动 HDR：{prefs.matchDynamicRange ? "已开启" : "已关闭"}
                    </TVButton>
                  )}
                </div>
              </div>

              {displayModes.length > 0 && (
                <div className="settings-card">
                  <div className="t-headline">分辨率与刷新率</div>
                  <div className="t-caption t-secondary">
                    当前主屏支持 {displayModes.length} 个显示模式，点击即可即时切换（推荐 4K 60Hz）
                  </div>
                  <div className="settings-mode-grid">
                    {displayModes.slice(0, 12).map((m) => (
                      <Focusable
                        key={m.id}
                        as="button"
                        scrollIntoView
                        className="focusable settings-list-item t-caption"
                        onSelect={() => void handleSetDisplayMode(m)}
                      >
                        <span>{m.label}</span>
                        {m.active && <Check />}
                      </Focusable>
                    ))}
                  </div>
                </div>
              )}

              <div className="settings-card">
                <div className="settings-row">
                  <div className="settings-row-info">
                    <div className="t-headline">电视过扫描安全区缩放</div>
                    <div className="t-caption t-secondary">
                      若电视边缘裁剪了系统画面，可略微缩小桌面画布以贴合四周边框
                    </div>
                  </div>
                </div>
                <div className="settings-btn-row">
                  {OVERSCAN_OPTIONS.map((opt) => (
                    <TVButton
                      key={opt.value}
                      scrollIntoView
                      active={Math.abs(prefs.overscanScale - opt.value) < 0.005}
                      onSelect={() => {
                        setPrefs({ overscanScale: opt.value });
                        toast(`安全区缩放已设为 ${opt.label}`);
                      }}
                    >
                      {opt.label}
                    </TVButton>
                  ))}
                </div>
              </div>

              <div className="settings-card">
                <div className="settings-row">
                  <div className="settings-row-info">
                    <div className="t-headline">OLED 极光闲置屏保</div>
                    <div className="t-caption t-secondary">
                      静止超时后自动进入像素防烧屏极光时钟（播片期间绝不打断）
                    </div>
                  </div>
                  <TVButton scrollIntoView icon={<Eye />} onSelect={() => triggerScreensaverNow()}>
                    立即预览
                  </TVButton>
                </div>
                <div className="settings-btn-row">
                  {SCREENSAVER_OPTIONS.map((opt) => (
                    <TVButton
                      key={opt.value}
                      scrollIntoView
                      active={prefs.screensaverMinutes === opt.value}
                      onSelect={() => setPrefs({ screensaverMinutes: opt.value })}
                    >
                      {opt.label}
                    </TVButton>
                  ))}
                </div>
              </div>

              <div className="settings-card">
                <div className="settings-row">
                  <div className="settings-row-info">
                    <div className="t-headline">桌面外观与反馈</div>
                    <div className="t-caption t-secondary">管理导航音效、减弱动态视差及 12/24 小时时钟格式</div>
                  </div>
                </div>
                <div className="settings-btn-row">
                  <TVButton
                    scrollIntoView
                    active={prefs.uiSoundEnabled}
                    onSelect={() => setPrefs({ uiSoundEnabled: !prefs.uiSoundEnabled })}
                  >
                    导航音效：{prefs.uiSoundEnabled ? "开" : "关"}
                  </TVButton>
                  <TVButton
                    scrollIntoView
                    active={prefs.reduceMotion}
                    onSelect={() => setPrefs({ reduceMotion: !prefs.reduceMotion })}
                  >
                    减弱动态：{prefs.reduceMotion ? "开" : "关"}
                  </TVButton>
                  <TVButton
                    scrollIntoView
                    icon={<Clock />}
                    active={prefs.clock24h}
                    onSelect={() => setPrefs({ clock24h: !prefs.clock24h })}
                  >
                    {prefs.clock24h ? "24 小时制" : "12 小时制"}
                  </TVButton>
                </div>
              </div>
            </>
          )}

          {/* ==================== 2. 影音与杜比 ==================== */}
          {tab === "media" && (
            <>
              <div className="settings-card">
                <div className="settings-row">
                  <div className="settings-row-info">
                    <div className="t-headline">系统主音量</div>
                    <div className="t-caption t-secondary">
                      {status.isMuted ? "当前已静音" : `输出音量 ${volumePct}%`}（源码直通模式下由功放或电视控制）
                    </div>
                  </div>
                  <div className="settings-btn-row">
                    <TVButton scrollIntoView icon={<Minus />} onSelect={() => void adjustVolume({ delta: -6 })}>
                      -6%
                    </TVButton>
                    <TVButton scrollIntoView icon={<Plus />} onSelect={() => void adjustVolume({ delta: 6 })}>
                      +6%
                    </TVButton>
                    <TVButton
                      scrollIntoView
                      active={!!status.isMuted}
                      icon={status.isMuted ? <VolumeX /> : <Volume2 />}
                      onSelect={() => void adjustVolume({ toggleMute: true })}
                    >
                      {status.isMuted ? "取消静音" : "静音"}
                    </TVButton>
                  </div>
                </div>
                <ProgressBar value={status.isMuted ? 0 : volumePct / 100} />
              </div>

              <div className="settings-card">
                <div className="settings-row">
                  <div className="settings-row-info">
                    <div className="t-headline">HDMI 杜比全景声 / DTS 源码直通</div>
                    <div className="t-caption t-secondary">
                      {status.passthroughDetail ||
                        "将 NAS 片源的 E-AC3 Atmos、TrueHD Atmos 与 DTS-HD 原始码流直通至功放或支持 eARC 的电视"}
                    </div>
                  </div>
                  <TVButton
                    scrollIntoView
                    active={status.audioPassthrough}
                    onSelect={() => void togglePassthrough()}
                  >
                    {status.audioPassthrough ? "已开启" : "已关闭"}
                  </TVButton>
                </div>
              </div>

              <div className="settings-card">
                <div className="settings-row">
                  <div className="settings-row-info">
                    <div className="t-headline">音画同步延迟校准（Lip-Sync）</div>
                    <div className="t-caption t-secondary">
                      经由电视 eARC 或蓝牙音箱转发存在延迟时，按 ±25ms 微调音频偏移（支持左右方向键调节）
                    </div>
                  </div>
                  <StepperControl
                    valueText={`${prefs.audioDelayMs >= 0 ? `+${prefs.audioDelayMs}` : prefs.audioDelayMs} ms`}
                    onStep={(dir) => {
                      const next = Math.max(-200, Math.min(300, prefs.audioDelayMs + dir * 25));
                      setPrefs({ audioDelayMs: next });
                    }}
                    onReset={() => setPrefs({ audioDelayMs: 0 })}
                  />
                </div>
              </div>

              <div className="settings-card">
                <div className="settings-row">
                  <div className="settings-row-info">
                    <div className="t-headline">默认音轨与字幕偏好</div>
                    <div className="t-caption t-secondary">自动匹配 NAS 剧集与蓝光原盘的多语言音轨和外挂字幕</div>
                  </div>
                  <span className="settings-badge t-footnote">
                    <Subtitles />
                    <span>实时生效</span>
                  </span>
                </div>
                <div className="settings-subgrid">
                  <div className="settings-subcol">
                    <div className="t-footnote t-secondary">优先音轨语言</div>
                    <div className="settings-btn-row">
                      {AUDIO_LANG_OPTIONS.map((opt) => (
                        <TVButton
                          key={opt.value}
                          scrollIntoView
                          active={prefs.preferredAudioLang === opt.value}
                          onSelect={() => setPrefs({ preferredAudioLang: opt.value })}
                        >
                          {opt.label}
                        </TVButton>
                      ))}
                    </div>
                  </div>
                  <div className="settings-subcol">
                    <div className="t-footnote t-secondary">默认字幕轨道</div>
                    <div className="settings-btn-row">
                      {SUB_LANG_OPTIONS.map((opt) => (
                        <TVButton
                          key={opt.value}
                          scrollIntoView
                          active={prefs.preferredSubLang === opt.value}
                          onSelect={() => setPrefs({ preferredSubLang: opt.value })}
                        >
                          {opt.label}
                        </TVButton>
                      ))}
                    </div>
                  </div>
                  <div className="settings-subcol">
                    <div className="t-footnote t-secondary">外挂字幕字号</div>
                    <div className="settings-btn-row">
                      {SUB_SCALE_OPTIONS.map((opt) => (
                        <TVButton
                          key={opt.value}
                          scrollIntoView
                          active={Math.abs(prefs.subtitleScale - opt.value) < 0.02}
                          onSelect={() => setPrefs({ subtitleScale: opt.value })}
                        >
                          {opt.label}
                        </TVButton>
                      ))}
                    </div>
                  </div>
                </div>
              </div>

              <div className="settings-card">
                <div className="settings-row">
                  <div className="settings-row-info">
                    <div className="t-headline">视频硬件解码与杜比视界映射</div>
                    <div className="t-caption t-secondary">
                      {status.mpvAvailable
                        ? `已就绪 (${status.mpvVersion || "mpv"}) · 支持杜比视界 Profile 5/7/8 ICtCp 动态色调映射输出 HDR10`
                        : status.hdrEnabled
                          ? "原生硬件硬解与 HDR 色彩管线已就绪"
                          : "当前使用兼容转封装引擎；安装 mpv 后自动解锁原盘秒开与源码直通"}
                    </div>
                  </div>
                  <span className="settings-badge t-footnote">
                    <Sparkles />
                    <span>{status.mpvAvailable || status.hdrEnabled ? "HDR10 / DV 就绪" : "兼容模式"}</span>
                  </span>
                </div>
              </div>

              <div className="settings-card">
                <div className="t-headline">物理音频输出设备</div>
                <div className="t-caption t-secondary">
                  源码直通建议直接指定连接功放或电视的 HDMI / DisplayPort / eARC 物理输出端点
                </div>
                {status.audioDevices.length === 0 ? (
                  <div className="t-caption t-secondary">跟随系统默认音频输出（HDMI / 本机扬声器）</div>
                ) : (
                  <div className="settings-list">
                    {status.audioDevices.map((dev) => (
                      <Focusable
                        key={dev.id}
                        as="button"
                        scrollIntoView
                        className="focusable settings-list-item t-body"
                        onSelect={() => {
                          void NativeBridge.system.selectAudioDevice(dev.id).then(async (res) => {
                            if (res.ok) toast(`已切换音频输出：${dev.name}`);
                            await refreshStatus();
                          });
                        }}
                      >
                        <span>
                          {dev.name}
                          {dev.isHdmi ? " · HDMI / 外接" : ""}
                        </span>
                        {dev.active && <Check />}
                      </Focusable>
                    ))}
                  </div>
                )}
              </div>
            </>
          )}

          {/* ==================== 3. 遥控与 CEC ==================== */}
          {tab === "controllers" && (
            <>
              <div className="settings-card">
                <div className="settings-qr-card">
                  <div className="settings-qr-box">
                    <QRCodeSVG value={status.qrURL || status.serverURL} className="settings-qr-svg" />
                  </div>
                  <div className="settings-qr-info">
                    <div className="t-headline">手机扫码秒变遥控器与 P1–P4 无线手柄</div>
                    <div className="t-caption t-secondary">
                      扫码直连（换 Wi-Fi 自动跟随域名 {status.mdnsURL || "http://coraos.local:8765"}）：
                    </div>
                    <div className="settings-url-pill t-callout t-num">{status.serverURL}</div>
                    <div className="settings-btn-row">
                      <span className="settings-badge t-footnote">
                        <Smartphone />
                        <span>已连接 {status.connectedClients} 台设备</span>
                      </span>
                      {status.players.map((p) => (
                        <span key={p.clientId} className="settings-badge t-footnote">
                          P{p.playerIndex + 1} · {p.label}
                        </span>
                      ))}
                    </div>
                  </div>
                </div>
              </div>

              <div className="settings-card">
                <div className="settings-row">
                  <div className="settings-row-info">
                    <div className="t-headline">HDMI-CEC 电视遥控与电源联动</div>
                    <div className="t-caption t-secondary">
                      {status.cecSupported
                        ? "已检测到 CEC 硬件通道（Mac/Win 接入 USB-CEC 盒或 Linux 原生 CEC 后支持单遥控开关电视）"
                        : "未检测到 CEC 硬件适配器（Mac / Windows 电脑端串联 Pulse-Eight USB-CEC 转接盒即可启用）"}
                    </div>
                  </div>
                  <span className="settings-badge t-footnote">
                    <Tv />
                    <span>{status.cecSupported ? "CEC 已就绪" : "未接入硬件"}</span>
                  </span>
                </div>
                <div className="settings-btn-row">
                  <TVButton
                    scrollIntoView
                    active={prefs.cecEnabled}
                    onSelect={() => setPrefs({ cecEnabled: !prefs.cecEnabled })}
                  >
                    电视遥控器透传：{prefs.cecEnabled ? "开" : "关"}
                  </TVButton>
                  <TVButton
                    scrollIntoView
                    active={prefs.cecPowerOnTv}
                    onSelect={() => setPrefs({ cecPowerOnTv: !prefs.cecPowerOnTv })}
                  >
                    开机自动唤醒电视：{prefs.cecPowerOnTv ? "开" : "关"}
                  </TVButton>
                  <TVButton
                    scrollIntoView
                    active={prefs.cecStandbyTv}
                    onSelect={() => setPrefs({ cecStandbyTv: !prefs.cecStandbyTv })}
                  >
                    休眠同步关闭电视：{prefs.cecStandbyTv ? "开" : "关"}
                  </TVButton>
                  <TVButton
                    scrollIntoView
                    disabled={!status.cecSupported}
                    onSelect={() => {
                      void NativeBridge.system.cecAction("wake_tv").then((r) => {
                        toast(r.ok ? "已发送 CEC 唤醒电视指令" : "CEC 硬件未连接");
                      });
                    }}
                  >
                    立即唤醒电视
                  </TVButton>
                </div>
              </div>

              <div className="settings-card">
                <div className="settings-row">
                  <div className="settings-row-info">
                    <div className="t-headline">蓝牙手柄与耳机配对</div>
                    <div className="t-caption t-secondary">
                      {status.bluetooth.supported
                        ? "支持 Xbox / DualSense / Switch Pro 手柄与蓝牙音频设备直连"
                        : "当前桌面系统由宿主系统蓝牙中心接管（Linux TVOS 下可直接在此配对）"}
                    </div>
                  </div>
                  {status.bluetooth.supported && (
                    <TVButton scrollIntoView icon={<Bluetooth />} onSelect={() => void handleScanBluetooth()}>
                      {busy ? "扫描中…" : "扫描设备"}
                    </TVButton>
                  )}
                </div>
                {status.bluetooth.devices.length > 0 && (
                  <div className="settings-list">
                    {status.bluetooth.devices.map((d) => (
                      <Focusable
                        key={d.mac}
                        as="button"
                        scrollIntoView
                        className="focusable settings-list-item t-body"
                        onSelect={() => void handlePairBluetooth(d.mac, d.connected)}
                      >
                        <span>{d.name || d.mac}</span>
                        <span className="t-caption t-secondary">{d.connected ? "已连接" : "点击连接"}</span>
                      </Focusable>
                    ))}
                  </div>
                )}
              </div>
            </>
          )}

          {/* ==================== 4. 网络与测速 ==================== */}
          {tab === "network" && (
            <>
              <div className="settings-card">
                <div className="settings-row">
                  <div className="settings-row-info">
                    <div className="t-headline">网络诊断与一键链路测速</div>
                    <div className="t-caption t-secondary">
                      测试 NAS 影库实时读取带宽（4K 原盘流畅门槛约 80+ Mbps）与 TMDB / Fanart.tv API 响应延迟
                    </div>
                  </div>
                  <TVButton scrollIntoView icon={<Gauge />} disabled={busy} onSelect={() => void handleRunSpeedTest()}>
                    {busy ? "测速中…" : "开始测速"}
                  </TVButton>
                </div>
                <div className="settings-stats-grid">
                  <div className="settings-stat-box">
                    <span className="t-footnote t-secondary">本机局域网接口</span>
                    <span className="t-callout t-num">
                      {status.networkInfo?.interfaces?.[0]?.address || "127.0.0.1"}
                    </span>
                    <span className="t-footnote t-tertiary">
                      {status.networkInfo?.dnsServers?.length
                        ? `DNS ${status.networkInfo.dnsServers.slice(0, 2).join(", ")}`
                        : status.networkInfo?.interfaces?.[0]?.name || "系统托管 DNS"}
                    </span>
                  </div>
                  <div className="settings-stat-box">
                    <span className="t-footnote t-secondary">
                      NAS 读取吞吐{speedResult ? `（${speedResult.nasTarget}）` : ""}
                    </span>
                    <span className="t-headline t-num">
                      {speedResult ? (speedResult.nasMbps !== null ? `${speedResult.nasMbps} Mbps` : "未测得文件") : "待测试"}
                    </span>
                    <span className="t-footnote t-tertiary">
                      {speedResult?.nasMbps
                        ? speedResult.nasMbps >= 80
                          ? "满足 4K 蓝光原盘直连"
                          : "适合 1080P / 码率适中 4K"
                        : "需已添加至少一个片源"}
                    </span>
                  </div>
                  <div className="settings-stat-box">
                    <span className="t-footnote t-secondary">刮削服务延迟</span>
                    <span className="t-callout t-num">
                      {speedResult
                        ? `TMDB ${speedResult.tmdbRttMs ?? "超时"}ms · Fanart ${speedResult.fanartRttMs ?? "超时"}ms`
                        : "待测试"}
                    </span>
                    <span className="t-footnote t-tertiary">若超时可在下方配置代理</span>
                  </div>
                </div>
              </div>

              <div className="settings-card">
                <div className="settings-row">
                  <div className="settings-row-info">
                    <div className="t-headline">无线网络 (Wi-Fi)</div>
                    <div className="t-caption t-secondary">
                      {status.wifi.connectedSsid
                        ? `当前已连接：${status.wifi.connectedSsid}`
                        : status.wifi.supported
                          ? "未连接无线网络，可扫描附近热点"
                          : "当前通过有线网络或桌面宿主系统连接局域网"}
                    </div>
                  </div>
                  {status.wifi.supported && (
                    <TVButton scrollIntoView icon={<Wifi />} onSelect={() => void handleScanWifi()}>
                      {busy ? "扫描中…" : "扫描热点"}
                    </TVButton>
                  )}
                </div>
                {status.wifi.networks.length > 0 && (
                  <div className="settings-list">
                    {status.wifi.networks.map((net) => (
                      <Focusable
                        key={net.ssid}
                        as="button"
                        scrollIntoView
                        className="focusable settings-list-item t-body"
                        onSelect={() => {
                          if (net.secure) {
                            setWifiTarget(net.ssid);
                          } else {
                            void NativeBridge.system.connectWifi(net.ssid, "").then(() => refreshStatus());
                          }
                        }}
                      >
                        <span>{net.ssid}</span>
                        <span className="t-caption t-secondary">{net.active ? "已连接" : `信号 ${net.signal}%`}</span>
                      </Focusable>
                    ))}
                  </div>
                )}
              </div>

              <div className="settings-card">
                <div className="settings-row">
                  <div className="settings-row-info">
                    <div className="t-headline">刮削与流媒体网络代理</div>
                    <div className="t-caption t-secondary">
                      优化 TMDB / Fanart.tv / YouTube TV 连通性；局域网 WebDAV NAS 与本机服务会自动直连绕过代理
                    </div>
                  </div>
                  <span className="settings-badge t-footnote">
                    <Globe />
                    <span>{prefs.proxyURL ? "已启用" : "系统直连"}</span>
                  </span>
                </div>
                <SettingsField
                  label="HTTP / SOCKS5 代理地址（留空则走系统默认）"
                  value={proxyDraft}
                  onChange={setProxyDraft}
                  placeholder="例如 http://127.0.0.1:7890 或 socks5://192.168.1.2:7891"
                />
                <div className="settings-btn-row">
                  <TVButton
                    scrollIntoView
                    onSelect={() => {
                      setPrefs({ proxyURL: proxyDraft.trim() });
                      toast(proxyDraft.trim() ? "网络代理已保存并生效" : "已恢复系统默认直连");
                    }}
                  >
                    保存代理设置
                  </TVButton>
                  {prefs.proxyURL && (
                    <TVButton
                      scrollIntoView
                      onSelect={() => {
                        setProxyDraft("");
                        setPrefs({ proxyURL: "" });
                        toast("已清除自定义代理");
                      }}
                    >
                      恢复直连
                    </TVButton>
                  )}
                </div>
              </div>
            </>
          )}

          {/* ==================== 5. 存储与 SMB ==================== */}
          {tab === "storage" && (
            <>
              <div className="settings-card">
                <div className="settings-row">
                  <div className="settings-row-info">
                    <div className="t-headline">外接移动硬盘与 SMB 局域网共享</div>
                    <div className="t-caption t-secondary">
                      自动发现插入的 U 盘 / 移动硬盘（Mac/Win/Linux 免权直读），也可一键挂载局域网 SMB 共享到影院
                    </div>
                  </div>
                  <TVButton scrollIntoView icon={<FolderPlus />} onSelect={() => setSmbOpen(true)}>
                    挂载 SMB 共享
                  </TVButton>
                </div>

                {drives.length === 0 ? (
                  <div className="t-caption t-tertiary">当前未检测到外接移动硬盘或额外本地磁盘卷</div>
                ) : (
                  <div className="settings-list">
                    {drives.map((d) => (
                      <div key={d.id} className="settings-list-item-static">
                        <div className="settings-row-info">
                          <span className="t-callout">{d.name}</span>
                          <span className="t-footnote t-tertiary t-ellipsis">
                            {d.path}
                            {d.freeBytes != null ? ` · 可用 ${formatBytes(d.freeBytes)}` : ""}
                          </span>
                        </div>
                        <TVButton
                          scrollIntoView
                          disabled={busy}
                          icon={<Plus />}
                          onSelect={() => void handleAddDrive(d)}
                        >
                          加入影院
                        </TVButton>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="settings-card">
                <div className="settings-row">
                  <div className="settings-row-info">
                    <div className="t-headline">存储空间与本地缓存</div>
                    <div className="t-caption t-secondary">
                      海报与 ClearLogo 落盘缓存避免重复请求接口；可随时清理磁盘缓存或重试未匹配片源
                    </div>
                  </div>
                </div>
                <div className="settings-stats-grid">
                  <div className="settings-stat-box">
                    <span className="t-footnote t-secondary">可用磁盘空间</span>
                    <span className="t-headline t-num">
                      {status.storage?.diskFreeBytes != null
                        ? formatBytes(status.storage.diskFreeBytes)
                        : "宿主托管"}
                    </span>
                  </div>
                  <div className="settings-stat-box">
                    <span className="t-footnote t-secondary">海报磁盘缓存</span>
                    <span className="t-headline t-num">
                      {formatBytes(status.storage?.artworkCacheBytes || 0)}
                    </span>
                    <span className="t-footnote t-tertiary">{status.storage?.artworkCacheCount || 0} 张图片</span>
                  </div>
                  <div className="settings-stat-box">
                    <span className="t-footnote t-secondary">影库刮削缓存</span>
                    <span className="t-headline t-num">{status.storage?.mediaItemCount || 0} 部影片</span>
                    <span className="t-footnote t-tertiary">
                      {status.storage?.scrapeCacheCount || 0} 条缓存 · {status.storage?.negativeCacheCount || 0} 条未匹配
                    </span>
                  </div>
                </div>
                <div className="settings-btn-row">
                  <TVButton
                    scrollIntoView
                    disabled={busy}
                    icon={<Trash2 />}
                    onSelect={() => void handleClearCache("artwork")}
                  >
                    清理海报磁盘缓存
                  </TVButton>
                  <TVButton
                    scrollIntoView
                    disabled={busy}
                    icon={<RotateCcw />}
                    onSelect={() => void handleClearCache("negative_scrape")}
                  >
                    重置未匹配刮削记录
                  </TVButton>
                </div>
              </div>
            </>
          )}

          {/* ==================== 6. 账户与系统 ==================== */}
          {tab === "system" && (
            <>
              <div className="settings-card">
                <div className="settings-row">
                  <div className="settings-row-info">
                    <div className="t-headline">多家庭成员与儿童模式</div>
                    <div className="t-caption t-secondary">
                      各成员独立保存继续观看进度；儿童模式自动仅展示「动画 / 家庭 / 音乐 / 纪录」内容
                    </div>
                  </div>
                  <TVButton scrollIntoView icon={<UserPlus />} onSelect={() => setAddProfileOpen(true)}>
                    新增成员
                  </TVButton>
                </div>
                <div className="settings-btn-row">
                  {prefs.profiles.map((p) => (
                    <TVButton
                      key={p.id}
                      scrollIntoView
                      active={p.id === activeProfile.id}
                      icon={p.isKids ? <Baby /> : <User />}
                      onSelect={() => handleSwitchProfile(p)}
                    >
                      {p.name}
                    </TVButton>
                  ))}
                  {prefs.profiles.length > 2 && activeProfile.id !== "default" && activeProfile.id !== "kids" && (
                    <TVButton
                      scrollIntoView
                      icon={<Trash2 />}
                      onSelect={() => {
                        const rest = prefs.profiles.filter((p) => p.id !== activeProfile.id);
                        setPrefs({ profiles: rest, activeProfileId: rest[0]?.id || "default" });
                        toast(`已移除成员「${activeProfile.name}」`);
                      }}
                    >
                      删除当前成员
                    </TVButton>
                  )}
                </div>
              </div>

              <div className="settings-card">
                <div className="settings-row">
                  <div className="settings-row-info">
                    <div className="t-headline">家长控制与 4 位安全锁 PIN 码</div>
                    <div className="t-caption t-secondary">
                      {prefs.pinCode
                        ? "已设置 4 位安全锁密码（退出儿童模式或开启设置保护时验证）"
                        : "未设置 PIN 码；设置后可锁定「系统设置」及防止儿童模式误切换"}
                    </div>
                  </div>
                  <span className="settings-badge t-footnote">
                    <Lock />
                    <span>{prefs.pinCode ? "已保护" : "未设密码"}</span>
                  </span>
                </div>
                <div className="settings-btn-row">
                  <TVButton
                    scrollIntoView
                    onSelect={() => setPinModal({ mode: "set", target: "set_new" })}
                  >
                    {prefs.pinCode ? "修改 4 位密码" : "设置 4 位密码"}
                  </TVButton>
                  {prefs.pinCode && (
                    <>
                      <TVButton
                        scrollIntoView
                        active={prefs.pinLockSettings}
                        onSelect={() => setPrefs({ pinLockSettings: !prefs.pinLockSettings })}
                      >
                        进入系统设置需密码：{prefs.pinLockSettings ? "开" : "关"}
                      </TVButton>
                      <TVButton
                        scrollIntoView
                        onSelect={() => setPinModal({ mode: "verify", target: "clear_pin" })}
                      >
                        清除密码
                      </TVButton>
                    </>
                  )}
                </div>
              </div>

              <div className="settings-card">
                <div className="settings-row">
                  <div className="settings-row-info">
                    <div className="t-headline">开机自启与启动直达应用</div>
                    <div className="t-caption t-secondary">
                      Mac / Windows / Linux 免管理员权限开机直接全屏启动 CoraOS，并可指定启动后自动打开的应用
                    </div>
                  </div>
                  <TVButton
                    scrollIntoView
                    active={prefs.openAtLogin}
                    onSelect={() => {
                      const next = !prefs.openAtLogin;
                      setPrefs({ openAtLogin: next });
                      toast(next ? "已开启开机自启动" : "已关闭开机自启动");
                    }}
                  >
                    开机自启：{prefs.openAtLogin ? "已开启" : "已关闭"}
                  </TVButton>
                </div>
                <div className="settings-btn-row">
                  {STARTUP_APP_OPTIONS.map((opt) => (
                    <TVButton
                      key={opt.value}
                      scrollIntoView
                      active={prefs.startupAppId === opt.value}
                      onSelect={() => setPrefs({ startupAppId: opt.value })}
                    >
                      启动直达：{opt.label}
                    </TVButton>
                  ))}
                </div>
              </div>

              <div className="settings-card">
                <div className="settings-row">
                  <div className="settings-row-info">
                    <div className="t-headline">闲置自动休眠与电源控制</div>
                    <div className="t-caption t-secondary">
                      无遥控输入且未在播放视频时自动低功耗待机；支持全屏切换与电源管理
                    </div>
                  </div>
                </div>
                <div className="settings-btn-row">
                  {AUTO_SLEEP_OPTIONS.map((opt) => (
                    <TVButton
                      key={opt.value}
                      scrollIntoView
                      active={prefs.autoSleepMinutes === opt.value}
                      onSelect={() => setPrefs({ autoSleepMinutes: opt.value })}
                    >
                      闲置休眠：{opt.label}
                    </TVButton>
                  ))}
                </div>
                <div className="settings-btn-row">
                  <TVButton scrollIntoView icon={<Monitor />} onSelect={() => void handlePower("fullscreen")}>
                    切换全屏
                  </TVButton>
                  <TVButton scrollIntoView icon={<Power />} onSelect={() => void handlePower("sleep")}>
                    立即休眠
                  </TVButton>
                  {(status.platform === "linux" || status.platform === "win32") && (
                    <>
                      <TVButton scrollIntoView onSelect={() => setConfirmPower("reboot")}>
                        重启主机
                      </TVButton>
                      <TVButton scrollIntoView onSelect={() => setConfirmPower("poweroff")}>
                        关闭电源
                      </TVButton>
                    </>
                  )}
                </div>
              </div>

              <div className="settings-card">
                <div className="settings-row">
                  <div className="settings-row-info">
                    <div className="t-headline">系统更新与运行诊断日志</div>
                    <div className="t-caption t-secondary">
                      {updateInfo
                        ? `${updateInfo.branch} (${updateInfo.currentCommit}) · ${updateInfo.message}`
                        : `主机 ${status.hostname} · ${status.platform}/${status.arch} · ${status.mpvAvailable ? "mpv" : "内置引擎"}`}
                    </div>
                  </div>
                  <div className="settings-btn-row">
                    <TVButton
                      scrollIntoView
                      icon={<ArrowUpCircle />}
                      disabled={busy}
                      onSelect={() => void handleCheckUpdate()}
                    >
                      检查更新
                    </TVButton>
                    {updateInfo?.hasUpdate && (
                      <TVButton scrollIntoView disabled={busy} onSelect={() => void handleApplyUpdate()}>
                        立即拉取更新
                      </TVButton>
                    )}
                    <TVButton scrollIntoView icon={<FileText />} onSelect={() => void handleOpenLogs()}>
                      运行日志
                    </TVButton>
                  </div>
                </div>
              </div>
            </>
          )}
        </FocusGroup>
      </div>

      {/* Wi-Fi 密码弹窗 */}
      <Sheet
        id="wifi-password"
        open={!!wifiTarget}
        onClose={() => {
          setWifiTarget(null);
          setWifiPwd("");
        }}
        title={`连接 ${wifiTarget || ""}`}
        subtitle="按确认键输入无线网络密码"
      >
        <div className="settings-wifi-form">
          <SettingsField
            label="Wi-Fi 密码"
            type="password"
            value={wifiPwd}
            onChange={setWifiPwd}
            placeholder="请输入 Wi-Fi 密码"
            autoFocus
          />
          <FocusGroup id="wifi-pwd-btns" className="settings-btn-row">
            <TVButton onSelect={() => void handleConnectWifi()}>{busy ? "连接中…" : "确认连接"}</TVButton>
            <TVButton onSelect={() => setWifiTarget(null)}>取消</TVButton>
          </FocusGroup>
        </div>
      </Sheet>

      {/* SMB 挂载弹窗 */}
      <Sheet
        id="smb-mount-sheet"
        open={smbOpen}
        onClose={() => setSmbOpen(false)}
        title="挂载 SMB 局域网共享"
        subtitle="支持 Mac / Windows / Linux 免管理员挂载并自动加入 NAS 影院"
      >
        <div className="settings-wifi-form">
          <SettingsField
            label="SMB 共享地址"
            value={smbUrl}
            onChange={setSmbUrl}
            placeholder="smb://192.168.1.10/Media"
            autoFocus
          />
          <SettingsField label="用户名（游客留空）" value={smbUser} onChange={setSmbUser} placeholder="选填" />
          <SettingsField label="密码（游客留空）" type="password" value={smbPass} onChange={setSmbPass} placeholder="选填" />
          <FocusGroup id="smb-mount-btns" className="settings-btn-row">
            <TVButton onSelect={() => void handleMountSmb()}>{busy ? "挂载中…" : "挂载并加入影院"}</TVButton>
            <TVButton onSelect={() => setSmbOpen(false)}>取消</TVButton>
          </FocusGroup>
        </div>
      </Sheet>

      {/* 新增家庭成员弹窗 */}
      <Sheet
        id="add-profile-sheet"
        open={addProfileOpen}
        onClose={() => setAddProfileOpen(false)}
        title="新增家庭成员"
        subtitle="每个成员可独立记录观看进度"
      >
        <div className="settings-wifi-form">
          <SettingsField
            label="成员名称"
            value={newProfileName}
            onChange={setNewProfileName}
            placeholder="例如：爸爸 / 妈妈 / 宝宝"
            autoFocus
          />
          <FocusGroup id="add-profile-btns" className="settings-btn-row">
            <TVButton active={newProfileKids} icon={<Baby />} onSelect={() => setNewProfileKids((v) => !v)}>
              儿童内容保护：{newProfileKids ? "开启" : "关闭"}
            </TVButton>
            <TVButton onSelect={handleCreateProfile}>创建成员</TVButton>
            <TVButton onSelect={() => setAddProfileOpen(false)}>取消</TVButton>
          </FocusGroup>
        </div>
      </Sheet>

      {/* 运行日志 + 手机扫码看日志弹窗 */}
      <Sheet
        id="system-logs-sheet"
        open={logsOpen}
        onClose={() => setLogsOpen(false)}
        size="tall"
        title="系统运行诊断日志"
        subtitle="手机扫码可直接实时查看日志，无需连接电脑控制台"
      >
        <div className="settings-logs-sheet">
          <div className="settings-qr-card">
            <div className="settings-qr-box is-small">
              <QRCodeSVG value={`${status.serverURL}/api/system/logs?format=html`} className="settings-qr-svg" />
            </div>
            <div className="settings-qr-info">
              <div className="t-callout">手机扫码查看完整诊断日志</div>
              <div className="t-footnote t-secondary">{status.serverURL}/api/system/logs?format=html</div>
              <FocusGroup id="logs-sheet-btns" className="settings-btn-row">
                <TVButton
                  autoFocus
                  icon={<RefreshCw />}
                  onSelect={() => void NativeBridge.system.getLogs().then(setLogs)}
                >
                  刷新日志
                </TVButton>
                <TVButton
                  icon={<Trash2 />}
                  onSelect={() => {
                    void NativeBridge.system.clearLogs().then(() => {
                      setLogs([]);
                      toast("日志已清空");
                    });
                  }}
                >
                  清空
                </TVButton>
              </FocusGroup>
            </div>
          </div>
          <div className="settings-logs-list">
            {logs.length === 0 ? (
              <div className="t-caption t-tertiary">暂无日志记录</div>
            ) : (
              logs.map((entry) => (
                <div key={entry.id} className="settings-log-row t-footnote">
                  <span className="t-tertiary t-num">{entry.ts.slice(11, 19)}</span>
                  <span className={`settings-log-tag is-${entry.level}`}>
                    <Activity />
                    <span>{entry.tag}</span>
                  </span>
                  <span className="settings-log-msg">{entry.message}</span>
                </div>
              ))
            )}
          </div>
        </div>
      </Sheet>

      {/* 重启 / 关机二次确认弹窗 */}
      <Sheet
        id="confirm-power"
        open={!!confirmPower}
        onClose={() => setConfirmPower(null)}
        title={confirmPower === "reboot" ? "确认重启主机？" : "确认关闭主机电源？"}
        subtitle="正在进行的串流或下载任务将被中断"
      >
        <FocusGroup id="confirm-power-btns" className="settings-btn-row" style={{ paddingBottom: "var(--s-4)" }}>
          <TVButton
            autoFocus
            icon={<Power />}
            onSelect={() => {
              const act = confirmPower;
              setConfirmPower(null);
              if (act) void handlePower(act);
            }}
          >
            {confirmPower === "reboot" ? "确认重启" : "确认关机"}
          </TVButton>
          <TVButton onSelect={() => setConfirmPower(null)}>取消</TVButton>
        </FocusGroup>
      </Sheet>

      {/* 4 位 PIN 码输入 / 验证弹窗 */}
      <PinPadSheet
        id="settings-pin-pad"
        open={!!pinModal}
        mode={pinModal?.mode || "verify"}
        expectedPin={prefs.pinCode}
        onClose={() => setPinModal(null)}
        onSuccess={(pin) => {
          const cur = pinModal;
          setPinModal(null);
          if (!cur) return;
          if (cur.target === "set_new") {
            setPrefs({ pinCode: pin });
            toast("4 位安全锁密码已更新");
          } else if (cur.target === "clear_pin") {
            setPrefs({ pinCode: "", pinLockSettings: false });
            toast("安全锁密码已清除");
          } else if (typeof cur.target === "object" && "switchTo" in cur.target) {
            const p = cur.target.switchTo;
            setPrefs({ activeProfileId: p.id });
            toast(`已切换至「${p.name}」`);
          }
        }}
      />
    </div>
  );
};

/** 遥控器友好的左右步进控制器 */
const StepperControl: React.FC<{
  valueText: string;
  onStep: (dir: -1 | 1) => void;
  onReset: () => void;
}> = ({ valueText, onStep, onReset }) => (
  <div className="settings-stepper-wrap">
    <TVButton scrollIntoView icon={<Minus />} onSelect={() => onStep(-1)} />
    <Focusable
      as="button"
      scrollIntoView
      className="focusable settings-stepper-val t-callout t-num"
      onNav={(dir) => {
        if (dir === "left") {
          onStep(-1);
          return true;
        }
        if (dir === "right") {
          onStep(1);
          return true;
        }
        return false;
      }}
      onSelect={onReset}
    >
      <Sliders />
      <span>{valueText}</span>
    </Focusable>
    <TVButton scrollIntoView icon={<Plus />} onSelect={() => onStep(1)} />
  </div>
);

/** 遥控器可聚焦输入框：确认键激活输入，Enter 退出编辑 */
const SettingsField: React.FC<{
  label: string;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  type?: string;
  autoFocus?: boolean;
}> = ({ label, value, onChange, placeholder, type = "text", autoFocus }) => {
  const inputRef = useRef<HTMLInputElement>(null);
  const { ref, focused, focusSelf } = useFocusable<HTMLLabelElement>({
    autoFocus,
    scrollIntoView: true,
    onSelect: () => inputRef.current?.focus()
  });

  return (
    <label
      ref={ref}
      className={`focusable settings-field ${focused ? "is-focused" : ""}`}
      onMouseMove={() => !focused && focusSelf()}
    >
      <span className="t-footnote">{label}</span>
      <input
        ref={inputRef}
        type={type}
        value={value}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
        onFocus={focusSelf}
        onKeyDown={(e) => {
          if (e.key === "Enter") (e.target as HTMLInputElement).blur();
        }}
      />
    </label>
  );
};

const MIMO_VOICES = ["冰糖", "茉莉", "苏打", "白桦"];
const DOUBAO_VOICES: Array<{ id: string; label: string }> = [
  { id: "zh_female_shuangkuaisisi_moon_bigtts", label: "爽快思思" },
  { id: "zh_female_wanwanxiaohe_moon_bigtts", label: "湾湾小何" },
  { id: "zh_male_wennuanahu_moon_bigtts", label: "温暖阿虎" },
  { id: "zh_female_roumeinvyou_emo_v2_mars_bigtts", label: "柔美女友" }
];

/** Cora 电视伴侣：光灵形象、主动互动、陪看模式与语音大模型（MiMo / 豆包） */
const CompanionSettingsCard: React.FC<{ toast: (msg: string) => void }> = ({ toast }) => {
  const [cfg, setCfg] = useState<CompanionConfigSnapshot | null>(null);
  const [mimoKey, setMimoKey] = useState("");
  const [mimoVoice, setMimoVoice] = useState("冰糖");
  const [mimoStyle, setMimoStyle] = useState("");
  const [doubaoAppId, setDoubaoAppId] = useState("");
  const [doubaoToken, setDoubaoToken] = useState("");
  const [doubaoVoice, setDoubaoVoice] = useState(DOUBAO_VOICES[0].id);
  const [msg, setMsg] = useState<string | null>(null);

  useEffect(() => {
    void NativeBridge.companion
      .getConfig()
      .then((c) => {
        setCfg(c);
        setMimoVoice(c.mimo.voice);
        setMimoStyle(c.mimo.style);
        setDoubaoAppId(c.doubao.appId);
        setDoubaoVoice(c.doubao.voiceType);
      })
      .catch(() => {});
  }, []);

  const patch = async (p: CompanionConfigUpdate, note?: string) => {
    try {
      const res = await NativeBridge.companion.saveConfig(p);
      if (res.ok) {
        setCfg(res.config);
        if (note) toast(note);
      }
    } catch {
      toast("无法连接伴侣设置接口");
    }
  };

  const saveVoice = async () => {
    await patch(
      {
        mimo: { apiKey: mimoKey.trim() || undefined, voice: mimoVoice, style: mimoStyle },
        doubao: { appId: doubaoAppId.trim(), accessToken: doubaoToken.trim() || undefined, voiceType: doubaoVoice.trim() }
      },
      "语音设置已保存"
    );
    setMimoKey("");
    setDoubaoToken("");
  };

  const preview = async () => {
    await saveVoice();
    setMsg("正在合成试听…");
    const ok = await CoraSpeech.speak("嗨，我是 Cora，以后就陪你一起看电视啦。", { mood: "happy", purpose: "test" });
    setMsg(ok ? "试听播放中" : "合成失败：请检查语音服务、Key 与音色");
  };

  if (!cfg) return null;
  const provider = cfg.ttsProvider;

  return (
    <div className="settings-card">
      <div className="settings-row">
        <div className="settings-row-info">
          <div className="t-headline">Cora 电视伴侣</div>
          <div className="t-caption t-secondary">
            流体光灵常驻桌面，眼神跟随焦点；只在选片犹豫、暂停、每日问候等空隙时刻轻轻搭话，看正片时默认隐身
          </div>
        </div>
        <TVButton scrollIntoView active={cfg.enabled} onSelect={() => void patch({ enabled: !cfg.enabled })}>
          伴侣：{cfg.enabled ? "已开启" : "已关闭"}
        </TVButton>
      </div>

      <div className="settings-btn-row">
        <TVButton scrollIntoView active={cfg.proactive} onSelect={() => void patch({ proactive: !cfg.proactive })}>
          空隙搭话：{cfg.proactive ? "开" : "关"}
        </TVButton>
        <TVButton scrollIntoView active={cfg.pausePeek} onSelect={() => void patch({ pausePeek: !cfg.pausePeek })}>
          暂停轻提示：{cfg.pausePeek ? "开" : "关"}
        </TVButton>
        <TVButton
          scrollIntoView
          active={cfg.watchAlong}
          onSelect={() => void patch({ watchAlong: !cfg.watchAlong }, cfg.watchAlong ? "已关闭陪看模式" : "陪看模式已开启")}
        >
          陪看模式：{cfg.watchAlong ? "开" : "关"}
        </TVButton>
        {cfg.watchAlong &&
          [3, 6, 10].map((m) => (
            <TVButton
              key={m}
              scrollIntoView
              active={cfg.watchAlongIntervalMin === m}
              onSelect={() => void patch({ watchAlongIntervalMin: m })}
            >
              每 {m} 分钟
            </TVButton>
          ))}
      </div>

      <div className="t-headline">语音大模型</div>
      <div className="settings-btn-row">
        {[
          { id: "off" as TTSProvider, label: "仅文字" },
          { id: "mimo" as TTSProvider, label: "小米 MiMo" },
          { id: "doubao" as TTSProvider, label: "豆包语音" }
        ].map((opt) => (
          <TVButton key={opt.id} scrollIntoView active={provider === opt.id} onSelect={() => void patch({ ttsProvider: opt.id })}>
            {opt.label}
          </TVButton>
        ))}
        {provider !== "off" && (
          <TVButton scrollIntoView active={cfg.speakReplies} onSelect={() => void patch({ speakReplies: !cfg.speakReplies })}>
            回答也朗读：{cfg.speakReplies ? "开" : "关"}
          </TVButton>
        )}
      </div>

      {provider === "mimo" && (
        <>
          <SettingsField
            label={cfg.mimo.hasApiKey ? `MiMo API Key（留空保留 ${cfg.mimo.maskedApiKey}）` : "MiMo API Key"}
            type="password"
            value={mimoKey}
            onChange={setMimoKey}
            placeholder="在 platform.xiaomimimo.com 获取"
          />
          <div className="settings-btn-row">
            {MIMO_VOICES.map((v) => (
              <TVButton key={v} scrollIntoView active={mimoVoice === v} onSelect={() => setMimoVoice(v)}>
                {v}
              </TVButton>
            ))}
          </div>
          <SettingsField label="说话风格（自然语言描述）" value={mimoStyle} onChange={setMimoStyle} />
        </>
      )}

      {provider === "doubao" && (
        <>
          <SettingsField label="火山引擎 AppID" value={doubaoAppId} onChange={setDoubaoAppId} placeholder="控制台应用 ID" />
          <SettingsField
            label={cfg.doubao.hasAccessToken ? `Access Token（留空保留 ${cfg.doubao.maskedAccessToken}）` : "Access Token"}
            type="password"
            value={doubaoToken}
            onChange={setDoubaoToken}
            placeholder="控制台 Access Token"
          />
          <div className="settings-btn-row">
            {DOUBAO_VOICES.map((v) => (
              <TVButton key={v.id} scrollIntoView active={doubaoVoice === v.id} onSelect={() => setDoubaoVoice(v.id)}>
                {v.label}
              </TVButton>
            ))}
          </div>
          <SettingsField label="音色 voice_type（可填控制台任意音色）" value={doubaoVoice} onChange={setDoubaoVoice} />
        </>
      )}

      {msg && <div className="t-caption t-secondary">{msg}</div>}
      <div className="settings-btn-row">
        {provider !== "off" && (
          <>
            <TVButton scrollIntoView onSelect={() => void saveVoice()}>
              保存语音设置
            </TVButton>
            <TVButton scrollIntoView onSelect={() => void preview()}>
              试听
            </TVButton>
          </>
        )}
        <TVButton
          scrollIntoView
          onSelect={() => void NativeBridge.companion.forgetMemory().then(() => toast("Cora 已忘记当前成员的观看与偏好记忆"))}
        >
          清空伴侣记忆
        </TVButton>
      </div>
    </div>
  );
};

export default TVSettingsApp;
