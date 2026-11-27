import { WebContentsView, type BrowserWindow } from "electron";
import fs from "node:fs";
import path from "node:path";
import type { PlayerTelemetry, RemoteCommand, StreamingChannel, TVSceneMode } from "./types";

const SMART_TV_UA =
  "Mozilla/5.0 (SMART-TV; Linux; Tizen 6.5) AppleWebKit/537.36 (KHTML, like Gecko) Version/6.5 TV Safari/537.36";
const DESKTOP_UA =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36";

export class ChannelViewManager {
  private view: WebContentsView | null = null;
  private glowTarget = 0;
  private glowProgress = 0;
  private glowCaptured = false;
  private glowTimer: ReturnType<typeof setInterval> | null = null;
  public activeChannel: StreamingChannel | null = null;

  constructor(
    private readonly win: BrowserWindow,
    private readonly adaptersRoot: string,
    private readonly preloadChannelPath: string,
    private readonly onChannelMessage: (msg: {
      type: string;
      scene?: TVSceneMode;
      telemetry?: Partial<PlayerTelemetry>;
    }) => void
  ) {}

  public open(channel: StreamingChannel) {
    this.close();
    this.activeChannel = channel;

    const view = new WebContentsView({
      webPreferences: {
        preload: this.preloadChannelPath,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false
      }
    });
    this.view = view;
    this.win.contentView.addChildView(view);
    this.syncBounds();

    const wc = view.webContents;
    wc.setUserAgent(channel.adapterId === "youtube-tv" ? SMART_TV_UA : DESKTOP_UA);

    wc.setWindowOpenHandler(({ url }) => {
      void wc.loadURL(url);
      return { action: "deny" };
    });

    wc.on("dom-ready", () => {
      void this.injectAdapters(channel.adapterId);
    });

    wc.on("before-input-event", (event, input) => {
      if (input.type === "keyDown" && ((input.meta || input.control) && input.key === "Escape")) {
        event.preventDefault();
        this.onChannelMessage({ type: "exitToLauncher" });
      } else if (input.type === "keyDown" && ((input.meta || input.control) && input.key.toLowerCase() === "k")) {
        event.preventDefault();
        this.onChannelMessage({ type: "toggleAiHud" });
      }
    });

    void wc.loadURL(channel.url);
    wc.focus();
  }

  /**
   * Cora 边缘光：原生 Web 频道（B 站等）是独立的 WebContentsView，会盖住系统壳。
   * 光环可见时让频道平滑内缩成一张圆角卡片，四周露出流动光环、底部留出字幕 / 输入胶囊位置；
   * 仅在用户唤起输入时才把键盘焦点交给系统壳，Agent 后台执行时不打断观看。
   */
  public setAIEdgeGlow(visible: boolean, captureInput: boolean) {
    const target = visible ? 1 : 0;
    if (target !== this.glowTarget) {
      this.glowTarget = target;
      this.animateGlow();
    }
    if (this.view) {
      if (captureInput) this.win.webContents.focus();
      else if (!visible || this.glowCaptured) this.view.webContents.focus();
    }
    this.glowCaptured = captureInput;
  }

  private animateGlow() {
    if (this.glowTimer) clearInterval(this.glowTimer);
    const from = this.glowProgress;
    const to = this.glowTarget;
    const start = Date.now();
    const duration = 420;
    this.glowTimer = setInterval(() => {
      const t = Math.min(1, (Date.now() - start) / duration);
      const eased = 1 - Math.pow(1 - t, 3);
      this.glowProgress = from + (to - from) * eased;
      this.syncBounds();
      if (t >= 1 && this.glowTimer) {
        clearInterval(this.glowTimer);
        this.glowTimer = null;
      }
    }, 16);
  }

