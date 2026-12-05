import { WebContentsView, type BrowserWindow } from "electron";
import fs from "node:fs";
import path from "node:path";
import { detectMemoryProfile } from "./system/runtimeEnv";
import type { PlayerTelemetry, RemoteCommand, StreamingChannel, TVSceneMode } from "./types";

const SMART_TV_UA =
  "Mozilla/5.0 (SMART-TV; Linux; Tizen 6.5) AppleWebKit/537.36 (KHTML, like Gecko) Version/6.5 TV Safari/537.36";
const DESKTOP_UA =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36";

function isAllowedChannelUrl(channel: StreamingChannel, rawUrl: string): boolean {
  const hosts = channel.allowedHosts;
  const prefixes = channel.allowedPathPrefixes;
  if (!hosts || hosts.length === 0) {
    return true;
  }
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== "https:" && u.protocol !== "http:") return false;
    const host = u.hostname.toLowerCase();
    if (!hosts.some((h) => h.toLowerCase() === host)) return false;
    if (!prefixes || prefixes.length === 0) return true;
    const p = u.pathname || "/";
    return prefixes.some((pref) => (pref === "/" ? p === "/" : p.startsWith(pref)));
  } catch {
    return false;
  }
}

function isPlayPathUrl(channel: StreamingChannel, rawUrl: string): boolean {
  const prefixes = channel.playPathPrefixes;
  if (!prefixes || prefixes.length === 0) return false;
  try {
    const p = new URL(rawUrl).pathname || "";
    return prefixes.some((pref) => p.startsWith(pref));
  } catch {
    return false;
  }
}

export interface ChannelPoolItem {
  id: string;
  title: string;
  badge: string;
  accentHex: string;
  secondaryHex: string;
  scene: TVSceneMode;
  state: "active" | "suspended";
  memoryMB: number;
  lastActiveAt: number;
  snapshotDataUrl: string | null;
  url: string;
}

interface ManagedChannelEntry {
  channel: StreamingChannel;
  view: WebContentsView;
  scene: TVSceneMode;
  attached: boolean;
  lastActiveAt: number;
  lastUsedUrl: string;
  backAttemptUrl: string;
  backRepeatCount: number;
  snapshotDataUrl: string | null;
  memoryMB: number;
  osPid: number | null;
}

export interface ChannelAIHudState {
  visible: boolean;
  captureInput: boolean;
  phase: string;
  echo?: string;
  lineText?: string;
  showInput?: boolean;
  needsKey?: boolean;
  remoteVoice?: string | null;
}

export class ChannelViewManager {
  private entries = new Map<string, ManagedChannelEntry>();
  private activeId: string | null = null;
  private hudState: ChannelAIHudState | null = null;

  public get activeChannel(): StreamingChannel | null {
    return this.activeId ? (this.entries.get(this.activeId)?.channel ?? null) : null;
  }

  private get activeView(): WebContentsView | null {
    const entry = this.activeId ? this.entries.get(this.activeId) : undefined;
    if (!entry || entry.view.webContents.isDestroyed()) return null;
    return entry.view;
  }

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

