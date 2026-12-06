import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  Activity,
  ArrowUpCircle,
  Bluetooth,
  Cast,
  Check,
  ChevronRight,
  Clock,
  Cpu,
  Crown,
  Eye,
  FileText,
  Film,
  FolderOpen,
  FolderPlus,
  Gamepad2,
  Gauge,
  Globe,
  HardDrive,
  Image,
  KeyRound,
  Languages,
  Layers,
  Lock,
  LogOut,
  Monitor,
  Power,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Sliders,
  Smartphone,
  Sparkles,
  Subtitles,
  Trash2,
  Tv,
  User,
  Volume2,
  VolumeX,
  Wifi
} from "lucide-react";
import {
  FocusGroup,
  LANGUAGE_CYCLE_ORDER,
  LOCALE_DESCRIPTORS,
  NativeBridge,
  ProgressBar,
  Sheet,
  TVButton,
  TVCycleRow,
  TVListRow,
  TVScrollView,
  TVSection,
  TVTextField,
  TVToggleRow,
  inferWallpaperKindFromUrl,
  isNativeHost,
  triggerScreensaverNow,
  useAIAction,
  useAIContext,
  useCommercialEntitlement,
  useFocusable,
  useI18n,
  useRemoteProfile,
  useSystem,
  useSystemPrefs,
  type AIConfigSnapshot,
  type AIProviderType,
  type AIVisionMode,
  type AppProps,
  type CompanionConfigSnapshot,
  type CompanionConfigUpdate,
  type CoraCloudPairSession,
  type CoraCloudStatus,
  type DynamicWallpaperStyle,
  type TTSProvider,
  CoraSpeech,
  type DisplayModeInfo,
  type ExternalDriveInfo,
  type RuntimeDepInfo,
  type SpeedTestResult,
  type SystemLocaleSetting,
  type SystemLogEntry,
  type SystemStatusSnapshot,
  type ScreensaverStyle,
  type TVSystemPrefs,
  type TranslationKey,
  type UpdateCheckResult,
  type OtaProgressSnapshot,
  type WallpaperTopShelfMode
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

const VISION_MODE_OPTIONS: Array<{ value: AIVisionMode; label: string }> = [
  { value: "auto", label: "智能按需看屏（推荐）" },
  { value: "always", label: "每次提问附带画面" },
  { value: "off", label: "仅结构化语义" }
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

const SCREENSAVER_STYLE_OPTIONS: Array<{ value: ScreensaverStyle; label: string }> = [
  { value: "aerial", label: "4K 航拍风光" },
  { value: "gallery", label: "影院海报画廊" },
  { value: "aurora", label: "流光极光" },
  { value: "minimal", label: "OLED 极简时钟" }
];

const WALLPAPER_STYLE_OPTIONS: Array<{ value: DynamicWallpaperStyle; label: string }> = [
  { value: "off", label: "跟随焦点应用 (默认)" },
  { value: "aurora-flow", label: "流光极光渐变" },
  { value: "cyber-prism", label: "霓虹赛博棱镜" },
  { value: "deep-ocean", label: "深海静谧浮光" },
  { value: "molten-gold", label: "暖金暗夜熔流" },
  { value: "custom", label: "自定义视频 / 动图壁纸" }
];

const WALLPAPER_TOPSHELF_OPTIONS: Array<{ value: WallpaperTopShelfMode; label: string }> = [
  { value: "smart", label: "智能融合（常驻壁纸 + 悬浮推荐卡）" },
  { value: "shelf_priority", label: "海报优先（无剧照或下滑时显示壁纸）" },
  { value: "wallpaper_only", label: "纯净壁纸（隐藏 TopShelf 推荐内容）" }
];

const AUTO_SLEEP_OPTIONS = [
  { value: 0, label: "从不" },
  { value: 30, label: "30 分钟" },
  { value: 60, label: "1 小时" },
  { value: 120, label: "2 小时" }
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

const FALLBACK_STATUS: SystemStatusSnapshot = {
  platform: typeof navigator !== "undefined" ? navigator.platform || "web" : "web",
  arch: "arm64",
  hostname: "CoraOS",
  serverURL: typeof window !== "undefined" ? window.location.origin : "http://127.0.0.1:8765",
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

function normalizeSystemStatus(raw: Partial<SystemStatusSnapshot> | null | undefined): SystemStatusSnapshot {
  const s = raw && typeof raw === "object" ? raw : {};
  const rawWifi = s.wifi && typeof s.wifi === "object" ? s.wifi : undefined;
  const rawBluetooth = s.bluetooth && typeof s.bluetooth === "object" ? s.bluetooth : undefined;
  return {
    ...FALLBACK_STATUS,
    ...s,
    hostname: typeof s.hostname === "string" && s.hostname ? s.hostname : FALLBACK_STATUS.hostname,
    serverURL: typeof s.serverURL === "string" && s.serverURL ? s.serverURL : FALLBACK_STATUS.serverURL,
    connectedClients: typeof s.connectedClients === "number" ? s.connectedClients : FALLBACK_STATUS.connectedClients,
    players: Array.isArray(s.players) ? s.players : FALLBACK_STATUS.players,
    audioDevices: Array.isArray(s.audioDevices) ? s.audioDevices : FALLBACK_STATUS.audioDevices,
    wifi: {
      ...FALLBACK_STATUS.wifi,
      ...rawWifi,
      networks: Array.isArray(rawWifi?.networks) ? rawWifi.networks : FALLBACK_STATUS.wifi.networks
    },
    bluetooth: {
      ...FALLBACK_STATUS.bluetooth,
      ...rawBluetooth,
      devices: Array.isArray(rawBluetooth?.devices) ? rawBluetooth.devices : FALLBACK_STATUS.bluetooth.devices
    }
  };
}

function formatBytes(bytes?: number | null): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes) || bytes < 0) return "未知";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function formatUptime(seconds?: number | null): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds) || seconds < 0) return "";
  const totalMin = Math.floor(seconds / 60);
  if (totalMin < 1) return "刚刚开机";
  const days = Math.floor(totalMin / (60 * 24));
  const hours = Math.floor((totalMin % (60 * 24)) / 60);
  const mins = totalMin % 60;
  if (days > 0) return `${days} 天 ${hours} 小时`;
  if (hours > 0) return `${hours} 小时 ${mins} 分钟`;
  return `${mins} 分钟`;
}

