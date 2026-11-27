import { app, BrowserWindow, dialog, ipcMain, nativeImage, screen, session, shell } from "electron";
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
import { PlayerCoordinator } from "./player/playerCoordinator";
import { LocalControlServer } from "./server/controlServer";
import { CecBridge } from "./system/cecBridge";
import { DisplayBridge } from "./system/displayBridge";
import { OSBridge } from "./system/osBridge";
import { sysLog } from "./system/systemLogger";
import { testAIConnection } from "./ai/llmClient";
import {
  createEmptyPlayerTelemetry,
  DEFAULT_CHANNELS,
  type ConnectedPlayerInfo,
  type PlayerTelemetry,
  type RemoteCommand,
  type ServerStateSnapshot,
  type StreamingChannel,
  type TVSceneMode
} from "./types";

const isTVOS = process.argv.includes("--tvos") || process.env.CORA_TVOS === "1" || process.env.MACTV_TVOS === "1";

function locateProjectRoot(): string {
  const envRoot = process.env.CORA_ROOT || process.env.MACTV_ROOT;
  if (envRoot && fs.existsSync(path.join(envRoot, "TVWebUI"))) {
    return envRoot;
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
  private osBridge = new OSBridge();
  private cecBridge = new CecBridge();
  private displayBridge!: DisplayBridge;

  private scene: TVSceneMode = "launcher";
  private activeAppName = "CoraOS 桌面";
  private channels: StreamingChannel[] = DEFAULT_CHANNELS;
  private playerTelemetry: PlayerTelemetry = createEmptyPlayerTelemetry();
  private syncedWebDAVServers: Array<{ id: string; name: string; baseURL: string; username: string }> = [];
  private connectedPlayers: ConnectedPlayerInfo[] = [];
  private volume = 50;
  private isMuted = false;
  private systemPrefs: Record<string, unknown> = {};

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
    sysLog.info("Boot", `CoraOS 跨平台宿主启动 (${process.platform}/${process.arch})`);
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

    this.controlServer = new LocalControlServer({
      remoteWebRoot: path.join(this.projectRoot, "RemoteWeb"),
      tvWebUIRoot: path.join(this.projectRoot, "TVWebUI", "dist"),
      gamesRoot: path.join(this.projectRoot, "Games"),
      appsRoot: path.join(this.projectRoot, "Apps"),
      userDataDir
    });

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
          spec.provider === "mimo" || spec.provider === "doubao" ? (spec.provider as TTSProvider) : undefined;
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
      this.pushState();
      this.mainWindow?.webContents.send("cora:remote-cmd", {
        type: "network_changed",
        stringValue: this.controlServer.serverURLString,
        url: this.controlServer.mdnsURLString
      });
    };
    this.controlServer.systemHandlers = {
      getStatus: () => ({
        platform: process.platform,
        arch: process.arch,
        deviceId: this.controlServer.deviceId,
        hostname: os.hostname().replace(/\.local$/, ""),
        serverURL: this.controlServer.serverURLString,
        mdnsURL: this.controlServer.mdnsURLString,
        qrURL: this.controlServer.qrURLString,
        lanIPs: this.controlServer.lanIPs,
        tvosMode: isTVOS,
        connectedClients: this.connectedPlayers.length,
        players: this.connectedPlayers,
        mpvAvailable: this.player.mpv.available,
        mpvVersion: this.player.mpv.version,
        ffmpegAvailable: this.player.fallback.available,
        hdrEnabled: isTVOS && process.platform === "linux",
        audioPassthrough: this.osBridge.audioPassthrough,
        audioDevice: this.player.mpv.audioDevice,
        passthroughDetail: this.player.mpv.passthroughCapabilitySummary,
        volume: this.volume,
        isMuted: this.isMuted,
        audioDevices: this.player.mpv.available
          ? this.player.mpv.listAudioDevices()
          : this.osBridge.listAudioDevices(),
        wifi: this.osBridge.getWifiState(),
        bluetooth: this.osBridge.getBluetoothState(),
        cecSupported: this.cecBridge.supported || this.osBridge.isCecAvailable(),
        openAtLogin: this.osBridge.getOpenAtLogin(),
        networkInfo: this.osBridge.getNetworkDiagnostics(),
        storage: this.controlServer.getStorageStats(),
        prefs: this.systemPrefs
      }),
      setAudioPassthrough: (enabled) => {
        this.osBridge.audioPassthrough = enabled;
        this.player.setAudioPassthrough(enabled);
        this.savePersistedAudioSettings(audioSettingsFile);
        return { ok: true, audioPassthrough: enabled };
      },
      selectAudioDevice: async (id) => {
        const target = id || "auto";
        this.player.setAudioDevice(target);
        await this.osBridge.selectAudioDevice(target);
        this.savePersistedAudioSettings(audioSettingsFile);
        return { ok: true };
      },
      scanWifi: () => this.osBridge.scanWifi(),
      connectWifi: (ssid, password) => this.osBridge.connectWifi(ssid, password),
      scanBluetooth: () => this.osBridge.scanBluetooth(),
      pairBluetooth: (mac, action) => this.osBridge.pairBluetooth(mac, action),
      powerAction: async (action) => {
        if (action === "fullscreen") {
          this.toggleHostFullscreen();
          return { ok: true };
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
          this.isMuted = false;
          this.osBridge.setSystemVolume(this.volume);
        }
        this.pushState();
        return { ok: true, volume: this.volume, isMuted: this.isMuted };
      },
      savePrefs: async (patch) => {
        const prevLogin = this.systemPrefs.openAtLogin;
        this.systemPrefs = { ...this.systemPrefs, ...patch };
        this.savePersistedSystemPrefs(systemPrefsFile);
        this.applyPlaybackPrefsToPlayer();
        this.cecBridge.enabled = this.systemPrefs.cecEnabled !== false;
        if (typeof patch.openAtLogin === "boolean" && patch.openAtLogin !== prevLogin) {
          this.osBridge.setOpenAtLogin(patch.openAtLogin, path.join(__dirname, "main.js"));
        }
        await this.applyProxyFromPrefs();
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
      checkUpdate: () => this.osBridge.checkGitUpdate(this.projectRoot),
      applyUpdate: () => this.osBridge.applyGitUpdate(this.projectRoot)
    };

    const port = await this.controlServer.start(8765);
    this.player.setLocalHTTPPort(port);

    this.player.onTick = (tick) => {
      this.mainWindow?.webContents.send("cora:player-tick", tick);
      if (tick.isActive) {
        this.playerTelemetry.currentTime = tick.currentTime;
        this.playerTelemetry.duration = tick.duration;
        this.playerTelemetry.paused = !tick.isPlaying;
        this.playerTelemetry.playbackRate = tick.playbackRate;
      }
    };

    this.player.onFallbackDirective = (dir) => {
      this.mainWindow?.webContents.send("cora:fallback-video", dir);
    };

    this.player.onWindowModeChange = (mpvPlaying) => {
      if (!this.mainWindow) return;
      if (mpvPlaying) {
        // `mpv` 使用 `--ontop` 处于 floating 层（高于普通桌面应用），Electron HUD 使用 `status` 层严格叠在 `mpv` 之上
        this.mainWindow.setAlwaysOnTop(true, "status");
        this.player.syncBounds(this.mainWindow.getContentBounds());
        this.mainWindow.focus();
      } else {
        this.mainWindow.setAlwaysOnTop(false);
      }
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
  }

  private activeProfile(): { id: string; name: string; isKids: boolean } {
    const profiles = Array.isArray(this.systemPrefs.profiles)
      ? (this.systemPrefs.profiles as Array<{ id?: string; name?: string; isKids?: boolean }>)
      : [];
    const activeId = typeof this.systemPrefs.activeProfileId === "string" ? this.systemPrefs.activeProfileId : "";
    const p = profiles.find((x) => x.id === activeId) ?? profiles[0];
    return { id: p?.id || "default", name: p?.name || "主人", isKids: !!p?.isKids };
  }

  private async captureActiveScreen(opts?: { includeSubtitles?: boolean }): Promise<ScreenCaptureResult> {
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

    const win = new BrowserWindow({
      width: isTVOS ? width : Math.min(1600, width),
      height: isTVOS ? height : Math.min(960, height),
      fullscreen: isTVOS && process.platform !== "darwin",
      simpleFullscreen: isTVOS && process.platform === "darwin",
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
          this.returnToLauncher();
        } else if (msg.type === "toggleAiHud") {
          this.mainWindow?.webContents.send("cora:remote-cmd", { type: "ai", action: "toggle" });
          this.mainWindow?.webContents.focus();
        } else if (msg.type === "sceneChange" || msg.type === "telemetry") {
          if (msg.scene) this.scene = msg.scene;
          if (msg.telemetry) Object.assign(this.playerTelemetry, msg.telemetry);
          this.pushState();
        }
      }
    );

    const syncChildBounds = () => {
      this.channelMgr?.syncBounds();
      if (this.player.isActive) {
        this.player.syncBounds(win.getContentBounds());
      }
    };
    win.on("resize", syncChildBounds);
    win.on("move", syncChildBounds);
    win.on("closed", () => {
      void this.displayBridge.restoreDesktopMode();
      this.player.dispose();
      this.cecBridge.stop();
      this.controlServer.stop();
      this.mainWindow = null;
    });

    const entryURL = process.env.CORA_VITE_URL || process.env.MACTV_VITE_URL || `http://127.0.0.1:${port}/tv/index.html`;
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
          this.channelMgr?.setAIEdgeGlow(visible, captureInput);
          break;
        }
        case "openExternalChannel": {
          const channelId = String(msg.channelId || "");
          const ch = this.channels.find((c) => c.id === channelId);
          if (ch) this.openExternalWebChannel(ch);
          break;
        }
        case "nativePlayer.open": {
          const url = String(msg.url || "");
          const authHeader = String(msg.authHeader || "");
          const startSeconds = Number(msg.startSeconds || 0);
          this.osBridge.keepDisplayAwake(true);
          void this.player.open(url, authHeader || undefined, startSeconds, this.mainWindow?.getContentBounds());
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
        case "nativePlayer.stop":
          this.player.stop();
          this.osBridge.keepDisplayAwake(false);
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
          const gamesDir = path.join(this.projectRoot, "Games");
          fs.mkdirSync(gamesDir, { recursive: true });
          void shell.openPath(gamesDir);
          break;
        }
        case "openAppsFolder": {
          const appsDir = path.join(this.projectRoot, "Apps");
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
        case "syncState": {
          if (typeof msg.scene === "string") this.scene = msg.scene as TVSceneMode;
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
      }
    });

    ipcMain.on("cora:channel-msg", (_ev, msg: Record<string, unknown>) => {
      const type = String(msg.type || "");
      if (type === "exitToLauncher") {
        this.returnToLauncher();
      } else if (type === "sceneChange" || type === "telemetry") {
        if (typeof msg.scene === "string") this.scene = msg.scene as TVSceneMode;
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
      this.returnToLauncher();
      return { ok: true, appId: "home" };
    }
    this.channelMgr?.close();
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
    if (this.player.isActive) {
      if (action === "togglePlay") this.player.togglePlay();
      else if (action === "seekTo" && typeof value === "number") this.player.seek(value);
      else if (action === "seekDelta" && typeof value === "number") this.player.seekDelta(value);
      else if (action === "setRate" && typeof value === "number") this.player.setRate(value);
      else if (action === "selectAudioTrack" && typeof value === "number") this.player.selectAudioTrack(value);
      else if (action === "stop") this.player.stop();
      return { ok: true, engine: "native", action };
    }
    if (this.channelMgr?.activeChannel) {
      const handled = await this.channelMgr.dispatchCommand({ type: "player", action, value });
      return { ok: handled, engine: "channel", action };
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

  private openExternalWebChannel(channel: StreamingChannel) {
    this.player.stop();
    this.osBridge.keepDisplayAwake(true);
    this.playerTelemetry = createEmptyPlayerTelemetry();
    this.activeAppName = channel.title;
    this.scene =
      channel.adapterId === "bilibili"
        ? "bilibili.browse"
        : channel.adapterId === "youtube-tv"
          ? "youtube.tv"
          : "web.generic";
    this.channelMgr?.open(channel);
    this.pushState();
  }

  private returnToLauncher() {
    this.player.stop();
    this.osBridge.keepDisplayAwake(false);
    this.channelMgr?.close();
    this.playerTelemetry = createEmptyPlayerTelemetry();
    this.scene = "launcher";
    this.activeAppName = "CoraOS 桌面";
    this.mainWindow?.webContents.send("cora:remote-cmd", { type: "home" });
    this.mainWindow?.focus();
    this.pushState();
  }

  private handleRemoteCommand(cmd: RemoteCommand) {
    switch (cmd.type) {
      case "home":
        this.returnToLauncher();
        return;
      case "ai":
        this.mainWindow?.webContents.send("cora:remote-cmd", cmd);
        this.mainWindow?.webContents.focus();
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
          this.channelMgr?.close();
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
          this.isMuted = false;
          this.osBridge.setSystemVolume(this.volume);
        } else if (cmd.action === "volume_down") {
          if (this.player.isPassthroughBitstreamActive) {
            this.cecBridge.sendAudioKey("volume_down");
          }
          this.volume = Math.max(0, this.volume - 6);
          this.osBridge.setSystemVolume(this.volume);
        } else if (cmd.action === "mute") {
          if (this.player.isPassthroughBitstreamActive) {
            this.cecBridge.sendAudioKey("mute");
          }
          this.isMuted = this.osBridge.toggleMute();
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
          void this.osBridge.powerAction("sleep");
        }
        return;
      }
      default: {
        if (this.channelMgr?.activeChannel) {
          if (cmd.type === "nas") {
            this.channelMgr.close();
            this.mainWindow?.webContents.send("cora:remote-cmd", cmd);
            return;
          }
          void this.channelMgr.dispatchCommand(cmd).then((handled) => {
            if (!handled && cmd.type === "nav" && cmd.key === "back") {
              if (!this.channelMgr?.goBackOrExit()) {
                this.returnToLauncher();
              }
            }
          });
        } else {
          this.mainWindow?.webContents.send("cora:remote-cmd", cmd);
        }
      }
    }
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
      scene: this.scene,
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
      webdavServers: this.syncedWebDAVServers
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

  private pushState() {
    this.controlServer.broadcastState(this.makeSnapshot());
  }
}

const host = new CrossHostApp();

app.commandLine.appendSwitch("enable-unsafe-webgpu");
app.commandLine.appendSwitch("ignore-gpu-blocklist");
if (process.platform === "linux") {
  app.commandLine.appendSwitch("ozone-platform-hint", "auto");
  app.commandLine.appendSwitch("enable-features", "UseOzonePlatform,WaylandWindowDecorations,Vulkan");
}

void app.whenReady().then(() => host.bootstrap());

app.on("window-all-closed", () => {
  app.quit();
});