  public open(channel: StreamingChannel, sceneHint?: TVSceneMode, targetUrl?: string): { resumed: boolean } {
    if (this.activeId && this.activeId !== channel.id) {
      void this.suspendActive();
    }

    const desiredUrl =
      targetUrl && isAllowedChannelUrl(channel, targetUrl) ? targetUrl : channel.url;

    const existing = this.entries.get(channel.id);
    if (existing && !existing.view.webContents.isDestroyed()) {
      existing.channel = channel;
      existing.lastActiveAt = Date.now();
      existing.backRepeatCount = 0;
      if (sceneHint) existing.scene = sceneHint;

      if (!existing.attached) {
        try {
          this.win.contentView.addChildView(existing.view);
          existing.attached = true;
        } catch {
          /* ignore */
        }
      }
      try {
        existing.view.webContents.setAudioMuted(false);
        existing.view.webContents.setBackgroundThrottling(false);
      } catch {
        /* ignore */
      }

      if (targetUrl && desiredUrl !== existing.view.webContents.getURL()) {
        void existing.view.webContents.loadURL(desiredUrl);
      }

      this.activeId = channel.id;
      this.syncBounds();
      try {
        existing.view.webContents.focus();
      } catch {
        /* ignore */
      }
      if (this.hudState?.visible) {
        this.pushHudStateToView(existing.view);
      }
      return { resumed: true };
    }

    const additionalArguments = [
      `--cora-adapter=${channel.adapterId}`,
      `--cora-adapters-root=${this.adaptersRoot}`
    ];
    if (channel.adapterCssPath) {
      additionalArguments.push(`--cora-adapter-css=${channel.adapterCssPath}`);
    }
    if (channel.preloadIsolation) {
      additionalArguments.push(`--cora-preload-isolation=1`);
    }
    if (channel.playPathPrefixes && channel.playPathPrefixes.length > 0) {
      additionalArguments.push(`--cora-play-prefixes=${channel.playPathPrefixes.join(",")}`);
    }
    if (channel.searchUrlTemplate) {
      additionalArguments.push(`--cora-search-tpl=${channel.searchUrlTemplate}`);
    }

    // Create fresh WebContentsView
    const view = new WebContentsView({
      webPreferences: {
        preload: this.preloadChannelPath,
        additionalArguments,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: false
      }
    });
    try {
      view.setBackgroundColor("#050507");
    } catch {
      /* ignore */
    }

    const entry: ManagedChannelEntry = {
      channel,
      view,
      scene: sceneHint || channel.sceneHint || "web.generic",
      attached: true,
      lastActiveAt: Date.now(),
      lastUsedUrl: desiredUrl,
      backAttemptUrl: "",
      backRepeatCount: 0,
      snapshotDataUrl: null,
      memoryMB: 0,
      osPid: null
    };
    this.entries.set(channel.id, entry);
    this.activeId = channel.id;

    this.win.contentView.addChildView(view);
    this.syncBounds();

    const wc = view.webContents;
    const useSmartTvUa = channel.userAgentMode === "smart-tv";
    wc.setUserAgent(useSmartTvUa ? SMART_TV_UA : DESKTOP_UA);

    wc.setWindowOpenHandler(({ url }) => {
      if (!isAllowedChannelUrl(channel, url)) {
        return { action: "deny" };
      }
      void wc.loadURL(url);
      return { action: "deny" };
    });

    if (channel.allowedHosts && channel.allowedHosts.length > 0) {
      wc.on("will-navigate", (details) => {
        if (!details.isMainFrame) return;
        if (!isAllowedChannelUrl(channel, details.url)) {
          details.preventDefault();
        }
      });
    }

    wc.on("dom-ready", () => {
      entry.lastUsedUrl = wc.getURL() || entry.lastUsedUrl;
      try {
        entry.osPid = wc.getOSProcessId();
      } catch {
        /* ignore */
      }
      const tvosHideCursor =
        (process.argv.includes("--tvos") || process.env.CORA_TVOS === "1") && process.env.CORA_SHOW_CURSOR !== "1";
      if (tvosHideCursor) {
        void wc.insertCSS("html, body, * { cursor: none !important; }").catch(() => {});
      }
      void this.injectAdapters(view, entry.channel);
    });

    wc.on("did-navigate", (_ev, url) => {
      entry.lastUsedUrl = url;
    });

    wc.on("did-navigate-in-page", (_ev, url) => {
      entry.lastUsedUrl = url;
    });

    wc.on("before-input-event", (event, input) => {
      if (input.type !== "keyDown") return;
      if (((input.meta || input.control) && input.shift && input.key === "Escape") || input.key === "F9" || (input.alt && input.key === "Tab")) {
        event.preventDefault();
        this.onChannelMessage({ type: "openAppSwitcher" });
      } else if ((input.meta || input.control) && input.key === "Escape") {
        event.preventDefault();
        this.onChannelMessage({ type: "exitToLauncher" });
      } else if ((input.meta || input.control) && input.key.toLowerCase() === "k") {
        event.preventDefault();
        this.onChannelMessage({ type: "toggleAiHud" });
      }
    });

    void wc.loadURL(desiredUrl);
    wc.focus();
    this.trimPool();
    return { resumed: false };
  }

  public updateActiveScene(scene: TVSceneMode) {
    if (!this.activeId) return;
    const entry = this.entries.get(this.activeId);
    if (entry) entry.scene = scene;
  }

