import { app, BrowserWindow, dialog, ipcMain, nativeImage, safeStorage, screen, session, shell } from "electron";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { AIConfigStore, type StoredAIConfig } from "./ai/aiConfig";
import { CoraAgentRuntime, type ScreenCaptureResult } from "./ai/coraAgent";
import { CompanionEngine, type CompanionTrigger } from "./ai/companion";
import { CompanionConfigStore, type TTSProvider } from "./ai/companionConfig";
import { CompanionMemory } from "./ai/companionMemory";
import { synthesizeSpeech } from "./ai/tts";
import { ChannelViewManager } from "./channelViewManager";
import { CastSessionCoordinator } from "./casting/castCoordinator";
import { DlnaRenderer } from "./casting/dlnaRenderer";
import { UxPlayManager } from "./casting/uxplayManager";
import { DrmKernelEngine } from "./player/drmKernelEngine";
import { parseNativePlayerOpenOptions, PlayerCoordinator } from "./player/playerCoordinator";
import { LocalControlServer } from "./server/controlServer";
import { AerialCacheManager } from "./system/aerialCache";
import { CecBridge } from "./system/cecBridge";
import { CoraCloudClient } from "./cloud/coraCloudClient";
import { DepsManager } from "./system/depsManager";
import { DisplayBridge } from "./system/displayBridge";
import { createHostSafeStorage } from "./system/hostSafeStorage";
import { computeDisplayAudioCapabilities, detectCoraHostRole, OSBridge } from "./system/osBridge";
import { applyOtaUpdate, checkOtaUpdate, getOtaProgress, readClientPackageVersion } from "./system/otaUpdater";
import {
  detectLowPowerLinuxGpu,
  detectMemoryProfile,
  detectVirtualMachine,
  isLowFxGraphicsMode,
  setHostFetchImpl
} from "./system/runtimeEnv";
import { sysLog } from "./system/systemLogger";
import { testAIConnection } from "./ai/llmClient";
import {
  createEmptyPlayerTelemetry,
  DEFAULT_CHANNELS,
  type ConnectedPlayerInfo,
  type NativeAudioFilterOptions,
  type NativeSubtitleOption,
  type OpenPlayerOptions,
  type PlayerTelemetry,
  type RemoteCommand,
  type ServerStateSnapshot,
  type StreamingChannel,
  type TextInputSession,
  type TVSceneMode
} from "./types";

const isTVOS = process.argv.includes("--tvos") || process.env.CORA_TVOS === "1" || process.env.MACTV_TVOS === "1";

function locateProjectRoot(): string {
  const envRoot = process.env.CORA_ROOT || process.env.MACTV_ROOT;
  if (envRoot && fs.existsSync(path.join(envRoot, "TVWebUI"))) {
    return envRoot;
  }
  if (app.isPackaged && process.resourcesPath && fs.existsSync(path.join(process.resourcesPath, "RemoteWeb"))) {
    return process.resourcesPath;
  }
  const candidates = [
    path.resolve(__dirname, "..", ".."),
    path.resolve(process.cwd(), ".."),
    process.cwd()
  ];
  for (const c of candidates) {
    if (fs.existsSync(path.join(c, "RemoteWeb")) && fs.existsSync(path.join(c, "Adapters"))) {
      return c;
    }
  }
  return path.resolve(__dirname, "..", "..");
}

function loadLocalDotEnv(rootDir: string): void {
  const envFile = path.join(rootDir, ".env");
  if (!fs.existsSync(envFile)) return;
  try {
    const lines = fs.readFileSync(envFile, "utf8").split(/\r?\n/);
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#")) continue;
      const eq = line.indexOf("=");
      if (eq <= 0) continue;
      const key = line.slice(0, eq).trim().replace(/^export\s+/, "");
      let val = line.slice(eq + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      if (key && process.env[key] === undefined) {
        process.env[key] = val;
      }
    }
  } catch {
    /* ignore unreadable .env */
  }
}

loadLocalDotEnv(locateProjectRoot());

