import { BrowserWindow, WebContentsView, nativeImage, session, type Rectangle, type WebContents } from "electron";
import { sysLog } from "../system/systemLogger";
import type { DrmAuthStatus, DrmKernelTickPayload, DrmMediaRequest } from "../types";
import { getDrmProvider, type DrmKernelScripts, type DrmProviderSpec } from "./drmProviders";

function createIdleTick(): DrmKernelTickPayload {
  return {
    isActive: false,
    provider: null,
    mediaId: null,
    isPlaying: false,
    isBuffering: false,
    currentTime: 0,
    duration: 0,
    playbackRate: 1,
    activeQuality: "fhd",
    qualities: [],
    isPreview: false,
    previewDurationSec: 0,
    ended: false,
    error: null
  };
}

/**
 * 版权视频第一方 DRM 解码底层画布引擎：
 * - 在主透明桌面之下维护一层无边框、纯黑背景的官方第一方播放器解码窗口 (`underlayWin`)；
 * - 通过 CDP `Fetch.enable` 在本地内存拦截 `https://<provider-origin>/__cora_drm_kernel__`，
 *   保留平台完整一等域名身份、Cookie、WASM `cKey` 签名与商业 DRM 解密链路，同时彻底屏蔽平台网页 DOM；
 * - 另提供纯粹的官方扫码授权浮层 (`WebContentsView`)，登录完成即刷盘 Cookie 并自动重载解封当前正片。
 */
export class DrmKernelEngine {
  private underlayWin: BrowserWindow | null = null;
  private underlayUrlOrigin: string | null = null;
  private underlayReady = false;
  private authView: WebContentsView | null = null;
  private authHostWin: BrowserWindow | null = null;
  private authProviderId: string | null = null;
  private authPollTimer: NodeJS.Timeout | null = null;

  public isActive = false;
  private currentReq: DrmMediaRequest | null = null;
  private lastBounds: Rectangle | undefined;
  private lastTick: DrmKernelTickPayload = createIdleTick();
  private tickEmitAt = 0;

  public onTick?: (tick: DrmKernelTickPayload) => void;
  public onWindowStateNeeded?: (playing: boolean) => void;
  public onAuthChanged?: (status: DrmAuthStatus) => void;

  constructor(private readonly preloadDrmKernelPath: string) {}

  public get activeRequest(): DrmMediaRequest | null {
    return this.currentReq;
  }

  public get currentTick(): DrmKernelTickPayload {
    return this.lastTick;
  }

  public get isAuthOpen(): boolean {
    return Boolean(this.authView && !this.authView.webContents.isDestroyed());
  }