  /**
   * 挂起当前前台网页频道（保留渲染状态进入 LRU 后台池，可秒切恢复）。
   * 会暂停媒体、静音并节流后台定时器，同时在移除前极速抓一帧预览图给多任务卡片使用。
   */
  public async suspendActive(): Promise<void> {
    if (!this.activeId) return;
    const id = this.activeId;
    const entry = this.entries.get(id);
    this.activeId = null;

    if (!entry || entry.view.webContents.isDestroyed()) {
      this.entries.delete(id);
      return;
    }

    const memProfile = detectMemoryProfile();
    // On 4GB compact hardware (maxSuspendedChannels === 0), immediately release the heavy
    // video renderer process instead of keeping it alive in the background pool.
    if (memProfile.maxSuspendedChannels <= 0) {
      this.destroyEntry(id);
      return;
    }

    entry.lastActiveAt = Date.now();
    const wc = entry.view.webContents;

    // 1. Capture compact preview while still attached (bounded <= 140ms)
    try {
      const shot = await Promise.race([
        this.captureEntryPreview(entry),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 140))
      ]);
      if (shot) entry.snapshotDataUrl = shot;
    } catch {
      /* ignore snapshot failure */
    }

    // 2. Pause media inside page so audio/playback stops cleanly in background
    try {
      await wc.executeJavaScript(
        `(() => { try { document.querySelectorAll('video,audio').forEach(m => { if (!m.paused) m.pause(); }); } catch(_) {} })()`,
        true
      );
    } catch {
      /* ignore */
    }

    // 3. Mute + enable Chromium background throttling + detach from visual tree
    try {
      wc.setAudioMuted(true);
      wc.setBackgroundThrottling(true);
      if (entry.attached) {
        this.win.contentView.removeChildView(entry.view);
        entry.attached = false;
      }
    } catch {
      /* ignore */
    }

    this.trimPool();
  }

  private async captureEntryPreview(entry: ManagedChannelEntry): Promise<string | null> {
    if (entry.view.webContents.isDestroyed()) return null;
    try {
      const raw = await entry.view.webContents.capturePage();
      if (raw.isEmpty()) return null;
      const size = raw.getSize();
      const maxWidth = detectMemoryProfile().previewMaxWidth;
      const resized = size.width > maxWidth ? raw.resize({ width: maxWidth }) : raw;
      return `data:image/jpeg;base64,${resized.toJPEG(60).toString("base64")}`;
    } catch {
      return null;
    }
  }

  private trimPool() {
    const maxSuspended = detectMemoryProfile().maxSuspendedChannels;
    const suspended = Array.from(this.entries.entries())
      .filter(([id]) => id !== this.activeId)
      .sort((a, b) => a[1].lastActiveAt - b[1].lastActiveAt);

    while (suspended.length > maxSuspended) {
      const oldest = suspended.shift();
      if (oldest) this.destroyEntry(oldest[0]);
    }
  }

  public evictIdleSuspended(maxIdleMs?: number): string[] {
    const ttl = typeof maxIdleMs === "number" ? maxIdleMs : detectMemoryProfile().suspendedIdleTtlMs;
    if (ttl <= 0) return [];
    const now = Date.now();
    const evicted: string[] = [];
    for (const [id, entry] of Array.from(this.entries.entries())) {
      if (id === this.activeId) continue;
      if (now - entry.lastActiveAt >= ttl) {
        this.destroyEntry(id);
        evicted.push(id);
      }
    }
    return evicted;
  }

  public evictAllSuspended(): number {
    let count = 0;
    for (const id of Array.from(this.entries.keys())) {
      if (id === this.activeId) continue;
      this.destroyEntry(id);
      count += 1;
    }
    return count;
  }

  public evictOldestSuspended(): string | null {
    const suspended = Array.from(this.entries.entries())
      .filter(([id]) => id !== this.activeId)
      .sort((a, b) => a[1].lastActiveAt - b[1].lastActiveAt);
    if (suspended.length === 0) return null;
    const [victimId] = suspended[0];
    this.destroyEntry(victimId);
    return victimId;
  }

  public killChannel(channelId: string): boolean {
    if (!this.entries.has(channelId)) return false;
    if (this.activeId === channelId) this.activeId = null;
    this.destroyEntry(channelId);
    return true;
  }

  public killActive(): string | null {
    if (!this.activeId) return null;
    const id = this.activeId;
    this.activeId = null;
    this.destroyEntry(id);
    return id;
  }

  public killAllChannels(): number {
    const ids = Array.from(this.entries.keys());
    this.activeId = null;
    for (const id of ids) this.destroyEntry(id);
    return ids.length;
  }

  /** Backward-compatible alias that destroys active channel completely */
  public close() {
    if (this.activeId) {
      const id = this.activeId;
      this.activeId = null;
      this.destroyEntry(id);
    }
  }

  private destroyEntry(channelId: string) {
    const entry = this.entries.get(channelId);
    if (!entry) return;
    this.entries.delete(channelId);
    try {
      if (entry.attached) {
        this.win.contentView.removeChildView(entry.view);
      }
      if (!entry.view.webContents.isDestroyed()) {
        (entry.view.webContents as unknown as { close?: () => void }).close?.();
      }
    } catch {
      /* ignore */
    }
  }

  public sampleMemory(pidMemoryMB: Map<number, number>): ChannelPoolItem[] {
    const out: ChannelPoolItem[] = [];
    for (const [id, entry] of this.entries.entries()) {
      if (entry.view.webContents.isDestroyed()) {
        this.entries.delete(id);
        continue;
      }
      try {
        const pid = entry.view.webContents.getOSProcessId();
        entry.osPid = pid;
        if (pidMemoryMB.has(pid)) {
          entry.memoryMB = pidMemoryMB.get(pid) || 0;
        }
      } catch {
        /* ignore */
      }
      out.push({
        id,
        title: entry.channel.title,
        badge: entry.channel.badge,
        accentHex: entry.channel.accentHex,
        secondaryHex: entry.channel.secondaryHex,
        scene: entry.scene,
        state: id === this.activeId ? "active" : "suspended",
        memoryMB: entry.memoryMB,
        lastActiveAt: entry.lastActiveAt,
        snapshotDataUrl: entry.snapshotDataUrl,
        url: entry.lastUsedUrl
      });
    }
    out.sort((a, b) => b.lastActiveAt - a.lastActiveAt);
    return out;
  }

  public syncAIHud(state: ChannelAIHudState) {
    this.hudState = state;
    const view = this.activeView;
    if (view) {
      if (state.captureInput) {
        try {
          view.webContents.focus();
        } catch {
          /* ignore */
        }
      }
      this.pushHudStateToView(view);
    }
  }

  private pushHudStateToView(view: WebContentsView) {
    if (view.webContents.isDestroyed()) return;
    const st = this.hudState ?? { visible: false, captureInput: false, phase: "idle" };
    const payload = JSON.stringify(st);
    const js = `(() => {
      const st = ${payload};
      const HOST_ID = "cora-sys-hud-host";
      if (!st.visible) {
        const old = document.getElementById(HOST_ID);
        if (old) {
          old.style.display = "none";
          const inp = old.shadowRoot && old.shadowRoot.querySelector("input");
          if (inp && document.activeElement === old) inp.blur();
        }
        return;
      }

      if (!document.getElementById("cora-angle-prop")) {
        const ps = document.createElement("style");
        ps.id = "cora-angle-prop";
        ps.textContent = "@property --cora-angle { syntax: '<angle>'; initial-value: 0deg; inherits: true; }";
        (document.head || document.documentElement).appendChild(ps);
      }

      let host = document.getElementById(HOST_ID);
      if (!host) {
        host = document.createElement("div");
        host.id = HOST_ID;
        host.style.cssText = "position:fixed;inset:0;z-index:2147483647;pointer-events:none;font-family:-apple-system,BlinkMacSystemFont,'SF Pro Display','PingFang SC',sans-serif;";
        const shadow = host.attachShadow({ mode: "open" });
        const style = document.createElement("style");
        style.textContent = \`
          :host {
            --u: min(calc(100vw / 1920), calc(100vh / 1080));
            --safe-y: calc(60 * var(--u));
            --cora-angle: 0deg;
            --cora-speed: 9s;
            --cora-gradient: conic-gradient(from var(--cora-angle), #ff6ec4, #b26bff, #5b8cff, #37e2d5, #ffd36e, #ff7a59, #ff6ec4);
          }
          @keyframes cora-spin { to { --cora-angle: 360deg; } }
          @keyframes cora-breathe { 0%, 100% { opacity: 0.42; } 50% { opacity: 0.72; } }
          @keyframes cora-orb-pulse { 0%, 100% { transform: scale(0.88); } 50% { transform: scale(1.06); } }
          @keyframes cora-voice-bar { 0%, 100% { transform: scaleY(0.3); } 50% { transform: scaleY(1); } }

          .cora-edge {
            position: fixed; inset: 0; pointer-events: none;
            animation: cora-spin var(--cora-speed) linear infinite;
          }
          .cora-edge[data-phase="listening"] { --cora-speed: 9s; }
          .cora-edge[data-phase="thinking"] { --cora-speed: 2.8s; }
          .cora-edge[data-phase="acting"] { --cora-speed: 1.9s; }
          .cora-edge[data-phase="speaking"] { --cora-speed: 6s; }
          .cora-edge[data-phase="error"] {
            --cora-speed: 5s;
            --cora-gradient: conic-gradient(from var(--cora-angle), #ff453a, #ff9f0a, #ff6ec4, #ff453a);
          }
          .cora-edge-ring {
            position: absolute; inset: 0;
            padding: var(--cora-thick, calc(4 * var(--u)));
            background: var(--cora-gradient);
            -webkit-mask: linear-gradient(#000 0 0) content-box, linear-gradient(#000 0 0);
            -webkit-mask-composite: xor;
            mask: linear-gradient(#000 0 0) content-box exclude, linear-gradient(#000 0 0);
          }
          .cora-edge-ring.is-line { --cora-thick: calc(3 * var(--u)); opacity: 0.95; }
          .cora-edge-blur { position: absolute; inset: 0; }
          .cora-edge-blur.is-glow { filter: blur(calc(14 * var(--u))); opacity: 0.9; }
          .cora-edge-blur.is-glow .cora-edge-ring { --cora-thick: calc(12 * var(--u)); }
          .cora-edge-blur.is-bloom {
            filter: blur(calc(56 * var(--u))); opacity: 0.55;
            animation: cora-breathe 3.6s ease-in-out infinite;
          }
          .cora-edge-blur.is-bloom .cora-edge-ring { --cora-thick: calc(44 * var(--u)); }
          .cora-edge[data-phase="thinking"] .cora-edge-blur.is-bloom,
          .cora-edge[data-phase="acting"] .cora-edge-blur.is-bloom { animation-duration: 1.4s; }

          .cora-bottom-scrim {
            position: fixed; left: 0; right: 0; bottom: 0; height: 32vh; pointer-events: none;
            background: linear-gradient(to top, rgba(0,0,0,0.62), rgba(0,0,0,0.18) 55%, transparent);
            display: none;
          }
          .cora-bottom {
            position: fixed; left: 50%; bottom: calc(var(--safe-y) + 6 * var(--u));
            transform: translateX(-50%); width: min(72vw, calc(1280 * var(--u)));
            display: flex; flex-direction: column; align-items: center; gap: calc(14 * var(--u));
            pointer-events: none;
          }
          .cora-echo {
            font-size: calc(24 * var(--u)); color: rgba(255,255,255,0.62);
            text-align: center; max-width: 100%; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
            display: none;
          }
          .cora-line {
            font-size: calc(32 * var(--u)); line-height: 1.4; font-weight: 500;
            color: rgba(255,255,255,0.96); text-align: center;
            text-shadow: 0 calc(2 * var(--u)) calc(18 * var(--u)) rgba(0,0,0,0.6);
            display: none; max-width: 100%;
          }
          .cora-line.is-answer { font-size: calc(36 * var(--u)); font-weight: 600; }
          .cora-line.is-error { color: #ffd2cc; }
          .cora-pill {
            pointer-events: auto; position: relative; width: calc(760 * var(--u)); height: calc(76 * var(--u));
            border-radius: 999px; display: none; align-items: center; gap: calc(18 * var(--u));
            padding: 0 calc(30 * var(--u)) 0 calc(24 * var(--u));
            background: rgba(16, 16, 22, 0.48);
            backdrop-filter: blur(28px) saturate(1.6); -webkit-backdrop-filter: blur(28px) saturate(1.6);
            box-shadow: inset 0 0 0 1px rgba(255,255,255,0.14), 0 calc(18 * var(--u)) calc(48 * var(--u)) rgba(0,0,0,0.45);
          }
          .cora-pill.is-voice {
            box-shadow: inset 0 0 0 1px rgba(178,107,255,0.45), 0 0 calc(36 * var(--u)) rgba(178,107,255,0.35), 0 calc(18 * var(--u)) calc(48 * var(--u)) rgba(0,0,0,0.45);
          }
          .cora-pill-orb {
            width: calc(30 * var(--u)); height: calc(30 * var(--u)); border-radius: 50%; flex-shrink: 0;
            background: conic-gradient(from var(--cora-angle), #ff6ec4, #b26bff, #5b8cff, #37e2d5, #ffd36e, #ff6ec4);
            animation: cora-spin 4s linear infinite, cora-orb-pulse 2.4s ease-in-out infinite;
            box-shadow: 0 0 calc(18 * var(--u)) rgba(178,107,255,0.65);
          }
          .cora-pill input {
            flex: 1; min-width: 0; height: 100%; border: 0; outline: 0; background: transparent;
            color: rgba(255,255,255,0.96); font-family: inherit; font-size: calc(30 * var(--u));
            caret-color: #b26bff;
          }
          .cora-pill input::placeholder { color: rgba(255,255,255,0.42); }
          .cora-voice-text {
            flex: 1; min-width: 0; font-size: calc(30 * var(--u)); color: rgba(255,255,255,0.96);
            white-space: nowrap; overflow: hidden; text-overflow: ellipsis; display: none;
          }
          .cora-voice-text.is-placeholder { color: rgba(255,255,255,0.42); }
          .cora-voice-bars { display: none; align-items: center; gap: calc(5 * var(--u)); height: calc(30 * var(--u)); }
          .cora-voice-bars i {
            display: block; width: calc(5 * var(--u)); height: 100%; border-radius: 999px;
            background: linear-gradient(180deg, #ff6ec4, #5b8cff); animation: cora-voice-bar 0.9s ease-in-out infinite;
          }
          .cora-voice-bars i:nth-child(2) { animation-delay: 0.15s; }
          .cora-voice-bars i:nth-child(3) { animation-delay: 0.3s; }
          .cora-voice-bars i:nth-child(4) { animation-delay: 0.45s; }
        \`;
        shadow.appendChild(style);
        const root = document.createElement("div");
        root.innerHTML = \`
          <div class="cora-edge" data-phase="listening">
            <div class="cora-edge-blur is-bloom"><div class="cora-edge-ring"></div></div>
            <div class="cora-edge-blur is-glow"><div class="cora-edge-ring"></div></div>
            <div class="cora-edge-ring is-line"></div>
          </div>
          <div class="cora-bottom-scrim"></div>
          <div class="cora-bottom">
            <div class="cora-echo"></div>
            <div class="cora-line"></div>
            <div class="cora-pill">
              <span class="cora-pill-orb"></span>
              <input type="text" placeholder="对 Cora 说…" spellcheck="false" autocomplete="off" />
              <span class="cora-voice-text"></span>
              <span class="cora-voice-bars"><i></i><i></i><i></i><i></i></span>
            </div>
          </div>
        \`;
        shadow.appendChild(root);
        const inp = shadow.querySelector("input");
        inp.addEventListener("keydown", (e) => {
          e.stopPropagation();
          if (e.key === "Enter") {
            e.preventDefault();
            const v = inp.value.trim();
            if (v && window.coraChannelHost) {
              inp.value = "";
              window.coraChannelHost.postMessage({ type: "aiHudSubmit", text: v });
            }
          } else if (e.key === "Escape") {
            e.preventDefault();
            inp.blur();
            window.coraChannelHost && window.coraChannelHost.postMessage({ type: "aiHudClose" });
          }
        });
        document.documentElement.appendChild(host);
      }

      host.style.display = "block";
      const sr = host.shadowRoot;
      const edge = sr.querySelector(".cora-edge");
      edge.setAttribute("data-phase", st.phase || "listening");

      const scrim = sr.querySelector(".cora-bottom-scrim");
      const echoEl = sr.querySelector(".cora-echo");
      const lineEl = sr.querySelector(".cora-line");
      const pill = sr.querySelector(".cora-pill");
      const inp = sr.querySelector("input");
      const vText = sr.querySelector(".cora-voice-text");
      const vBars = sr.querySelector(".cora-voice-bars");

      const hasBottom = !!(st.lineText || st.echo || st.showInput);
      scrim.style.display = hasBottom ? "block" : "none";

      if (st.echo) {
        echoEl.textContent = st.echo;
        echoEl.style.display = "block";
      } else {
        echoEl.style.display = "none";
      }

      if (st.lineText && !st.showInput) {
        lineEl.textContent = st.lineText;
        lineEl.className = "cora-line" + (st.phase === "speaking" ? " is-answer" : "") + (st.phase === "error" ? " is-error" : "");
        lineEl.style.display = "-webkit-box";
      } else {
        lineEl.style.display = "none";
      }

      if (st.showInput) {
        pill.style.display = "flex";
        const hasRemoteVoice = typeof st.remoteVoice === "string";
        pill.className = "cora-pill" + (hasRemoteVoice ? " is-voice" : "");
        if (hasRemoteVoice) {
          inp.style.display = "none";
          vText.style.display = "block";
          vBars.style.display = "flex";
          const rv = st.remoteVoice || "";
          vText.textContent = rv ? (rv.length > 28 ? "…" + rv.slice(-28) : rv) : "正在听你说…";
          vText.className = "cora-voice-text" + (rv ? "" : " is-placeholder");
        } else {
          vText.style.display = "none";
          vBars.style.display = "none";
          inp.style.display = "block";
          setTimeout(() => { try { inp.focus(); } catch(_) {} }, 30);
        }
      } else {
        pill.style.display = "none";
        try { inp.blur(); } catch(_) {}
      }
    })();`;
    void view.webContents.executeJavaScript(js, true).catch(() => {});
  }

  public syncBounds() {
    const view = this.activeView;
    if (!view) return;
    const [w, h] = this.win.getContentSize();
    // 网页频道始终保持 100% 全屏，边缘光以系统级全屏覆盖层悬浮于上方，绝不内缩页面
    view.setBounds({
      x: 0,
      y: 0,
      width: Math.max(320, w),
      height: Math.max(240, h)
    });
  }

  public reloadFresh() {
    const view = this.activeView;
    if (!view) return;
    view.webContents.reload();
  }

  public async dispatchCommand(cmd: RemoteCommand): Promise<boolean> {
    const view = this.activeView;
    if (!view) return false;
    const js = `(window.CoraCore || window.MacTVCore) ? (window.CoraCore || window.MacTVCore).dispatchRemoteCommand(${JSON.stringify(cmd)}) : false;`;
    try {
      const handled = await view.webContents.executeJavaScript(js, true);
      return !!handled;
    } catch {
      return false;
    }
  }

  public async getSemanticSnapshot(): Promise<unknown> {
    const view = this.activeView;
    if (!view) return null;
    const js = `window.CoraCore ? window.CoraCore.getSemanticSnapshot() : null;`;
    try {
      return await view.webContents.executeJavaScript(js, true);
    } catch {
      return null;
    }
  }

  public async executeAIAction(tool: string, args: Record<string, unknown> = {}): Promise<unknown> {
    const view = this.activeView;
    if (!view) {
      return { ok: false, error: "当前没有打开的 Web 频道" };
    }
    const js = `window.CoraCore ? window.CoraCore.executeAIAction(${JSON.stringify(tool)}, ${JSON.stringify(args)}) : { ok: false, error: "CoraCore 未注入" };`;
    try {
      return await view.webContents.executeJavaScript(js, true);
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  public showCompanionBubble(text: string, mood: string, ttlMs = 5000) {
    const view = this.activeView;
    if (!view) return;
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
    void view.webContents.executeJavaScript(js, true).catch(() => {});
  }

  public async captureFrame(
    maxWidth = 1280,
    quality = 78
  ): Promise<{ base64: string; mimeType: "image/jpeg"; width: number; height: number } | null> {
    const view = this.activeView;
    if (!view) return null;
    try {
      await view.webContents
        .executeJavaScript(`(() => { const h = document.getElementById("cora-sys-hud-host"); if (h) h.style.display = "none"; })()`, true)
        .catch(() => {});
      const raw = await view.webContents.capturePage();
      await view.webContents
        .executeJavaScript(
          `(() => { const h = document.getElementById("cora-sys-hud-host"); if (h && ${this.hudState?.visible ? "true" : "false"}) h.style.display = "block"; })()`,
          true
        )
        .catch(() => {});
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

  /**
   * 网页频道防卡死返回：
   * - `backBehavior === "play-to-home"` 频道：若当前仍在列表首页则返回 false 退出回 CoraOS 桌面，
   *   若处于播放页（匹配 `playPathPrefixes`）且未被页面脚本拦截，则回到频道首页。
   * - 其他通用频道：若检测到同一 URL 重定向循环后退或无后退历史，直接返回 false 回到桌面。
   */
  public goBackOrExit(): boolean {
    const entry = this.activeId ? this.entries.get(this.activeId) : undefined;
    if (!entry || entry.view.webContents.isDestroyed()) return false;
    const wc = entry.view.webContents;
    const curUrl = wc.getURL();

    if (entry.channel.backBehavior === "play-to-home") {
      if (curUrl && isPlayPathUrl(entry.channel, curUrl)) {
        void wc.loadURL(entry.channel.url);
        return true;
      }
      return false;
    }

    if (!wc.navigationHistory.canGoBack()) return false;
    if (curUrl && curUrl === entry.backAttemptUrl) {
      entry.backRepeatCount += 1;
      if (entry.backRepeatCount >= 1) {
        entry.backRepeatCount = 0;
        return false;
      }
    } else {
      entry.backAttemptUrl = curUrl;
      entry.backRepeatCount = 0;
    }
    wc.navigationHistory.goBack();
    return true;
  }

  private async injectAdapters(view: WebContentsView, channel: StreamingChannel) {
    if (view.webContents.isDestroyed()) return;
    const cssFiles = [
      path.join(this.adaptersRoot, "core", "tv-core.css"),
      path.join(this.adaptersRoot, "core", "appletv-shell.css"),
      channel.adapterCssPath || path.join(this.adaptersRoot, channel.adapterId, "adapter.css")
    ];
    for (const f of cssFiles) {
      if (f && fs.existsSync(f)) {
        try {
          await view.webContents.insertCSS(fs.readFileSync(f, "utf8"));
        } catch {
          /* ignore */
        }
      }
    }

    const jsFiles = [
      path.join(this.adaptersRoot, "core", "tv-core.js"),
      path.join(this.adaptersRoot, "core", "appletv-shell.js"),
      channel.adapterJsPath || path.join(this.adaptersRoot, channel.adapterId, "adapter.js")
    ];
    for (const f of jsFiles) {
      if (fs.existsSync(f)) {
        try {
          await view.webContents.executeJavaScript(fs.readFileSync(f, "utf8"), true);
        } catch {
          /* ignore */
        }
      }
    }

    // 注入顶部边缘悬停系统退出栏（[⌂ 返回桌面] [❐ 多任务] [✕ 退出应用]），避免键鼠/触控操作网页频道时找不到出口
    const edgeBarJs = `(() => {
      if (window.__coraEdgeBarInstalled || !window.coraChannelHost) return;
      window.__coraEdgeBarInstalled = true;
      const bar = document.createElement("div");
      bar.id = "cora-top-edge-bar";
      bar.style.cssText = "position:fixed;top:0;left:50%;transform:translate(-50%,-115%);z-index:2147483646;display:flex;align-items:center;gap:8px;padding:7px 12px;margin-top:8px;border-radius:999px;background:rgba(16,18,26,.82);backdrop-filter:blur(22px) saturate(1.7);-webkit-backdrop-filter:blur(22px) saturate(1.7);border:1px solid rgba(255,255,255,.16);box-shadow:0 12px 32px rgba(0,0,0,.45);transition:transform .24s cubic-bezier(.32,.72,0,1),opacity .2s ease;opacity:0;font-family:-apple-system,'PingFang SC',sans-serif;pointer-events:auto;";
      const mkBtn = (label, color, action) => {
        const b = document.createElement("button");
        b.type = "button";
        b.textContent = label;
        b.style.cssText = "appearance:none;border:none;border-radius:999px;padding:6px 12px;font-size:12.5px;font-weight:600;cursor:pointer;color:" + color + ";background:rgba(255,255,255,.10);transition:background .15s ease;";
        b.addEventListener("mouseenter", () => { b.style.background = "rgba(255,255,255,.22)"; });
        b.addEventListener("mouseleave", () => { b.style.background = "rgba(255,255,255,.10)"; });
        b.addEventListener("click", (e) => {
          e.stopPropagation();
          hide();
          window.coraChannelHost.postMessage({ type: action });
        });
        return b;
      };
      bar.appendChild(mkBtn("桌面", "#fff", "exitToLauncher"));
      bar.appendChild(mkBtn("多任务", "#7dd3fc", "openAppSwitcher"));
      bar.appendChild(mkBtn("退出应用", "#fda4af", "killActiveChannel"));
      document.documentElement.appendChild(bar);
      let hideTimer = null;
      const show = () => {
        clearTimeout(hideTimer);
        bar.style.transform = "translate(-50%,0)";
        bar.style.opacity = "1";
      };
      const hide = () => {
        clearTimeout(hideTimer);
        bar.style.transform = "translate(-50%,-115%)";
        bar.style.opacity = "0";
      };
      window.addEventListener("mousemove", (e) => {
        if (e.clientY <= 14) show();
        else if (e.clientY > 68 && !bar.matches(":hover")) hide();
      }, { passive: true });
      bar.addEventListener("mouseleave", () => {
        hideTimer = setTimeout(hide, 220);
      });
    })();`;
    try {
      await view.webContents.executeJavaScript(edgeBarJs, true);
    } catch {
      /* ignore */
    }

    if (this.hudState?.visible) {
      this.pushHudStateToView(view);
    }
  }
}