class CrossHostApp {
  private readonly projectRoot = locateProjectRoot();
  private mainWindow: BrowserWindow | null = null;
  private channelMgr: ChannelViewManager | null = null;
  private controlServer!: LocalControlServer;
  private aiConfigStore!: AIConfigStore;
  private coraAgent!: CoraAgentRuntime;
  private companionConfig!: CompanionConfigStore;
  private companionMemory!: CompanionMemory;
  private companion!: CompanionEngine;
  private aiHudVisible = false;
  private uiRpcPending = new Map<string, { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();
  private player = new PlayerCoordinator(this.projectRoot);
  private drmPlayer = new DrmKernelEngine(path.join(__dirname, "preload-drm-kernel.js"));
  private osBridge = new OSBridge();
  private cecBridge = new CecBridge();
  private displayBridge!: DisplayBridge;
  private depsManager!: DepsManager;
  private cloudClient!: CoraCloudClient;
  private aerialCache!: AerialCacheManager;
  private dlnaRenderer!: DlnaRenderer;
  private uxplayManager!: UxPlayManager;
  private aerialIdleTimer: ReturnType<typeof setInterval> | null = null;
  private castCoordinator!: CastSessionCoordinator;
  private isAirplayMirroring = false;

  private scene: TVSceneMode = "launcher";
  private gamepadLayout: "classic" | "fps" = "classic";
  private activeGameId: string | null = null;
  private activeAppName = "CoraOS 桌面";
  private channels: StreamingChannel[] = DEFAULT_CHANNELS;
  private playerTelemetry: PlayerTelemetry = createEmptyPlayerTelemetry();
  private syncedWebDAVServers: Array<{ id: string; name: string; baseURL: string; username: string }> = [];
  private connectedPlayers: ConnectedPlayerInfo[] = [];
  private volume = 50;
  private isMuted = false;
  private systemPrefs: Record<string, unknown> = {};
  private memoryWatchdogTimer: ReturnType<typeof setInterval> | null = null;
  private lastLowMemNotifyAt = 0;
  private textInputState: TextInputSession | null = null;

  public async bootstrap() {
    const userDataDir = path.join(app.getPath("userData"), "CoraOS");
    const legacyDir = path.join(app.getPath("userData"), "MacTV");
    fs.mkdirSync(userDataDir, { recursive: true });
    for (const file of ["nas_store.json", "system_prefs.json", "audio_settings.json", "custom_games.json"]) {
      const dst = path.join(userDataDir, file);
      const src = path.join(legacyDir, file);
      if (!fs.existsSync(dst) && fs.existsSync(src)) {
        try { fs.copyFileSync(src, dst); } catch { /* ignore */ }
      }
    }

    this.displayBridge = new DisplayBridge(path.join(userDataDir, "bin"));
    this.depsManager = new DepsManager(this.projectRoot, () => {
      this.player.refreshBinaries();
      this.uxplayManager?.refreshBinary();
      if (this.systemPrefs.airplayEnabled !== false) this.uxplayManager?.start();
      if (!this.cecBridge.supported) this.cecBridge.start();
    });
    this.depsManager.autoBootstrapOnFirstRun(userDataDir);
    const bootMem = detectMemoryProfile();
    sysLog.info(
      "Boot",
      `CoraOS 跨平台宿主启动 (${process.platform}/${process.arch} · 内存档位=${bootMem.tier}/${bootMem.totalMB}MB · 后台池上限=${bootMem.maxSuspendedChannels} · mpv缓存=${bootMem.mpvDemuxerMaxMiB}MiB)`
    );
    const audioSettingsFile = path.join(userDataDir, "audio_settings.json");
    const systemPrefsFile = path.join(userDataDir, "system_prefs.json");
    this.loadPersistedAudioSettings(audioSettingsFile);
    this.loadPersistedSystemPrefs(systemPrefsFile);
    await this.applyProxyFromPrefs();

    const audio = this.osBridge.getSystemAudio();
    this.volume = audio.volume;
    this.isMuted = audio.muted;

    this.aiConfigStore = new AIConfigStore(userDataDir);
    this.companionConfig = new CompanionConfigStore(userDataDir);
    this.companionMemory = new CompanionMemory(userDataDir);

    const userGamesDir = path.join(userDataDir, "Games");
    const userAppsDir = path.join(userDataDir, "Apps");
    fs.mkdirSync(userGamesDir, { recursive: true });
    fs.mkdirSync(userAppsDir, { recursive: true });

    this.controlServer = new LocalControlServer({
      remoteWebRoot: path.join(this.projectRoot, "RemoteWeb"),
      tvWebUIRoot: path.join(this.projectRoot, "TVWebUI", "dist"),
      gamesRoot: path.join(this.projectRoot, "Games"),
      appsRoot: path.join(this.projectRoot, "Apps"),
      extraGamesRoot: userGamesDir,
      extraAppsRoot: userAppsDir,
      userDataDir
    });
    this.controlServer.artworkOptimizer = (buf) => {
      try {
        const img = nativeImage.createFromBuffer(buf);
        if (img.isEmpty()) return null;
        const size = img.getSize();
        const resized = size.width > 1920 ? img.resize({ width: 1920, quality: "good" }) : img;
        const out = resized.toJPEG(82);
        return out.length > 0 && out.length < buf.byteLength ? out : null;
      } catch {
        return null;
      }
    };
    setHostFetchImpl((url, init) => session.defaultSession.fetch(url, init));
    const hostSafeStorage = createHostSafeStorage(safeStorage, userDataDir);
    this.controlServer.pluginHost.setElectronBridge({
      sessionFetch: (url, init) => session.defaultSession.fetch(url, init),
      cookies: {
        get: (filter) => session.defaultSession.cookies.get(filter),
        set: (details) => session.defaultSession.cookies.set(details),
        remove: (url, name) => session.defaultSession.cookies.remove(url, name),
        flushStore: () => session.defaultSession.cookies.flushStore()
      },
      safeStorage: hostSafeStorage
    });
    this.cloudClient = new CoraCloudClient(userDataDir, {
      safeStorage: hostSafeStorage,
      onProvisioned: async (payload) => {
        if (payload.account.licenseKey) {
          this.systemPrefs = { ...this.systemPrefs, licenseKey: payload.account.licenseKey };
          this.savePersistedSystemPrefs(systemPrefsFile);
        }
        this.aiConfigStore.update({
          provider: payload.aiGateway.provider,
          baseURL: payload.aiGateway.baseURL,
          apiKey: payload.aiGateway.apiKey,
          model: payload.aiGateway.model
        });
        const curCompanion = this.companionConfig.getRaw();
        this.companionConfig.update({
          cloud: {
            baseURL: payload.aiGateway.baseURL,
            apiKey: payload.aiGateway.apiKey || payload.cloudToken || ""
          },
          ...(curCompanion.ttsProvider === "off" ? { ttsProvider: "cloud" } : {})
        });
        sysLog.info(
          "Cloud",
          `官网账号已同步 (${payload.account.email} · 方案=${payload.account.proPlan} · AI算力=${payload.account.aiCreditsBalance})`
        );
        this.pushState();
      }
    });
    this.refreshChannels();
    this.controlServer.onAppsChanged = () => {
      this.refreshChannels();
      this.pushState();
    };

    this.coraAgent = new CoraAgentRuntime(this.aiConfigStore, {
      projectRoot: this.projectRoot,
      getSystemStatus: () => this.controlServer.systemHandlers?.getStatus() ?? {},
      getServerSnapshot: () => this.makeSnapshot() as unknown as Record<string, unknown>,
      uiRpc: (method, params) => this.callUIRpc(method, params),
      launchApp: (appId, route, params) => this.launchAnyApp(appId, route, params),
      callChannelTool: (channelId, tool, args) => this.callWebChannelTool(channelId, tool, args),
      getChannelSemantic: () => this.channelMgr?.getSemanticSnapshot() ?? Promise.resolve(null),
      captureScreen: (opts) => this.captureActiveScreen(opts),
      getMemorySummary: () => this.companionMemory.summary(this.activeProfile().id),
      remember: (text) => this.companionMemory.addNote(this.activeProfile().id, text),
      getLocale: () => this.resolveHostLocale(),
      controlPlayer: (action, value) => this.controlAnyPlayer(action, value),
      controlSystem: (action, value) => this.controlHostSystem(action, value),
      onEvent: (ev) => {
        this.mainWindow?.webContents.send("cora:ai-event", ev);
        this.controlServer.broadcastJSON({ type: "ai_event", event: ev });
      }
    });

    this.controlServer.aiHandlers = {
      getConfig: () => this.aiConfigStore.getPublic(),
      saveConfig: (patch) => this.aiConfigStore.update(patch as Partial<StoredAIConfig>),
      testConnection: async (patch) => {
        const cur = this.aiConfigStore.getRaw();
        const merged: StoredAIConfig = {
          ...cur,
          ...(patch as Partial<StoredAIConfig>),
          apiKey: typeof patch.apiKey === "string" && patch.apiKey.trim() ? patch.apiKey.trim() : cur.apiKey
        };
        return await testAIConnection(merged);
      },
      getHistory: () => this.coraAgent.getHistory(),
      clearHistory: () => this.coraAgent.clearHistory(),
      chat: (text, opts) => this.coraAgent.chat(text, opts),
      captureScreen: () => this.captureActiveScreen(),
      callChannelTool: (channelId, tool, args) => this.callWebChannelTool(channelId, tool, args),
      uiRpc: (method, params) => this.callUIRpc(method, params),
      launchApp: (appId, route, params) => this.launchAnyApp(appId, route, params),
      controlPlayer: (action, value) => this.controlAnyPlayer(action, value)
    };

    this.controlServer.stateProvider = () => this.makeSnapshot();

    this.companion = new CompanionEngine(this.aiConfigStore, this.companionConfig, this.companionMemory, {
      getSnapshot: () => ({
        scene: this.scene,
        activeAppName: this.activeAppName,
        activeChannelId: this.channelMgr?.activeChannel?.id ?? null,
        player: {
          title: this.playerTelemetry.title || "",
          currentTime: this.playerTelemetry.currentTime || 0,
          duration: this.playerTelemetry.duration || 0,
          paused: !!this.playerTelemetry.paused
        }
      }),
      getProfile: () => this.activeProfile(),
      getLocale: () => this.resolveHostLocale(),
      isNativeVideoPlaying: () => this.player.mpv.isActive,
      captureScreen: () => this.captureActiveScreen(),
      isBusy: () => this.aiHudVisible || this.coraAgent.getHistory().running,
      emit: (ev) => {
        this.mainWindow?.webContents.send("cora:ai-event", ev);
        this.controlServer.broadcastJSON({ type: "ai_event", event: ev });
        // 原生网页频道会遮住系统壳里的光灵：在频道页内同步浮现迷你光灵气泡
        if (this.channelMgr?.activeChannel) {
          this.channelMgr.showCompanionBubble(ev.text, ev.mood, ev.ttlMs);
        }
      }
    });
    this.companion.start();

    this.controlServer.companionHandlers = {
      getConfig: () => this.companionConfig.getPublic(),
      saveConfig: (patch) => this.companionConfig.update(patch),
      trigger: (trigger, context) => this.companion.trigger(trigger as CompanionTrigger, context),
      say: (text, mood, speak) => this.companion.trigger("say", { text, mood, speak }),
      tts: async (spec) => {
        const cfg = this.companionConfig.getRaw();
        if (spec.purpose === "reply" && !cfg.speakReplies) {
          return { ok: false, skipped: true, error: "未开启回答语音播报" };
        }
        const override =
          spec.provider === "cloud" || spec.provider === "mimo" || spec.provider === "doubao"
            ? (spec.provider as TTSProvider)
            : undefined;
        return synthesizeSpeech(cfg, spec.text, { mood: spec.mood, providerOverride: override });
      },
      getMemory: () => {
        const p = this.activeProfile();
        return { ok: true, profile: p, memory: this.companionMemory.get(p.id), summary: this.companionMemory.summary(p.id) };
      },
      forgetMemory: () => {
        this.companionMemory.forget(this.activeProfile().id);
        return { ok: true };
      }
    };
    this.controlServer.onCommand = (cmd) => this.handleRemoteCommand(cmd);
    this.controlServer.onPlayersChanged = (players) => {
      this.connectedPlayers = players;
      this.pushState();
    };
    this.controlServer.onNetworkChanged = (info) => {
      sysLog.info("Network", `检测到局域网 IP 变化：${info.primaryIP} (${info.lanIPs.join(", ")})`);
      this.dlnaRenderer?.refreshNetwork();
      this.pushState();
      this.mainWindow?.webContents.send("cora:remote-cmd", {
        type: "network_changed",
        stringValue: this.controlServer.serverURLString,
        url: this.controlServer.mdnsURLString
      });
    };
    this.controlServer.systemHandlers = {
      getStatus: (opts) => {
        const systemVersion = readClientPackageVersion(app.getVersion());
        const caps = computeDisplayAudioCapabilities({
          tvosMode: isTVOS,
          platform: process.platform,
          primaryColorDepth: screen.getPrimaryDisplay().colorDepth ?? 24,
          mpvAvailable: this.player.mpv.available
        });
        return {
          platform: process.platform,
          arch: process.arch,
          systemVersion,
          hardware: this.osBridge.getHardwareSpecs(systemVersion),
          deviceId: this.controlServer.deviceId,
        hostname: os.hostname().replace(/\.local$/, ""),
        serverURL: this.controlServer.serverURLString,
        mdnsURL: this.controlServer.mdnsURLString,
        qrURL: this.controlServer.qrURLString,
        lanIPs: this.controlServer.lanIPs,
        tvosMode: isTVOS,
        memoryTier: detectMemoryProfile().tier === "compact" ? "compact" : "standard",
        connectedClients: this.connectedPlayers.length,
        players: this.connectedPlayers,
        mpvAvailable: this.player.mpv.available,
        mpvVersion: this.player.mpv.version,
        ffmpegAvailable: this.player.fallback.available,
        hdrSupported: caps.hdrSupported,
        hdrEnabled: caps.hdrSupported,
        audioPassthroughSupported: caps.audioPassthroughSupported,
        audioPassthrough: this.osBridge.audioPassthrough,
        audioDevice: this.player.mpv.audioDevice,
        passthroughDetail: this.player.mpv.passthroughCapabilitySummary,
        volume: this.volume,
        isMuted: this.isMuted,
        audioDevices: this.player.mpv.available
          ? this.player.mpv.listAudioDevices(Boolean(opts?.refreshAudio))
          : this.osBridge.listAudioDevices(),
        wifi: this.osBridge.getWifiState(),
        bluetooth: this.osBridge.getBluetoothState(),
        cecSupported: this.cecBridge.supported || this.osBridge.isCecAvailable(),
        openAtLogin: this.osBridge.getOpenAtLogin(),
        networkInfo: this.osBridge.getNetworkDiagnostics(),
        apHotspot: this.osBridge.getApHotspotState(),
        osAdmin: this.osBridge.getTvosAdminStatus(),
        dlna: this.dlnaRenderer?.getStatus(),
        airplay: this.uxplayManager?.getStatus(),
        storage: this.controlServer.getStorageStats(),
        prefs: this.systemPrefs
      };
      },
      setAudioPassthrough: (enabled) => {
        this.osBridge.audioPassthrough = enabled;
        this.player.setAudioPassthrough(enabled);
        this.savePersistedAudioSettings(audioSettingsFile);
        return { ok: true, audioPassthrough: enabled };
      },
      selectAudioDevice: async (id) => {
        const target = id || "auto";
        const devices = this.player.mpv.available
          ? this.player.mpv.listAudioDevices(true)
          : this.osBridge.listAudioDevices();
        const matched = devices.find((d) => d.id === target);
        this.player.setAudioDevice(target);
        await this.osBridge.selectAudioDevice(target, matched?.name);
        this.savePersistedAudioSettings(audioSettingsFile);
        this.pushState();
        return { ok: true };
      },
      scanWifi: () => this.osBridge.scanWifi(),
      connectWifi: (ssid, password) => this.osBridge.connectWifi(ssid, password),
      scanBluetooth: () => this.osBridge.scanBluetooth(),
      setBluetoothPower: (enabled) => this.osBridge.setBluetoothPower(enabled),
      pairBluetooth: (mac, action) => this.osBridge.pairBluetooth(mac, action),
      powerAction: async (action) => {
        if (action === "fullscreen") {
          this.toggleHostFullscreen();
          return { ok: true };
        }
        if (action === "quit") {
          if (!detectCoraHostRole().isKioskSession) {
            setTimeout(() => app.quit(), 80);
            return { ok: true };
          }
          return { ok: false };
        }
        if (action === "sleep" && this.systemPrefs.cecStandbyTv === true) {
          this.cecBridge.standbyTv();
        }
        return { ok: await this.osBridge.powerAction(action) };
      },
      setVolume: (spec) => {
        if (spec.toggleMute) {
          this.isMuted = this.osBridge.toggleMute();
        } else {
          if (typeof spec.volume === "number") {
            this.volume = Math.max(0, Math.min(100, Math.round(spec.volume)));
          } else if (typeof spec.delta === "number") {
            this.volume = Math.max(0, Math.min(100, Math.round(this.volume + spec.delta)));
          }
          if (this.isMuted) {
            this.isMuted = false;
            this.osBridge.setSystemMute(false);
          }
          this.osBridge.setSystemVolume(this.volume);
        }
        this.emitVolumeHud();
        this.pushState();
        return {
          ok: true,
          volume: this.volume,
          isMuted: this.isMuted,
          passthrough: this.player.isPassthroughBitstreamActive
        };
      },
      savePrefs: async (patch) => {
        const prevLogin = this.systemPrefs.openAtLogin;
        this.systemPrefs = { ...this.systemPrefs, ...patch };
        this.savePersistedSystemPrefs(systemPrefsFile);
        this.applyPlaybackPrefsToPlayer();
        this.applyCastingAndAerialPrefs();
        this.cecBridge.enabled = this.systemPrefs.cecEnabled !== false;
        if (typeof patch.openAtLogin === "boolean" && patch.openAtLogin !== prevLogin) {
          this.osBridge.setOpenAtLogin(patch.openAtLogin, app.isPackaged ? undefined : path.join(__dirname, "main.js"));
        }
        await this.applyProxyFromPrefs();
        this.pushState();
        return { ok: true, prefs: this.systemPrefs };
      },
      clearCache: (target) => this.controlServer.clearCache(target),
      listDisplayModes: () => this.displayBridge.listModes(),
      setDisplayMode: async (spec) => ({
        ok: await this.displayBridge.setMode(spec.width, spec.height, spec.refreshHz)
      }),
      cecAction: (action) => ({
        ok: action === "wake_tv" ? this.cecBridge.powerOnTv() : this.cecBridge.standbyTv()
      }),
      listDrives: () => this.osBridge.listExternalDrives(),
      mountSmb: (spec) =>
        this.osBridge.mountSmbShare({
          url: spec.url,
          username: spec.username,
          password: spec.password,
          mountRootDir: path.join(userDataDir, "mounts")
        }),
      getNetworkInfo: () => this.osBridge.getNetworkDiagnostics() as unknown as Record<string, unknown>,
      configureNetwork: (spec) => this.osBridge.configureNetworkIp(spec),
      ejectDrive: (mountPath) => this.osBridge.ejectExternalDrive(mountPath),
      osAdminAction: (spec) => this.osBridge.runTvosAdminAction(spec),
      checkUpdate: (mode) =>
        checkOtaUpdate({
          currentVersion: readClientPackageVersion(app.getVersion()),
          platform: process.platform,
          arch: process.arch,
          updateMode: mode,
          forceRefresh: true
        }) as unknown as Promise<Record<string, unknown>>,
      applyUpdate: (mode) =>
        applyOtaUpdate({
          currentVersion: readClientPackageVersion(app.getVersion()),
          platform: process.platform,
          arch: process.arch,
          updateMode: mode,
          userDataDir,
          openInstaller: async (filePath) => {
            const openErr = await shell.openPath(filePath);
            if (openErr) shell.showItemInFolder(filePath);
            return openErr;
          }
        }),
      getUpdateProgress: () => getOtaProgress() as unknown as Record<string, unknown>,
      getLifecycle: () => this.getLifecycleSnapshot(),
      lifecycleAction: (spec) => this.handleLifecycleAction(spec.action, spec.id),
      listDeps: () => this.depsManager.listDeps(),
      installDep: (id) => this.depsManager.installDep(id),
      pickWallpaperFile: async () => {
        if (!this.mainWindow || this.mainWindow.isDestroyed()) {
          return { ok: false, error: "窗口未就绪" };
        }
        const res = await dialog.showOpenDialog(this.mainWindow, {
          title: "选择自定义动态壁纸（视频 / 动图 / 图片）",
          buttonLabel: "设为壁纸",
          properties: ["openFile"],
          filters: [
            {
              name: "动态视频与图像壁纸",
              extensions: ["mp4", "webm", "mov", "m4v", "gif", "webp", "png", "jpg", "jpeg", "avif"]
            }
          ]
        });
        return {
          ok: !res.canceled && Boolean(res.filePaths[0]),
          canceled: res.canceled,
          filePath: res.filePaths[0]
        };
      }
    };

    this.controlServer.cloudHandlers = {
      getStatus: () => this.cloudClient.getPublicStatus(),
      startPairing: (spec) =>
        this.cloudClient.startDevicePairing({
          deviceId: this.controlServer.deviceId,
          deviceName: os.hostname().replace(/\.local$/, "") || "CoraOS 主机",
          platform: process.platform,
          cloudUrl: spec.cloudUrl
        }),
      pollPairing: (spec) => this.cloudClient.pollDevicePairing(spec.deviceSecret),
      login: (spec) =>
        this.cloudClient.loginWithPassword({
          email: spec.email,
          password: spec.password,
          cloudUrl: spec.cloudUrl,
          deviceId: this.controlServer.deviceId,
          deviceName: os.hostname().replace(/\.local$/, "") || "CoraOS 主机",
          platform: process.platform
        }),
      sync: () => this.cloudClient.syncAccount(),
      logout: () => this.cloudClient.logout()
    };

    if (this.cloudClient.isLoggedIn) {
      void this.cloudClient.syncAccount().catch(() => {});
    }

    this.controlServer.playerHandlers = {
      getStatus: () => this.player.getStatus(),
      open: async (opts: OpenPlayerOptions) => {
        this.aerialCache?.pauseForActivity("player_open");
        this.drmPlayer.stop();
        this.osBridge.keepDisplayAwake(true);
        if (opts.title) this.playerTelemetry.title = opts.title;
        await this.player.open(opts, this.computePlayerBounds());
        return { ok: true };
      },
      command: async (spec) => {
        switch (spec.action) {
          case "togglePlay":
            this.player.togglePlay();
            return { ok: true };
          case "play":
            this.player.setPaused(false);
            return { ok: true };
          case "pause":
            this.player.setPaused(true);
            return { ok: true };
          case "seek":
            this.player.seek(Number(spec.time ?? 0));
            return { ok: true };
          case "seekDelta":
            this.player.seekDelta(Number(spec.delta ?? 0));
            return { ok: true };
          case "setRate":
            this.player.setRate(Number(spec.rate ?? 1));
            return { ok: true };
          case "setHold2x":
            this.player.setHold2x(Boolean(spec.active));
            return { ok: true };
          case "selectAudio":
            this.player.selectAudioTrack(Number(spec.index ?? 0));
            return { ok: true };
          case "addSubtitle": {
            const sub = spec.sub;
            if (!sub || (!sub.url && !sub.path)) return { ok: false, error: "Missing subtitle url/path" };
            const added = await this.player.addSubtitle(sub);
            return { ok: added };
          }
          case "setSubtitleTrack":
            this.player.setSubtitleTrack(spec.trackId === "no" ? "no" : Number(spec.trackId ?? 0));
            return { ok: true };
          case "setSubtitleDelay":
            this.player.setSubtitleDelay(Number(spec.seconds ?? 0));
            return { ok: true };
          case "setAudioFilter":
            this.player.setAudioFilter(spec.filter || {});
            return { ok: true };
          case "stop":
            if (this.castCoordinator) {
              this.castCoordinator.handleNativePlayerStop();
            } else {
              this.player.stop();
              this.osBridge.keepDisplayAwake(false);
            }
            return { ok: true };
          default:
            return { ok: false, error: `Unknown player action: ${spec.action}` };
        }
      }
    };

    const port = await this.controlServer.start(8765);
    this.player.setLocalHTTPPort(port);

    this.setupAerialAndCasting(userDataDir, systemPrefsFile);

    let lastWsTickActive = false;
    this.player.onTick = (tick) => {
      this.mainWindow?.webContents.send("cora:player-tick", tick);
      if (this.castCoordinator) {
        this.castCoordinator.syncPlayerTick({
          isActive: tick.isActive,
          isPlaying: tick.isPlaying,
          currentTime: tick.currentTime,
          duration: tick.duration
        });
      }
      if (tick.isActive) {
        this.playerTelemetry.currentTime = tick.currentTime;
        this.playerTelemetry.duration = tick.duration;
        this.playerTelemetry.paused = !tick.isPlaying;
        this.playerTelemetry.playbackRate = tick.playbackRate;
        this.playerTelemetry.subtitlesEnabled = tick.selectedSubtitleTrack !== "no";
        this.playerTelemetry.audioTracks = tick.audioTracks.map((t) => t.label);
        const curAudio = tick.audioTracks.find((t) => t.id === tick.selectedAudioTrack);
        if (curAudio) this.playerTelemetry.currentAudioTrack = curAudio.label;
      }
      if (tick.isActive || lastWsTickActive) {
        lastWsTickActive = tick.isActive;
        this.controlServer.broadcastPlayerTick(tick);
      }
    };

    this.player.onFallbackDirective = (dir) => {
      this.mainWindow?.webContents.send("cora:fallback-video", dir);
    };

    this.player.onWindowModeChange = () => {
      if (this.player.mpv.isActive && detectMemoryProfile().evictSuspendedOnNativePlay) {
        const freed = this.channelMgr?.evictAllSuspended() ?? 0;
        if (freed > 0) {
          sysLog.info("Memory", `进入原生视频播放，已释放 ${freed} 个后台频道渲染进程`);
        }
      }
      this.syncUnderlayWindowMode();
    };

    this.drmPlayer.onTick = (tick) => {
      this.mainWindow?.webContents.send("cora:drm-tick", tick);
      if (tick.isActive) {
        this.playerTelemetry.currentTime = tick.currentTime;
        this.playerTelemetry.duration = tick.duration;
        this.playerTelemetry.paused = !tick.isPlaying;
        this.playerTelemetry.playbackRate = tick.playbackRate;
      }
    };

    this.drmPlayer.onWindowStateNeeded = () => this.syncUnderlayWindowMode();

    this.drmPlayer.onAuthChanged = (status) => {
      this.mainWindow?.webContents.send("cora:drm-auth", status);
    };

    this.player.onVideoFormatDetected = (info) => {
      void this.displayBridge.enterVideoMode({
        fps: info.fps,
        isHdr: info.isHdr,
        matchFrameRate: this.systemPrefs.matchFrameRate === true,
        matchDynamicRange: this.systemPrefs.matchDynamicRange === true
      });
    };

    this.player.onPlaybackStopped = () => {
      void this.displayBridge.restoreDesktopMode();
    };

    this.cecBridge.enabled = this.systemPrefs.cecEnabled !== false;
    this.cecBridge.onCommand = (cmd) => this.handleRemoteCommand(cmd);
    this.cecBridge.start();
    if (this.cecBridge.supported && this.systemPrefs.cecPowerOnTv !== false) {
      this.cecBridge.powerOnTv();
    }

    this.createWindow(port);
    this.registerIPC();
    this.startMemoryWatchdog();
  }

  private activeProfile(): { id: string; name: string; isKids: boolean } {
    const profiles = Array.isArray(this.systemPrefs.profiles)
      ? (this.systemPrefs.profiles as Array<{ id?: string; name?: string; isKids?: boolean }>)
      : [];
    const activeId = typeof this.systemPrefs.activeProfileId === "string" ? this.systemPrefs.activeProfileId : "";
    const p = profiles.find((x) => x.id === activeId) ?? profiles[0];
    return { id: p?.id || "default", name: p?.name || "主人", isKids: !!p?.isKids };
  }

  private syncUnderlayWindowMode() {
    if (!this.mainWindow || this.mainWindow.isDestroyed()) return;
    const underlayActive = this.player.mpv.isActive || this.drmPlayer.isActive;
    if (underlayActive) {
      // 确保窗口透明背景色未被 Chromium 重置，并用 `status` 层严格叠在底层视频 (`floating` 层) 之上
      this.mainWindow.setBackgroundColor("#00000000");
      this.mainWindow.setAlwaysOnTop(true, "status");
      const b = this.computePlayerBounds();
      if (b) {
        if (this.player.mpv.isActive) this.player.syncBounds(b);
        if (this.drmPlayer.isActive) {
          this.drmPlayer.syncBounds({ x: b.x, y: b.y, width: b.width, height: b.height });
        }
      }
      if (!this.drmPlayer.isAuthOpen) {
        this.mainWindow.focus();
      }
    } else if (isTVOS && process.platform === "linux" && !this.isAirplayMirroring) {
      this.mainWindow.setAlwaysOnTop(true);
    } else {
      this.mainWindow.setAlwaysOnTop(false);
    }
  }

  private async captureActiveScreen(opts?: { includeSubtitles?: boolean }): Promise<ScreenCaptureResult> {
    if (this.drmPlayer.isActive) {
      const frame = await this.drmPlayer.captureFrame(1280, 78);
      if (frame) {
        return {
          ok: true,
          source: "channel",
          channelId: this.drmPlayer.activeRequest?.provider || "drm",
          ...frame
        };
      }
    }
    if (this.player.mpv.isActive) {
      const tmpPath = path.join(os.tmpdir(), `cora-shot-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.jpg`);
      try {
        const ok = await this.player.captureMpvFrame(tmpPath, opts?.includeSubtitles !== false);
        if (ok) {
          const img = nativeImage.createFromPath(tmpPath);
          if (!img.isEmpty()) {
            const size = img.getSize();
            const resized = size.width > 1280 ? img.resize({ width: 1280 }) : img;
            const outSize = resized.getSize();
            return {
              ok: true,
              source: "mpv",
              mimeType: "image/jpeg",
              base64: resized.toJPEG(78).toString("base64"),
              width: outSize.width,
              height: outSize.height,
              subtitleText: this.player.mpv.currentSubtitleText
            };
          }
          const rawBytes = fs.readFileSync(tmpPath);
          if (rawBytes.length > 0) {
            return {
              ok: true,
              source: "mpv",
              mimeType: "image/jpeg",
              base64: rawBytes.toString("base64"),
              subtitleText: this.player.mpv.currentSubtitleText
            };
          }
        }
      } catch {
        /* fallback to web layers */
      } finally {
        try {
          if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
        } catch {
          /* ignore */
        }
      }
    }

    if (this.channelMgr?.activeChannel) {
      const frame = await this.channelMgr.captureFrame(1280, 78);
      if (frame) {
        return {
          ok: true,
          source: "channel",
          channelId: this.channelMgr.activeChannel.id,
          ...frame
        };
      }
    }

    if (this.mainWindow && !this.mainWindow.isDestroyed()) {
      try {
        const img = await this.mainWindow.webContents.capturePage();
        if (!img.isEmpty()) {
          const size = img.getSize();
          const resized = size.width > 1280 ? img.resize({ width: 1280 }) : img;
          const outSize = resized.getSize();
          return {
            ok: true,
            source: "ui",
            mimeType: "image/jpeg",
            base64: resized.toJPEG(78).toString("base64"),
            width: outSize.width,
            height: outSize.height
          };
        }
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    }

    return { ok: false, error: "当前无可用画面源" };
  }

  private computePlayerBounds() {
    if (!this.mainWindow || this.mainWindow.isDestroyed()) return undefined;
    const raw = this.mainWindow.getContentBounds();
    const disp = screen.getDisplayMatching(raw);
    const displays = screen.getAllDisplays();
    let screenIndex = Math.max(0, displays.findIndex((d) => d.id === disp.id));
    let scaleFactor = disp.scaleFactor || 1;

    if (process.platform === "darwin") {
      // 对齐 AppKit `NSScreen.screens` 顺序（主屏 (0,0) 恒为 0），修复外接拓展显示器时 mpv 投错屏幕
      const exact = this.displayBridge?.resolveDarwinScreen(disp.id);
      if (exact) {
        screenIndex = exact.index;
        if (exact.scale && exact.scale > 0) scaleFactor = exact.scale;
      } else {
        const sorted = [...displays].sort((a, b) => {
          const aPrimary = a.bounds.x === 0 && a.bounds.y === 0 ? 0 : 1;
          const bPrimary = b.bounds.x === 0 && b.bounds.y === 0 ? 0 : 1;
          return aPrimary - bPrimary;
        });
        screenIndex = Math.max(0, sorted.findIndex((d) => d.id === disp.id));
      }
    }

    return {
      ...raw,
      scaleFactor,
      screenIndex,
      relX: raw.x - disp.bounds.x,
      relY: raw.y - disp.bounds.y
    };
  }

  private toggleHostFullscreen() {
    if (!this.mainWindow) return;
    if (process.platform === "darwin") {
      // macOS 使用 simpleFullScreen 保持与底层 mpv 处于同一桌面 Space，避免原生 Space 全屏遮蔽外部视频层
      this.mainWindow.setSimpleFullScreen(!this.mainWindow.isSimpleFullScreen());
    } else {
      this.mainWindow.setFullScreen(!this.mainWindow.isFullScreen());
    }
  }

  private createWindow(port: number) {
    const display = screen.getPrimaryDisplay();
    const { width, height } = isTVOS ? display.bounds : display.workAreaSize;
    const winIcon = path.join(this.projectRoot, "resources", "icon.png");

    const lowFxMode = isLowFxGraphicsMode();
    const vmInfo = detectVirtualMachine();
    if (vmInfo.isVM) {
      sysLog.info("Graphics", `检测到虚拟机环境 (${vmInfo.vendor || "VM"})，自动启用 OpenGL 流畅渲染与零回读合成管线`);
    } else if (detectLowPowerLinuxGpu() && lowFxMode) {
      sysLog.info("Graphics", "检测到低功耗核显平台，自动启用 4K 零帧缓冲回读流畅合成管线");
    }

    const isLinuxTvos = isTVOS && process.platform === "linux";
    const win = new BrowserWindow({
      ...(isLinuxTvos ? { x: 0, y: 0, resizable: false, movable: false, alwaysOnTop: true } : {}),
      width: isTVOS ? width : Math.min(1600, width),
      height: isTVOS ? height : Math.min(960, height),
      ...(process.platform !== "darwin" && fs.existsSync(winIcon) ? { icon: winIcon } : {}),
      // Linux TVOS 采用无边框置顶最大化窗口（配合 labwc 规则），避免 Wayland 独占 fullscreen 触发直接扫描覆盖导致透明 OSD 遮黑底层 mpv/DRM
      fullscreen: isTVOS && process.platform !== "darwin" && process.platform !== "linux",
      simpleFullscreen: isTVOS && process.platform === "darwin",
      // 禁用 macOS 绿灯原生独立 Space 全屏（独立 Space 会把 accessory 模式的外部 mpv 隔离在原桌面导致黑屏），统一走 simpleFullScreen
      fullscreenable: process.platform !== "darwin",
      // Electron 在 `frame: true` 下会强制关闭窗口透明通道导致完全遮挡底层 `mpv`；
      // macOS 采用 `frame: false` + `titleBarStyle: "hiddenInset"` 既保留红黄绿按钮，又保持 100% 硬件透明穿透！
      frame: false,
      titleBarStyle: process.platform === "darwin" ? (isTVOS ? "hidden" : "hiddenInset") : undefined,
      autoHideMenuBar: true,
      hasShadow: false,
      backgroundColor: "#00000000",
      transparent: true,
      title: "CoraOS",
      webPreferences: {
        preload: path.join(__dirname, "preload-shell.js"),
        additionalArguments: [
          ...(lowFxMode ? ["--cora-low-fx=1"] : []),
          ...(isTVOS && process.env.CORA_SHOW_CURSOR !== "1" ? ["--cora-tvos=1"] : [])
        ],
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false
      }
    });
    this.mainWindow = win;

    this.channelMgr = new ChannelViewManager(
      win,
      path.join(this.projectRoot, "Adapters"),
      path.join(__dirname, "preload-channel.js"),
      (msg) => {
        if (msg.type === "exitToLauncher") {
          void this.returnToLauncher();
        } else if (msg.type === "openAppSwitcher") {
          void this.returnToLauncher({ openSwitcher: true });
        } else if (msg.type === "killActiveChannel") {
          void this.returnToLauncher({ forceKill: true });
        } else if (msg.type === "closeOverlayChannel") {
          void this.closeOverlayChannel();
        } else if (msg.type === "toggleAiHud") {
          this.mainWindow?.webContents.send("cora:remote-cmd", { type: "ai", action: "toggle" });
          if (!this.channelMgr?.activeChannel) {
            this.mainWindow?.webContents.focus();
          }
        } else if (msg.type === "sceneChange" || msg.type === "telemetry") {
          if (msg.scene) {
            this.scene = msg.scene;
            this.channelMgr?.updateActiveScene(msg.scene);
          }
          if (msg.telemetry) Object.assign(this.playerTelemetry, msg.telemetry);
          this.pushState();
        }
      }
    );

    const syncChildBounds = () => {
      this.channelMgr?.syncBounds();
      if (this.player.isActive) {
        const b = this.computePlayerBounds();
        if (b) this.player.syncBounds(b);
      }
      if ((this.drmPlayer.isActive || this.drmPlayer.isAuthOpen) && !win.isDestroyed()) {
        this.drmPlayer.syncBounds(win.getContentBounds());
      }
    };
    const onDisplayTopologyChange = () => {
      this.displayBridge?.refreshDarwinScreenMap();
      setTimeout(syncChildBounds, 120);
    };
    win.on("resize", syncChildBounds);
    win.on("move", syncChildBounds);
    screen.on("display-added", onDisplayTopologyChange);
    screen.on("display-removed", onDisplayTopologyChange);
    screen.on("display-metrics-changed", onDisplayTopologyChange);
    win.on("closed", () => {
      if (this.memoryWatchdogTimer) {
        clearInterval(this.memoryWatchdogTimer);
        this.memoryWatchdogTimer = null;
      }
      if (this.aerialIdleTimer) {
        clearInterval(this.aerialIdleTimer);
        this.aerialIdleTimer = null;
      }
      screen.off("display-added", onDisplayTopologyChange);
      screen.off("display-removed", onDisplayTopologyChange);
      screen.off("display-metrics-changed", onDisplayTopologyChange);
      void this.displayBridge.restoreDesktopMode();
      this.aerialCache?.pauseForActivity("window_closed");
      this.dlnaRenderer?.stop();
      this.uxplayManager?.stop();
      this.player.dispose();
      this.drmPlayer.dispose();
      this.cecBridge.stop();
      this.controlServer.stop();
      this.mainWindow = null;
    });

    const entryURL = process.env.CORA_VITE_URL || process.env.MACTV_VITE_URL || `http://127.0.0.1:${port}/tv/index.html`;
    win.webContents.on("render-process-gone", (_ev, details) => {
      sysLog.error("CrashGuard", `桌面渲染进程退出 (${details.reason})，正在自动恢复…`);
      if (!win.isDestroyed()) {
        setTimeout(() => {
          if (!win.isDestroyed()) void win.loadURL(entryURL);
        }, 250);
      }
    });
    void win.loadURL(entryURL);
  }

  private registerIPC() {
    ipcMain.on("cora:ui-rpc-res", (_ev, resp: { reqId?: string; result?: unknown; error?: string }) => {
      const id = String(resp.reqId || "");
      const pending = this.uiRpcPending.get(id);
      if (!pending) return;
      this.uiRpcPending.delete(id);
      clearTimeout(pending.timer);
      if (resp.error) pending.reject(new Error(resp.error));
      else pending.resolve(resp.result);
    });

    ipcMain.on("cora:shell-msg", (_ev, msg: Record<string, unknown>) => {
      const type = String(msg.type || "");
      switch (type) {
        case "ai.hudState": {
          const captureInput = Boolean(msg.captureInput ?? msg.open);
          const visible = Boolean(msg.visible ?? msg.open);
          this.aiHudVisible = captureInput;
          const phase = typeof msg.phase === "string" ? msg.phase : visible ? "listening" : "idle";
          this.channelMgr?.syncAIHud({
            visible,
            captureInput,
            phase,
            echo: typeof msg.echo === "string" ? msg.echo : "",
            lineText: typeof msg.lineText === "string" ? msg.lineText : "",
            showInput: Boolean(msg.showInput),
            needsKey: Boolean(msg.needsKey),
            remoteVoice: typeof msg.remoteVoice === "string" ? msg.remoteVoice : msg.remoteVoice === null ? null : undefined
          });
          break;
        }
        case "openExternalChannel": {
          const channelId = String(msg.channelId || "");
          const targetUrl = typeof msg.targetUrl === "string" && msg.targetUrl.trim() ? msg.targetUrl.trim() : undefined;
          const ch = this.channels.find((c) => c.id === channelId);
          if (ch) this.openExternalWebChannel(ch, targetUrl);
          break;
        }
        case "nativePlayer.open": {
          const opts = parseNativePlayerOpenOptions(msg as Record<string, unknown>);
          if (!opts) break;
          if (opts.title) this.playerTelemetry.title = opts.title;
          this.aerialCache?.pauseForActivity("native_player_open");
          this.drmPlayer.stop();
          this.osBridge.keepDisplayAwake(true);
          this.castCoordinator?.handleNativePlayerOpen(opts.url);
          void this.player.open(opts, this.computePlayerBounds());
          break;
        }
        case "nativePlayer.togglePlay":
          this.player.togglePlay();
          break;
        case "nativePlayer.seek":
          this.player.seek(Number(msg.time || 0));
          break;
        case "nativePlayer.seekDelta":
          this.player.seekDelta(Number(msg.delta || 0));
          break;
        case "nativePlayer.setRate":
          this.player.setRate(Number(msg.rate || 1));
          break;
        case "nativePlayer.setHold2x":
          this.player.setHold2x(Boolean(msg.active));
          break;
        case "nativePlayer.selectAudio":
          this.player.selectAudioTrack(Number(msg.index || 0));
          break;
        case "nativePlayer.addSubtitle": {
          const sub: NativeSubtitleOption = {
            url: typeof msg.url === "string" ? msg.url : undefined,
            path: typeof msg.path === "string" ? msg.path : undefined,
            title: typeof msg.title === "string" ? msg.title : undefined,
            lang: typeof msg.lang === "string" ? msg.lang : undefined,
            headers:
              msg.headers && typeof msg.headers === "object" && !Array.isArray(msg.headers)
                ? (msg.headers as Record<string, string>)
                : undefined
          };
          void this.player.addSubtitle(sub);
          break;
        }
        case "nativePlayer.setSubtitleTrack": {
          const rawTrack = msg.trackId;
          const trackId: number | "no" =
            rawTrack === "no" || rawTrack === false || rawTrack === null ? "no" : Number(rawTrack ?? 0);
          this.player.setSubtitleTrack(trackId);
          break;
        }
        case "nativePlayer.setSubtitleDelay":
          this.player.setSubtitleDelay(Number(msg.seconds || 0));
          break;
        case "nativePlayer.setAudioFilter": {
          const rawFilter =
            msg.filter && typeof msg.filter === "object" ? (msg.filter as NativeAudioFilterOptions) : undefined;
          const filter: NativeAudioFilterOptions = rawFilter ?? {
            nightMode: Boolean(msg.nightMode),
            dialogueEnhance: Boolean(msg.dialogueEnhance)
          };
          this.player.setAudioFilter(filter);
          break;
        }
        case "nativePlayer.stop":
          if (this.castCoordinator) {
            this.castCoordinator.handleNativePlayerStop();
          } else {
            this.player.stop();
            this.osBridge.keepDisplayAwake(false);
          }
          break;
        case "drmPlayer.open": {
          const provider = String(msg.provider || "").trim();
          const mediaId = String(msg.mediaId || "").trim();
          if (!provider || !mediaId) break;
          this.aerialCache?.pauseForActivity("drm_player_open");
          this.player.stop();
          this.osBridge.keepDisplayAwake(true);
          const bounds = this.mainWindow && !this.mainWindow.isDestroyed() ? this.mainWindow.getContentBounds() : undefined;
          void this.drmPlayer.open(
            {
              provider,
              mediaId,
              collectionId: typeof msg.collectionId === "string" ? msg.collectionId : undefined,
              quality: typeof msg.quality === "string" ? msg.quality : undefined,
              startSeconds: Number(msg.startSeconds || 0)
            },
            bounds
          );
          break;
        }
        case "drmPlayer.togglePlay":
          this.drmPlayer.togglePlay();
          break;
        case "drmPlayer.seek":
          this.drmPlayer.seek(Number(msg.time || 0));
          break;
        case "drmPlayer.seekDelta":
          this.drmPlayer.seekDelta(Number(msg.delta || 0));
          break;
        case "drmPlayer.setRate":
          this.drmPlayer.setRate(Number(msg.rate || 1));
          break;
        case "drmPlayer.setQuality":
          this.drmPlayer.setQuality(String(msg.quality || "fhd"));
          break;
        case "drmPlayer.stop":
          this.drmPlayer.stop();
          this.osBridge.keepDisplayAwake(false);
          break;
        case "drmPlayer.closeAuth":
          this.drmPlayer.closeAuth();
          break;
        case "fallbackPlayer.telemetry":
          this.player.fallback.updateTelemetry(msg as Parameters<typeof this.player.fallback.updateTelemetry>[0]);
          break;
        case "pickLocalFolder": {
          if (!this.mainWindow) break;
          void dialog
            .showOpenDialog(this.mainWindow, {
              properties: ["openDirectory"],
              buttonLabel: "添加至影院"
            })
            .then((res) => {
              if (!res.canceled && res.filePaths[0]) {
                const p = res.filePaths[0];
                this.mainWindow?.webContents.send("cora:local-folder", {
                  name: path.basename(p),
                  path: p
                });
              }
            });
          break;
        }
        case "openGamesFolder": {
          const gamesDir = app.isPackaged
            ? path.join(app.getPath("userData"), "CoraOS", "Games")
            : path.join(this.projectRoot, "Games");
          fs.mkdirSync(gamesDir, { recursive: true });
          void shell.openPath(gamesDir);
          break;
        }
        case "openAppsFolder": {
          const appsDir = path.join(app.getPath("userData"), "CoraOS", "Apps");
          fs.mkdirSync(appsDir, { recursive: true });
          void shell.openPath(appsDir);
          break;
        }
        case "sendHostKeyEvent": {
          const kType = msg.type === "keyUp" ? "keyUp" : "keyDown";
          const keyCode = String(msg.keyCode || "");
          if (keyCode && this.mainWindow) {
            this.mainWindow.webContents.sendInputEvent({ type: kType, keyCode });
          }
          break;
        }
        case "toggleFullscreen":
          this.toggleHostFullscreen();
          break;
        case "lifecycle.killChannel": {
          const channelId = String(msg.channelId || "");
          if (channelId) this.channelMgr?.killChannel(channelId);
          break;
        }
        case "lifecycle.killAll":
          this.channelMgr?.killAllChannels();
          break;
        case "syncState": {
          if (typeof msg.scene === "string") {
            this.scene = msg.scene as TVSceneMode;
            if (msg.scene !== "game.play" && msg.gamepadLayout === undefined) {
              this.gamepadLayout = "classic";
            }
            if (msg.scene !== "game.play" && msg.activeGameId === undefined) {
              this.activeGameId = null;
            }
          }
          if (msg.gamepadLayout === "classic" || msg.gamepadLayout === "fps") {
            this.gamepadLayout = msg.gamepadLayout;
          }
          if (typeof msg.activeGameId === "string" || msg.activeGameId === null) {
            this.activeGameId = msg.activeGameId;
          }
          if (typeof msg.activeAppName === "string") this.activeAppName = msg.activeAppName;
          if (msg.player && typeof msg.player === "object") {
            Object.assign(this.playerTelemetry, msg.player);
          }
          if (Array.isArray(msg.webdavServers)) {
            this.syncedWebDAVServers = msg.webdavServers as typeof this.syncedWebDAVServers;
          }
          this.pushState();
          break;
        }
        case "textInput.sync": {
          const active = Boolean(msg.active);
          this.textInputState = active
            ? {
                active: true,
                sessionId: String(msg.sessionId || ""),
                label: String(msg.label || ""),
                placeholder: String(msg.placeholder || ""),
                value: String(msg.value || ""),
                secure: Boolean(msg.secure)
              }
            : null;
          this.pushState();
          break;
        }
      }
    });

    ipcMain.handle("cora:channel-rpc", async (_ev, payload: Record<string, unknown>) => {
      const action = String(payload?.action || "");
      try {
        if (action === "app.rpc") {
          const channelAppId = String(payload.appId || this.channelMgr?.activeChannel?.id || "").trim();
          const operation = String(payload.operation || "").trim();
          const params = (payload.params && typeof payload.params === "object" ? payload.params : {}) as Record<string, unknown>;
          return await this.controlServer.pluginHost.invokeAppRpc(channelAppId, operation, params);
        }

        if (action === "drm.authStatus") {
          const provider = String(payload.provider || "").trim();
          if (!provider) return { ok: false, error: "缺少 DRM provider" };
          return { ok: true, ...(await this.drmPlayer.getAuthStatus(provider)) };
        }

        if (action === "drm.openAuth") {
          const provider = String(payload.provider || "").trim();
          if (!provider) return { ok: false, error: "缺少 DRM provider" };
          return await this.drmPlayer.openAuth(provider, this.mainWindow);
        }

        if (action === "drm.logout") {
          const provider = String(payload.provider || "").trim();
          if (!provider) return { ok: false, error: "缺少 DRM provider" };
          return { ok: true, ...(await this.drmPlayer.logout(provider)) };
        }

        if (action === "player.getStatus") {
          return { ok: true, status: this.player.getStatus() };
        }

        if (action === "player.addSubtitle") {
          const sub = (payload.sub && typeof payload.sub === "object" ? payload.sub : payload) as NativeSubtitleOption;
          const added = await this.player.addSubtitle(sub);
          return { ok: added, status: this.player.getStatus() };
        }

        return { ok: false, error: `未知频道 RPC: ${action}` };
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    });

    ipcMain.on("cora:drm-kernel-tick", (_ev, payload: Record<string, unknown>) => {
      if (payload && typeof payload === "object") {
        this.drmPlayer.handleKernelTick(payload);
      }
    });

    ipcMain.on("cora:drm-kernel-auth", (_ev, payload: Record<string, unknown>) => {
      if (payload && typeof payload === "object") {
        this.drmPlayer.handleAuthEvent(payload);
      }
    });

    ipcMain.on("cora:channel-msg", (_ev, msg: Record<string, unknown>) => {
      const type = String(msg.type || "");
      if (type === "exitToLauncher") {
        void this.returnToLauncher();
      } else if (type === "openAppSwitcher") {
        void this.returnToLauncher({ openSwitcher: true });
      } else if (type === "killActiveChannel") {
        void this.returnToLauncher({ forceKill: true });
      } else if (type === "closeOverlayChannel") {
        void this.closeOverlayChannel();
      } else if (type === "aiHudClose") {
        this.mainWindow?.webContents.send("cora:remote-cmd", { type: "ai", action: "close" });
      } else if (type === "aiHudSubmit") {
        const text = String(msg.text || "").trim();
        if (text) {
          this.mainWindow?.webContents.send("cora:remote-cmd", { type: "ai", action: "submit", text });
        }
      } else if (type === "uiSound") {
        this.mainWindow?.webContents.send("cora:remote-cmd", {
          type: "ui_sound",
          kind: msg.kind,
          dir: msg.dir,
        });
      } else if (type === "textInputSync") {
        const active = Boolean(msg.active);
        this.textInputState = active
          ? {
              active: true,
              sessionId: String(msg.sessionId || ""),
              label: String(msg.label || ""),
              placeholder: String(msg.placeholder || ""),
              value: String(msg.value || ""),
              secure: Boolean(msg.secure)
            }
          : null;
        this.pushState();
      } else if (type === "sceneChange" || type === "telemetry") {
        if (typeof msg.scene === "string") {
          this.scene = msg.scene as TVSceneMode;
          this.channelMgr?.updateActiveScene(this.scene);
        }
        if (msg.telemetry && typeof msg.telemetry === "object") {
          Object.assign(this.playerTelemetry, msg.telemetry);
        }
        this.pushState();
      }
    });
  }

  private callUIRpc(method: string, params: Record<string, unknown> = {}): Promise<unknown> {
    if (!this.mainWindow || this.mainWindow.isDestroyed()) {
      return Promise.reject(new Error("CoraOS 桌面窗口未就绪"));
    }
    const reqId = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.uiRpcPending.delete(reqId);
        reject(new Error(`UI RPC 超时: ${method}`));
      }, 6000);
      this.uiRpcPending.set(reqId, { resolve, reject, timer });
      this.mainWindow!.webContents.send("cora:ui-rpc-req", { reqId, method, params });
    });
  }

  private async launchAnyApp(appId: string, route?: string, params?: Record<string, unknown>): Promise<unknown> {
    if (appId === "home") {
      await this.returnToLauncher();
      return { ok: true, appId: "home" };
    }
    await this.channelMgr?.suspendActive();
    return await this.callUIRpc("launchApp", { appId, route, params });
  }

  private async callWebChannelTool(channelId: string, tool: string, args: Record<string, unknown>): Promise<unknown> {
    if (!this.channelMgr?.activeChannel || this.channelMgr.activeChannel.id !== channelId) {
      const ch = this.channels.find((c) => c.id === channelId);
      if (!ch) return { ok: false, error: `未知频道：${channelId}` };
      this.openExternalWebChannel(ch);
      await new Promise((r) => setTimeout(r, 1500));
    }
    return await this.channelMgr!.executeAIAction(tool, args);
  }

  private async controlAnyPlayer(action: string, value?: number): Promise<unknown> {
    if (this.drmPlayer.isActive) {
      if (action === "togglePlay") this.drmPlayer.togglePlay();
      else if (action === "seekTo" && typeof value === "number") this.drmPlayer.seek(value);
      else if (action === "seekDelta" && typeof value === "number") this.drmPlayer.seekDelta(value);
      else if (action === "setRate" && typeof value === "number") this.drmPlayer.setRate(value);
      else if (action === "stop") this.drmPlayer.stop();
      return { ok: true, engine: "drm", action };
    }
    if (this.player.isActive) {
      if (action === "togglePlay") this.player.togglePlay();
      else if (action === "seekTo" && typeof value === "number") this.player.seek(value);
      else if (action === "seekDelta" && typeof value === "number") this.player.seekDelta(value);
      else if (action === "setRate" && typeof value === "number") this.player.setRate(value);
      else if (action === "selectAudioTrack" && typeof value === "number") this.player.selectAudioTrack(value);
      else if (action === "stop") {
        if (this.castCoordinator?.activeSession) {
          this.castCoordinator.stopFromHost();
        } else {
          this.player.stop();
        }
      }
      return { ok: true, engine: "native", action };
    }
    if (this.channelMgr?.activeChannel) {
      const handled = await this.channelMgr.dispatchCommand({ type: "player", action, value });
      return { ok: handled, engine: "channel", action };
    }
    const audioRes = (await this.callUIRpc("controlAudio", { action, value }).catch(() => null)) as {
      ok?: boolean;
      track?: unknown;
    } | null;
    if (audioRes?.ok && audioRes.track) {
      return { ok: true, engine: "audio_session", action, track: audioRes.track };
    }
    this.mainWindow?.webContents.send("cora:remote-cmd", { type: "player", action, value });
    return { ok: true, engine: "ui", action };
  }

  private async controlHostSystem(action: string, value?: unknown): Promise<unknown> {
    switch (action) {
      case "set_volume": {
        const v = Number(value);
        if (!Number.isFinite(v)) return { ok: false, error: "无效音量值" };
        return this.controlServer.systemHandlers?.setVolume?.({ volume: v }) ?? { ok: false };
      }
      case "mute":
        return this.controlServer.systemHandlers?.setVolume?.({ toggleMute: true }) ?? { ok: false };
      case "set_passthrough":
        return this.controlServer.systemHandlers?.setAudioPassthrough(Boolean(value)) ?? { ok: false };
      case "scan_wifi":
        return { ok: true, wifi: await this.controlServer.systemHandlers?.scanWifi() };
      case "scan_bluetooth":
        return { ok: true, bluetooth: await this.controlServer.systemHandlers?.scanBluetooth() };
      case "fullscreen":
        return await this.controlServer.systemHandlers?.powerAction("fullscreen");
      case "sleep":
        return await this.controlServer.systemHandlers?.powerAction("sleep");
      case "screensaver":
        return await this.callUIRpc("executeAppTool", { appId: "tv-settings", tool: "trigger_screensaver", args: {} });
      default:
        return { ok: false, error: `未知系统动作: ${action}` };
    }
  }

  private refreshChannels() {
    this.channels = [...DEFAULT_CHANNELS, ...this.controlServer.getDynamicStreamingChannels()];
  }

  private openExternalWebChannel(channel: StreamingChannel, targetUrl?: string) {
    this.aerialCache?.pauseForActivity("web_channel");
    if (this.castCoordinator?.activeSession) {
      this.castCoordinator.stopFromHost();
    } else {
      this.player.stop();
    }
    this.drmPlayer.stop();
    this.drmPlayer.closeAuth();
    this.osBridge.keepDisplayAwake(true);
    this.playerTelemetry = createEmptyPlayerTelemetry();
    this.textInputState = null;
    this.activeAppName = channel.title;
    const playPrefixes = channel.playPathPrefixes || [];
    const isPlayTarget =
      playPrefixes.length > 0 &&
      !!targetUrl &&
      playPrefixes.some((p) => targetUrl.includes(p));
    this.scene = isPlayTarget ? "media.play" : channel.sceneHint || "web.generic";
    this.channelMgr?.open(channel, this.scene, targetUrl);
    this.pushState();
  }

  private async closeOverlayChannel() {
    this.osBridge.keepDisplayAwake(false);
    await this.channelMgr?.suspendActive();
    this.playerTelemetry = createEmptyPlayerTelemetry();
    this.textInputState = null;
    this.mainWindow?.focus();
    this.mainWindow?.webContents.focus();
    this.pushState();
  }

  private async returnToLauncher(opts?: { forceKill?: boolean; openSwitcher?: boolean }) {
    const preserveActiveCast = Boolean(opts?.openSwitcher && this.castCoordinator?.activeSession);
    if (this.castCoordinator?.activeSession) {
      if (!opts?.openSwitcher) {
        this.castCoordinator.stopFromHost();
      }
    } else {
      this.player.stop();
    }
    this.drmPlayer.stop();
    this.drmPlayer.closeAuth();
    if (!preserveActiveCast) {
      this.osBridge.keepDisplayAwake(false);
    }
    let killedId: string | null = null;
    if (opts?.forceKill) {
      killedId = this.channelMgr?.killActive() ?? null;
    } else {
      await this.channelMgr?.suspendActive();
    }
    const castStillActive = Boolean(preserveActiveCast && this.castCoordinator?.activeSession);
    if (!castStillActive) {
      this.playerTelemetry = createEmptyPlayerTelemetry();
      this.scene = "launcher";
      this.activeAppName = "CoraOS 桌面";
    }
    this.textInputState = null;
    this.mainWindow?.webContents.send("cora:remote-cmd", {
      type: opts?.openSwitcher ? "multitask" : "home",
      action: opts?.openSwitcher ? "open" : opts?.forceKill ? "force_quit" : "home",
      channelId: killedId ?? undefined
    });
    this.mainWindow?.focus();
    this.pushState();
  }

  private getLifecycleSnapshot(): Record<string, unknown> {
    const metrics = app.getAppMetrics();
    const pidMemMB = new Map<number, number>();
    let hostMemKB = 0;
    for (const m of metrics) {
      const mem = m.memory as { workingSetSize?: number; privateBytes?: number } | undefined;
      const kb =
        typeof mem?.privateBytes === "number" && mem.privateBytes > 0
          ? mem.privateBytes
          : (mem?.workingSetSize ?? 0);
      hostMemKB += kb;
      pidMemMB.set(m.pid, Math.round(kb / 1024));
    }
    const channels = this.channelMgr?.sampleMemory(pidMemMB) ?? [];
    const memStats = this.osBridge.getMemoryStats();
    const memProfile = detectMemoryProfile();
    const memoryCritical = memStats.pressureCritical || memStats.availableMB < memProfile.criticalFreeMB;
    const memoryWarn = !memoryCritical && memStats.availableMB < memProfile.warnFreeMB;
    return {
      channels,
      hostMemoryMB: Math.round(hostMemKB / 1024),
      systemFreeMB: memStats.availableMB,
      systemTotalMB: memStats.totalMB,
      lowMemory: memoryCritical,
      memoryWarn,
      memoryTier: memProfile.tier,
      maxSuspendedChannels: memProfile.maxSuspendedChannels
    };
  }

  private handleLifecycleAction(action: string, id?: string): Record<string, unknown> {
    if (action === "kill" && id) {
      const ok = this.channelMgr?.killChannel(id) ?? false;
      this.mainWindow?.webContents.send("cora:remote-cmd", { type: "multitask", action: "killed", channelId: id });
      return { ok, channelId: id };
    }
    if (action === "kill_all") {
      const count = this.channelMgr?.killAllChannels() ?? 0;
      this.mainWindow?.webContents.send("cora:remote-cmd", { type: "multitask", action: "kill_all" });
      return { ok: true, count };
    }
    if (action === "switcher") {
      void this.returnToLauncher({ openSwitcher: true });
      return { ok: true };
    }
    return { ok: false, error: `未知生命周期动作: ${action}` };
  }

  private startMemoryWatchdog() {
    if (this.memoryWatchdogTimer) clearInterval(this.memoryWatchdogTimer);
    this.memoryWatchdogTimer = setInterval(() => {
      const memProfile = detectMemoryProfile();

      // 1. Periodic idle eviction for suspended channels and idle plugin server instances
      const idleEvicted = this.channelMgr?.evictIdleSuspended() ?? [];
      if (idleEvicted.length > 0) {
        sysLog.info("Memory", `后台频道空闲超时自动释放 (${memProfile.tier}): ${idleEvicted.join(", ")}`);
      }
      const reapedPlugins = this.controlServer.pluginHost.reapIdleServices(memProfile.pluginIdleTtlMs);
      if (reapedPlugins.length > 0) {
        sysLog.info("Memory", `空闲插件服务已休眠释放 (${memProfile.tier}): ${reapedPlugins.join(", ")}`);
      }

      // 2. Active pressure mitigation (warn -> single LRU evict; critical -> drain pool + flush caches)
      const snap = this.getLifecycleSnapshot();
      if (snap.lowMemory) {
        const evictedCount = this.channelMgr?.evictAllSuspended() ?? 0;
        this.controlServer.pluginHost.reapIdleServices(30_000);
        void session.defaultSession.clearCache().catch(() => {});
        if (evictedCount > 0 || Date.now() - this.lastLowMemNotifyAt > 30_000) {
          this.lastLowMemNotifyAt = Date.now();
          sysLog.warn(
            "Memory",
            `系统可用内存告急 (${snap.systemFreeMB}MB/${snap.systemTotalMB}MB · ${memProfile.tier})，已回收 ${evictedCount} 个后台频道并清理缓存`
          );
          this.mainWindow?.webContents.send("cora:remote-cmd", {
            type: "multitask",
            action: "memory_pressure"
          });
        }
      } else if (snap.memoryWarn) {
        const evicted = this.channelMgr?.evictOldestSuspended() ?? null;
        if (evicted) {
          sysLog.info("Memory", `内存偏紧 (${snap.systemFreeMB}MB)，提前回收最旧后台频道: ${evicted}`);
        }
      }
    }, 8000);
  }

  private handleRemoteCommand(cmd: RemoteCommand) {
    switch (cmd.type) {
      case "home":
        if (cmd.action === "force_quit" || cmd.action === "force_home") {
          if (this.channelMgr?.activeChannel) {
            void this.returnToLauncher({ forceKill: true });
          } else {
            if (this.castCoordinator?.activeSession) {
              this.castCoordinator.stopFromHost();
            } else {
              this.player.stop();
            }
            this.playerTelemetry = createEmptyPlayerTelemetry();
            this.scene = "launcher";
            this.activeAppName = "CoraOS 桌面";
            this.mainWindow?.webContents.send("cora:remote-cmd", cmd);
            this.mainWindow?.focus();
            this.pushState();
          }
          return;
        }
        void this.returnToLauncher();
        return;
      case "multitask":
        if (this.channelMgr?.activeChannel) {
          void this.returnToLauncher({ openSwitcher: true });
        } else {
          this.mainWindow?.webContents.send("cora:remote-cmd", cmd);
          this.mainWindow?.focus();
        }
        return;
      case "control_center":
        if (this.channelMgr?.activeChannel) {
          void this.returnToLauncher().then(() => {
            this.mainWindow?.webContents.send("cora:remote-cmd", cmd);
            this.mainWindow?.focus();
          });
        } else {
          this.mainWindow?.webContents.send("cora:remote-cmd", cmd);
          this.mainWindow?.focus();
        }
        return;
      case "ai":
        this.mainWindow?.webContents.send("cora:remote-cmd", cmd);
        if (!this.channelMgr?.activeChannel) {
          this.mainWindow?.webContents.focus();
        }
        return;
      case "open_channel": {
        if (cmd.url) {
          this.openExternalWebChannel({
            id: "custom-url",
            title: "网页浏览",
            subtitle: cmd.url,
            badge: "网页",
            url: cmd.url.startsWith("http") ? cmd.url : `https://${cmd.url}`,
            adapterId: "generic",
            accentHex: "#0EA5E9",
            secondaryHex: "#1E293B",
            symbolName: "globe"
          });
          return;
        }
        const id = cmd.channelId;
        if (!id) return;
        const ch = this.channels.find((c) => c.id === id && !c.url.startsWith("cora://") && !c.url.startsWith("mactv://"));
        if (ch) {
          this.openExternalWebChannel(ch);
        } else {
          void this.channelMgr?.suspendActive();
          this.mainWindow?.webContents.send("cora:remote-cmd", cmd);
        }
        return;
      }
      case "audio": {
        if (cmd.action === "volume_up") {
          if (this.player.isPassthroughBitstreamActive) {
            this.cecBridge.sendAudioKey("volume_up");
          }
          this.volume = Math.min(100, this.volume + 6);
          if (this.isMuted) {
            this.isMuted = false;
            this.osBridge.setSystemMute(false);
          }
          this.osBridge.setSystemVolume(this.volume);
          this.emitVolumeHud();
        } else if (cmd.action === "volume_down") {
          if (this.player.isPassthroughBitstreamActive) {
            this.cecBridge.sendAudioKey("volume_down");
          }
          this.volume = Math.max(0, this.volume - 6);
          if (this.isMuted) {
            this.isMuted = false;
            this.osBridge.setSystemMute(false);
          }
          this.osBridge.setSystemVolume(this.volume);
          this.emitVolumeHud();
        } else if (cmd.action === "mute") {
          if (this.player.isPassthroughBitstreamActive) {
            this.cecBridge.sendAudioKey("mute");
          }
          this.isMuted = this.osBridge.toggleMute();
          this.emitVolumeHud();
        } else if (cmd.action === "play_pause") {
          if (this.channelMgr?.activeChannel) {
            void this.channelMgr.dispatchCommand({ type: "player", action: "togglePlay" });
          } else {
            this.mainWindow?.webContents.send("cora:remote-cmd", { type: "player", action: "togglePlay" });
          }
        }
        this.pushState();
        return;
      }
      case "power": {
        if (cmd.action === "sleep_system") {
          if (this.systemPrefs.cecStandbyTv === true) this.cecBridge.standbyTv();
          if (detectCoraHostRole().hostRole !== "nas-overlay") {
            void this.osBridge.powerAction("sleep");
          }
        }
        return;
      }
      default: {
        if (this.drmPlayer.isAuthOpen) {
          if (cmd.type === "nav" && cmd.key === "back") {
            this.drmPlayer.closeAuth();
          }
          return;
        }
        if (this.channelMgr?.activeChannel) {
          if (cmd.type === "nas") {
            void this.channelMgr.suspendActive();
            this.mainWindow?.webContents.send("cora:remote-cmd", cmd);
            return;
          }
          void this.channelMgr.dispatchCommand(cmd).then((handled) => {
            if (!handled && cmd.type === "nav" && cmd.key === "back") {
              if (!this.channelMgr?.goBackOrExit()) {
                void this.returnToLauncher();
              }
            }
          });
        } else {
          this.mainWindow?.webContents.send("cora:remote-cmd", cmd);
        }
      }
    }
  }

  private resolveHostLocale(): "zh-CN" | "zh-TW" | "en" | "ja" {
    const setting = typeof this.systemPrefs.language === "string" ? this.systemPrefs.language : "auto";
    if (setting === "zh-CN" || setting === "zh-TW" || setting === "en" || setting === "ja") {
      return setting;
    }
    const osLoc = String(app.getLocale?.() || "zh-CN").toLowerCase();
    if (osLoc.startsWith("zh-tw") || osLoc.startsWith("zh-hk") || osLoc.startsWith("zh-mo") || osLoc.includes("hant")) {
      return "zh-TW";
    }
    if (osLoc.startsWith("zh")) return "zh-CN";
    if (osLoc.startsWith("ja")) return "ja";
    return "en";
  }

  private resolveHostEdition(): "community" | "pro" {
    if (this.systemPrefs.devProPreview === true) return "pro";
    const key = typeof this.systemPrefs.licenseKey === "string" ? this.systemPrefs.licenseKey.trim().toUpperCase() : "";
    if (key === "CORA-PRO-DEV0-2026-OPEN") return "pro";
    const m = key.match(/^CORA-PRO-(LIFE|YEAR|OEM0|DEV0)-([A-Z0-9]{4})-([A-Z0-9]{4})$/);
    if (m) {
      const body = `CORA-PRO-${m[1]}-${m[2]}`;
      let hash = 0x811c9dc5;
      const salt = `CORAOS-COMMERCIAL-SALT:${body}`;
      for (let i = 0; i < salt.length; i += 1) {
        hash ^= salt.charCodeAt(i);
        hash = Math.imul(hash, 0x01000193) >>> 0;
      }
      const alphabet = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";
      let chk = "";
      let v = hash;
      for (let i = 0; i < 4; i += 1) {
        chk = alphabet[v % 36] + chk;
        v = Math.floor(v / 36);
      }
      if (chk === m[3]) return "pro";
    }
    const trialStart = typeof this.systemPrefs.proTrialStartedAt === "number" ? this.systemPrefs.proTrialStartedAt : 0;
    if (trialStart > 0 && Date.now() - trialStart < 14 * 24 * 60 * 60 * 1000) {
      return "pro";
    }
    return "community";
  }

  private makeSnapshot(): ServerStateSnapshot {
    return {
      type: "state",
      deviceId: this.controlServer.deviceId,
      hostName: os.hostname().replace(/\.local$/, "") || "CoraOS",
      serverURL: this.controlServer.serverURLString,
      mdnsURL: this.controlServer.mdnsURLString,
      qrURL: this.controlServer.qrURLString,
      lanIPs: this.controlServer.lanIPs,
      locale: this.resolveHostLocale(),
      edition: this.resolveHostEdition(),
      scene: this.scene,
      gamepadLayout: this.gamepadLayout,
      activeGameId: this.activeGameId,
      activeChannelId:
        this.channelMgr?.activeChannel?.id ??
        (this.scene === "nas.browse" || this.scene === "nas.play"
          ? "nas-cinema"
          : this.scene === "game.browse" || this.scene === "game.play"
            ? "ai-arcade"
            : null),
      activeAppName: this.activeAppName,
      volume: this.volume,
      isMuted: this.isMuted,
      accessibilityGranted: true,
      screenLocked: false,
      autoUnlockConfigured: false,
      connectedClients: this.connectedPlayers.length,
      players: this.connectedPlayers,
      player: this.playerTelemetry,
      channels: this.channels,
      webdavServers: this.syncedWebDAVServers,
      textInput: this.textInputState
    };
  }

  private loadPersistedAudioSettings(filePath: string) {
    if (!fs.existsSync(filePath)) return;
    try {
      const raw = JSON.parse(fs.readFileSync(filePath, "utf8")) as {
        audioPassthrough?: boolean;
        audioDevice?: string;
      };
      if (typeof raw.audioPassthrough === "boolean") {
        this.osBridge.audioPassthrough = raw.audioPassthrough;
        this.player.setAudioPassthrough(raw.audioPassthrough);
      }
      if (typeof raw.audioDevice === "string" && raw.audioDevice.trim()) {
        this.player.setAudioDevice(raw.audioDevice.trim());
      }
    } catch {
      /* ignore corrupted settings file */
    }
  }

  private savePersistedAudioSettings(filePath: string) {
    try {
      fs.writeFileSync(
        filePath,
        JSON.stringify(
          {
            audioPassthrough: this.osBridge.audioPassthrough,
            audioDevice: this.player.mpv.audioDevice
          },
          null,
          2
        ),
        "utf8"
      );
    } catch {
      /* ignore write error */
    }
  }

  private loadPersistedSystemPrefs(filePath: string) {
    if (!fs.existsSync(filePath)) return;
    try {
      const raw = JSON.parse(fs.readFileSync(filePath, "utf8")) as Record<string, unknown>;
      if (raw && typeof raw === "object" && !Array.isArray(raw)) {
        this.systemPrefs = raw;
        this.applyPlaybackPrefsToPlayer();
      }
    } catch {
      /* ignore corrupted prefs */
    }
  }

  private savePersistedSystemPrefs(filePath: string) {
    try {
      fs.writeFileSync(filePath, JSON.stringify(this.systemPrefs, null, 2), "utf8");
    } catch {
      /* ignore write error */
    }
  }

  private applyPlaybackPrefsToPlayer() {
    this.player.setPlaybackPrefs({
      audioDelayMs: typeof this.systemPrefs.audioDelayMs === "number" ? this.systemPrefs.audioDelayMs : undefined,
      preferredAudioLang:
        this.systemPrefs.preferredAudioLang === "zh" ||
        this.systemPrefs.preferredAudioLang === "en" ||
        this.systemPrefs.preferredAudioLang === "orig"
          ? this.systemPrefs.preferredAudioLang
          : undefined,
      preferredSubLang:
        this.systemPrefs.preferredSubLang === "zh" ||
        this.systemPrefs.preferredSubLang === "en" ||
        this.systemPrefs.preferredSubLang === "off"
          ? this.systemPrefs.preferredSubLang
          : undefined
    });
  }

  private async applyProxyFromPrefs() {
    const rawProxy = typeof this.systemPrefs.proxyURL === "string" ? this.systemPrefs.proxyURL.trim() : "";
    this.player.mpv.setProxyUrl(rawProxy);
    try {
      if (rawProxy) {
        await session.defaultSession.setProxy({
          proxyRules: rawProxy,
          proxyBypassRules: "127.0.0.1,localhost,<local>,192.168.0.0/16,10.0.0.0/8,172.16.0.0/12"
        });
      } else {
        await session.defaultSession.setProxy({ mode: "system" });
      }
    } catch {
      /* ignore invalid proxy strings */
    }
  }

  private setupAerialAndCasting(userDataDir: string, systemPrefsFile: string) {
    const isActivityIdle = () =>
      !this.player.isActive &&
      !this.drmPlayer.isActive &&
      !this.channelMgr?.activeChannel &&
      !this.castCoordinator?.activeSession &&
      !this.isAirplayMirroring;

    this.aerialCache = new AerialCacheManager({
      userDataDir,
      isIdle: isActivityIdle,
      dirs: Array.isArray(this.systemPrefs.aerialVideoDirs)
        ? (this.systemPrefs.aerialVideoDirs as string[])
        : []
    });
    this.controlServer.aerialCache = this.aerialCache;

    this.castCoordinator = new CastSessionCoordinator({
      getDlnaRenderer: () => this.dlnaRenderer,
      isPlayerActive: () => this.player.isActive,
      pausePlayer: (paused) => this.player.setPaused(paused),
      seekPlayer: (seconds) => this.player.seek(seconds),
      stopPlayer: () => this.player.stop(),
      stopDrmPlayer: () => this.drmPlayer.stop(),
      suspendChannel: () => this.channelMgr?.suspendActive(),
      pauseAerialCache: (reason) => this.aerialCache?.pauseForActivity(reason),
      keepDisplayAwake: (awake) => this.osBridge.keepDisplayAwake(awake),
      sendToRenderer: (cmd) => this.mainWindow?.webContents.send("cora:remote-cmd", cmd),
      broadcastCastState: (payload) => this.controlServer.broadcastJSON(payload)
    });

    const cleanHost = os.hostname().replace(/\.local$/i, "") || "CoraOS";
    const castingName =
      typeof this.systemPrefs.castingName === "string" && this.systemPrefs.castingName.trim()
        ? this.systemPrefs.castingName.trim()
        : `CoraOS (${cleanHost})`;

    const dlnaCallbacks = {
      onUriChange: (spec: { sessionId: string; uri: string }) => this.castCoordinator.handleDlnaUriChange(spec),
      onPlay: (spec: Parameters<typeof this.castCoordinator.handleDlnaPlay>[0]) => this.castCoordinator.handleDlnaPlay(spec),
      onPause: () => this.castCoordinator.handleDlnaPause(),
      onSeek: (seconds: number) => this.castCoordinator.handleDlnaSeek(seconds),
      onStop: () => this.castCoordinator.handleDlnaStop(),
      onSetVolume: (vol: number) => {
        this.volume = Math.max(0, Math.min(100, Math.round(vol)));
        if (this.isMuted) {
          this.isMuted = false;
          this.osBridge.setSystemMute(false);
        }
        this.osBridge.setSystemVolume(this.volume);
        this.emitVolumeHud();
        this.pushState();
      },
      onSetMute: (muted: boolean) => {
        this.isMuted = Boolean(muted);
        this.osBridge.setSystemMute(this.isMuted);
        this.emitVolumeHud();
        this.pushState();
      },
      getVolumeState: () => ({ volume: this.volume, muted: this.isMuted })
    };

    if (this.controlServer.dlnaRenderer) {
      this.dlnaRenderer = this.controlServer.dlnaRenderer;
      this.dlnaRenderer.setFriendlyName(castingName);
      this.dlnaRenderer.setCallbacks(dlnaCallbacks);
    } else {
      this.dlnaRenderer = new DlnaRenderer({
        deviceId: this.controlServer.deviceId,
        friendlyName: castingName,
        getPrimaryIP: () => this.controlServer.primaryIP,
        getLanIPs: () => this.controlServer.lanIPs,
        getPort: () => this.controlServer.port,
        callbacks: dlnaCallbacks
      });
      this.controlServer.dlnaRenderer = this.dlnaRenderer;
    }

    this.uxplayManager = new UxPlayManager({
      projectRoot: this.projectRoot,
      friendlyName: castingName,
      isTvos: isTVOS,
      onMirrorStateChange: (active) => {
        this.isAirplayMirroring = active;
        if (active) {
          this.aerialCache?.pauseForActivity("airplay_mirror");
          this.player.stop();
          this.drmPlayer.stop();
          void this.channelMgr?.suspendActive();
          this.osBridge.keepDisplayAwake(true);
        } else {
          this.osBridge.keepDisplayAwake(false);
        }
        this.syncUnderlayWindowMode();
        this.pushState();
      },
      onStatusChange: () => {
        this.pushState();
      }
    });
    this.controlServer.uxplayManager = this.uxplayManager;

    this.controlServer.castingHandlers = {
      stopDlna: () => this.castCoordinator.stopFromHost(),
      reportDlnaState: (spec) => this.castCoordinator.reportStateFromClient(spec),
      toggleService: async (service, enabled, name) => {
        const patch: Record<string, unknown> =
          service === "dlna" ? { dlnaEnabled: enabled } : { airplayEnabled: enabled };
        if (typeof name === "string") {
          patch.castingName = name.trim();
        }
        this.systemPrefs = { ...this.systemPrefs, ...patch };
        this.savePersistedSystemPrefs(systemPrefsFile);
        this.applyCastingAndAerialPrefs();
        this.pushState();
        return { ok: true };
      }
    };

    this.applyCastingAndAerialPrefs();

    const bootCacheTimer = setTimeout(() => {
      if (isActivityIdle()) {
        void this.aerialCache?.refreshCache();
      }
    }, 20_000);
    bootCacheTimer.unref?.();

    if (this.aerialIdleTimer) clearInterval(this.aerialIdleTimer);
    this.aerialIdleTimer = setInterval(() => {
      if (isActivityIdle()) {
        void this.aerialCache?.refreshCache();
      }
    }, 120_000);
    this.aerialIdleTimer.unref?.();
  }

  private applyCastingAndAerialPrefs() {
    if (this.aerialCache) {
      const dirs = Array.isArray(this.systemPrefs.aerialVideoDirs)
        ? (this.systemPrefs.aerialVideoDirs as string[])
        : [];
      this.aerialCache.setDirs(dirs);
    }
    const cleanHost = os.hostname().replace(/\.local$/i, "") || "CoraOS";
    const castingName =
      typeof this.systemPrefs.castingName === "string" && this.systemPrefs.castingName.trim()
        ? this.systemPrefs.castingName.trim()
        : `CoraOS (${cleanHost})`;
    if (this.dlnaRenderer) {
      this.dlnaRenderer.setFriendlyName(castingName);
      this.dlnaRenderer.setEnabled(this.systemPrefs.dlnaEnabled !== false);
    }
    if (this.uxplayManager) {
      this.uxplayManager.setFriendlyName(castingName);
      this.uxplayManager.setEnabled(this.systemPrefs.airplayEnabled !== false);
    }
  }

  private emitVolumeHud() {
    this.mainWindow?.webContents.send("cora:remote-cmd", {
      type: "volume_hud",
      volume: this.volume,
      isMuted: this.isMuted,
      passthrough: this.player.isPassthroughBitstreamActive
    });
  }

  private pushState() {
    this.controlServer.broadcastState(this.makeSnapshot());
  }
}