  public syncBounds() {
    if (!this.view) return;
    const [w, h] = this.win.getContentSize();
    const p = this.glowProgress;
    const edge = Math.round(h * 0.024 * p);
    const bottom = Math.round(h * 0.15 * p);
    this.view.setBounds({
      x: edge,
      y: edge,
      width: Math.max(320, w - edge * 2),
      height: Math.max(240, h - edge - Math.max(edge, bottom))
    });
    const viewWithRadius = this.view as unknown as { setBorderRadius?: (r: number) => void };
    viewWithRadius.setBorderRadius?.(Math.round(h * 0.018 * p));
  }

  public reloadFresh() {
    if (!this.view || !this.activeChannel) return;
    this.view.webContents.reload();
  }

  public async dispatchCommand(cmd: RemoteCommand): Promise<boolean> {
    if (!this.view) return false;
    const js = `(window.CoraCore || window.MacTVCore) ? (window.CoraCore || window.MacTVCore).dispatchRemoteCommand(${JSON.stringify(cmd)}) : false;`;
    try {
      const handled = await this.view.webContents.executeJavaScript(js, true);
      return !!handled;
    } catch {
      return false;
    }
  }

  public async getSemanticSnapshot(): Promise<unknown> {
    if (!this.view) return null;
    const js = `window.CoraCore ? window.CoraCore.getSemanticSnapshot() : null;`;
    try {
      return await this.view.webContents.executeJavaScript(js, true);
    } catch {
      return null;
    }
  }