export const TVSettingsApp: React.FC<AppProps> = ({ launch }) => {
  const { toast, externalCatalog, isExternalInstalled, resetAppOrder } = useSystem();
  const [prefs, setPrefs] = useSystemPrefs();
  const { locale, languageSetting, localeInfo, setLanguage, t } = useI18n();
  const ent = useCommercialEntitlement();
  const initialTab: TabId =
    typeof launch.params?.tab === "string" &&
    ["ai", "display", "media", "controllers", "network", "storage", "system"].includes(launch.params.tab)
      ? (launch.params.tab as TabId)
      : "system";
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
  const [deps, setDeps] = useState<RuntimeDepInfo[]>([]);
  const [installingDepId, setInstallingDepId] = useState<string | null>(null);
  const [speedResult, setSpeedResult] = useState<SpeedTestResult | null>(null);
  const [updateInfo, setUpdateInfo] = useState<UpdateCheckResult | null>(null);
  const [otaProgress, setOtaProgress] = useState<OtaProgressSnapshot | null>(null);
  const [logs, setLogs] = useState<SystemLogEntry[]>([]);
  const [busy, setBusy] = useState(false);

  // Picker & Action Sheets
  const [aiPresetOpen, setAiPresetOpen] = useState(false);
  const [displayModeOpen, setDisplayModeOpen] = useState(false);
  const [btActionTarget, setBtActionTarget] = useState<
    SystemStatusSnapshot["bluetooth"]["devices"][number] | null
  >(null);
  const [wifiTarget, setWifiTarget] = useState<string | null>(null);
  const [wifiPwd, setWifiPwd] = useState("");
  const [proxyDraft, setProxyDraft] = useState(prefs.proxyURL);
  const [wallpaperUrlDraft, setWallpaperUrlDraft] = useState(prefs.customWallpaperUrl || "");
  const wallpaperFileInputRef = useRef<HTMLInputElement>(null);
  const [aerialDirDraft, setAerialDirDraft] = useState("");
  const [aerialSummary, setAerialSummary] = useState<{
    cachedCount: number;
    localCount: number;
    memoryTier: string;
  } | null>(null);
  const pickingAerialDirRef = useRef(false);
  const [castingNameDraft, setCastingNameDraft] = useState(prefs.castingName || "");
  const [confirmPower, setConfirmPower] = useState<"reboot" | "poweroff" | null>(null);
  const [smbOpen, setSmbOpen] = useState(false);
  const [smbUrl, setSmbUrl] = useState("smb://192.168.1.10/Media");
  const [smbUser, setSmbUser] = useState("");
  const [smbPass, setSmbPass] = useState("");
  const [driveActionTarget, setDriveActionTarget] = useState<ExternalDriveInfo | null>(null);
  const [ipv4ModeDraft, setIpv4ModeDraft] = useState<"auto" | "manual">("auto");
  const [staticIpDraft, setStaticIpDraft] = useState("");
  const [prefixDraft, setPrefixDraft] = useState("24");
  const [gatewayDraft, setGatewayDraft] = useState("");
  const [dnsDraft, setDnsDraft] = useState("");
  const [hostnameDraft, setHostnameDraft] = useState("");
  const [factoryResetOpen, setFactoryResetOpen] = useState(false);
  const [logsOpen, setLogsOpen] = useState(false);
  const [languageOpen, setLanguageOpen] = useState(false);
  const [proModalOpen, setProModalOpen] = useState(false);
  const [proKeyDraft, setProKeyDraft] = useState("");
  const [proKeyErr, setProKeyErr] = useState<string | null>(null);

  // Cora Cloud account & QR pairing modal
  const [cloudStatus, setCloudStatus] = useState<CoraCloudStatus | null>(null);
  const [cloudModalOpen, setCloudModalOpen] = useState(false);
  const [cloudLoginMode, setCloudLoginMode] = useState<"qr" | "password">("qr");
  const [pairSession, setPairSession] = useState<CoraCloudPairSession | null>(null);
  const [cloudUrlDraft, setCloudUrlDraft] = useState("https://coratvos.netlify.app");
  const [cloudEmail, setCloudEmail] = useState("");
  const [cloudPwd, setCloudPwd] = useState("");
  const [cloudBusy, setCloudBusy] = useState(false);
  const [cloudErr, setCloudErr] = useState<string | null>(null);

  useRemoteProfile({ scene: "settings", activeAppName: "系统设置" });

  useEffect(() => {
    setProxyDraft(prefs.proxyURL);
  }, [prefs.proxyURL]);

  useEffect(() => {
    setWallpaperUrlDraft(prefs.customWallpaperUrl || "");
  }, [prefs.customWallpaperUrl]);

  useEffect(() => {
    setCastingNameDraft(prefs.castingName || "");
  }, [prefs.castingName]);

  useEffect(() => {
    return NativeBridge.onLocalFolderPicked((folder) => {
      if (!pickingAerialDirRef.current) return;
      pickingAerialDirRef.current = false;
      const clean = folder?.path?.trim();
      if (!clean) return;
      const existing = Array.isArray(prefs.aerialVideoDirs) ? prefs.aerialVideoDirs : [];
      const next = Array.from(new Set([...existing, clean]));
      setPrefs({ aerialVideoDirs: next });
      toast(t("settings.aerialDirAddedToast", { path: clean }));
      void NativeBridge.screensaver.refreshAerials(next).then((res) => {
        setAerialSummary({
          cachedCount: res.stats?.cachedCount ?? res.cachedCount ?? 0,
          localCount: res.stats?.localCount ?? 0,
          memoryTier: res.memoryTier
        });
      });
    });
  }, [prefs.aerialVideoDirs, setPrefs, t, toast]);

  const refreshStatus = useCallback(async () => {
    try {
      const [nextStatus, modes, driveList, depList, aerialRes] = await Promise.all([
        NativeBridge.system.getStatus(),
        NativeBridge.system.listDisplayModes().catch(() => []),
        NativeBridge.system.listDrives().catch(() => []),
        NativeBridge.system.listDeps().catch(() => []),
        NativeBridge.screensaver.getAerials().catch(() => null)
      ]);
      const normalizedStatus = normalizeSystemStatus(nextStatus);
      setStatus(normalizedStatus);
      if (aerialRes) {
        setAerialSummary({
          cachedCount: aerialRes.stats?.cachedCount ?? aerialRes.cachedCount ?? 0,
          localCount: aerialRes.stats?.localCount ?? 0,
          memoryTier: aerialRes.memoryTier
        });
      }
      if (normalizedStatus.osAdmin) {
        setIpv4ModeDraft(normalizedStatus.osAdmin.ipv4Method);
        setStaticIpDraft((prev) => prev || normalizedStatus.osAdmin?.ipAddress || "");
        setPrefixDraft(String(normalizedStatus.osAdmin.prefixLength || 24));
        setGatewayDraft((prev) => prev || normalizedStatus.osAdmin?.gateway || "");
        setDnsDraft(Array.isArray(normalizedStatus.osAdmin.customDns) ? normalizedStatus.osAdmin.customDns.join(", ") : "");
        setHostnameDraft((prev) => prev || normalizedStatus.osAdmin?.hostname || normalizedStatus.hostname || "coraos");
      }
      setDisplayModes(modes);
      setDrives(driveList);
      setDeps(depList);
    } catch {
      /* 浏览器纯调试模式无宿主接口 */
    }
  }, []);

  useEffect(() => {
    void refreshStatus();
  }, [refreshStatus]);

  const reloadAiConfig = useCallback(async () => {
    try {
      const cfg = await NativeBridge.ai.getConfig();
      setAiConfig(cfg);
      setAiProvider(cfg.provider);
      setAiBaseURL(cfg.baseURL);
      setAiModel(cfg.model);
      setAiEnableCli(cfg.enableHostCli);
      setAiVisionMode(cfg.visionMode || "auto");
    } catch {
      /* ignore */
    }
  }, []);

  const refreshCloudStatus = useCallback(async () => {
    try {
      const st = await NativeBridge.cloud.getStatus();
      setCloudStatus(st);
      if (st.cloudUrl) setCloudUrlDraft(st.cloudUrl);
    } catch {
      /* ignore */
    }
  }, []);

  const applyProvisionedCloud = useCallback(
    async (st?: CoraCloudStatus | null) => {
      if (!st) return;
      setCloudStatus(st);
      if (st.licenseKey) {
        setPrefs({ licenseKey: st.licenseKey });
      }
      await reloadAiConfig();
    },
    [reloadAiConfig, setPrefs]
  );

  const openCloudModal = useCallback(
    async (mode: "qr" | "password" = "qr", overrideCloudUrl?: string) => {
      setCloudLoginMode(mode);
      setCloudErr(null);
      setCloudModalOpen(true);
      if (mode === "qr") {
        setPairSession(null);
        setCloudBusy(true);
        const res = await NativeBridge.cloud.startPairing(overrideCloudUrl || cloudUrlDraft);
        setCloudBusy(false);
        if (!res.ok) {
          setCloudErr(res.error || "申请电视扫码配对码失败");
        } else {
          setPairSession(res);
        }
      }
    },
    [cloudUrlDraft]
  );

  useEffect(() => {
    if (!cloudModalOpen || cloudLoginMode !== "qr" || !pairSession?.deviceSecret) return;
    let cancelled = false;
    const intervalMs = Math.max(2500, (pairSession.intervalSeconds || 3) * 1000);
    const timer = window.setInterval(() => {
      void NativeBridge.cloud.pollPairing(pairSession.deviceSecret!).then(async (res) => {
        if (cancelled) return;
        if (res.status === "approved" && res.accountStatus) {
          await applyProvisionedCloud(res.accountStatus);
          setCloudModalOpen(false);
          setPairSession(null);
          toast(
            res.accountStatus.licenseKey
              ? "官网账号已绑定！已一键激活 Pro 并配置好云端 AI 算力"
              : "官网账号已绑定！已自动接入云端 AI 算力"
          );
        } else if (res.status === "expired") {
          setCloudErr(res.error || "配对码已过期，请点击刷新");
          setPairSession(null);
        }
      });
    }, intervalMs);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [cloudModalOpen, cloudLoginMode, pairSession, applyProvisionedCloud, toast]);

  useEffect(() => {
    void reloadAiConfig();
    void refreshCloudStatus();
  }, [reloadAiConfig, refreshCloudStatus]);

  useAIContext({
    activeTab: tab,
    aiConfigured: !!aiConfig?.hasApiKey,
    aiProvider,
    aiModel,
    aiEnableCli,
    hostname: status.hostname,
    audioPassthrough: status.audioPassthrough,
    volume: status.volume,
    wifiSsid: status.wifi?.connectedSsid ?? null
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
      toast("保存 AI 配置失败，请稍后重试");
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
      toast("当前设备暂不支持软件音量调节");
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
      setStatus((s) => normalizeSystemStatus({ ...s, wifi }));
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
      setStatus((s) => normalizeSystemStatus({ ...s, bluetooth }));
      toast(`已更新蓝牙列表（共发现 ${bluetooth?.devices?.length ?? 0} 台设备）`);
    } finally {
      setBusy(false);
    }
  };

  const handleToggleBluetoothPower = async (enabled: boolean) => {
    setBusy(true);
    try {
      const res = await NativeBridge.system.setBluetoothPower(enabled);
      if (res.ok) {
        toast(enabled ? "蓝牙已开启" : "蓝牙已关闭");
        await refreshStatus();
      } else {
        toast(res.error || "切换蓝牙电源失败");
      }
    } finally {
      setBusy(false);
    }
  };

  const handlePairBluetooth = async (mac: string, action: "connect" | "disconnect" | "unpair") => {
    setBusy(true);
    try {
      const res = await NativeBridge.system.pairBluetooth(mac, action);
      if (res.ok) {
        toast(
          action === "unpair"
            ? "已忽略此蓝牙设备"
            : action === "disconnect"
              ? "已断开设备连接"
              : "已配对并连接设备"
        );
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

  const handlePower = async (action: "sleep" | "reboot" | "poweroff" | "fullscreen" | "quit") => {
    try {
      const res = await NativeBridge.system.powerAction(action);
      if (action === "fullscreen") toast("已切换全屏状态");
      else if (action === "quit" && res.ok) toast("正在退出 CoraOS 返回桌面…");
      else if (!res.ok) toast("当前系统环境暂不支持此电源指令");
    } catch {
      toast("系统指令未能执行");
    }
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

  const handleInstallDep = async (id: string) => {
    if (installingDepId) return;
    setInstallingDepId(id);
    toast(id === "all_missing" ? "正在自动安装缺失的系统依赖，请稍候…" : `正在安装组件 ${id}…`);
    try {
      const res = await NativeBridge.system.installDep(id);
      if (Array.isArray(res.deps)) setDeps(res.deps);
      toast(res.message);
      await refreshStatus();
    } catch {
      toast("安装请求发送失败");
    } finally {
      setInstallingDepId(null);
    }
  };

  const handleApplyUpdate = async (mode?: "auto" | "app" | "os-slot") => {
    if (otaProgress?.active) return;
    try {
      const res = await NativeBridge.system.startUpdate(mode);
      if (res.progress) {
        setOtaProgress(res.progress);
      } else if (!res.ok) {
        toast(res.message || "启动系统更新失败");
        return;
      }
      toast(res.message || "已开始下载系统更新");
    } catch {
      toast("无法启动系统更新，请检查网络连接");
    }
  };

  // Mount-time restore of any in-flight OTA update progress + real-time polling
  useEffect(() => {
    let cancelled = false;
    void NativeBridge.system
      .getUpdateProgress()
      .then((snap) => {
        if (!cancelled && snap && snap.stage && snap.stage !== "idle") {
          setOtaProgress(snap);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!otaProgress?.active) return;
    let cancelled = false;
    let lostConnDuringRestart = false;
    const timer = window.setInterval(() => {
      void NativeBridge.system
        .getUpdateProgress()
        .then((snap) => {
          if (cancelled || !snap) return;
          if (lostConnDuringRestart) {
            window.location.reload();
            return;
          }
          setOtaProgress(snap);
          if (!snap.active) {
            if (snap.stage === "done") {
              toast(snap.message || "更新已完成");
              void NativeBridge.system.checkUpdate().then(setUpdateInfo).catch(() => {});
            } else if (snap.stage === "error") {
              toast(snap.error || snap.message || "更新失败");
            }
          }
        })
        .catch(() => {
          if (cancelled) return;
          if (otaProgress.stage === "restarting" || otaProgress.stage === "installing") {
            lostConnDuringRestart = true;
            setOtaProgress((prev) =>
              prev
                ? {
                    ...prev,
                    stage: "restarting",
                    percent: 100,
                    message: "更新已安装完成，正在自动重启桌面，请稍候…"
                  }
                : prev
            );
          }
        });
    }, 450);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [otaProgress?.active, otaProgress?.stage, toast]);

  const handleApplyOsNetwork = async (override?: { mode?: "auto" | "manual"; dns?: string }) => {
    setBusy(true);
    try {
      const mode = override?.mode ?? ipv4ModeDraft;
      const dns = override?.dns !== undefined ? override.dns : dnsDraft;
      const res = await NativeBridge.system.configureNetwork({
        mode,
        ipAddress: staticIpDraft.trim(),
        prefixLength: Number(prefixDraft) || 24,
        gateway: gatewayDraft.trim(),
        dns: dns.trim()
      });
      toast(res.message);
      if (res.ok) {
        if (override?.dns !== undefined) setDnsDraft(override.dns);
        if (override?.mode) setIpv4ModeDraft(override.mode);
        await refreshStatus();
      }
    } catch {
      toast("更新底层网络配置失败");
    } finally {
      setBusy(false);
    }
  };

  const handleEjectDrive = async (drive: ExternalDriveInfo) => {
    setBusy(true);
    try {
      const res = await NativeBridge.system.ejectDrive(drive.path);
      toast(res.message);
      if (res.ok) await refreshStatus();
    } catch {
      toast("安全弹出外接存储失败");
    } finally {
      setBusy(false);
    }
  };

  const handleOsAdminAction = async (
    action: "set_hostname" | "set_timezone" | "set_ssh" | "factory_reset",
    value?: string
  ) => {
    setBusy(true);
    try {
      const res = await NativeBridge.system.osAdminAction({ action, value });
      toast(res.message);
      if (res.ok && action !== "factory_reset") {
        await refreshStatus();
      }
    } catch {
      toast("执行系统底层设置失败");
    } finally {
      setBusy(false);
    }
  };

  const handlePickLocalWallpaper = async () => {
    if (!isNativeHost()) {
      wallpaperFileInputRef.current?.click();
      return;
    }
    setBusy(true);
    try {
      const res = await NativeBridge.system.pickWallpaperFile();
      if (res.canceled) return;
      if (!res.ok || !res.url) {
        toast(res.error || "设置自定义壁纸失败");
        return;
      }
      setPrefs({
        wallpaperStyle: "custom",
        customWallpaperUrl: res.url,
        customWallpaperKind: res.kind || inferWallpaperKindFromUrl(res.url),
        customWallpaperName: res.name || "本机动态壁纸"
      });
      toast(`已应用自定义壁纸：${res.name || "本机文件"}`);
    } catch {
      toast("读取本机壁纸文件失败");
    } finally {
      setBusy(false);
    }
  };

  const handleUploadWallpaperFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setBusy(true);
    try {
      const res = await NativeBridge.system.uploadWallpaperFile(file);
      if (!res.ok || !res.url) {
        toast(res.error || "上传自定义壁纸失败");
        return;
      }
      setPrefs({
        wallpaperStyle: "custom",
        customWallpaperUrl: res.url,
        customWallpaperKind: res.kind || inferWallpaperKindFromUrl(file.name),
        customWallpaperName: res.name || file.name
      });
      toast(`已应用自定义壁纸：${res.name || file.name}`);
    } catch {
      toast("上传壁纸文件失败");
    } finally {
      setBusy(false);
    }
  };

  const handleApplyWallpaperUrl = () => {
    const raw = wallpaperUrlDraft.trim();
    if (!raw) {
      toast("请输入有效的视频或图片直链 URL");
      return;
    }
    if (!/^(https?:\/\/|\/api\/|data:)/i.test(raw)) {
      toast("请输入以 http(s):// 开头的在线地址或使用本机文件选择");
      return;
    }
    const kind = inferWallpaperKindFromUrl(raw);
    const derivedName = raw.split("/").pop()?.split("?")[0]?.slice(0, 48) || "在线动态壁纸";
    setPrefs({
      wallpaperStyle: "custom",
      customWallpaperUrl: raw,
      customWallpaperKind: kind,
      customWallpaperName: derivedName
    });
    toast(`已应用在线${kind === "video" ? "视频" : "图像"}壁纸`);
  };

  const handleClearCustomWallpaper = async () => {
    try {
      await NativeBridge.system.clearWallpaperFile();
    } catch {
      /* ignore */
    }
    setWallpaperUrlDraft("");
    setPrefs({
      wallpaperStyle: prefs.wallpaperStyle === "custom" ? "off" : prefs.wallpaperStyle,
      customWallpaperUrl: "",
      customWallpaperName: ""
    });
    toast("已清除自定义壁纸文件");
  };

  const visionModeOptions: Array<{ value: AIVisionMode; label: string }> = [
    { value: "auto", label: t("settings.visionAuto") },
    { value: "always", label: t("settings.visionAlways") },
    { value: "off", label: t("settings.visionOff") }
  ];
  const overscanOptions = [
    { value: 1, label: t("settings.overscan100") },
    { value: 0.97, label: t("settings.overscan97") },
    { value: 0.95, label: t("settings.overscan95") },
    { value: 0.92, label: t("settings.overscan92") }
  ];
  const screensaverOptions = [
    { value: 0, label: t("common.off") },
    { value: 2, label: t("settings.minutesVal", { n: 2 }) },
    { value: 5, label: t("settings.minutesVal", { n: 5 }) },
    { value: 10, label: t("settings.minutesVal", { n: 10 }) },
    { value: 15, label: t("settings.minutesVal", { n: 15 }) }
  ];
  const screensaverStyleOptions: Array<{ value: ScreensaverStyle; label: string }> = [
    { value: "aerial", label: t("screensaver.style.aerial") },
    { value: "gallery", label: t("screensaver.style.gallery") },
    { value: "aurora", label: t("screensaver.style.aurora") },
    { value: "minimal", label: t("screensaver.style.minimal") },
    { value: "cosmos", label: t("screensaver.style.cosmos") }
  ];
  const autoSleepOptions = [
    { value: 0, label: t("settings.never") },
    { value: 30, label: t("settings.minutesVal", { n: 30 }) },
    { value: 60, label: t("settings.hoursVal", { n: 1 }) },
    { value: 120, label: t("settings.hoursVal", { n: 2 }) }
  ];
  const startupAppOptions = [
    { value: "home", label: t("settings.startupHome") },
    { value: "nas-cinema", label: t("apps.nas-cinema.name") },
    { value: "ai-arcade", label: t("apps.ai-arcade.name") },
    { value: "cora-board", label: t("apps.cora-board.name") },
    ...externalCatalog
      .filter((a) => isExternalInstalled(a.id))
      .map((a) => ({ value: a.id, label: a.name }))
  ];

  const activeMode = displayModes.find((m) => m.active) || displayModes[0];
  const matchedPreset =
    AI_PRESETS.find((p) => p.baseURL === aiBaseURL.trim() && p.model === aiModel.trim()) ||
    AI_PRESETS.find((p) => p.baseURL === aiBaseURL.trim());

  const currentSysVersion = status.systemVersion || updateInfo?.currentVersion || "3.1.2";
  const btConnectedCount = (status.bluetooth?.devices ?? []).filter((d) => d.connected).length;
  const totalConnectedPeripherals = (status.connectedClients ?? 0) + btConnectedCount;

  const tabs: Array<{
    id: TabId;
    label: string;
    sub: string;
    badgeClass: string;
    icon: React.ReactNode;
  }> = [
    {
      id: "system",
      label: t("settings.tab.system"),
      sub: `v${currentSysVersion} · ${ent.isPro ? "Pro" : "标准版"}`,
      badgeClass: "tvos-badge-system",
      icon: <Sliders />
    },
    {
      id: "network",
      label: t("settings.tab.network"),
      sub: status.wifi?.connectedSsid || status.networkInfo?.interfaces?.[0]?.address || t("settings.tab.networkSubFallback"),
      badgeClass: "tvos-badge-network",
      icon: <Wifi />
    },
    {
      id: "display",
      label: t("settings.tab.display"),
      sub: activeMode ? activeMode.label : t("settings.tab.displaySubFallback"),
      badgeClass: "tvos-badge-display",
      icon: <Monitor />
    },
    {
      id: "media",
      label: t("settings.tab.media"),
      sub: status.audioPassthrough ? t("settings.tab.mediaSubPass") : t("settings.tab.mediaSubPcm"),
      badgeClass: "tvos-badge-media",
      icon: <Volume2 />
    },
    {
      id: "controllers",
      label: t("settings.tab.controllers"),
      sub: totalConnectedPeripherals > 0 ? `已连接 ${totalConnectedPeripherals} 台设备` : "手机遥控与蓝牙",
      badgeClass: "tvos-badge-controllers",
      icon: <Gamepad2 />
    },
    {
      id: "storage",
      label: t("settings.tab.storage"),
      sub:
        status.storage?.diskFreeBytes != null
          ? `可用 ${formatBytes(status.storage.diskFreeBytes)}`
          : "存储与缓存",
      badgeClass: "tvos-badge-storage",
      icon: <HardDrive />
    },
    {
      id: "ai",
      label: t("settings.tab.ai"),
      sub: aiConfig?.hasApiKey ? aiModel : t("settings.tab.aiSubFallback"),
      badgeClass: "tvos-badge-ai",
      icon: <Sparkles />
    }
  ];

  const activeTabMeta = tabs.find((tMeta) => tMeta.id === tab) || tabs[0];
  const isStandaloneOs = Boolean(status.osAdmin?.isStandaloneOs);
  const hostRole = status.osAdmin?.hostRole ?? (isStandaloneOs ? "standalone-os" : "desktop-host");
  const isKioskSession = Boolean(isStandaloneOs || status.osAdmin?.isKioskSession);
  const isDevBuild = Boolean(import.meta.env.DEV);
  const currentLanguageDisplay =
    languageSetting === "auto"
      ? t("settings.langAutoLabel", { resolved: localeInfo.nativeName })
      : LOCALE_DESCRIPTORS[languageSetting]?.nativeName || localeInfo.nativeName;
  const planName =
    ent.plan === "lifetime"
      ? t("settings.proPlanLifetime")
      : ent.plan === "annual"
        ? t("settings.proPlanAnnual")
        : ent.plan === "oem"
          ? t("settings.proPlanOem")
          : ent.plan === "trial"
            ? t("settings.proPlanTrial")
            : t("settings.proPlanDev");

  return (
    <div className="settings-app">
      {/* ==================== 左侧设置主栏 ==================== */}
      <FocusGroup id="settings-sidebar" rememberLast className="settings-sidebar">
        <div className="settings-sidebar-header">
          <div className="settings-sidebar-title">{t("settings.title")}</div>
          <div className="settings-sidebar-sub">
            CoraOS v{currentSysVersion} · {isStandaloneOs ? "TVOS" : status.tvosMode ? t("settings.tvosMode") : t("settings.desktopMode")}
          </div>
        </div>

        <div className="settings-nav-list">
          {tabs.map((tabItem, idx) => (
            <SidebarNavRow
              key={tabItem.id}
              active={tab === tabItem.id}
              autoFocus={tab === tabItem.id || (idx === 0 && initialTab === "system")}
              label={tabItem.label}
              sub={tabItem.sub}
              badgeClass={tabItem.badgeClass}
              icon={tabItem.icon}
              onFocus={() => setTab(tabItem.id)}
              onSelect={() => setTab(tabItem.id)}
            />
          ))}
        </div>

        <div className="settings-sidebar-footer">
          <div className="settings-host-dot">
            <Tv size="1em" />
          </div>
          <div className="tvos-nav-text">
            <div className="t-caption" style={{ fontWeight: 600 }}>
              {status.hostname || "CoraOS"}
            </div>
            <div className="tvos-nav-sub">
              {status.lanIPs?.[0] || status.osAdmin?.ipAddress || (isStandaloneOs ? "CoraOS TVOS" : "CoraOS")}
            </div>
          </div>
        </div>
      </FocusGroup>

      {/* ==================== 右侧分组列表详情区 ==================== */}
      <TVScrollView className="settings-main">
        <FocusGroup id="settings-content" rememberLast className="settings-main-inner">
          <div className="tvos-pane-header">
            <div>
              <div className="tvos-pane-title">{activeTabMeta.label}</div>
              <div className="tvos-pane-desc">
                {t(`settings.tab.${tab}Desc` as TranslationKey)}
              </div>
            </div>
            <div className="tvos-status-chip">
              <Cpu />
              <span>
                {isStandaloneOs
                  ? `CoraOS TVOS v${currentSysVersion}`
                  : hostRole === "nas-overlay"
                    ? "Linux NAS 大屏模式"
                    : status.platform === "darwin"
                      ? "macOS 版"
                      : status.platform === "win32"
                        ? "Windows 版"
                        : status.platform === "linux"
                          ? "Linux 版"
                          : status.platform}
              </span>
            </div>
          </div>

          {/* ==================== 0. Cora 智能体 ==================== */}
          {tab === "ai" && (
            <>
              <div className="tvos-hero">
                <div className="tvos-hero-metrics">
                  <div className="tvos-metric">
                    <span className="tvos-metric-label">模型服务商</span>
                    <span className="tvos-metric-value">{matchedPreset?.label || aiProvider.toUpperCase()}</span>
                    <span className="tvos-metric-sub">{aiModel}</span>
                  </div>
                  <div className="tvos-metric">
                    <span className="tvos-metric-label">API 密钥状态</span>
                    <span className="tvos-metric-value">
                      {aiConfig?.hasApiKey ? aiConfig.maskedApiKey || "已配置" : "未配置"}
                    </span>
                    <span className="tvos-metric-sub">支持 DeepSeek / 千问 / Claude / Gemini</span>
                  </div>
                  <div className="tvos-metric">
                    <span className="tvos-metric-label">视觉看屏模式</span>
                    <span className="tvos-metric-value">
                      {VISION_MODE_OPTIONS.find((v) => v.value === aiVisionMode)?.label.replace(/（.*）/, "") || "智能"}
                    </span>
                    <span className="tvos-metric-sub">{aiEnableCli ? "终端工具联动已开启" : "仅纯对话"}</span>
                  </div>
                </div>
              </div>

              <TVSection
                title="Cora Cloud 官网账号（一键激活 Pro & 免配 AI 算力）"
                footer="手机扫码或登录官网账号后，自动下发 Pro 授权与官方多模态算力网关，无需手动填写 API Key。"
              >
                {cloudStatus?.loggedIn ? (
                  <>
                    <TVListRow
                      autoFocus
                      icon={<Crown />}
                      title={`${cloudStatus.displayName || cloudStatus.email}（已连接）`}
                      subtitle={`${cloudStatus.email} · 算力余额 ${cloudStatus.aiCreditsBalance.toLocaleString()} · 模型 ${cloudStatus.aiModel || "cora-omni"}`}
                      value={cloudStatus.proPlan === "none" ? "社区版" : cloudStatus.proPlan.toUpperCase()}
                      checked
                      onSelect={() => {
                        void NativeBridge.cloud.sync().then(async (res) => {
                          await applyProvisionedCloud(res.status);
                          toast(res.ok ? "云端授权与算力额度已同步" : res.error || "同步失败");
                        });
                      }}
                    />
                    <TVListRow
                      icon={<RefreshCw />}
                      title="同步云端最新额度与授权"
                      subtitle={`剩余 ${cloudStatus.aiCreditsBalance.toLocaleString()} 积分 · 已消耗 ${cloudStatus.aiCreditsUsed.toLocaleString()}`}
                      value="立即同步"
                      onSelect={() => {
                        void NativeBridge.cloud.sync().then(async (res) => {
                          await applyProvisionedCloud(res.status);
                          toast(res.ok ? "云端状态已刷新" : res.error || "同步失败");
                        });
                      }}
                    />
                    <TVListRow
                      tone="destructive"
                      icon={<Trash2 />}
                      title="退出 Cora Cloud 官网账号"
                      onSelect={() => {
                        void NativeBridge.cloud.logout().then((res) => {
                          setCloudStatus(res.status);
                          toast("已解绑当前电视的官网账号");
                        });
                      }}
                    />
                  </>
                ) : (
                  <TVListRow
                    autoFocus
                    tone="primary"
                    icon={<Sparkles />}
                    title="扫码或登录 Cora Cloud 官网账号"
                    subtitle="登录即自动激活 Pro 许可证并免配置连通官网 AI 算力"
                    value="一键绑定"
                    chevron
                    onSelect={() => void openCloudModal("qr")}
                  />
                )}
              </TVSection>

              <TVSection
                title="大模型接入（自定义 / 本地模型覆盖）"
                footer="按住遥控器 AI 键即可语音或文字控片、搜索与切换频道。"
              >
                <TVListRow
                  icon={<Sparkles />}
                  title="模型预设"
                  value={matchedPreset ? matchedPreset.label : `自定义 (${aiProvider})`}
                  chevron
                  onSelect={() => setAiPresetOpen(true)}
                />
                <TVTextField
                  layout="inline"
                  icon={<Globe />}
                  label="API Base URL"
                  value={aiBaseURL}
                  onChange={setAiBaseURL}
                  placeholder="https://api.deepseek.com/v1"
                />
                <TVTextField
                  layout="inline"
                  icon={<Cpu />}
                  label="模型名称 (Model)"
                  value={aiModel}
                  onChange={setAiModel}
                  placeholder="deepseek-chat / qwen-vl-max"
                />
                <TVTextField
                  layout="inline"
                  icon={<Lock />}
                  label="API Key"
                  type="password"
                  value={aiKeyDraft}
                  onChange={setAiKeyDraft}
                  placeholder={
                    aiConfig?.hasApiKey
                      ? `已安全配置 (${aiConfig.maskedApiKey})，留空保留`
                      : "粘贴大模型 API Key"
                  }
                />
              </TVSection>

              <TVSection title="能力与视觉感知">
                <TVCycleRow
                  icon={<Eye />}
                  title="屏幕视觉感知"
                  subtitle="抓取播放画面或桌面语义树交由多模态模型决策"
                  options={visionModeOptions}
                  value={aiVisionMode}
                  onChange={(val) => setAiVisionMode(val)}
                />
                <TVToggleRow
                  icon={<Activity />}
                  title="系统本地工具调用"
                  subtitle="允许 Cora 查询本机状态与辅助执行系统设置操作"
                  checked={aiEnableCli}
                  onToggle={() => setAiEnableCli((v) => !v)}
                />
              </TVSection>

              {aiTestMsg && <div className="tvos-inline-note">{aiTestMsg}</div>}

              <TVSection>
                <TVListRow
                  tone="primary"
                  icon={<Check />}
                  title={busy ? "保存中…" : "保存大模型配置"}
                  value="应用设置"
                  disabled={busy}
                  onSelect={() => void handleSaveAIConfig()}
                />
                <TVListRow
                  icon={<Gauge />}
                  title="测试大模型连通性"
                  value="发送诊断请求"
                  disabled={busy}
                  onSelect={() => void handleTestAI()}
                />
                <TVListRow
                  tone="destructive"
                  icon={<Trash2 />}
                  title="清空 Cora 对话记忆"
                  value="重置上下文"
                  onSelect={() => void NativeBridge.ai.clearHistory().then(() => toast("已清空 Cora 对话记忆"))}
                />
              </TVSection>

              <CompanionSettingsCard toast={toast} syncTick={cloudStatus?.lastSyncedAt || 0} />
            </>
          )}

          {/* ==================== 1. 显示与画面 ==================== */}
          {tab === "display" && (
            <>
              <TVSection
                title="动态内容匹配"
                footer="播放 23.976/24fps 电影时自动匹配电视刷新率，退播恢复桌面刷新率。"
              >
                <TVToggleRow
                  autoFocus
                  icon={<Monitor />}
                  title="匹配帧率 (24p 电影模式)"
                  checked={prefs.matchFrameRate}
                  onToggle={() => setPrefs({ matchFrameRate: !prefs.matchFrameRate })}
                />
                {status.platform === "win32" && (
                  <TVToggleRow
                    icon={<Sparkles />}
                    title="匹配动态范围 (Windows 自动 HDR)"
                    checked={prefs.matchDynamicRange}
                    onToggle={() => setPrefs({ matchDynamicRange: !prefs.matchDynamicRange })}
                  />
                )}
                {displayModes.length > 0 && (
                  <TVListRow
                    icon={<Sliders />}
                    title="分辨率与刷新率"
                    subtitle={`当前主屏支持 ${displayModes.length} 个显示模式`}
                    value={activeMode?.label || "默认"}
                    chevron
                    onSelect={() => setDisplayModeOpen(true)}
                  />
                )}
              </TVSection>

              <TVSection title="电视画面与屏幕保护">
                <TVCycleRow
                  icon={<Monitor />}
                  title="过扫描画面边界 (Overscan)"
                  subtitle="老式电视裁切四周边缘时适当缩小"
                  options={overscanOptions}
                  value={prefs.overscanScale}
                  match={(a, b) => Math.abs(a - b) < 0.005}
                  onChange={(v) => setPrefs({ overscanScale: v })}
                />
                <TVCycleRow
                  icon={<Sparkles />}
                  title="待机屏保主题"
                  subtitle="进入屏保后可按左右键切换画面、上键切换主题"
                  options={screensaverStyleOptions}
                  value={prefs.screensaverStyle}
                  onChange={(v) => {
                    if (v === "cosmos" && !ent.isPro) {
                      toast(t("store.toastNeedPro"));
                      setProModalOpen(true);
                      return;
                    }
                    setPrefs({ screensaverStyle: v });
                  }}
                />
                <TVCycleRow
                  icon={<Eye />}
                  title="闲置启动屏保"
                  options={screensaverOptions}
                  value={prefs.screensaverMinutes}
                  onChange={(v) => setPrefs({ screensaverMinutes: v })}
                />
                <TVListRow
                  icon={<Sparkles />}
                  title="立即预览待机屏保"
                  value="进入屏保"
                  chevron
                  onSelect={() => triggerScreensaverNow()}
                />
              </TVSection>

              <TVSection
                title={t("settings.aerialSectionTitle")}
                footer={
                  status.memoryTier === "compact"
                    ? t("settings.aerialCompactStatus")
                    : t("settings.aerialDirsSub", { count: (prefs.aerialVideoDirs ?? []).length })
                }
              >
                <TVListRow
                  icon={<Film />}
                  title={t("settings.aerialRefreshCache")}
                  subtitle={
                    status.memoryTier === "compact"
                      ? t("settings.aerialCompactStatus")
                      : t("settings.aerialCacheStatus", {
                          cached: aerialSummary?.cachedCount ?? status.aerialCache?.cachedCount ?? 0,
                          local: aerialSummary?.localCount ?? status.aerialCache?.localCount ?? 0
                        })
                  }
                  value={t("common.refresh")}
                  onSelect={async () => {
                    const res = await NativeBridge.screensaver.refreshAerials(prefs.aerialVideoDirs ?? []);
                    setAerialSummary({
                      cachedCount: res.stats?.cachedCount ?? res.cachedCount ?? 0,
                      localCount: res.stats?.localCount ?? 0,
                      memoryTier: res.memoryTier
                    });
                    toast(t("settings.aerialRefreshToast"));
                  }}
                />
                {!isStandaloneOs && (
                  <TVListRow
                    icon={<FolderOpen />}
                    title={t("settings.aerialAddFolder")}
                    chevron
                    onSelect={() => {
                      pickingAerialDirRef.current = true;
                      NativeBridge.pickLocalFolder();
                    }}
                  />
                )}
                <TVTextField
                  layout="inline"
                  icon={<FolderPlus />}
                  label={t("settings.aerialAddPathLabel")}
                  value={aerialDirDraft}
                  onChange={setAerialDirDraft}
                  placeholder={t("settings.aerialAddPathPlaceholder")}
                />
                {aerialDirDraft.trim() && (
                  <TVListRow
                    tone="primary"
                    icon={<Check />}
                    title={t("settings.aerialAddPathBtn")}
                    value={aerialDirDraft.trim()}
                    onSelect={() => {
                      const clean = aerialDirDraft.trim();
                      if (!clean) return;
                      const existing = Array.isArray(prefs.aerialVideoDirs) ? prefs.aerialVideoDirs : [];
                      const next = Array.from(new Set([...existing, clean]));
                      setPrefs({ aerialVideoDirs: next });
                      setAerialDirDraft("");
                      toast(t("settings.aerialDirAddedToast", { path: clean }));
                      void NativeBridge.screensaver.refreshAerials(next).then((res) => {
                        setAerialSummary({
                          cachedCount: res.stats?.cachedCount ?? res.cachedCount ?? 0,
                          localCount: res.stats?.localCount ?? 0,
                          memoryTier: res.memoryTier
                        });
                      });
                    }}
                  />
                )}
                {(prefs.aerialVideoDirs ?? []).length === 0 ? (
                  <TVListRow
                    icon={<Film />}
                    title={t("settings.aerialDirsTitle")}
                    subtitle={t("settings.aerialEmptyDirs")}
                    onSelect={() => toast(t("settings.aerialEmptyDirs"))}
                  />
                ) : (
                  (prefs.aerialVideoDirs ?? []).map((dir) => (
                    <TVListRow
                      key={dir}
                      tone="destructive"
                      icon={<Trash2 />}
                      title={dir}
                      value={t("common.remove")}
                      onSelect={() => {
                        const next = (prefs.aerialVideoDirs ?? []).filter((d) => d !== dir);
                        setPrefs({ aerialVideoDirs: next });
                        toast(t("settings.aerialDirRemovedToast", { path: dir }));
                        void NativeBridge.screensaver.refreshAerials(next);
                      }}
                    />
                  ))
                )}
              </TVSection>

              <TVSection
                title="主屏幕布局与动态壁纸"
                footer="开启自定义动态壁纸后，默认采用「智能融合」模式：全局展示动态壁纸，同时将首行应用的 TopShelf 推荐转为悬浮毛玻璃卡片，互不遮挡冲突。长按主屏幕任意应用即可拖动/跨行调序。"
              >
                <input
                  ref={wallpaperFileInputRef}
                  type="file"
                  accept="video/mp4,video/webm,video/quicktime,video/x-m4v,image/gif,image/webp,image/png,image/jpeg,image/avif"
                  style={{ display: "none" }}
                  onChange={(e) => void handleUploadWallpaperFile(e)}
                />
                {prefs.wallpaperStyle && prefs.wallpaperStyle !== "off" && (
                  <div className="settings-wallpaper-preview">
                    <div className="settings-wallpaper-thumb">
                      {prefs.wallpaperStyle === "custom" && prefs.customWallpaperUrl ? (
                        (prefs.customWallpaperKind || inferWallpaperKindFromUrl(prefs.customWallpaperUrl)) === "video" ? (
                          <video
                            src={prefs.customWallpaperUrl}
                            autoPlay
                            loop
                            muted
                            playsInline
                          />
                        ) : (
                          <img src={prefs.customWallpaperUrl} alt="" />
                        )
                      ) : (
                        <div className={`settings-wallpaper-swatch is-${prefs.wallpaperStyle === "custom" ? "aurora-flow" : prefs.wallpaperStyle}`} />
                      )}
                    </div>
                    <div className="settings-wallpaper-meta">
                      <div className="t-callout" style={{ fontWeight: 650 }}>
                        {WALLPAPER_STYLE_OPTIONS.find((o) => o.value === prefs.wallpaperStyle)?.label}
                      </div>
                      <div className="t-footnote t-secondary">
                        {prefs.wallpaperStyle === "custom"
                          ? prefs.customWallpaperName || prefs.customWallpaperUrl || "未选择媒体，暂回退流光极光"
                          : "GPU 合成实时动效壁纸 · 进入视频播放或离开桌面自动暂停节能"}
                      </div>
                      <div className="t-footnote" style={{ color: "#64d2ff" }}>
                        TopShelf 协同：{WALLPAPER_TOPSHELF_OPTIONS.find((o) => o.value === (prefs.wallpaperTopShelfMode || "smart"))?.label}
                      </div>
                    </div>
                  </div>
                )}
                <TVCycleRow
                  icon={<Image />}
                  title="动态壁纸主题"
                  subtitle="支持内置流光主题或本地 4K MP4/WebM/MOV/GIF 自定义壁纸"
                  options={WALLPAPER_STYLE_OPTIONS}
                  value={prefs.wallpaperStyle || "off"}
                  onChange={(v) => setPrefs({ wallpaperStyle: v })}
                />
                {!isKioskSession && (
                  <TVListRow
                    tone="primary"
                    icon={<FolderOpen />}
                    title={busy ? "正在处理壁纸文件…" : "从本机选择视频或动图壁纸…"}
                    subtitle="支持 MP4 / WebM / MOV / M4V / GIF / WebP / 高清静态图"
                    value={prefs.customWallpaperName || (prefs.customWallpaperUrl ? "已配置" : "浏览文件")}
                    disabled={busy}
                    onSelect={() => void handlePickLocalWallpaper()}
                  />
                )}
                <TVTextField
                  layout="inline"
                  icon={<Globe />}
                  label="在线壁纸直链 URL"
                  value={wallpaperUrlDraft}
                  onChange={setWallpaperUrlDraft}
                  placeholder="https://example.com/loop.mp4 或 .gif / .jpg"
                />
                <TVListRow
                  icon={<Check />}
                  title="应用在线壁纸 URL"
                  value={wallpaperUrlDraft.trim() ? "应用直链" : "请输入 URL"}
                  onSelect={handleApplyWallpaperUrl}
                />
                <TVCycleRow
                  icon={<Layers />}
                  title="与 TopShelf 协同模式"
                  subtitle="控制动态壁纸与首行应用 TopShelf 剧照/推荐卡的显示优先级"
                  options={WALLPAPER_TOPSHELF_OPTIONS}
                  value={prefs.wallpaperTopShelfMode || "smart"}
                  onChange={(v) => setPrefs({ wallpaperTopShelfMode: v })}
                />
                {prefs.wallpaperStyle === "custom" &&
                  Boolean(prefs.customWallpaperUrl) &&
                  (prefs.customWallpaperKind || inferWallpaperKindFromUrl(prefs.customWallpaperUrl || "")) === "video" && (
                    <TVToggleRow
                      icon={<Film />}
                      title="动态壁纸环境原声"
                      subtitle="仅在桌面首页且未播放音乐时低音量播放"
                      checked={Boolean(prefs.wallpaperSound)}
                      onToggle={() => setPrefs({ wallpaperSound: !prefs.wallpaperSound })}
                    />
                  )}
                {Boolean(prefs.customWallpaperUrl) && (
                  <TVListRow
                    tone="destructive"
                    icon={<Trash2 />}
                    title="清除自定义壁纸文件"
                    onSelect={() => void handleClearCustomWallpaper()}
                  />
                )}
                <TVListRow
                  icon={<RotateCcw />}
                  title="重置主屏幕图标默认顺序"
                  subtitle="恢复系统应用与三方应用初始位置（三方与系统应用可自由跨行混排）"
                  value="恢复默认"
                  onSelect={() => {
                    resetAppOrder();
                    toast("已恢复主屏幕应用默认排列");
                  }}
                />
              </TVSection>

              <TVSection
                title="交互与系统音效"
                footer="采用空间谐振触感声效，方向键移动与开关切换均有细腻声音反馈。"
              >
                <TVToggleRow
                  icon={<Volume2 />}
                  title="导航与触感音效"
                  checked={prefs.uiSoundEnabled}
                  onToggle={() => setPrefs({ uiSoundEnabled: !prefs.uiSoundEnabled })}
                />
                <TVListRow
                  icon={<Sparkles />}
                  title="试听系统触感音效"
                  subtitle="预览焦点点击、开关切换与打开应用提示音"
                  value="试听"
                  onSelect={() => {
                    NativeBridge.sound("launch", { force: true });
                    toast("正在播放系统触感音效预览");
                  }}
                />
                <TVToggleRow
                  icon={<Activity />}
                  title="减弱动态效果"
                  subtitle="降低焦点弹性放大与背景动态视差"
                  checked={prefs.reduceMotion}
                  onToggle={() => setPrefs({ reduceMotion: !prefs.reduceMotion })}
                />
              </TVSection>
            </>
          )}

          {/* ==================== 2. 影音与杜比 ==================== */}
          {tab === "media" && (
            <>
              <TVSection
                title="音频格式与功放直通"
                footer={
                  status.passthroughDetail ||
                  "源码直通期间系统音量会被功放接管；如用电脑/笔记本扬声器，请关闭直通使用系统混音。"
                }
              >
                <TVToggleRow
                  autoFocus
                  icon={<Volume2 />}
                  title="硬件独占与 HDMI 源码直通"
                  subtitle="TrueHD / Atmos / DTS:X 无损直出 AVR"
                  checked={status.audioPassthrough}
                  onToggle={() => void togglePassthrough()}
                />
                {!status.audioPassthrough && (
                  <>
                    <SettingsStepperRow
                      id="volume-stepper"
                      icon={status.isMuted ? <VolumeX /> : <Volume2 />}
                      title="系统输出音量"
                      subtitle="使用 − / + 每次调节 5%，点击中间数值可切换静音"
                      valueText={status.isMuted ? "已静音" : `${status.volume ?? 50}%`}
                      onStep={(dir) => void adjustVolume({ delta: dir * 5 })}
                      onReset={() => void adjustVolume({ toggleMute: true })}
                    />
                    <TVToggleRow
                      icon={status.isMuted ? <VolumeX /> : <Volume2 />}
                      title="系统静音"
                      checked={Boolean(status.isMuted)}
                      onToggle={() => void adjustVolume({ toggleMute: true })}
                    />
                  </>
                )}
              </TVSection>

              <TVSection title="口型同步与音轨字幕">
                <SettingsStepperRow
                  id="audio-delay-stepper"
                  icon={<Clock />}
                  title="音频延迟微调"
                  subtitle="修复电视或蓝牙音箱口型声画不同步（点击中间数值归零）"
                  valueText={`${prefs.audioDelayMs >= 0 ? "+" : ""}${prefs.audioDelayMs} ms`}
                  onStep={(dir) => {
                    const next = Math.max(-500, Math.min(500, prefs.audioDelayMs + dir * 25));
                    setPrefs({ audioDelayMs: next });
                  }}
                  onReset={() => setPrefs({ audioDelayMs: 0 })}
                />
                <TVCycleRow
                  icon={<Volume2 />}
                  title="偏好音轨语言"
                  options={AUDIO_LANG_OPTIONS}
                  value={prefs.preferredAudioLang}
                  onChange={(v) => setPrefs({ preferredAudioLang: v })}
                />
                <TVCycleRow
                  icon={<Subtitles />}
                  title="偏好字幕语言"
                  options={SUB_LANG_OPTIONS}
                  value={prefs.preferredSubLang}
                  onChange={(v) => setPrefs({ preferredSubLang: v })}
                />
                <TVCycleRow
                  icon={<Subtitles />}
                  title="字幕字号缩放"
                  options={SUB_SCALE_OPTIONS}
                  value={prefs.subtitleScale}
                  match={(a, b) => Math.abs(a - b) < 0.02}
                  onChange={(v) => setPrefs({ subtitleScale: v })}
                />
              </TVSection>

              <TVSection title="视频硬件管线">
                <TVListRow
                  icon={<Sparkles />}
                  title="杜比视界与 HDR 色调映射"
                  subtitle={
                    status.mpvAvailable
                      ? `已就绪 (${status.mpvVersion || "mpv"}) · 支持杜比视界 Profile 5/7/8 ICtCp`
                      : status.hdrEnabled
                        ? "原生硬件硬解与 HDR 色彩管线已就绪"
                        : "兼容转封装引擎；安装 mpv 可解锁原盘直通"
                  }
                  value={status.mpvAvailable || status.hdrEnabled ? "HDR10 / DV 就绪" : "兼容模式"}
                  onSelect={() =>
                    status.mpvAvailable
                      ? toast("mpv 杜比视界硬件管线运行正常")
                      : void handleInstallDep("mpv")
                  }
                />
                {!status.mpvAvailable && (
                  <TVListRow
                    tone="primary"
                    icon={<ArrowUpCircle />}
                    title={installingDepId === "mpv" ? "正在自动下载安装 mpv…" : "一键自动安装 mpv 硬解引擎"}
                    subtitle="安装后即刻解锁 TrueHD Atmos 源码直通与蓝光原盘秒开"
                    value={installingDepId === "mpv" ? "安装中" : "立即安装"}
                    disabled={!!installingDepId}
                    onSelect={() => void handleInstallDep("mpv")}
                  />
                )}
              </TVSection>

              <TVSection
                title="物理音频输出设备"
                footer="源码直通建议直接指定连接功放或电视的 HDMI / eARC 物理端点。"
              >
                {(status.audioDevices ?? []).length === 0 ? (
                  <TVListRow
                    icon={<Volume2 />}
                    title="默认音频输出"
                    value="跟随系统"
                    onSelect={() => toast("当前跟随操作系统默认音频端点")}
                  />
                ) : (
                  (status.audioDevices ?? []).map((dev) => (
                    <TVListRow
                      key={dev.id}
                      icon={<Volume2 />}
                      title={dev.name}
                      subtitle={dev.isHdmi ? "HDMI / 外接设备" : "本机或系统设备"}
                      checked={dev.active}
                      onSelect={() => {
                        void NativeBridge.system.selectAudioDevice(dev.id).then(async (res) => {
                          if (res.ok) toast(`已切换音频输出：${dev.name}`);
                          await refreshStatus();
                        });
                      }}
                    />
                  ))
                )}
              </TVSection>
            </>
          )}

          {/* ==================== 3. 遥控与设备 ==================== */}
          {tab === "controllers" && (
            <>
              <div className="tvos-hero">
                <div className="settings-qr-card" style={{ width: "100%" }}>
                  <div className="settings-qr-box">
                    <QRCodeSVG value={status.qrURL || status.serverURL || window.location.origin} className="settings-qr-svg" />
                  </div>
                  <div className="settings-qr-info">
                    <div className="t-headline">手机扫码秒变遥控器与无线手柄</div>
                    <div className="t-caption t-secondary">
                      扫码直连（换 Wi-Fi 自动跟随域名 {status.mdnsURL || "http://coraos.local:8765"}）
                    </div>
                    <div className="settings-url-pill t-callout t-num">{status.serverURL || window.location.origin}</div>
                    <div className="settings-badge-row">
                      <span className="settings-badge">
                        <Smartphone />
                        <span>已连接 {status.connectedClients ?? 0} 台设备</span>
                      </span>
                      {(status.players ?? []).map((p) => (
                        <span key={p.clientId} className="settings-badge">
                          P{p.playerIndex + 1} · {p.label}
                        </span>
                      ))}
                    </div>
                  </div>
                </div>
              </div>

              <TVSection
                title="HDMI-CEC 家庭影院联动"
                footer={
                  status.cecSupported
                    ? "已检测到 CEC 硬件通道，支持单遥控器唤醒和休眠电视。"
                    : "当前主机未检测到 HDMI-CEC 硬件接口（可外接 USB-CEC 适配器启用）。"
                }
              >
                <TVToggleRow
                  autoFocus
                  icon={<Tv />}
                  title="电视遥控器透传"
                  checked={prefs.cecEnabled}
                  disabled={!status.cecSupported}
                  onToggle={() => setPrefs({ cecEnabled: !prefs.cecEnabled })}
                />
                <TVToggleRow
                  icon={<Power />}
                  title="开机自动唤醒电视"
                  checked={prefs.cecPowerOnTv}
                  disabled={!status.cecSupported}
                  onToggle={() => setPrefs({ cecPowerOnTv: !prefs.cecPowerOnTv })}
                />
                <TVToggleRow
                  icon={<Power />}
                  title="休眠同步关闭电视"
                  checked={prefs.cecStandbyTv}
                  disabled={!status.cecSupported}
                  onToggle={() => setPrefs({ cecStandbyTv: !prefs.cecStandbyTv })}
                />
                <TVListRow
                  icon={<Tv />}
                  title="立即发送 CEC 唤醒信号"
                  value={status.cecSupported ? "唤醒电视" : "未接硬件"}
                  disabled={!status.cecSupported}
                  onSelect={() => {
                    void NativeBridge.system.cecAction("wake_tv").then((r) => {
                      toast(r.ok ? "已发送 CEC 唤醒电视指令" : "CEC 硬件未连接");
                    });
                  }}
                />
              </TVSection>

              <TVSection
                title="蓝牙手柄、耳机与外设"
                footer={
                  status.bluetooth?.supported
                    ? "支持 Xbox / DualSense / Switch Pro 手柄、蓝牙耳机、音箱及键盘直连管理。"
                    : "当前设备未检测到可用蓝牙控制器。"
                }
              >
                {status.bluetooth?.supported && (
                  <>
                    <TVToggleRow
                      icon={<Bluetooth />}
                      title="蓝牙"
                      subtitle={
                        status.bluetooth?.controllerAddress
                          ? `本机适配器 ${status.bluetooth.controllerAddress}`
                          : "无线连接游戏手柄、键盘与音频配件"
                      }
                      checked={status.bluetooth?.powered !== false}
                      disabled={busy}
                      onToggle={() => void handleToggleBluetoothPower(!(status.bluetooth?.powered !== false))}
                    />
                    <TVListRow
                      tone="primary"
                      icon={<RefreshCw />}
                      title={busy ? "正在扫描附近蓝牙配件…" : "搜索附近蓝牙设备"}
                      value={busy ? "扫描中" : "开始扫描"}
                      disabled={busy || status.bluetooth?.powered === false}
                      onSelect={() => void handleScanBluetooth()}
                    />
                  </>
                )}
                {(status.bluetooth?.devices ?? []).length === 0 ? (
                  <TVListRow
                    icon={<Bluetooth />}
                    title="已配对及周边设备"
                    value={status.bluetooth?.supported ? "暂无设备" : "不可用"}
                    onSelect={() => toast(status.bluetooth?.supported ? "点击上方开始扫描附近配件" : "未检测到蓝牙控制器")}
                  />
                ) : (
                  <>
                    {(status.bluetooth?.devices ?? [])
                      .filter((d) => d.paired)
                      .map((d) => {
                        const icon =
                          d.kind === "audio" ? (
                            <Volume2 />
                          ) : d.kind === "gamepad" ? (
                            <Gamepad2 />
                          ) : d.kind === "phone" ? (
                            <Smartphone />
                          ) : (
                            <Bluetooth />
                          );
                        const metaParts = [
                          d.connected ? "已连接" : "未连接",
                          typeof d.battery === "number" ? `电量 ${d.battery}%` : ""
                        ].filter(Boolean);
                        return (
                          <TVListRow
                            key={d.mac}
                            icon={icon}
                            title={d.name || d.mac}
                            subtitle={`我的设备 · ${d.mac}`}
                            value={metaParts.join(" · ")}
                            checked={d.connected}
                            chevron
                            onSelect={() => setBtActionTarget(d)}
                          />
                        );
                      })}
                    {(status.bluetooth?.devices ?? [])
                      .filter((d) => !d.paired)
                      .map((d) => (
                        <TVListRow
                          key={d.mac}
                          icon={<Bluetooth />}
                          title={d.name || d.mac}
                          subtitle={`附近可配对 · ${d.mac}${typeof d.rssi === "number" ? ` (${d.rssi} dBm)` : ""}`}
                          value="配对"
                          onSelect={() => void handlePairBluetooth(d.mac, "connect")}
                        />
                      ))}
                  </>
                )}
              </TVSection>
            </>
          )}

          {/* ==================== 4. 网络 ==================== */}
          {tab === "network" && (
            <>
              <div className="tvos-hero">
                <div className="tvos-hero-metrics">
                  <div className="tvos-metric">
                    <span className="tvos-metric-label">本机局域网 IP</span>
                    <span className="tvos-metric-value">
                      {status.networkInfo?.interfaces?.[0]?.address || "127.0.0.1"}
                    </span>
                    <span className="tvos-metric-sub">
                      {status.networkInfo?.dnsServers?.length
                        ? `DNS ${status.networkInfo.dnsServers.slice(0, 2).join(", ")}`
                        : status.networkInfo?.interfaces?.[0]?.name || "系统托管 DNS"}
                    </span>
                  </div>
                  <div className="tvos-metric">
                    <span className="tvos-metric-label">
                      NAS 读取吞吐{speedResult ? ` (${speedResult.nasTarget})` : ""}
                    </span>
                    <span className="tvos-metric-value">
                      {speedResult ? (speedResult.nasMbps !== null ? `${speedResult.nasMbps} Mbps` : "未测得文件") : "待测试"}
                    </span>
                    <span className="tvos-metric-sub">
                      {speedResult?.nasMbps
                        ? speedResult.nasMbps >= 80
                          ? "满足 4K 蓝光原盘直连"
                          : "适合 1080P / 中等码率 4K"
                        : "4K 原盘流畅门槛约 80+ Mbps"}
                    </span>
                  </div>
                  <div className="tvos-metric">
                    <span className="tvos-metric-label">海报刮削延迟</span>
                    <span className="tvos-metric-value">
                      {speedResult ? `${speedResult.tmdbRttMs ?? "超时"} ms` : "待测试"}
                    </span>
                    <span className="tvos-metric-sub">
                      {speedResult ? `Fanart ${speedResult.fanartRttMs ?? "超时"} ms` : "TMDB / Fanart.tv 连通性"}
                    </span>
                  </div>
                </div>
              </div>

              <TVSection title="网络诊断">
                <TVListRow
                  autoFocus
                  tone="primary"
                  icon={<Gauge />}
                  title={busy ? "正在执行链路测速…" : "一键测试 NAS 带宽与刮削延迟"}
                  value="开始测速"
                  disabled={busy}
                  onSelect={() => void handleRunSpeedTest()}
                />
              </TVSection>

              <TVSection
                title="Wi-Fi 无线网络"
                footer={
                  status.wifi?.supported
                    ? "点击周边 Wi-Fi 即可通过遥控器输入密码连接。"
                    : "当前网络由系统网络服务自动管理。"
                }
              >
                <TVListRow
                  icon={<Wifi />}
                  title="当前连接"
                  value={status.wifi?.connectedSsid || (status.wifi?.supported ? "未连接" : "有线 / 系统托管")}
                  onSelect={() => {
                    if (status.wifi?.supported) void handleScanWifi();
                  }}
                />
                {status.wifi?.supported && (
                  <TVListRow
                    tone="primary"
                    icon={<RefreshCw />}
                    title={busy ? "扫描周边网络中…" : "扫描可用 Wi-Fi"}
                    value="刷新列表"
                    onSelect={() => void handleScanWifi()}
                  />
                )}
                {(status.wifi?.networks || []).map((net) => (
                  <TVListRow
                    key={net.ssid}
                    icon={<Wifi />}
                    title={net.ssid}
                    subtitle={`信号强度 ${net.signal}% · ${net.secure ? "加密保护" : "开放"}`}
                    checked={net.active}
                    value={net.active ? "已连接" : undefined}
                    onSelect={() => {
                      if (net.secure) {
                        setWifiTarget(net.ssid);
                      } else {
                        void NativeBridge.system.connectWifi(net.ssid, "").then(() => refreshStatus());
                      }
                    }}
                  />
                ))}
              </TVSection>

              <TVSection
                title="HTTP / SOCKS5 代理"
                footer="代理配置自动透传至网页频道、mpv 播放器与 AI 请求，局域网设备与 NAS 自动直连绕过。"
              >
                <TVTextField
                  layout="inline"
                  icon={<Globe />}
                  label="代理服务器地址"
                  value={proxyDraft}
                  onChange={setProxyDraft}
                  placeholder="http://127.0.0.1:7890"
                />
                <TVListRow
                  tone="primary"
                  icon={<Check />}
                  title="应用网络代理配置"
                  value={prefs.proxyURL || "直连"}
                  onSelect={() => {
                    setPrefs({ proxyURL: proxyDraft.trim() });
                    toast(proxyDraft.trim() ? "代理已生效（含 mpv / AI / 网页）" : "已清除代理设置");
                  }}
                />
                {prefs.proxyURL && (
                  <TVListRow
                    tone="destructive"
                    icon={<RotateCcw />}
                    title="清除代理恢复直连"
                    onSelect={() => {
                      setProxyDraft("");
                      setPrefs({ proxyURL: "" });
                      toast("已恢复直连网络");
                    }}
                  />
                )}
              </TVSection>

              <TVSection title={t("casting.sectionTitle")} footer={t("casting.sectionFooter")}>
                <TVToggleRow
                  icon={<Cast />}
                  title={t("casting.dlnaTitle")}
                  subtitle={
                    status.dlna?.running
                      ? t("casting.running", { name: status.dlna.friendlyName })
                      : t("casting.dlnaSub")
                  }
                  checked={prefs.dlnaEnabled !== false}
                  onToggle={() => {
                    const next = prefs.dlnaEnabled === false;
                    setPrefs({ dlnaEnabled: next });
                    void NativeBridge.casting.toggleService("dlna", next, castingNameDraft.trim() || undefined).then(() => {
                      void refreshStatus();
                    });
                  }}
                />
                <TVToggleRow
                  icon={<Tv />}
                  title={t("casting.airplayTitle")}
                  subtitle={
                    status.airplay?.mirroring
                      ? t("casting.mirroring", { name: status.airplay.name })
                      : status.airplay?.running
                        ? t("casting.running", { name: status.airplay.name })
                        : status.airplay && !status.airplay.available
                          ? t("casting.unavailable")
                          : t("casting.airplaySub")
                  }
                  checked={prefs.airplayEnabled !== false}
                  onToggle={() => {
                    const next = prefs.airplayEnabled === false;
                    setPrefs({ airplayEnabled: next });
                    void NativeBridge.casting.toggleService("airplay", next, castingNameDraft.trim() || undefined).then(() => {
                      void refreshStatus();
                    });
                  }}
                />
                {!isStandaloneOs &&
                  status.airplay &&
                  !status.airplay.available &&
                  deps.some((d) => d.id === "uxplay" && d.canAutoInstall) && (
                    <TVListRow
                      tone="primary"
                      icon={<ArrowUpCircle />}
                      title={t("casting.installUxplay")}
                      value={installingDepId === "uxplay" ? "安装中…" : t("common.install")}
                      disabled={!!installingDepId}
                      onSelect={() => void handleInstallDep("uxplay")}
                    />
                  )}
                <TVTextField
                  layout="inline"
                  icon={<Cast />}
                  label={t("casting.deviceNameLabel")}
                  value={castingNameDraft}
                  onChange={setCastingNameDraft}
                  placeholder={t("casting.deviceNamePlaceholder")}
                />
                <TVListRow
                  tone="primary"
                  icon={<Check />}
                  title={t("casting.deviceNameApply")}
                  value={prefs.castingName || status.dlna?.friendlyName || status.hostname}
                  onSelect={() => {
                    const nextName = castingNameDraft.trim();
                    setPrefs({ castingName: nextName });
                    void NativeBridge.casting
                      .toggleService("dlna", prefs.dlnaEnabled !== false, nextName)
                      .then(() =>
                        NativeBridge.casting.toggleService("airplay", prefs.airplayEnabled !== false, nextName)
                      )
                      .then(() => refreshStatus());
                    toast(nextName || status.hostname);
                  }}
                />
              </TVSection>

              {status.osAdmin?.isStandaloneOs && (
                <TVSection
                  title="DNS 与局域网 IP / 网关设置"
                  footer="修改后将直接应用到当前活动网卡（有线或 Wi-Fi）。"
                >
                  <TVCycleRow
                    icon={<Globe />}
                    title="公共 DNS 快捷预设"
                    value={
                      dnsDraft.includes("223.5.5.5")
                        ? "alidns"
                        : dnsDraft.includes("119.29.29.29")
                          ? "dnspod"
                          : dnsDraft.includes("180.76.76.76")
                            ? "baidu"
                            : dnsDraft.trim()
                              ? "custom"
                              : "auto"
                    }
                    options={[
                      { value: "auto", label: "自动 (跟随路由器 DHCP)" },
                      { value: "alidns", label: "阿里公共 DNS (223.5.5.5)" },
                      { value: "dnspod", label: "腾讯 DNSPod (119.29.29.29)" },
                      { value: "baidu", label: "百度 DNS (180.76.76.76)" },
                      { value: "custom", label: "自定义 DNS" }
                    ]}
                    onChange={(v) => {
                      if (v === "auto") void handleApplyOsNetwork({ dns: "" });
                      else if (v === "alidns") void handleApplyOsNetwork({ dns: "223.5.5.5, 223.6.6.6" });
                      else if (v === "dnspod") void handleApplyOsNetwork({ dns: "119.29.29.29, 223.5.5.5" });
                      else if (v === "baidu") void handleApplyOsNetwork({ dns: "180.76.76.76, 119.29.29.29" });
                    }}
                  />
                  <TVTextField
                    layout="inline"
                    icon={<Globe />}
                    label="自定义 DNS (逗号分隔)"
                    value={dnsDraft}
                    onChange={setDnsDraft}
                    placeholder="223.5.5.5, 119.29.29.29"
                  />
                  <TVCycleRow
                    icon={<Sliders />}
                    title="IPv4 地址获取方式"
                    value={ipv4ModeDraft}
                    options={[
                      { value: "auto", label: "DHCP 自动获取 (推荐)" },
                      { value: "manual", label: "手动静态 IP / 自定义网关" }
                    ]}
                    onChange={(v) => setIpv4ModeDraft(v as "auto" | "manual")}
                  />
                  {ipv4ModeDraft === "manual" && (
                    <>
                      <TVTextField
                        layout="inline"
                        icon={<Globe />}
                        label="静态 IPv4 地址"
                        value={staticIpDraft}
                        onChange={setStaticIpDraft}
                        placeholder="192.168.1.50"
                      />
                      <TVTextField
                        layout="inline"
                        icon={<Sliders />}
                        label="子网掩码前缀长度"
                        value={prefixDraft}
                        onChange={setPrefixDraft}
                        placeholder="24"
                      />
                      <TVTextField
                        layout="inline"
                        icon={<Globe />}
                        label="默认网关 (主路由/旁路由 IP)"
                        value={gatewayDraft}
                        onChange={setGatewayDraft}
                        placeholder="192.168.1.1"
                      />
                    </>
                  )}
                  <TVListRow
                    tone="primary"
                    icon={<Check />}
                    title={busy ? "正在应用网络配置…" : "保存并应用 IP / 网关 / DNS 配置"}
                    subtitle={
                      status.osAdmin.activeConnection
                        ? `当前活动网卡：${status.osAdmin.activeConnection}`
                        : "请先连接有线网络或 Wi-Fi"
                    }
                    value={ipv4ModeDraft === "manual" ? "静态 IP" : "DHCP"}
                    disabled={busy}
                    onSelect={() => void handleApplyOsNetwork()}
                  />
                </TVSection>
              )}
            </>
          )}

          {/* ==================== 5. 储存空间 ==================== */}
          {tab === "storage" && (
            <>
              <div className="tvos-hero">
                <div className="tvos-hero-metrics">
                  <div className="tvos-metric">
                    <span className="tvos-metric-label">可用磁盘空间</span>
                    <span className="tvos-metric-value">
                      {status.storage?.diskFreeBytes != null
                        ? formatBytes(status.storage.diskFreeBytes)
                        : "检测中"}
                    </span>
                    <span className="tvos-metric-sub">
                      {status.storage?.diskTotalBytes && status.storage?.diskFreeBytes != null
                        ? `共 ${formatBytes(status.storage.diskTotalBytes)} · 已用 ${Math.min(
                            100,
                            Math.max(
                              0,
                              Math.round(
                                ((status.storage.diskTotalBytes - status.storage.diskFreeBytes) /
                                  status.storage.diskTotalBytes) *
                                  100
                              )
                            )
                          )}%`
                        : "系统可用存储余量"}
                    </span>
                  </div>
                  <div className="tvos-metric">
                    <span className="tvos-metric-label">海报磁盘缓存</span>
                    <span className="tvos-metric-value">
                      {formatBytes(status.storage?.artworkCacheBytes || 0)}
                    </span>
                    <span className="tvos-metric-sub">{status.storage?.artworkCacheCount || 0} 张图片</span>
                  </div>
                  <div className="tvos-metric">
                    <span className="tvos-metric-label">影库刮削条目</span>
                    <span className="tvos-metric-value">{status.storage?.mediaItemCount || 0} 部</span>
                    <span className="tvos-metric-sub">
                      {status.storage?.scrapeCacheCount || 0} 条缓存 · {status.storage?.negativeCacheCount || 0} 条未匹配
                    </span>
                  </div>
                </div>
              </div>

              <TVSection title="局域网 SMB 与外接存储" footer="支持将局域网共享文件夹或 U 盘/移动硬盘一键加入 NAS 影院。">
                <TVListRow
                  autoFocus
                  tone="primary"
                  icon={<FolderPlus />}
                  title="挂载 SMB 局域网共享"
                  value="添加共享"
                  chevron
                  onSelect={() => setSmbOpen(true)}
                />
                {drives.length === 0 ? (
                  <TVListRow
                    icon={<HardDrive />}
                    title="外接 U 盘 / 移动硬盘"
                    value="未检测到外接盘"
                    onSelect={() => toast("接入 USB 移动硬盘后会自动识别显示")}
                  />
                ) : (
                  drives.map((d) => (
                    <TVListRow
                      key={d.path}
                      icon={<HardDrive />}
                      title={d.name}
                      subtitle={
                        d.totalBytes
                          ? `${d.path} · 可用 ${formatBytes(d.freeBytes)} / ${formatBytes(d.totalBytes)}`
                          : d.path
                      }
                      value="管理 / 弹出"
                      chevron
                      onSelect={() => setDriveActionTarget(d)}
                    />
                  ))
                )}
              </TVSection>

              <TVSection title="缓存清理">
                <TVListRow
                  icon={<Trash2 />}
                  title="清理海报磁盘缓存"
                  subtitle="释放已落盘的高清海报与背景图"
                  value={formatBytes(status.storage?.artworkCacheBytes || 0)}
                  disabled={busy}
                  onSelect={() => void handleClearCache("artwork")}
                />
                <TVListRow
                  icon={<RotateCcw />}
                  title="重置未匹配刮削记录"
                  subtitle="清理负缓存后重新刮削之前失败的影片"
                  value={`${status.storage?.negativeCacheCount || 0} 条`}
                  disabled={busy}
                  onSelect={() => void handleClearCache("negative_scrape")}
                />
              </TVSection>
            </>
          )}

          {/* ==================== 6. 通用与本机 ==================== */}
          {tab === "system" && (
            <>
              {/* 本机硬件配置总览（6 宫格） */}
              <div className="tvos-hero">
                <div className="tvos-specs-grid">
                  <div className="tvos-spec-card">
                    <span className="tvos-spec-label">设备型号</span>
                    <span className="tvos-spec-value">{status.hardware?.deviceModel || status.hostname}</span>
                    <span className="tvos-spec-sub">局域网标识 {status.hostname}.local</span>
                  </div>
                  <div className="tvos-spec-card">
                    <span className="tvos-spec-label">处理器 (CPU)</span>
                    <span className="tvos-spec-value">{status.hardware?.cpuModel || status.arch}</span>
                    <span className="tvos-spec-sub">
                      {status.hardware?.cpuCores
                        ? `${status.hardware.cpuCores} 核 · ${status.hardware.arch || status.arch}`
                        : status.arch}
                    </span>
                  </div>
                  <div className="tvos-spec-card">
                    <span className="tvos-spec-label">图形显卡 (GPU)</span>
                    <span className="tvos-spec-value">{status.hardware?.gpuModel || "集成图形处理器"}</span>
                    <span className="tvos-spec-sub">
                      {activeMode?.label || (status.hdrEnabled ? "硬件加速已就绪" : "标准显示输出")}
                    </span>
                  </div>
                  <div className="tvos-spec-card">
                    <span className="tvos-spec-label">运行内存 (RAM)</span>
                    <span className="tvos-spec-value">
                      {status.hardware?.memoryTotalBytes ? formatBytes(status.hardware.memoryTotalBytes) : "检测中"}
                    </span>
                    <span className="tvos-spec-sub">
                      {status.hardware?.memoryTotalBytes
                        ? `可用 ${formatBytes(status.hardware.memoryAvailableBytes)} · 已用 ${Math.min(
                            100,
                            Math.max(
                              0,
                              Math.round(
                                ((status.hardware.memoryTotalBytes - status.hardware.memoryAvailableBytes) /
                                  status.hardware.memoryTotalBytes) *
                                  100
                              )
                            )
                          )}%`
                        : "系统物理内存"}
                    </span>
                  </div>
                  <div className="tvos-spec-card">
                    <span className="tvos-spec-label">内置存储</span>
                    <span className="tvos-spec-value">
                      {status.storage?.diskTotalBytes ? formatBytes(status.storage.diskTotalBytes) : "检测中"}
                    </span>
                    <span className="tvos-spec-sub">
                      {status.storage?.diskFreeBytes != null
                        ? `可用 ${formatBytes(status.storage.diskFreeBytes)}`
                        : "数据分区容量"}
                    </span>
                  </div>
                  <div className="tvos-spec-card">
                    <span className="tvos-spec-label">系统版本</span>
                    <span className="tvos-spec-value">CoraOS v{currentSysVersion}</span>
                    <span className="tvos-spec-sub">
                      {[
                        status.hardware?.kernelVersion || status.platform,
                        formatUptime(status.hardware?.uptimeSeconds)
                          ? `已运行 ${formatUptime(status.hardware?.uptimeSeconds)}`
                          : ""
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                  </div>
                </div>
              </div>

              {/* 系统更新（置顶，含实时下载与安装进度条） */}
              <TVSection
                title="系统软件更新"
                footer={
                  updateInfo?.releaseNotes
                    ? `v${updateInfo.latestVersion || ""} 更新说明：${updateInfo.releaseNotes}`
                    : `当前版本 CoraOS v${currentSysVersion} · 在线校验安装包完整性后自动完成升级。`
                }
              >
                {otaProgress && otaProgress.stage !== "idle" && (
                  <div
                    className={`tvos-ota-progress-card ${
                      otaProgress.stage === "error"
                        ? "is-error"
                        : otaProgress.stage === "done" || otaProgress.stage === "restarting"
                          ? "is-done"
                          : ""
                    }`}
                  >
                    <div className="tvos-ota-progress-head">
                      <span className="tvos-ota-progress-title">
                        {otaProgress.message || "正在处理系统更新…"}
                      </span>
                      <span className="tvos-ota-progress-pct">
                        {otaProgress.stage === "error" ? "失败" : `${Math.round(otaProgress.percent)}%`}
                      </span>
                    </div>
                    <ProgressBar value={Math.max(0, Math.min(1, otaProgress.percent / 100))} />
                    <div className="tvos-ota-progress-meta">
                      <span>
                        {otaProgress.stage === "downloading"
                          ? `${formatBytes(otaProgress.downloadedBytes)}${
                              otaProgress.totalBytes ? ` / ${formatBytes(otaProgress.totalBytes)}` : ""
                            }`
                          : otaProgress.stage === "verifying"
                            ? "正在执行 SHA-256 安全校验…"
                            : otaProgress.stage === "installing"
                              ? "正在安装系统组件，请勿断电…"
                              : otaProgress.stage === "restarting"
                                ? "即将自动重启生效，完成后页面将自动恢复"
                                : otaProgress.stage === "error"
                                  ? otaProgress.error || "更新中断，请检查网络后重试"
                                  : "更新已完成"}
                      </span>
                      <span>
                        {otaProgress.stage === "downloading"
                          ? otaProgress.speedBps > 0
                            ? `${formatBytes(otaProgress.speedBps)}/s`
                            : "正在连接…"
                          : otaProgress.targetVersion
                            ? `目标版本 v${otaProgress.targetVersion}`
                            : ""}
                      </span>
                    </div>
                  </div>
                )}

                <TVListRow
                  autoFocus
                  icon={<ArrowUpCircle />}
                  title="检查系统更新"
                  subtitle={
                    updateInfo
                      ? `${updateInfo.message}${updateInfo.assetSize ? ` · 更新包 ${formatBytes(updateInfo.assetSize)}` : ""}`
                      : `当前已安装 CoraOS v${currentSysVersion} · 点击检查最新版本`
                  }
                  value={busy ? "检查中…" : updateInfo?.hasUpdate ? `新版本 v${updateInfo.latestVersion}` : `v${currentSysVersion}`}
                  disabled={busy || Boolean(otaProgress?.active)}
                  onSelect={() => void handleCheckUpdate()}
                />
                {updateInfo?.hasUpdate && (
                  <TVListRow
                    tone="primary"
                    icon={<ArrowUpCircle />}
                    title={
                      otaProgress?.active
                        ? `正在更新至 v${otaProgress.targetVersion || updateInfo.latestVersion || ""} (${Math.round(otaProgress.percent)}%)…`
                        : updateInfo.updateTrack === "os-slot"
                          ? `立即升级完整系统固件至 v${updateInfo.latestVersion || ""}`
                          : `立即下载并升级至 v${updateInfo.latestVersion || ""}`
                    }
                    subtitle={
                      updateInfo.updateTrack === "os-slot"
                        ? `无损写入备用系统分区（失败自动回滚）${updateInfo.assetSize ? ` · ${formatBytes(updateInfo.assetSize)}` : ""}`
                        : updateInfo.assetSize
                          ? `在线热更新安装包 · ${formatBytes(updateInfo.assetSize)}`
                          : "在线下载校验并自动完成升级"
                    }
                    value={otaProgress?.active ? `${Math.round(otaProgress.percent)}%` : "立即升级"}
                    disabled={busy || Boolean(otaProgress?.active)}
                    onSelect={() => void handleApplyUpdate(updateInfo.updateTrack === "os-slot" ? "os-slot" : "auto")}
                  />
                )}
                {updateInfo?.osSlotAssetName && updateInfo.updateTrack !== "os-slot" && (
                  <TVListRow
                    icon={<HardDrive />}
                    title={`完整系统固件升级至 v${updateInfo.latestVersion || ""}`}
                    subtitle={`同步最新系统内核与硬件驱动${updateInfo.osSlotAssetSize ? ` · ${formatBytes(updateInfo.osSlotAssetSize)}` : ""}`}
                    value={otaProgress?.active ? "更新中" : "固件升级"}
                    disabled={busy || Boolean(otaProgress?.active)}
                    onSelect={() => void handleApplyUpdate("os-slot")}
                  />
                )}
              </TVSection>

              {/* 语言、时间与地区（合并时区与 24 小时制） */}
              <TVSection title={t("settings.langSectionTitle")} footer={t("settings.langSectionFooter")}>
                <TVListRow
                  icon={<Languages />}
                  title={t("settings.langRowTitle")}
                  value={currentLanguageDisplay}
                  chevron
                  onSelect={() => setLanguageOpen(true)}
                />
                {status.osAdmin?.isStandaloneOs && (
                  <TVCycleRow
                    icon={<Clock />}
                    title="系统时区"
                    value={status.osAdmin.timezone || "Asia/Shanghai"}
                    options={[
                      { value: "Asia/Shanghai", label: "中国标准时间 (Asia/Shanghai)" },
                      { value: "Asia/Hong_Kong", label: "香港时间 (Asia/Hong_Kong)" },
                      { value: "Asia/Tokyo", label: "东京时间 (Asia/Tokyo)" },
                      { value: "America/Los_Angeles", label: "太平洋时间 (Los_Angeles)" },
                      { value: "Europe/London", label: "伦敦时间 (Europe/London)" },
                      { value: "UTC", label: "协调世界时 (UTC)" }
                    ]}
                    onChange={(v) => void handleOsAdminAction("set_timezone", v)}
                  />
                )}
                <TVToggleRow
                  icon={<Clock />}
                  title={t("settings.clock24hTitle")}
                  checked={prefs.clock24h}
                  onToggle={() => setPrefs({ clock24h: !prefs.clock24h })}
                />
              </TVSection>

              <TVSection title={t("settings.proSectionTitle")} footer={t("settings.proSectionFooter")}>
                <TVListRow
                  icon={ent.isPro ? <Crown /> : <ShieldCheck />}
                  title={ent.isPro ? t("settings.proEditionPro") : t("settings.proEditionCommunity")}
                  subtitle={
                    ent.isTrial
                      ? t("settings.proStatusTrial", { days: ent.trialDaysLeft })
                      : ent.isPro
                        ? t("settings.proStatusActive", { plan: planName, key: ent.maskedKey || "Cloud" })
                        : t("settings.proStatusFree")
                  }
                  value={ent.isPro ? "Pro" : "标准版"}
                  checked={ent.isPro}
                  onSelect={() => {
                    setProKeyErr(null);
                    setProModalOpen(true);
                  }}
                />
                {!ent.isPro && !ent.trialUsed && (
                  <TVListRow
                    tone="primary"
                    icon={<Crown />}
                    title={t("settings.proStartTrialRow")}
                    subtitle={t("settings.proStartTrialSub")}
                    onSelect={() => {
                      const res = ent.startFreeTrial();
                      toast(res.ok ? t("settings.proTrialStartedToast") : t("settings.proTrialUsedToast"));
                    }}
                  />
                )}
                <TVListRow
                  icon={<KeyRound />}
                  title={t("settings.proActivateRow")}
                  subtitle={t("settings.proActivateSub")}
                  chevron
                  onSelect={() => {
                    setProKeyErr(null);
                    setProModalOpen(true);
                  }}
                />
                <TVListRow
                  icon={<Globe />}
                  title={cloudStatus?.loggedIn ? `官网账号已登录 (${cloudStatus.email})` : "使用 Cora Cloud 官网账号扫码激活"}
                  subtitle={
                    cloudStatus?.loggedIn
                      ? `AI 算力余额 ${cloudStatus.aiCreditsBalance.toLocaleString()} · 点击同步或管理`
                      : "无需手输激活码与 API Key，手机扫码瞬间同步 Pro 与算力"
                  }
                  chevron
                  onSelect={() => {
                    if (cloudStatus?.loggedIn) {
                      setTab("ai");
                    } else {
                      void openCloudModal("qr");
                    }
                  }}
                />
                {isDevBuild && (
                  <TVToggleRow
                    icon={<Sparkles />}
                    title={t("settings.proDevPreviewTitle")}
                    subtitle={t("settings.proDevPreviewSub")}
                    checked={ent.devPreview}
                    onToggle={() => ent.toggleDevPreview()}
                  />
                )}
                {ent.isPro && (Boolean(ent.maskedKey) || ent.devPreview) && (
                  <TVListRow
                    tone="destructive"
                    icon={<Trash2 />}
                    title={t("settings.proDeactivateRow")}
                    onSelect={() => {
                      ent.deactivateLicense();
                      toast(t("settings.proStatusFree"));
                    }}
                  />
                )}
              </TVSection>

              <TVSection title="启动与电源管理">
                {!isKioskSession && (
                  <TVToggleRow
                    icon={<Power />}
                    title="开机免密码全屏启动 CoraOS"
                    checked={prefs.openAtLogin}
                    onToggle={() => {
                      const next = !prefs.openAtLogin;
                      setPrefs({ openAtLogin: next });
                      toast(next ? "已开启开机自启动" : "已关闭开机自启动");
                    }}
                  />
                )}
                <TVCycleRow
                  icon={<Sparkles />}
                  title="启动直达应用"
                  options={startupAppOptions}
                  value={prefs.startupAppId}
                  onChange={(v) => setPrefs({ startupAppId: v })}
                />
                <TVCycleRow
                  icon={<Clock />}
                  title="闲置自动休眠"
                  options={autoSleepOptions}
                  value={prefs.autoSleepMinutes}
                  onChange={(v) => setPrefs({ autoSleepMinutes: v })}
                />
                {!isKioskSession && (
                  <>
                    <TVListRow
                      icon={<Monitor />}
                      title="切换全屏 / 窗口模式"
                      onSelect={() => void handlePower("fullscreen")}
                    />
                    <TVListRow
                      icon={<LogOut />}
                      title="退出 CoraOS 返回桌面"
                      subtitle="关闭大屏界面并回到系统桌面"
                      onSelect={() => void handlePower("quit")}
                    />
                  </>
                )}
                {hostRole === "nas-overlay" ? (
                  <TVListRow
                    icon={<Power />}
                    title="进入息屏待机（保持 NAS 后台运行）"
                    subtitle="仅关闭电视前端画面，不挂起 NAS 后台存储服务"
                    onSelect={() => {
                      triggerScreensaverNow();
                      toast("已进入大屏息屏待机（NAS 后台服务继续运行）");
                    }}
                  />
                ) : (
                  <TVListRow
                    icon={<Power />}
                    title="立即休眠"
                    onSelect={() => void handlePower("sleep")}
                  />
                )}
                {(isStandaloneOs || (status.tvosMode && hostRole !== "nas-overlay")) && (
                  <>
                    <TVListRow
                      tone="destructive"
                      icon={<RotateCcw />}
                      title="重启主机"
                      onSelect={() => setConfirmPower("reboot")}
                    />
                    <TVListRow
                      tone="destructive"
                      icon={<Power />}
                      title="关闭电源"
                      onSelect={() => setConfirmPower("poweroff")}
                    />
                  </>
                )}
              </TVSection>

              {/* 桌面版才展示缺失运行组件补齐；独立 TVOS 固件内置，不再刷屏 */}
              {!isStandaloneOs && deps.length > 0 && (
                <TVSection
                  title="运行依赖组件"
                  footer="安装软件或首次启动时会自动检测；如缺失可一键补齐。"
                >
                  {deps.some((d) => !d.installed && d.canAutoInstall) && (
                    <TVListRow
                      tone="primary"
                      icon={<ArrowUpCircle />}
                      title={
                        installingDepId === "all_missing"
                          ? "正在后台自动安装全部缺失组件…"
                          : "一键安装全部缺失组件"
                      }
                      subtitle={`当前缺失 ${deps.filter((d) => !d.installed).length} 项组件`}
                      value={installingDepId === "all_missing" ? "安装中" : "全部补齐"}
                      disabled={!!installingDepId}
                      onSelect={() => void handleInstallDep("all_missing")}
                    />
                  )}
                  {deps.map((dep) => (
                    <TVListRow
                      key={dep.id}
                      icon={<Cpu />}
                      title={dep.name}
                      subtitle={dep.installed ? dep.version || "已就绪" : dep.description}
                      checked={dep.installed}
                      value={
                        dep.installed
                          ? "已就绪"
                          : installingDepId === dep.id
                            ? "安装中…"
                            : dep.canAutoInstall
                              ? "点击安装"
                              : "未安装"
                      }
                      disabled={!!installingDepId}
                      onSelect={() => {
                        if (dep.installed) {
                          toast(`${dep.name} 已就绪`);
                        } else if (dep.canAutoInstall) {
                          void handleInstallDep(dep.id);
                        } else {
                          toast(`请按提示安装：${dep.installHint}`);
                        }
                      }}
                    />
                  ))}
                </TVSection>
              )}

              <TVSection
                title="设备标识、远程调试与维护"
                footer={
                  status.osAdmin?.isStandaloneOs
                    ? "恢复出厂设置仅清空个人数据与配置，不会破坏系统分区。"
                    : "支持通过手机扫码实时查看系统运行诊断日志。"
                }
              >
                {status.osAdmin?.isStandaloneOs && (
                  <>
                    <TVTextField
                      layout="inline"
                      icon={<Tv />}
                      label="设备主机名 (.local 局域网名)"
                      value={hostnameDraft}
                      onChange={setHostnameDraft}
                      placeholder="coraos"
                    />
                    <TVListRow
                      icon={<Check />}
                      title="保存设备主机名"
                      subtitle={`当前局域网地址：http://${status.osAdmin.hostname}.local:8765`}
                      value={status.osAdmin.hostname}
                      disabled={busy}
                      onSelect={() => void handleOsAdminAction("set_hostname", hostnameDraft.trim())}
                    />
                    <TVToggleRow
                      icon={<Sliders />}
                      title="远程调试终端 (SSH / Web)"
                      subtitle={
                        status.osAdmin.sshEnabled
                          ? `SSH: ssh tvos@${status.osAdmin.ipAddress || `${status.osAdmin.hostname}.local`} · 网页终端: http://${status.osAdmin.ipAddress || `${status.osAdmin.hostname}.local`}:7681`
                          : "开启后可通过局域网 SSH 或浏览器 7681 端口远程排查问题"
                      }
                      checked={status.osAdmin.sshEnabled}
                      disabled={busy}
                      onToggle={() =>
                        void handleOsAdminAction("set_ssh", status.osAdmin?.sshEnabled ? "off" : "on")
                      }
                    />
                  </>
                )}
                <TVListRow
                  icon={<FileText />}
                  title="系统运行诊断日志"
                  subtitle="支持手机扫码实时查看系统与媒体服务日志"
                  value="查看日志"
                  chevron
                  onSelect={() => void handleOpenLogs()}
                />
                {status.osAdmin?.isStandaloneOs && (
                  <TVListRow
                    tone="destructive"
                    icon={<Trash2 />}
                    title="抹掉所有内容和设置（恢复出厂设置）"
                    subtitle="清空个人配置、Wi-Fi、蓝牙与缓存，重启后进入首次开箱引导"
                    chevron
                    disabled={busy}
                    onSelect={() => setFactoryResetOpen(true)}
                  />
                )}
              </TVSection>
            </>
          )}
        </FocusGroup>
      </TVScrollView>

      {/* ==================== 蓝牙设备操作弹窗 ==================== */}
      <Sheet
        id="bt-device-sheet"
        open={!!btActionTarget}
        onClose={() => setBtActionTarget(null)}
        title={btActionTarget?.name || btActionTarget?.mac || "蓝牙设备"}
        subtitle={`${btActionTarget?.mac || ""} · ${btActionTarget?.connected ? "当前已连接" : "当前未连接"}`}
      >
        {btActionTarget && (
          <FocusGroup id="bt-device-btns" className="settings-btn-row" style={{ paddingBottom: "var(--s-4)" }}>
            <TVButton
              autoFocus
              icon={<Bluetooth />}
              onSelect={() => {
                const target = btActionTarget;
                setBtActionTarget(null);
                void handlePairBluetooth(target.mac, target.connected ? "disconnect" : "connect");
              }}
            >
              {btActionTarget.connected ? "断开连接" : "连接设备"}
            </TVButton>
            <TVButton
              icon={<Trash2 />}
              onSelect={() => {
                const target = btActionTarget;
                setBtActionTarget(null);
                void handlePairBluetooth(target.mac, "unpair");
              }}
            >
              忽略此设备
            </TVButton>
            <TVButton onSelect={() => setBtActionTarget(null)}>取消</TVButton>
          </FocusGroup>
        )}
      </Sheet>

      {/* ==================== AI 模型预设选择器弹窗 ==================== */}
      <Sheet
        id="ai-preset-sheet"
        open={aiPresetOpen}
        onClose={() => setAiPresetOpen(false)}
        title="选择大模型服务预设"
        subtitle="选定预设后将自动填充官方接口地址与推荐模型"
      >
        <TVScrollView className="tvos-picker-list">
          <FocusGroup id="ai-preset-list">
            <TVSection>
              {AI_PRESETS.map((preset) => {
                const selected = preset.baseURL === aiBaseURL.trim() && preset.model === aiModel.trim();
                return (
                  <TVListRow
                    key={preset.id}
                    autoFocus={selected}
                    title={preset.label}
                    subtitle={`${preset.model} · ${preset.baseURL}`}
                    checked={selected}
                    onSelect={() => {
                      setAiProvider(preset.provider);
                      setAiBaseURL(preset.baseURL);
                      setAiModel(preset.model);
                      setAiPresetOpen(false);
                      toast(`已切换模型预设：${preset.label}`);
                    }}
                  />
                );
              })}
            </TVSection>
          </FocusGroup>
        </TVScrollView>
      </Sheet>

      {/* ==================== 分辨率与刷新率选择器弹窗 ==================== */}
      <Sheet
        id="display-mode-sheet"
        open={displayModeOpen}
        onClose={() => setDisplayModeOpen(false)}
        title="分辨率与刷新率"
        subtitle="推荐选择原生分辨率 60Hz，电影播放时将自动匹配 24p"
      >
        <TVScrollView className="tvos-picker-list">
          <FocusGroup id="display-mode-list">
            <TVSection>
              {displayModes.slice(0, 16).map((m) => (
                <TVListRow
                  key={m.id}
                  autoFocus={m.active}
                  title={m.label}
                  checked={m.active}
                  onSelect={() => {
                    setDisplayModeOpen(false);
                    void handleSetDisplayMode(m);
                  }}
                />
              ))}
            </TVSection>
          </FocusGroup>
        </TVScrollView>
      </Sheet>

      {/* ==================== Wi-Fi 密码弹窗 ==================== */}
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
          <FocusGroup id="wifi-pwd-fields" className="settings-wifi-form">
            <TVTextField
              label="Wi-Fi 密码"
              type="password"
              value={wifiPwd}
              onChange={setWifiPwd}
              placeholder="请输入 Wi-Fi 密码"
              autoFocus
              onSubmit={() => void handleConnectWifi()}
            />
          </FocusGroup>
          <FocusGroup id="wifi-pwd-btns" className="settings-btn-row">
            <TVButton onSelect={() => void handleConnectWifi()}>{busy ? "连接中…" : "确认连接"}</TVButton>
            <TVButton onSelect={() => setWifiTarget(null)}>取消</TVButton>
          </FocusGroup>
        </div>
      </Sheet>

      {/* ==================== SMB 挂载弹窗 ==================== */}
      <Sheet
        id="smb-mount-sheet"
        open={smbOpen}
        onClose={() => setSmbOpen(false)}
        title="挂载 SMB 局域网共享"
        subtitle="支持 Mac / Windows / Linux 免管理员挂载并自动加入 NAS 影院"
      >
        <div className="settings-wifi-form">
          <FocusGroup id="smb-mount-fields" className="settings-wifi-form">
            <TVTextField
              label="SMB 共享地址"
              value={smbUrl}
              onChange={setSmbUrl}
              placeholder="smb://192.168.1.10/Media"
              autoFocus
            />
            <TVTextField label="用户名（游客留空）" value={smbUser} onChange={setSmbUser} placeholder="选填" />
            <TVTextField
              label="密码（游客留空）"
              type="password"
              value={smbPass}
              onChange={setSmbPass}
              placeholder="选填"
              onSubmit={() => void handleMountSmb()}
            />
          </FocusGroup>
          <FocusGroup id="smb-mount-btns" className="settings-btn-row">
            <TVButton onSelect={() => void handleMountSmb()}>{busy ? "挂载中…" : "挂载并加入影院"}</TVButton>
            <TVButton onSelect={() => setSmbOpen(false)}>取消</TVButton>
          </FocusGroup>
        </div>
      </Sheet>

      {/* ==================== 运行日志 + 手机扫码看日志弹窗 ==================== */}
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
              <QRCodeSVG value={`${status.serverURL || window.location.origin}/api/system/logs?format=html`} className="settings-qr-svg" />
            </div>
            <div className="settings-qr-info">
              <div className="t-callout">手机扫码查看完整诊断日志</div>
              <div className="t-footnote t-secondary">{status.serverURL || window.location.origin}/api/system/logs?format=html</div>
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

      {/* ==================== 重启 / 关机二次确认弹窗 ==================== */}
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

      {/* ==================== 外接磁盘管理（加入影院 / 安全弹出） ==================== */}
      <Sheet
        id="drive-action-sheet"
        open={!!driveActionTarget}
        onClose={() => setDriveActionTarget(null)}
        title={driveActionTarget?.name || "外接存储设备"}
        subtitle={
          driveActionTarget?.totalBytes
            ? `${driveActionTarget.path} · 可用 ${formatBytes(driveActionTarget.freeBytes)} / 共 ${formatBytes(driveActionTarget.totalBytes)}`
            : driveActionTarget?.path
        }
      >
        <FocusGroup id="drive-action-btns" className="settings-btn-row" style={{ paddingBottom: "var(--s-4)" }}>
          <TVButton
            autoFocus
            variant="solid"
            icon={<FolderPlus />}
            onSelect={() => {
              const target = driveActionTarget;
              setDriveActionTarget(null);
              if (target) void handleAddDrive(target);
            }}
          >
            加入 NAS 影院
          </TVButton>
          <TVButton
            variant="glass"
            icon={<HardDrive />}
            onSelect={() => {
              const target = driveActionTarget;
              setDriveActionTarget(null);
              if (target) void handleEjectDrive(target);
            }}
          >
            安全弹出磁盘
          </TVButton>
          <TVButton variant="plain" onSelect={() => setDriveActionTarget(null)}>
            取消
          </TVButton>
        </FocusGroup>
      </Sheet>

      {/* ==================== 恢复出厂设置二次高危确认弹窗 ==================== */}
      <Sheet
        id="confirm-factory-reset"
        open={factoryResetOpen}
        onClose={() => setFactoryResetOpen(false)}
        title="确认抹掉所有数据并恢复出厂设置？"
        subtitle="将清除 /data 中的账号登录态、Wi-Fi 密码、蓝牙配对与本地应用数据并自动重启（保留系统槽位）"
      >
        <FocusGroup id="confirm-factory-btns" className="settings-btn-row" style={{ paddingBottom: "var(--s-4)" }}>
          <TVButton
            autoFocus
            variant="solid"
            icon={<Trash2 />}
            onSelect={() => {
              setFactoryResetOpen(false);
              void handleOsAdminAction("factory_reset");
            }}
          >
            确认抹掉并重启
          </TVButton>
          <TVButton variant="plain" onSelect={() => setFactoryResetOpen(false)}>
            取消
          </TVButton>
        </FocusGroup>
      </Sheet>

      {/* ==================== 系统语言选择器弹窗 ==================== */}
      <Sheet
        id="settings-language-sheet"
        open={languageOpen}
        onClose={() => setLanguageOpen(false)}
        title={t("settings.langPickerTitle")}
        subtitle={t("settings.langPickerSub")}
      >
        <TVScrollView className="tvos-picker-list">
          <FocusGroup id="settings-language-list">
            <TVSection>
              {LANGUAGE_CYCLE_ORDER.map((langCode: SystemLocaleSetting, idx) => {
                const selected = languageSetting === langCode;
                const desc = langCode === "auto" ? null : LOCALE_DESCRIPTORS[langCode];
                const title =
                  langCode === "auto"
                    ? t("settings.langAutoLabel", { resolved: localeInfo.nativeName })
                    : `${desc?.nativeName} (${desc?.englishName})`;
                return (
                  <TVListRow
                    key={langCode}
                    autoFocus={selected || idx === 0}
                    icon={<Languages />}
                    title={title}
                    subtitle={langCode === "auto" ? `auto · ${locale}` : langCode}
                    checked={selected}
                    onSelect={() => {
                      setLanguage(langCode);
                      setLanguageOpen(false);
                      toast(t("settings.langChangedToast", { name: desc?.nativeName || localeInfo.nativeName }));
                    }}
                  />
                );
              })}
            </TVSection>
          </FocusGroup>
        </TVScrollView>
      </Sheet>

      {/* ==================== CoraOS Pro 授权码激活弹窗 ==================== */}
      <Sheet
        id="settings-pro-license-sheet"
        open={proModalOpen}
        onClose={() => setProModalOpen(false)}
        title={t("settings.proModalTitle")}
        subtitle={t("settings.proModalSub")}
      >
        <div className="settings-wifi-form">
          <FocusGroup id="pro-license-fields" className="settings-wifi-form">
            <TVTextField
              label={t("settings.proModalInputLabel")}
              value={proKeyDraft}
              onChange={(v) => {
                setProKeyDraft(v);
                setProKeyErr(null);
              }}
              placeholder={t("settings.proModalPlaceholder")}
              autoFocus
              onSubmit={() => {
                const res = ent.activateLicenseKey(proKeyDraft);
                if (!res.valid) {
                  setProKeyErr(t("settings.proModalInvalid"));
                  return;
                }
                setProKeyErr(null);
                setProKeyDraft("");
                setProModalOpen(false);
                toast(t("settings.proModalSuccess"));
              }}
            />
          </FocusGroup>
          {proKeyErr && <div className="tvos-inline-note" style={{ color: "#ff6961" }}>{proKeyErr}</div>}
          <FocusGroup id="pro-license-btns" className="settings-btn-row">
            <TVButton
              icon={<KeyRound />}
              onSelect={() => {
                const res = ent.activateLicenseKey(proKeyDraft);
                if (!res.valid) {
                  setProKeyErr(t("settings.proModalInvalid"));
                  return;
                }
                setProKeyErr(null);
                setProKeyDraft("");
                setProModalOpen(false);
                toast(t("settings.proModalSuccess"));
              }}
            >
              {t("settings.proModalActivateBtn")}
            </TVButton>
            {!ent.trialUsed && !ent.isPro && (
              <TVButton
                icon={<Crown />}
                onSelect={() => {
                  const res = ent.startFreeTrial();
                  setProModalOpen(false);
                  toast(res.ok ? t("settings.proTrialStartedToast") : t("settings.proTrialUsedToast"));
                }}
              >
                {t("settings.proStartTrialRow")}
              </TVButton>
            )}
            <TVButton onSelect={() => setProModalOpen(false)}>{t("common.cancel")}</TVButton>
          </FocusGroup>
        </div>
      </Sheet>

      {/* Cora Cloud 官网账号扫码绑定 & 密码登录弹窗 */}
      <Sheet
        id="cloud-login-sheet"
        open={cloudModalOpen}
        title="登录 Cora Cloud 官网账号"
        subtitle="绑定后将自动同步 Pro 授权与官网云端 AI 算力（免填 API Key）"
        onClose={() => {
          setCloudModalOpen(false);
          setPairSession(null);
        }}
      >
        <div className="settings-sheet-body">
          <FocusGroup id="cloud-mode-switch" className="settings-btn-row">
            <TVButton
              autoFocus
              icon={<Sparkles />}
              onSelect={() => void openCloudModal("qr")}
            >
              {cloudLoginMode === "qr" ? "● 扫码快速绑定（推荐）" : "扫码快速绑定"}
            </TVButton>
            <TVButton
              icon={<KeyRound />}
              onSelect={() => {
                setCloudLoginMode("password");
                setCloudErr(null);
              }}
            >
              {cloudLoginMode === "password" ? "● 邮箱密码登录" : "邮箱密码登录"}
            </TVButton>
          </FocusGroup>

          {cloudLoginMode === "qr" ? (
            <div className="tvos-qr-card" style={{ marginTop: 12 }}>
              <div className="tvos-qr-frame">
                {pairSession?.verificationUrl ? (
                  <QRCodeSVG value={pairSession.verificationUrl} />
                ) : (
                  <div style={{ width: 188, height: 188, display: "flex", alignItems: "center", justifyContent: "center", color: "#444" }}>
                    {cloudBusy ? "生成中…" : "点击下方刷新"}
                  </div>
                )}
              </div>
              <div className="tvos-qr-info">
                <div className="tvos-qr-label">
                  {pairSession?.userCode ? `配对码：${pairSession.userCode}` : "正在连接 Cora Cloud…"}
                </div>
                <div className="tvos-qr-sub">
                  用手机扫描左侧二维码，或在官网「绑定电视」页面输入上方 6 位配对码并确认。
                </div>
                {pairSession?.verificationUrl && (
                  <div className="tvos-qr-url">{pairSession.verificationUrl}</div>
                )}
              </div>
            </div>
          ) : (
            <FocusGroup id="cloud-pwd-fields" style={{ display: "flex", flexDirection: "column", gap: 10, marginTop: 12 }}>
              <TVTextField
                layout="inline"
                icon={<User />}
                label="官网邮箱"
                value={cloudEmail}
                onChange={setCloudEmail}
                placeholder="name@example.com"
              />
              <TVTextField
                layout="inline"
                icon={<Lock />}
                label="登录密码"
                type="password"
                value={cloudPwd}
                onChange={setCloudPwd}
                placeholder="输入官网密码"
              />
            </FocusGroup>
          )}

          {cloudErr && <div className="tvos-inline-note" style={{ color: "#ff6961", marginTop: 8 }}>{cloudErr}</div>}

          <FocusGroup id="cloud-action-btns" className="settings-btn-row" style={{ marginTop: 14 }}>
            {cloudLoginMode === "qr" ? (
              <TVButton
                icon={<RefreshCw />}
                onSelect={() => void openCloudModal("qr")}
              >
                {cloudBusy ? "生成中…" : "刷新二维码"}
              </TVButton>
            ) : (
              <TVButton
                icon={<Check />}
                onSelect={() => {
                  if (cloudBusy) return;
                  setCloudBusy(true);
                  setCloudErr(null);
                  void NativeBridge.cloud
                    .login({ email: cloudEmail, password: cloudPwd, cloudUrl: cloudUrlDraft })
                    .then(async (res) => {
                      if (!res.ok || !res.status) {
                        setCloudErr(res.error || "登录失败");
                        return;
                      }
                      await applyProvisionedCloud(res.status);
                      setCloudModalOpen(false);
                      setCloudPwd("");
                      toast(
                        res.status.licenseKey
                          ? "登录成功！已自动激活 Pro 并接入云端 AI"
                          : "登录成功！已自动接入云端 AI 算力"
                      );
                    })
                    .finally(() => setCloudBusy(false));
                }}
              >
                {cloudBusy ? "登录中…" : "立即登录并配置 AI"}
              </TVButton>
            )}
            <TVButton
              onSelect={() => {
                setCloudModalOpen(false);
                setPairSession(null);
              }}
            >
              {t("common.cancel")}
            </TVButton>
          </FocusGroup>
        </div>
      </Sheet>
    </div>
  );
};

/* ============================================================================
 * Apple tvOS 原生控件原语组件
 * ============================================================================ */

const SidebarNavRow: React.FC<{
  active: boolean;
  autoFocus?: boolean;
  label: string;
  sub: string;
  badgeClass: string;
  icon: React.ReactNode;
  onFocus: () => void;
  onSelect: () => void;
}> = ({ active, autoFocus, label, sub, badgeClass, icon, onFocus, onSelect }) => {
  const { ref, focused, focusSelf } = useFocusable<HTMLButtonElement>({
    autoFocus,
    aiLabel: label,
    onFocus,
    onSelect
  });

  return (
    <button
      ref={ref}
      type="button"
      className={`focusable tvos-nav-item ${active ? "is-active" : ""} ${focused ? "is-focused" : ""}`}
      onMouseMove={() => !focused && focusSelf()}
      onClick={onSelect}
    >
      <span className={`tvos-nav-badge ${badgeClass}`}>{icon}</span>
      <span className="tvos-nav-text">
        <span className="tvos-nav-label">{label}</span>
        <span className="tvos-nav-sub">{sub}</span>
      </span>
      <ChevronRight className="tvos-nav-chevron" />
    </button>
  );
};

const StepperBtn: React.FC<{
  label: string;
  aiLabel: string;
  isValue?: boolean;
  onSelect: () => void;
}> = ({ label, aiLabel, isValue, onSelect }) => {
  const { ref, focused, focusSelf } = useFocusable<HTMLButtonElement>({
    aiLabel,
    onSelect: () => {
      NativeBridge.sound("select");
      onSelect();
    }
  });
  return (
    <button
      ref={ref}
      type="button"
      className={`focusable tvos-stepper-btn ${isValue ? "is-value" : ""} ${focused ? "is-focused" : ""}`}
      onMouseMove={() => !focused && focusSelf()}
      onClick={() => {
        NativeBridge.sound("select");
        onSelect();
      }}
    >
      {label}
    </button>
  );
};

const SettingsStepperRow: React.FC<{
  id: string;
  title: string;
  subtitle?: string;
  icon?: React.ReactNode;
  valueText: string;
  onStep: (dir: -1 | 1) => void;
  onReset: () => void;
}> = ({ id, title, subtitle, icon, valueText, onStep, onReset }) => (
  <div className="tv-row tvos-stepper-row">
    <span className="tv-row-left">
      {icon && <span className="tv-row-icon">{icon}</span>}
      <span className="tv-row-text">
        <span className="tv-row-title">{title}</span>
        {subtitle && <span className="tv-row-sub">{subtitle}</span>}
      </span>
    </span>
    <span className="tv-row-right">
      <FocusGroup id={id} className="tvos-stepper-controls">
        <StepperBtn label="−" aiLabel={`${title} 减小`} onSelect={() => onStep(-1)} />
        <StepperBtn label={valueText} aiLabel={`${title} 重置或静音 (${valueText})`} isValue onSelect={onReset} />
        <StepperBtn label="+" aiLabel={`${title} 增大`} onSelect={() => onStep(1)} />
      </FocusGroup>
    </span>
  </div>
);

const MIMO_VOICES = [
  { value: "冰糖", label: "冰糖" },
  { value: "茉莉", label: "茉莉" },
  { value: "苏打", label: "苏打" },
  { value: "白桦", label: "白桦" }
];
const DOUBAO_VOICES: Array<{ value: string; label: string }> = [
  { value: "zh_female_shuangkuaisisi_moon_bigtts", label: "爽快思思" },
  { value: "zh_female_wanwanxiaohe_moon_bigtts", label: "湾湾小何" },
  { value: "zh_male_wennuanahu_moon_bigtts", label: "温暖阿虎" },
  { value: "zh_female_roumeinvyou_emo_v2_mars_bigtts", label: "柔美女友" }
];
const WATCH_ALONG_OPTIONS = [
  { value: 3, label: "每 3 分钟" },
  { value: 6, label: "每 6 分钟" },
  { value: 10, label: "每 10 分钟" }
];
const TTS_PROVIDER_OPTIONS: Array<{ value: TTSProvider; label: string }> = [
  { value: "off", label: "仅文字" },
  { value: "cloud", label: "Cora Cloud 云端" },
  { value: "mimo", label: "小米 MiMo" },
  { value: "doubao", label: "豆包语音" }
];

/** Cora 电视伴侣：Apple tvOS 分组设置区块 */
const CompanionSettingsCard: React.FC<{ toast: (msg: string) => void; syncTick?: number }> = ({
  toast,
  syncTick = 0
}) => {
  const [cfg, setCfg] = useState<CompanionConfigSnapshot | null>(null);
  const [mimoKey, setMimoKey] = useState("");
  const [mimoVoice, setMimoVoice] = useState("冰糖");
  const [mimoStyle, setMimoStyle] = useState("");
  const [doubaoAppId, setDoubaoAppId] = useState("");
  const [doubaoToken, setDoubaoToken] = useState("");
  const [doubaoVoice, setDoubaoVoice] = useState(DOUBAO_VOICES[0].value);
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
  }, [syncTick]);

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
    <>
      <TVSection
        title="Cora 电视伴侣"
        footer="流体光灵常驻桌面，眼神跟随焦点；选片犹豫、暂停与每日问候时轻声互动，正片全屏时默认隐身。"
      >
        <TVToggleRow
          icon={<Sparkles />}
          title="启用 Cora 流体光灵伴侣"
          checked={cfg.enabled}
          onToggle={() => void patch({ enabled: !cfg.enabled })}
        />
        <TVToggleRow
          icon={<Activity />}
          title="空隙轻声搭话"
          checked={cfg.proactive}
          onToggle={() => void patch({ proactive: !cfg.proactive })}
        />
        <TVToggleRow
          icon={<Eye />}
          title="暂停时轻量探头提醒"
          checked={cfg.pausePeek}
          onToggle={() => void patch({ pausePeek: !cfg.pausePeek })}
        />
        <TVToggleRow
          icon={<Tv />}
          title="一起看陪看模式"
          checked={cfg.watchAlong}
          onToggle={() =>
            void patch({ watchAlong: !cfg.watchAlong }, cfg.watchAlong ? "已关闭陪看模式" : "陪看模式已开启")
          }
        />
        {cfg.watchAlong && (
          <TVCycleRow
            icon={<Clock />}
            title="陪看轻聊间隔"
            options={WATCH_ALONG_OPTIONS}
            value={cfg.watchAlongIntervalMin}
            onChange={(m) => void patch({ watchAlongIntervalMin: m })}
          />
        )}
      </TVSection>

      <TVSection title="语音合成与大模型音色">
        <TVCycleRow
          icon={<Volume2 />}
          title="语音合成引擎"
          options={TTS_PROVIDER_OPTIONS}
          value={provider}
          onChange={(v) => void patch({ ttsProvider: v })}
        />
        {provider !== "off" && (
          <TVToggleRow
            icon={<Volume2 />}
            title="问答回复语音朗读"
            checked={cfg.speakReplies}
            onToggle={() => void patch({ speakReplies: !cfg.speakReplies })}
          />
        )}
        {provider === "cloud" && (
          <TVListRow
            icon={<Globe />}
            title={cfg.cloud?.hasApiKey ? "Cora Cloud 高可用语音网关已就绪" : "尚未登录 Cora Cloud 官网账号"}
            subtitle={
              cfg.cloud?.hasApiKey
                ? `${cfg.cloud.baseURL} · 支持云端多TTS自动切换与本地备选降级`
                : "在上方绑定官网账号后自动下发云端语音合成能力，无需填写任何 Key"
            }
            value={cfg.cloud?.hasApiKey ? "已免配连通" : "待绑定"}
            checked={Boolean(cfg.cloud?.hasApiKey)}
            onSelect={() => {
              toast(
                cfg.cloud?.hasApiKey
                  ? "Cora Cloud 云端语音网关已连通，可直接点击下方「合成试听」"
                  : "请点击上方「扫码或登录 Cora Cloud 官网账号」完成绑定"
              );
            }}
          />
        )}
        {provider === "mimo" && (
          <>
            <TVTextField
              layout="inline"
              icon={<Lock />}
              label="MiMo API Key"
              type="password"
              value={mimoKey}
              onChange={setMimoKey}
              placeholder={cfg.mimo.hasApiKey ? `保留已配置 (${cfg.mimo.maskedApiKey})` : "platform.xiaomimimo.com"}
            />
            <TVCycleRow
              icon={<Sparkles />}
              title="MiMo 音色选择"
              options={MIMO_VOICES}
              value={mimoVoice}
              onChange={setMimoVoice}
            />
            <TVTextField
              layout="inline"
              icon={<Sliders />}
              label="说话风格"
              value={mimoStyle}
              onChange={setMimoStyle}
              placeholder="例如：温柔邻家、轻快活泼"
            />
          </>
        )}
        {provider === "doubao" && (
          <>
            <TVTextField
              layout="inline"
              icon={<Cpu />}
              label="火山引擎 AppID"
              value={doubaoAppId}
              onChange={setDoubaoAppId}
              placeholder="控制台应用 ID"
            />
            <TVTextField
              layout="inline"
              icon={<Lock />}
              label="Access Token"
              type="password"
              value={doubaoToken}
              onChange={setDoubaoToken}
              placeholder={
                cfg.doubao.hasAccessToken ? `保留已配置 (${cfg.doubao.maskedAccessToken})` : "控制台 Access Token"
              }
            />
            <TVCycleRow
              icon={<Sparkles />}
              title="常用推荐音色"
              options={DOUBAO_VOICES}
              value={doubaoVoice}
              onChange={setDoubaoVoice}
            />
            <TVTextField
              layout="inline"
              icon={<Sliders />}
              label="自定义 voice_type"
              value={doubaoVoice}
              onChange={setDoubaoVoice}
            />
          </>
        )}
        {provider !== "off" && (
          <>
            <TVListRow
              tone="primary"
              icon={<Check />}
              title="保存语音音色配置"
              onSelect={() => void saveVoice()}
            />
            <TVListRow
              icon={<Volume2 />}
              title="合成试听 Cora 声音"
              value={msg || "点击试听"}
              onSelect={() => void preview()}
            />
          </>
        )}
        <TVListRow
          tone="destructive"
          icon={<Trash2 />}
          title="清空伴侣观看与偏好记忆"
          onSelect={() => void NativeBridge.companion.forgetMemory().then(() => toast("Cora 已忘记当前成员的观看与偏好记忆"))}
        />
      </TVSection>
    </>
  );
};

export default TVSettingsApp;