process.on("uncaughtException", (err) => {
  sysLog.error("CrashGuard", `主进程未捕获异常: ${err.stack || err.message}`);
});

process.on("unhandledRejection", (reason) => {
  sysLog.error("CrashGuard", `未处理 Promise 拒绝: ${reason instanceof Error ? reason.stack || reason.message : String(reason)}`);
});

const host = new CrossHostApp();
const bootVmInfo = detectVirtualMachine();
const bootMemProfile = detectMemoryProfile();

app.commandLine.appendSwitch("ignore-gpu-blocklist");
app.commandLine.appendSwitch("force-gpu-mem-available-mb", String(bootMemProfile.gpuMemMb));
app.commandLine.appendSwitch("renderer-process-limit", String(bootMemProfile.rendererProcessLimit));
app.commandLine.appendSwitch("js-flags", `--max-old-space-size=${bootMemProfile.v8MaxOldSpaceMb}`);
app.commandLine.appendSwitch("disk-cache-size", String(bootMemProfile.diskCacheSizeMb * 1024 * 1024));
if (!bootVmInfo.isVM && bootMemProfile.tier !== "compact" && (process.platform !== "linux" || process.env.CORA_ENABLE_WEBGPU === "1")) {
  app.commandLine.appendSwitch("enable-unsafe-webgpu");
}
function registerLinuxWidevineIfPresent(): void {
  const archDir = process.arch === "arm64" ? "linux_arm64" : "linux_x64";
  const baseDirs = [
    "/opt/CoraOS/WidevineCdm",
    "/var/lib/coraos/WidevineCdm",
    "/opt/google/chrome/WidevineCdm",
    "/usr/lib/chromium/WidevineCdm"
  ];
  for (const dir of baseDirs) {
    const manifestPath = path.join(dir, "manifest.json");
    const soCandidates = [
      path.join(dir, "_platform_specific", archDir, "libwidevinecdm.so"),
      path.join(dir, "libwidevinecdm.so")
    ];
    const soPath = soCandidates.find((p) => fs.existsSync(p));
    if (!soPath) continue;
    let version = "4.10.2830.0";
    try {
      if (fs.existsSync(manifestPath)) {
        const parsed = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as { version?: string };
        if (parsed?.version) version = String(parsed.version);
      }
    } catch {
      /* use default version */
    }
    app.commandLine.appendSwitch("widevine-cdm-path", soPath);
    app.commandLine.appendSwitch("widevine-cdm-version", version);
    sysLog.info("DRM", `已自动加载 Linux Widevine CDM (${version}): ${soPath}`);
    return;
  }
}