  public async executeAIAction(tool: string, args: Record<string, unknown> = {}): Promise<unknown> {
    if (!this.view) {
      return { ok: false, error: "当前没有打开的 Web 频道" };
    }
    const js = `window.CoraCore ? window.CoraCore.executeAIAction(${JSON.stringify(tool)}, ${JSON.stringify(args)}) : { ok: false, error: "CoraCore 未注入" };`;
    try {
      return await this.view.webContents.executeJavaScript(js, true);
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  /**
   * 网页频道是独立原生视图，会盖住系统壳里的光灵。
   * 伴侣搭话时向频道页注入一枚自包含的迷你光灵气泡（不依赖适配器、不拦截点击），数秒后自动消散。
   */
  public showCompanionBubble(text: string, mood: string, ttlMs = 5000) {
    if (!this.view || this.view.webContents.isDestroyed()) return;
    const payload = JSON.stringify({ text, mood, ttlMs });
    const js = `(() => {
      const p = ${payload};
      const ID = "cora-spirit-bubble";
      let host = document.getElementById(ID);
      if (!host) {
        host = document.createElement("div");
        host.id = ID;
        host.style.cssText = "position:fixed;top:4vh;right:3vw;z-index:2147483647;pointer-events:none;display:flex;align-items:center;gap:1.1vw;opacity:0;transform:translateY(-12px) scale(.96);transition:opacity .45s cubic-bezier(.32,.72,0,1),transform .55s cubic-bezier(.2,.9,.25,1.06);font-family:-apple-system,'PingFang SC',sans-serif;";
        const st = document.createElement("style");
        st.textContent = "@keyframes coraSpin{to{transform:rotate(360deg)}}@keyframes coraBlink{0%,92%,100%{transform:scaleY(1)}95%{transform:scaleY(.1)}}";
        host.appendChild(st);
        const orb = document.createElement("div");
        orb.style.cssText = "position:relative;width:3.4vw;height:3.4vw;border-radius:50%;overflow:hidden;box-shadow:0 0 2.2vw rgba(178,107,255,.65);";
        const swirl = document.createElement("div");
        swirl.style.cssText = "position:absolute;inset:-30%;background:conic-gradient(#ff6ec4,#b26bff,#5b8cff,#37e2d5,#ffd36e,#ff6ec4);filter:blur(6px);animation:coraSpin 5s linear infinite;";
        orb.appendChild(swirl);
        const eyes = document.createElement("div");
        eyes.style.cssText = "position:absolute;inset:0;display:flex;align-items:center;justify-content:center;gap:.55vw;";
        for (let i = 0; i < 2; i++) {
          const e = document.createElement("i");
          e.style.cssText = "display:block;width:.42vw;height:.85vw;border-radius:1vw;background:#fff;box-shadow:0 0 .6vw #fff;animation:coraBlink 4.2s infinite;";
          eyes.appendChild(e);
        }
        orb.appendChild(eyes);
        const bubble = document.createElement("div");
        bubble.className = "cora-bubble-text";
        bubble.style.cssText = "max-width:34vw;padding:.9vw 1.5vw;border-radius:2vw;background:rgba(16,16,22,.55);backdrop-filter:blur(24px) saturate(1.6);-webkit-backdrop-filter:blur(24px) saturate(1.6);box-shadow:inset 0 0 0 1px rgba(255,255,255,.14),0 1vw 3vw rgba(0,0,0,.4);color:rgba(255,255,255,.96);font-size:1.45vw;line-height:1.4;font-weight:500;";
        host.appendChild(bubble);
        host.appendChild(orb);
        document.documentElement.appendChild(host);
      }
      host.querySelector(".cora-bubble-text").textContent = p.text;
      clearTimeout(window.__coraBubbleTimer);
      requestAnimationFrame(() => { host.style.opacity = "1"; host.style.transform = "translateY(0) scale(1)"; });
      window.__coraBubbleTimer = setTimeout(() => {
        host.style.opacity = "0";
        host.style.transform = "translateY(-12px) scale(.96)";
      }, p.ttlMs);
    })();`;
    void this.view.webContents.executeJavaScript(js, true).catch(() => {});
  }

  /** 抓取当前网页频道（B站/YouTube TV 等）的实时画面像素帧 */
  public async captureFrame(
    maxWidth = 1280,
    quality = 78
  ): Promise<{ base64: string; mimeType: "image/jpeg"; width: number; height: number } | null> {
    if (!this.view || this.view.webContents.isDestroyed()) return null;
    try {
      const raw = await this.view.webContents.capturePage();
      if (raw.isEmpty()) return null;
      const size = raw.getSize();
      const resized = size.width > maxWidth ? raw.resize({ width: maxWidth }) : raw;
      const outSize = resized.getSize();
      const jpg = resized.toJPEG(quality);
      return {
        base64: jpg.toString("base64"),
        mimeType: "image/jpeg",
        width: outSize.width,
        height: outSize.height
      };
    } catch {
      return null;
    }
  }

  public goBackOrExit(): boolean {
    if (!this.view) return false;
    if (this.view.webContents.navigationHistory.canGoBack()) {
      this.view.webContents.navigationHistory.goBack();
      return true;
    }
    return false;
  }

  public close() {
    this.activeChannel = null;
    if (this.view) {
      try {
        this.win.contentView.removeChildView(this.view);
        (this.view.webContents as unknown as { close?: () => void }).close?.();
      } catch {
        /* ignore */
      }
      this.view = null;
    }
  }

  private async injectAdapters(adapterId: string) {
    if (!this.view) return;
    const cssFiles = [
      path.join(this.adaptersRoot, "core", "tv-core.css"),
      path.join(this.adaptersRoot, "core", "appletv-shell.css"),
      path.join(this.adaptersRoot, adapterId, "adapter.css")
    ];
    for (const f of cssFiles) {
      if (fs.existsSync(f)) {
        try {
          await this.view.webContents.insertCSS(fs.readFileSync(f, "utf8"));
        } catch {
          /* ignore */
        }
      }
    }

    const jsFiles = [
      path.join(this.adaptersRoot, "core", "tv-core.js"),
      path.join(this.adaptersRoot, "core", "appletv-shell.js"),
      path.join(this.adaptersRoot, adapterId, "adapter.js")
    ];
    for (const f of jsFiles) {
      if (fs.existsSync(f)) {
        try {
          await this.view.webContents.executeJavaScript(fs.readFileSync(f, "utf8"), true);
        } catch {
          /* ignore */
        }
      }
    }
  }
}