  private attachVirtualOriginInterceptor(
    wc: WebContents,
    htmlProvider: () => Promise<string>
  ): void {
    try {
      if (!wc.debugger.isAttached()) {
        wc.debugger.attach("1.3");
      }
      void wc.debugger.sendCommand("Fetch.enable", {
        patterns: [{ urlPattern: "https://*/__cora_drm_*", requestStage: "Request" }]
      });
      wc.debugger.on("message", (_event, method, params) => {
        if (method !== "Fetch.requestPaused") return;
        const p = params as { requestId?: string; request?: { url?: string } };
        const reqId = p.requestId;
        if (!reqId) return;
        const reqUrl = p.request?.url || "";
        if (!reqUrl.includes("/__cora_drm_")) {
          void wc.debugger.sendCommand("Fetch.continueRequest", { requestId: reqId }).catch(() => {});
          return;
        }
        void htmlProvider()
          .then((html) => {
            if (wc.isDestroyed()) return;
            const body = Buffer.from(html, "utf8").toString("base64");
            return wc.debugger.sendCommand("Fetch.fulfillRequest", {
              requestId: reqId,
              responseCode: 200,
              responseHeaders: [
                { name: "Content-Type", value: "text/html; charset=utf-8" },
                { name: "Cache-Control", value: "no-store" }
              ],
              body
            });
          })
          .catch(() => {
            if (!wc.isDestroyed()) {
              void wc.debugger.sendCommand("Fetch.continueRequest", { requestId: reqId }).catch(() => {});
            }
          });
      });
    } catch (err) {
      sysLog.warn("DrmKernel", `挂载本地同源注入拦截失败: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private ensureUnderlayWindow(provider: DrmProviderSpec, bounds?: Rectangle): BrowserWindow {
    if (this.underlayWin && !this.underlayWin.isDestroyed()) {
      return this.underlayWin;
    }

    const win = new BrowserWindow({
      x: bounds?.x ?? 0,
      y: bounds?.y ?? 0,
      width: Math.max(320, bounds?.width ?? 1280),
      height: Math.max(200, bounds?.height ?? 720),
      title: "CoraOS-DRM-Underlay",
      show: false,
      frame: false,
      hasShadow: false,
      focusable: false,
      skipTaskbar: true,
      resizable: false,
      movable: false,
      fullscreenable: false,
      backgroundColor: "#000000",
      webPreferences: {
        preload: this.preloadDrmKernelPath,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false,
        autoplayPolicy: "no-user-gesture-required",
        backgroundThrottling: false
      }
    });

    if (process.platform === "darwin") {
      win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
      win.setAlwaysOnTop(true, "floating");
    } else if (process.platform === "linux") {
      // Keep DRM video canvas strictly underneath CoraOS transparent OSD shell on Wayland/labwc
      win.setAlwaysOnTop(false);
    }

    this.attachVirtualOriginInterceptor(win.webContents, async () => {
      const req = this.currentReq ?? { provider: provider.id, mediaId: "" };
      const p = getDrmProvider(req.provider) || provider;
      const scripts: Partial<DrmKernelScripts> | undefined = p.resolveScripts ? await p.resolveScripts() : undefined;
      return p.buildKernelHtml(req, scripts);
    });

    win.webContents.setAudioMuted(false);
    win.webContents.on("did-finish-load", () => {
      this.underlayReady = true;
    });
    win.on("closed", () => {
      this.underlayWin = null;
      this.underlayReady = false;
      this.underlayUrlOrigin = null;
    });

    this.underlayWin = win;
    return win;
  }

  public async open(req: DrmMediaRequest, bounds?: Rectangle): Promise<void> {
    const provider = getDrmProvider(req.provider);
    if (!provider) {
      this.lastTick = {
        ...createIdleTick(),
        isActive: true,
        provider: req.provider,
        mediaId: req.mediaId,
        error: `未注册版权内核提供方: ${req.provider}`
      };
      this.onTick?.(this.lastTick);
      return;
    }

    this.currentReq = req;
    this.isActive = true;
    if (bounds) this.lastBounds = bounds;
    this.lastTick = {
      ...createIdleTick(),
      isActive: true,
      provider: provider.id,
      mediaId: req.mediaId,
      isBuffering: true,
      currentTime: req.startSeconds && req.startSeconds > 1 ? req.startSeconds : 0,
      activeQuality: req.quality || "fhd"
    };
    this.onTick?.(this.lastTick);
    this.onWindowStateNeeded?.(true);

    const win = this.ensureUnderlayWindow(provider, this.lastBounds);
    if (this.lastBounds) {
      try {
        win.setBounds(this.lastBounds);
      } catch {
        /* ignore */
      }
    }
    if (process.platform === "darwin") {
      win.setAlwaysOnTop(true, "floating");
    }
    win.webContents.setAudioMuted(false);
    win.showInactive();

    if (this.underlayReady && this.underlayUrlOrigin === provider.origin) {
      win.webContents.send("cora:drm-kernel-cmd", { action: "load", req });
      return;
    }

    this.underlayReady = false;
    this.underlayUrlOrigin = provider.origin;
    await win.loadURL(`${provider.origin}/__cora_drm_kernel__?_t=${Date.now()}`);
  }

  public syncBounds(bounds: Rectangle) {
    this.lastBounds = bounds;
    if (this.underlayWin && !this.underlayWin.isDestroyed() && this.isActive) {
      try {
        this.underlayWin.setBounds(bounds);
      } catch {
        /* ignore */
      }
    }
    if (this.authView && !this.authView.webContents.isDestroyed()) {
      try {
        this.authView.setBounds({ x: 0, y: 0, width: bounds.width, height: bounds.height });
      } catch {
        /* ignore */
      }
    }
  }

  public sendCommand(cmd: Record<string, unknown>) {
    if (!this.isActive || !this.underlayWin || this.underlayWin.isDestroyed()) return;
    this.underlayWin.webContents.send("cora:drm-kernel-cmd", cmd);
  }

  public togglePlay() {
    this.sendCommand({ action: "togglePlay" });
  }

  public seek(time: number) {
    this.sendCommand({ action: "seek", time });
  }

  public seekDelta(delta: number) {
    this.sendCommand({ action: "seekDelta", delta });
  }

  public setRate(rate: number) {
    this.sendCommand({ action: "setRate", rate });
  }

  public setQuality(quality: string) {
    if (this.currentReq) {
      this.currentReq = { ...this.currentReq, quality };
    }
    this.sendCommand({ action: "setQuality", quality });
  }

  public handleKernelTick(payload: Record<string, unknown>) {
    if (!this.isActive) return;
    const prevTick = this.lastTick;
    const next: DrmKernelTickPayload = {
      isActive: true,
      provider: typeof payload.provider === "string" ? payload.provider : this.currentReq?.provider ?? null,
      mediaId: typeof payload.mediaId === "string" ? payload.mediaId : this.currentReq?.mediaId ?? null,
      isPlaying: Boolean(payload.isPlaying),
      isBuffering: Boolean(payload.isBuffering),
      currentTime: Number.isFinite(Number(payload.currentTime)) ? Number(payload.currentTime) : prevTick.currentTime,
      duration: Number.isFinite(Number(payload.duration)) ? Number(payload.duration) : prevTick.duration,
      playbackRate: Number.isFinite(Number(payload.playbackRate)) ? Number(payload.playbackRate) : 1,
      activeQuality: typeof payload.activeQuality === "string" ? payload.activeQuality : prevTick.activeQuality,
      qualities: Array.isArray(payload.qualities)
        ? (payload.qualities as DrmKernelTickPayload["qualities"])
        : prevTick.qualities,
      isPreview: Boolean(payload.isPreview),
      previewDurationSec: Number.isFinite(Number(payload.previewDurationSec))
        ? Number(payload.previewDurationSec)
        : 0,
      ended: Boolean(payload.ended),
      error: typeof payload.error === "string" && payload.error ? payload.error : null
    };
    this.lastTick = next;

    const now = Date.now();
    const urgent =
      next.ended !== prevTick.ended ||
      next.isPlaying !== prevTick.isPlaying ||
      next.isPreview !== prevTick.isPreview ||
      next.error !== prevTick.error ||
      (next.duration > 0 && prevTick.duration === 0);
    if (urgent || now - this.tickEmitAt >= 200) {
      this.tickEmitAt = now;
      this.onTick?.(next);
    }
  }

  public async captureFrame(maxWidth = 1280, quality = 78): Promise<{
    mimeType: "image/jpeg";
    base64: string;
    width: number;
    height: number;
  } | null> {
    if (!this.isActive || !this.underlayWin || this.underlayWin.isDestroyed()) return null;
    try {
      const img = await this.underlayWin.webContents.capturePage();
      if (img.isEmpty()) return null;
      const size = img.getSize();
      const resized = size.width > maxWidth ? img.resize({ width: maxWidth }) : img;
      const outSize = resized.getSize();
      return {
        mimeType: "image/jpeg",
        base64: (resized || nativeImage.createEmpty()).toJPEG(quality).toString("base64"),
        width: outSize.width,
        height: outSize.height
      };
    } catch {
      return null;
    }
  }

  public stop() {
    const wasActive = this.isActive;
    this.isActive = false;
    this.currentReq = null;
    this.lastTick = createIdleTick();
    if (this.underlayWin && !this.underlayWin.isDestroyed()) {
      try {
        this.underlayWin.webContents.send("cora:drm-kernel-cmd", { action: "stop" });
        this.underlayWin.webContents.setAudioMuted(true);
        this.underlayWin.hide();
      } catch {
        /* ignore */
      }
    }
    if (wasActive) {
      this.onTick?.(this.lastTick);
      this.onWindowStateNeeded?.(false);
    }
  }

  public async getAuthStatus(providerId: string): Promise<DrmAuthStatus> {
    const provider = getDrmProvider(providerId);
    if (!provider) {
      return { provider: providerId, loggedIn: false };
    }
    try {
      const allCookies = await session.defaultSession.cookies.get({});
      const scoped = allCookies.filter((c) => {
        const domain = (c.domain || "").replace(/^\./, "").toLowerCase();
        return provider.cookieDomains.some((d) => domain === d || domain.endsWith(`.${d}`));
      });
      return provider.evaluateAuthCookies(scoped);
    } catch {
      return { provider: providerId, loggedIn: false };
    }
  }

  public async openAuth(providerId: string, hostWin: BrowserWindow | null): Promise<{ ok: boolean; error?: string }> {
    const provider = getDrmProvider(providerId);
    if (!provider) return { ok: false, error: `未知平台 ${providerId}` };
    if (!hostWin || hostWin.isDestroyed()) return { ok: false, error: "主窗口未就绪" };

    this.closeAuth();

    this.authHostWin = hostWin;
    this.authProviderId = providerId;

    const view = new WebContentsView({
      webPreferences: {
        preload: this.preloadDrmKernelPath,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false
      }
    });
    this.authView = view;
    view.setBackgroundColor("#06070a");

    this.attachVirtualOriginInterceptor(view.webContents, async () => {
      const scripts = provider.resolveScripts ? await provider.resolveScripts() : undefined;
      return provider.buildAuthHtml(scripts);
    });

    view.webContents.setWindowOpenHandler(({ url }) => {
      void view.webContents.loadURL(url);
      return { action: "deny" };
    });

    view.webContents.on("before-input-event", (event, input) => {
      if (input.type === "keyDown" && (input.key === "Escape" || input.key === "Backspace")) {
        event.preventDefault();
        this.closeAuth();
      }
    });

    const b = hostWin.getContentBounds();
    view.setBounds({ x: 0, y: 0, width: b.width, height: b.height });
    hostWin.contentView.addChildView(view);
    view.webContents.focus();

    await view.webContents.loadURL(`${provider.origin}/__cora_drm_auth__?_t=${Date.now()}`);

    const prevStatus = await this.getAuthStatus(providerId);
    this.authPollTimer = setInterval(() => {
      if (!this.authView || this.authView.webContents.isDestroyed()) {
        this.stopAuthPoll();
        return;
      }
      void this.getAuthStatus(providerId).then((nextStatus) => {
        if (nextStatus.loggedIn && !prevStatus.loggedIn) {
          void this.completeLoginSuccess(providerId);
        }
      });
    }, 900);

    return { ok: true };
  }

  public handleAuthEvent(payload: Record<string, unknown>) {
    const type = String(payload.type || "");
    if (type === "close") {
      this.closeAuth();
      return;
    }
    if (type === "logged_in" && this.authProviderId) {
      void this.completeLoginSuccess(this.authProviderId);
    }
  }

  private async completeLoginSuccess(providerId: string) {
    this.stopAuthPoll();
    try {
      await session.defaultSession.cookies.flushStore();
    } catch {
      /* ignore */
    }
    const status = await this.getAuthStatus(providerId);
    this.closeAuth();
    this.onAuthChanged?.(status);

    // 若当前正片处于预览播放状态，使用新鉴权 Cookie 自动原地重载当前进度解锁完整 VIP 流
    if (status.loggedIn && this.isActive && this.currentReq && this.currentReq.provider === providerId) {
      const resumeSec = Math.floor(this.lastTick.currentTime || 0);
      await this.open(
        {
          ...this.currentReq,
          quality: this.currentReq.quality || "fhd",
          startSeconds: resumeSec > 3 ? resumeSec : this.currentReq.startSeconds
        },
        this.lastBounds
      );
    }
  }

  private stopAuthPoll() {
    if (this.authPollTimer) {
      clearInterval(this.authPollTimer);
      this.authPollTimer = null;
    }
  }

  public closeAuth() {
    this.stopAuthPoll();
    const view = this.authView;
    const hostWin = this.authHostWin;
    this.authView = null;
    this.authHostWin = null;
    this.authProviderId = null;

    if (view && !view.webContents.isDestroyed()) {
      if (hostWin && !hostWin.isDestroyed()) {
        try {
          hostWin.contentView.removeChildView(view);
        } catch {
          /* ignore */
        }
      }
      try {
        view.webContents.close();
      } catch {
        /* ignore */
      }
    }
    if (hostWin && !hostWin.isDestroyed()) {
      hostWin.focus();
      hostWin.webContents.focus();
    }
  }

  public async logout(providerId: string): Promise<DrmAuthStatus> {
    const provider = getDrmProvider(providerId);
    if (!provider) return { provider: providerId, loggedIn: false };
    try {
      const cookies = await session.defaultSession.cookies.get({});
      const nameSet = new Set(provider.authCookieNames);
      for (const c of cookies) {
        const domain = (c.domain || "").replace(/^\./, "").toLowerCase();
        const domainMatch = provider.cookieDomains.some((d) => domain === d || domain.endsWith(`.${d}`));
        if (!domainMatch) continue;
        if (!nameSet.has(c.name) && !c.name.startsWith("vqq_")) continue;
        const proto = c.secure ? "https" : "http";
        const host = domain || provider.origin.replace(/^https?:\/\//, "");
        await session.defaultSession.cookies.remove(`${proto}://${host}${c.path || "/"}`, c.name).catch(() => {});
      }
      await session.defaultSession.cookies.flushStore();
    } catch {
      /* ignore */
    }
    const status: DrmAuthStatus = { provider: providerId, loggedIn: false };
    this.onAuthChanged?.(status);
    return status;
  }

  public dispose() {
    this.closeAuth();
    this.stop();
    if (this.underlayWin && !this.underlayWin.isDestroyed()) {
      try {
        this.underlayWin.destroy();
      } catch {
        /* ignore */
      }
    }
    this.underlayWin = null;
  }
}