if (process.platform === "linux") {
  app.commandLine.appendSwitch("ozone-platform-hint", "auto");
  app.commandLine.appendSwitch("enable-gpu-rasterization");
  app.commandLine.appendSwitch("enable-zero-copy");
  registerLinuxWidevineIfPresent();
  if (bootVmInfo.isVM) {
    // 虚拟机中禁用强制 Vulkan（避免 Mesa 回退到 lavapipe CPU 软算），让虚拟 3D 驱动走硬件 OpenGL
    app.commandLine.appendSwitch("enable-features", "UseOzonePlatform,WaylandWindowDecorations");
    app.commandLine.appendSwitch("disable-features", "Vulkan,WaylandLinuxDrmSyncobj");
  } else {
    // 开启 VA-API 硬件视频解码与 HEVC/H.265 平台解码支持，让腾讯视频 SuperPlayer / MSE 4K 走 Intel/AMD 核显硬解；
    // 默认走成熟稳定的 EGL/OpenGL 合成，并禁用 WaylandLinuxDrmSyncobj 以消除 Intel i915 + wlroots/labwc 显式同步围栏竞争导致的画面撕裂
    app.commandLine.appendSwitch("num-raster-threads", "4");
    app.commandLine.appendSwitch("enable-accelerated-video-decode");
    const enableVulkan = process.env.CORA_ENABLE_VULKAN === "1";
    const features = [
      "UseOzonePlatform",
      "WaylandWindowDecorations",
      "VaapiVideoDecodeLinuxGL",
      "VaapiVideoDecoder",
      "PlatformHEVCDecoderSupport",
      ...(enableVulkan ? ["Vulkan"] : [])
    ];
    app.commandLine.appendSwitch("enable-features", features.join(","));
    if (!enableVulkan) {
      app.commandLine.appendSwitch("disable-features", "Vulkan,WaylandLinuxDrmSyncobj");
    }
  }
}

void app.whenReady().then(() => host.bootstrap());

app.on("window-all-closed", () => {
  app.quit();
});
