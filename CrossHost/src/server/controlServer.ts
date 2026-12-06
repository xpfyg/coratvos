import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { WebSocket, WebSocketServer } from "ws";
import { DlnaRenderer, type DlnaTransportState } from "../casting/dlnaRenderer";
import { UxPlayManager } from "../casting/uxplayManager";
import { AerialCacheManager } from "../system/aerialCache";
import { detectMemoryProfile, hostFetch } from "../system/runtimeEnv";
import { sysLog } from "../system/systemLogger";
import type {
  ConnectedPlayerInfo,
  GameManifestItem,
  NativeAudioFilterOptions,
  NativePlayerTickPayload,
  NativeSubtitleOption,
  OpenPlayerOptions,
  RemoteCommand,
  ServerStateSnapshot,
  StreamingChannel,
  TVSceneMode
} from "../types";
import { AppPluginHost, type AppMediaProxyConfig, type PluginPackageDescriptor } from "./appPluginHost";
import {
  GAME_MIME_MAP,
  importCustomGame,
  injectGameLifecyclePrelude,
  removeImportedGameFiles,
  serveImportedGameAsset,
  type ImportGameSpec
} from "./gameImporter";
import { MarketService, OFFICIAL_MARKET_SOURCE_URL, type AppPackageRuntime, type MarketAppEntry } from "./marketService";
import {
  detectLANAddresses,
  discoverWebDAVServices,
  loadOrCreateDeviceId,
  MdnsResponder,
  type DiscoveredWebDAVService,
  type NetworkChangeInfo
} from "./networkDiscovery";

const VIDEO_EXTS = new Set([
  ".mp4", ".mkv", ".mov", ".m4v", ".avi", ".ts", ".m2ts", ".webm", ".flv", ".wmv", ".mpg", ".mpeg"
]);
const SUB_EXTS = new Set([".srt", ".ass", ".ssa", ".vtt"]);
const ALLOWED_ARTWORK_HOSTS = new Set(["image.tmdb.org", "assets.fanart.tv"]);
const ALLOWED_ARTWORK_EXTS = new Set([".jpg", ".jpeg", ".png", ".webp", ".svg"]);
const MAX_BODY_BYTES = 4 * 1024 * 1024;

class PayloadTooLargeError extends Error {
  constructor() {
    super("Request payload exceeds maximum allowed size");
    this.name = "PayloadTooLargeError";
  }
}

class InvalidJsonPayloadError extends Error {
  constructor(message = "Invalid JSON payload") {
    super(message);
    this.name = "InvalidJsonPayloadError";
  }
}

function isLoopbackAddress(addr: string | undefined): boolean {
  const clean = String(addr || "").trim().toLowerCase();
  if (!clean) return false;
  if (clean === "127.0.0.1" || clean === "::1" || clean === "::ffff:127.0.0.1") return true;
  if (clean.startsWith("127.") || clean.startsWith("::ffff:127.")) return true;
  return false;
}

function isTrustedHostHeader(hostHeader: string | undefined): boolean {
  const raw = String(hostHeader || "").trim().toLowerCase();
  if (!raw) return false;
  let hostname = raw;
  if (raw.startsWith("[")) {
    const close = raw.indexOf("]");
    if (close <= 1) return false;
    hostname = raw.slice(1, close);
  } else {
    const colon = raw.lastIndexOf(":");
    if (colon > 0 && /^\d+$/.test(raw.slice(colon + 1))) {
      hostname = raw.slice(0, colon);
    }
  }
  if (!hostname) return false;
  if (hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1") return true;
  if (hostname.endsWith(".local")) return true;
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(hostname)) return true;
  if (hostname.includes(":")) return true;
  return false;
}

function isTrustedOrigin(originHeader: string | undefined, hostHeader: string | undefined): boolean {
  if (!originHeader) return true;
  const rawOrigin = originHeader.trim();
  if (!rawOrigin || rawOrigin === "null") return false;
  try {
    const u = new URL(rawOrigin);
    if (u.protocol !== "http:" && u.protocol !== "https:") return false;
    if (hostHeader && u.host.toLowerCase() === hostHeader.trim().toLowerCase()) return true;
    if (u.protocol === "http:" && (u.hostname === "localhost" || u.hostname === "127.0.0.1")) return true;
    return false;
  } catch {
    return false;
  }
}

function isSafeProxyTargetUrl(rawUrl: string): boolean {
  try {
    const u = new URL(String(rawUrl || "").trim());
    if (u.protocol !== "http:" && u.protocol !== "https:") return false;
    const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, "");
    if (!host) return false;
    if (
      host === "localhost" ||
      host === "0.0.0.0" ||
      host === "::1" ||
      host === "169.254.169.254" ||
      host === "metadata.google.internal" ||
      host.startsWith("127.") ||
      host.startsWith("::ffff:127.") ||
      host.startsWith("::ffff:169.254.")
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

function loadOrCreateAdminToken(userDataDir: string): string {
  const fromEnv = process.env.CORA_ADMIN_TOKEN?.trim();
  if (fromEnv) return fromEnv;
  const tokenFile = path.join(userDataDir, "admin_token.txt");
  try {
    if (fs.existsSync(tokenFile)) {
      const existing = fs.readFileSync(tokenFile, "utf8").trim();
      if (/^[a-f0-9]{32,128}$/i.test(existing)) return existing;
    }
  } catch {
    /* regenerate */
  }
  const token = crypto.randomBytes(32).toString("hex");
  try {
    fs.writeFileSync(tokenFile, token, { encoding: "utf8", mode: 0o600 });
  } catch {
    /* ignore */
  }
  return token;
}

const MIME_MAP: Record<string, string> = {
  ...GAME_MIME_MAP,
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".m3u8": "application/vnd.apple.mpegurl",
  ".m4s": "video/iso.segment"
};

const WALLPAPER_VIDEO_MIME: Record<string, string> = {
  ".mp4": "video/mp4",
  ".m4v": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".ogg": "video/ogg",
  ".ogv": "video/ogg"
};

const WALLPAPER_IMAGE_MIME: Record<string, string> = {
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".avif": "image/avif",
  ".svg": "image/svg+xml"
};

const MAX_WALLPAPER_UPLOAD_BYTES = 128 * 1024 * 1024;

interface WallpaperMeta {
  filePath: string;
  fileName: string;
  ext: string;
  kind: "video" | "image";
  sizeBytes: number;
  updatedAt: number;
}

export interface ServerRoots {
  remoteWebRoot: string;
  tvWebUIRoot: string;
  gamesRoot: string;
  appsRoot?: string;
  extraGamesRoot?: string;
  extraAppsRoot?: string;
  userDataDir: string;
}

export interface AIRouteHandlers {
  getConfig: () => unknown;
  saveConfig: (patch: Record<string, unknown>) => unknown;
  testConnection: (patch: Record<string, unknown>) => Promise<unknown>;
  getHistory: () => unknown;
  clearHistory: () => void;
  chat: (text: string, opts?: { includeScreen?: boolean }) => Promise<unknown>;
  captureScreen?: () => Promise<unknown>;
  callChannelTool: (channelId: string, tool: string, args: Record<string, unknown>) => Promise<unknown>;
  uiRpc: (method: string, params?: Record<string, unknown>) => Promise<unknown>;
  launchApp: (appId: string, route?: string, params?: Record<string, unknown>) => Promise<unknown>;
  controlPlayer: (action: string, value?: number) => Promise<unknown>;
}

export interface CompanionRouteHandlers {
  getConfig: () => unknown;
  saveConfig: (patch: Record<string, unknown>) => unknown;
  trigger: (trigger: string, context: Record<string, unknown>) => Promise<unknown>;
  say: (text: string, mood?: string, speak?: boolean) => Promise<unknown>;
  tts: (spec: { text: string; mood?: string; purpose?: string; provider?: string }) => Promise<unknown>;
  getMemory: () => unknown;
  forgetMemory: () => unknown;
}

export interface SystemRouteHandlers {
  getStatus: (opts?: { refreshAudio?: boolean }) => Record<string, unknown>;
  setAudioPassthrough: (enabled: boolean) => { ok: boolean; audioPassthrough: boolean };
  selectAudioDevice: (id: string) => Promise<{ ok: boolean }>;
  scanWifi: () => Promise<unknown>;
  connectWifi: (ssid: string, password: string) => Promise<{ ok: boolean; error?: string }>;
  scanBluetooth: () => Promise<unknown>;
  setBluetoothPower?: (enabled: boolean) => Promise<{ ok: boolean; powered?: boolean; error?: string }>;
  pairBluetooth: (mac: string, action: "connect" | "disconnect" | "unpair") => Promise<{ ok: boolean; error?: string }>;
  powerAction: (action: "sleep" | "reboot" | "poweroff" | "fullscreen" | "quit") => Promise<{ ok: boolean }>;
  setVolume?: (spec: { volume?: number; delta?: number; toggleMute?: boolean }) => {
    ok: boolean;
    volume: number;
    isMuted: boolean;
  };
  savePrefs?: (patch: Record<string, unknown>) => Promise<{ ok: boolean; prefs: Record<string, unknown> }>;
  clearCache?: (target: string) => { ok: boolean; freedBytes?: number; removedEntries?: number };
  listDisplayModes?: () => Promise<unknown[]>;
  setDisplayMode?: (spec: { width: number; height: number; refreshHz: number }) => Promise<{ ok: boolean }>;
  cecAction?: (action: "wake_tv" | "standby_tv") => { ok: boolean };
  listDrives?: () => Promise<unknown[]>;
  mountSmb?: (spec: { url: string; username?: string; password?: string; addToNas?: boolean }) => Promise<{
    ok: boolean;
    localPath?: string;
    name?: string;
    error?: string;
  }>;
  getNetworkInfo?: () => Record<string, unknown>;
  configureNetwork?: (spec: {
    mode: "auto" | "manual";
    ipAddress?: string;
    prefixLength?: number;
    gateway?: string;
    dns?: string;
  }) => Promise<{ ok: boolean; message: string }>;
  ejectDrive?: (mountPath: string) => Promise<{ ok: boolean; message: string }>;
  osAdminAction?: (spec: {
    action: "set_hostname" | "set_timezone" | "set_ssh" | "factory_reset";
    value?: string;
  }) => Promise<{ ok: boolean; message: string }>;
  checkUpdate?: (mode?: "auto" | "app" | "os-slot") => Promise<Record<string, unknown>>;
  applyUpdate?: (mode?: "auto" | "app" | "os-slot") => Promise<{ ok: boolean; message: string }>;
  getUpdateProgress?: () => Record<string, unknown>;
  getLifecycle?: () => Record<string, unknown>;
  lifecycleAction?: (spec: { action: string; id?: string }) => Record<string, unknown>;
  listDeps?: () => unknown[];
  installDep?: (id: string) => Promise<unknown>;
  pickWallpaperFile?: () => Promise<{ ok: boolean; canceled?: boolean; filePath?: string; error?: string }>;
}

export interface CloudRouteHandlers {
  getStatus: () => unknown;
  startPairing: (spec: { cloudUrl?: string }) => Promise<unknown>;
  pollPairing: (spec: { deviceSecret: string }) => Promise<unknown>;
  login: (spec: { email: string; password: string; cloudUrl?: string }) => Promise<unknown>;
  sync: () => Promise<unknown>;
  logout: () => Promise<unknown>;
}

export interface PlayerRouteHandlers {
  getStatus: () => NativePlayerTickPayload;
  open: (options: OpenPlayerOptions) => Promise<{ ok: boolean; error?: string }>;
  command: (spec: {
    action: string;
    time?: number;
    delta?: number;
    rate?: number;
    active?: boolean;
    index?: number;
    trackId?: number | "no";
    seconds?: number;
    sub?: NativeSubtitleOption;
    filter?: NativeAudioFilterOptions;
  }) => Promise<{ ok: boolean; error?: string }>;
}

interface ClientSession {
  id: string;
  ws: WebSocket;
  playerIndex: number;
  label: string;
}

export class LocalControlServer {
  private server: http.Server | null = null;
  private wss: WebSocketServer | null = null;
  private clients = new Map<string, ClientSession>();
  private readonly artworkCacheDir: string;
  private readonly wallpapersDir: string;
  private readonly subtitleCacheDir: string;
  private inFlightArtwork = new Map<string, Promise<{ filePath: string; mime: string } | null>>();
  public readonly pluginHost: AppPluginHost;
  public readonly marketService: MarketService;
  public readonly deviceId: string;
  public readonly adminToken: string;
  private readonly mdnsResponder: MdnsResponder;

  public port = 8765;
  public stateProvider?: () => ServerStateSnapshot;
  public onCommand?: (cmd: RemoteCommand) => void;
  public onPlayersChanged?: (players: ConnectedPlayerInfo[]) => void;
  public onNetworkChanged?: (info: NetworkChangeInfo) => void;
  public onAppsChanged?: () => void;
  public systemHandlers?: SystemRouteHandlers;
  public aiHandlers?: AIRouteHandlers;
  public companionHandlers?: CompanionRouteHandlers;
  public cloudHandlers?: CloudRouteHandlers;
  public playerHandlers?: PlayerRouteHandlers;
  public artworkOptimizer?: (buf: Buffer, mime: string, ext: string) => Buffer | null;
  public openSubtitlesBaseUrl = process.env.CORA_OPENSUBTITLES_BASE_URL?.trim() || "https://api.opensubtitles.com/api/v1";
  public discoverWebdavHandler?: () => Promise<DiscoveredWebDAVService[]>;
  public aerialCache: AerialCacheManager;
  private _dlnaRenderer?: DlnaRenderer;
  private dlnaLastKnownMuted = false;
  private dlnaLastKnownVolume = 50;
  public uxplayManager?: UxPlayManager;
  public castingHandlers?: {
    stopDlna?: () => void;
    reportDlnaState?: (spec: {
      sessionId?: string;
      state: DlnaTransportState;
      position?: number;
      duration?: number;
      reason?: string;
    }) => { ok: boolean };
    toggleService?: (service: "dlna" | "airplay", enabled: boolean, name?: string) => Promise<{ ok: boolean }>;
  };

  public get dlnaRenderer(): DlnaRenderer | undefined {
    return this._dlnaRenderer;
  }

  public set dlnaRenderer(next: DlnaRenderer | undefined) {
    if (this._dlnaRenderer && this._dlnaRenderer !== next) {
      this._dlnaRenderer.stop();
    }
    this._dlnaRenderer = next;
  }

  constructor(private readonly roots: ServerRoots) {
    fs.mkdirSync(this.roots.userDataDir, { recursive: true });
    this.artworkCacheDir = path.join(this.roots.userDataDir, "artwork_cache");
    fs.mkdirSync(this.artworkCacheDir, { recursive: true });
    this.wallpapersDir = path.join(this.roots.userDataDir, "wallpapers");
    fs.mkdirSync(this.wallpapersDir, { recursive: true });
    this.subtitleCacheDir = path.join(this.roots.userDataDir, "subtitle_cache");
    fs.mkdirSync(this.subtitleCacheDir, { recursive: true });
    this.aerialCache = new AerialCacheManager({ userDataDir: this.roots.userDataDir });
    this.pluginHost = new AppPluginHost(this.roots.userDataDir);
    const installRoot = this.roots.extraAppsRoot || path.join(this.roots.userDataDir, "Apps");
    fs.mkdirSync(installRoot, { recursive: true });
    this.marketService = new MarketService(this.roots.userDataDir, installRoot);
    this.deviceId = loadOrCreateDeviceId(this.roots.userDataDir);
    this.adminToken = loadOrCreateAdminToken(this.roots.userDataDir);
    this.mdnsResponder = new MdnsResponder(this.deviceId);
    this._dlnaRenderer = new DlnaRenderer({
      deviceId: this.deviceId,
      enableSsdp: process.env.CORA_DISABLE_SSDP !== "1",
      getPrimaryIP: () => this.primaryIP,
      getLanIPs: () => this.lanIPs,
      getPort: () => this.port,
      callbacks: {
        onPlay: async (spec) => {
          if (spec.resume) {
            await this.playerHandlers?.command({ action: "play" });
          } else {
            await this.playerHandlers?.open({
              url: spec.uri,
              title: spec.title,
              posterUrl: spec.posterUrl
            } as OpenPlayerOptions);
          }
        },
        onPause: async () => {
          await this.playerHandlers?.command({ action: "pause" });
        },
        onStop: async () => {
          await this.playerHandlers?.command({ action: "stop" });
        },
        onSeek: async (seconds) => {
          await this.playerHandlers?.command({ action: "seek", time: seconds });
        },
        onSetVolume: async (volume) => {
          const res = await this.systemHandlers?.setVolume?.({ volume });
          this.dlnaLastKnownVolume =
            res && typeof res.volume === "number" && Number.isFinite(res.volume) ? res.volume : volume;
          if (res && typeof res.isMuted === "boolean") {
            this.dlnaLastKnownMuted = res.isMuted;
          }
        },
        onSetMute: async (muted) => {
          const st = await Promise.resolve(this.systemHandlers?.getStatus?.());
          const currentMuted =
            st && typeof st.isMuted === "boolean" ? st.isMuted : this.dlnaLastKnownMuted;
          if (st && typeof st.isMuted === "boolean") {
            this.dlnaLastKnownMuted = st.isMuted;
          }
          if (currentMuted !== muted) {
            const res = await this.systemHandlers?.setVolume?.({ toggleMute: true });
            if (res && typeof res.isMuted === "boolean") {
              this.dlnaLastKnownMuted = res.isMuted;
            } else {
              this.dlnaLastKnownMuted = muted;
            }
          }
        },
        getVolumeState: async () => {
          const st = await Promise.resolve(this.systemHandlers?.getStatus?.());
          const volume =
            st && typeof st.volume === "number" && Number.isFinite(st.volume)
              ? st.volume
              : this.dlnaLastKnownVolume;
          const muted =
            st && typeof st.isMuted === "boolean" ? st.isMuted : this.dlnaLastKnownMuted;
          this.dlnaLastKnownVolume = volume;
          this.dlnaLastKnownMuted = muted;
          return { volume, muted };
        }
      }
    });
  }

  private isHostAdminAuthorized(req: http.IncomingMessage): boolean {
    if (isLoopbackAddress(req.socket.remoteAddress)) return true;
    const hdr = req.headers["x-cora-token"];
    const token = Array.isArray(hdr) ? hdr[0] : hdr;
    return Boolean(token && token.trim() === this.adminToken);
  }

  public get primaryIP(): string {
    return this.mdnsResponder.primaryIP !== "127.0.0.1"
      ? this.mdnsResponder.primaryIP
      : LocalControlServer.primaryLANAddress();
  }

  public get lanIPs(): string[] {
    return this.mdnsResponder.lanIPs;
  }

  public get mdnsURLString(): string {
    return `http://${this.mdnsResponder.mdnsHost}:${this.port}`;
  }

  public get qrURLString(): string {
    return `http://${this.primaryIP}:${this.port}/?p=1`;
  }

  public get serverURLString(): string {
    return `http://${this.primaryIP}:${this.port}`;
  }

  public get connectedPlayers(): ConnectedPlayerInfo[] {
    return Array.from(this.clients.values())
      .sort((a, b) => a.playerIndex - b.playerIndex)
      .map((c) => ({ playerIndex: c.playerIndex, clientId: c.id, label: c.label }));
  }

  public async start(preferredPort = 8765): Promise<number> {
    for (let offset = 0; offset < 10; offset++) {
      const candidate = preferredPort + offset;
      const bound = await this.tryListen(candidate);
      if (bound) {
        this.port = candidate;
        await this.mdnsResponder.start(candidate, (info) => {
          this.onNetworkChanged?.(info);
        });
        this._dlnaRenderer?.start();
        return candidate;
      }
    }
    throw new Error("Unable to bind control server port");
  }

  public broadcastState(snapshot: ServerStateSnapshot) {
    this.broadcastJSON(snapshot);
  }

  public broadcastPlayerTick(tick: NativePlayerTickPayload) {
    this.broadcastJSON({ type: "player_tick", tick });
  }

  public broadcastJSON(payload: unknown) {
    const json = JSON.stringify(payload);
    for (const c of this.clients.values()) {
      if (c.ws.readyState === WebSocket.OPEN) {
        c.ws.send(json);
      }
    }
  }

  public stop() {
    this._dlnaRenderer?.stop();
    this.mdnsResponder.stop();
    for (const c of this.clients.values()) {
      try {
        c.ws.close();
      } catch {
        /* ignore */
      }
    }
    this.clients.clear();
    this.wss?.close();
    this.wss = null;
    const srv = this.server;
    this.server = null;
    srv?.close();
    srv?.closeAllConnections?.();
  }

  private tryListen(port: number): Promise<boolean> {
    return new Promise((resolve) => {
      const srv = http.createServer((req, res) => {
        void this.handleHTTP(req, res);
      });
      srv.keepAliveTimeout = 61_000;
      srv.headersTimeout = Math.max(srv.headersTimeout, 65_000);
      srv.on("connection", (socket) => {
        socket.setNoDelay(true);
      });
      srv.once("error", () => resolve(false));
      srv.listen(port, "0.0.0.0", () => {
        this.server = srv;
        this.attachWebSocket(srv);
        resolve(true);
      });
    });
  }

  private attachWebSocket(srv: http.Server) {
    const wss = new WebSocketServer({
      server: srv,
      path: "/ws",
      perMessageDeflate: false,
      verifyClient: ({ req }: { req: http.IncomingMessage }) =>
        isTrustedHostHeader(req.headers.host) && isTrustedOrigin(req.headers.origin, req.headers.host)
    });
    this.wss = wss;

    wss.on("connection", (ws, req) => {
      const id = crypto.randomUUID().slice(0, 8);
      const used = new Set(Array.from(this.clients.values()).map((c) => c.playerIndex));
      let playerIndex = 0;
      while (used.has(playerIndex) && playerIndex < 3) playerIndex++;
      if (used.has(playerIndex)) playerIndex = this.clients.size % 4;

      const ua = String(req.headers["user-agent"] || "");
      const label = ua.includes("iPhone") ? "iPhone" : ua.includes("Android") ? "Android" : "无线手柄";

      const session: ClientSession = { id, ws, playerIndex, label };
      this.clients.set(id, session);

      ws.send(JSON.stringify({ type: "welcome", playerIndex, clientId: id }));
      if (this.stateProvider) {
        ws.send(JSON.stringify(this.stateProvider()));
      }
      this.onPlayersChanged?.(this.connectedPlayers);

      ws.on("message", (raw) => {
        try {
          const cmd = JSON.parse(raw.toString("utf8")) as RemoteCommand;
          if (cmd.type === "gamepad" && typeof cmd.playerIndex !== "number") {
            cmd.playerIndex = session.playerIndex;
          }
          this.onCommand?.(cmd);
        } catch {
          /* ignore invalid json */
        }
      });

      ws.on("close", () => {
        this.clients.delete(id);
        this.onPlayersChanged?.(this.connectedPlayers);
      });
    });
  }

  private async handleHTTP(req: http.IncomingMessage, res: http.ServerResponse) {
    if (!isTrustedHostHeader(req.headers.host) || !isTrustedOrigin(req.headers.origin, req.headers.host)) {
      return sendJSON(res, 403, { ok: false, error: "Forbidden origin or host" });
    }

    if (req.headers.origin) {
      res.setHeader("Access-Control-Allow-Origin", req.headers.origin);
      res.setHeader("Vary", "Origin");
      res.setHeader("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
      res.setHeader("Access-Control-Allow-Headers", "Content-Type, X-Cora-Token, X-OpenSubtitles-Api-Key");
    }
    res.setHeader("Cache-Control", "no-cache");

    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }

    const urlObj = new URL(req.url || "/", "http://127.0.0.1");
    const pathname = urlObj.pathname;

    try {
      if (pathname.startsWith("/dlna/")) {
        if (!this.dlnaRenderer) {
          res.writeHead(503, { "Content-Type": "text/plain; charset=utf-8" });
          res.end("DLNA MediaRenderer unavailable");
          return;
        }
        const rawBody = req.method === "POST" ? await readBody(req) : "";
        const handled = await this.dlnaRenderer.handleHttpRequest(req, res, pathname, rawBody);
        if (handled) return;
      }

      if (req.method === "GET" && pathname === "/api/ping") {
        const cleanHostName = os.hostname().replace(/\.local$/i, "") || "CoraOS";
        const sanitizedHost = cleanHostName.replace(/[^a-zA-Z0-9-]/g, "").toLowerCase();
        const snap = this.stateProvider?.();
        const primaryIP = this.primaryIP;
        const lanIPs = this.lanIPs;
        return sendJSON(res, 200, {
          ok: true,
          service: "coraos",
          deviceId: this.deviceId,
          hostName: cleanHostName,
          activeAppName: snap?.activeAppName || "CoraOS",
          port: this.port,
          ip: primaryIP,
          lanIPs,
          mdnsHost: this.mdnsResponder.mdnsHost,
          mdnsURL: this.mdnsURLString,
          qrURL: this.qrURLString,
          mdnsAliases: [
            this.mdnsResponder.mdnsHost,
            this.mdnsResponder.shortMdnsHost,
            ...(sanitizedHost ? [`${sanitizedHost}.local`] : [])
          ],
          serverURL: this.serverURLString
        });
      }
      if (req.method === "POST" && pathname === "/api/cmd") {
        const cmd = await readJsonBody<RemoteCommand>(req);
        this.onCommand?.(cmd);
        return sendJSON(res, 200, { ok: true });
      }

      if (req.method === "POST" && pathname === "/api/proxy") {
        if (!this.isHostAdminAuthorized(req)) {
          return sendJSON(res, 403, { ok: false, status: 403, body: "", error: "Unauthorized admin request" });
        }
        const spec = await readJsonBody<{
          url: string;
          method?: string;
          headers?: Record<string, string>;
          body?: string;
        }>(req);
        if (!isSafeProxyTargetUrl(spec.url)) {
          return sendJSON(res, 403, { ok: false, status: 403, body: "", error: "Blocked unsafe proxy target" });
        }
        try {
          const upstream = await hostFetch(spec.url, {
            method: spec.method || "GET",
            headers: spec.headers,
            body: spec.body
          });
          const text = await upstream.text();
          return sendJSON(res, 200, { ok: upstream.ok, status: upstream.status, body: text });
        } catch (err) {
          return sendJSON(res, 200, {
            ok: false,
            status: 0,
            body: "",
            error: err instanceof Error ? err.message : String(err)
          });
        }
      }

      if (pathname === "/api/nas-store") {
        const storePath = path.join(this.roots.userDataDir, "nas_store.json");
        if (req.method === "POST") {
          const rawBody = await readBody(req);
          let parsed: unknown;
          try {
            parsed = JSON.parse(rawBody);
          } catch {
            return sendJSON(res, 400, { ok: false, error: "Invalid JSON payload" });
          }
          if (!parsed || typeof parsed !== "object") {
            return sendJSON(res, 400, { ok: false, error: "NAS store payload must be a JSON object or array" });
          }
          const tmpFile = `${storePath}.tmp.${process.pid}.${Date.now()}`;
          fs.writeFileSync(tmpFile, JSON.stringify(parsed), "utf8");
          fs.renameSync(tmpFile, storePath);
          return sendJSON(res, 200, { ok: true });
        }
        if (fs.existsSync(storePath)) {
          res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
          res.end(fs.readFileSync(storePath));
        } else {
          sendJSON(res, 200, {});
        }
        return;
      }

      if (req.method === "GET" && pathname === "/api/nas/discover-webdav") {
        try {
          const services = this.discoverWebdavHandler
            ? await this.discoverWebdavHandler()
            : await discoverWebDAVServices();
          return sendJSON(res, 200, { ok: true, services });
        } catch (err) {
          return sendJSON(res, 500, {
            ok: false,
            services: [],
            error: err instanceof Error ? err.message : String(err)
          });
        }
      }

      if (req.method === "GET" && pathname === "/api/subtitles/search") {
        return await this.handleSubtitlesSearch(req, urlObj, res);
      }

      if (req.method === "POST" && pathname === "/api/subtitles/download") {
        return await this.handleSubtitlesDownload(req, res);
      }

      if (pathname.startsWith("/api/app-store/")) {
        const rawId = pathname.slice("/api/app-store/".length);
        const appId = rawId.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 64);
        if (!appId) {
          return sendJSON(res, 400, { error: "Invalid appId" });
        }
        const appStoreDir = path.join(this.roots.userDataDir, "app_store");
        fs.mkdirSync(appStoreDir, { recursive: true });
        const storeFile = path.join(appStoreDir, `${appId}.json`);
        if (req.method === "GET") {
          if (fs.existsSync(storeFile)) {
            res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
            res.end(fs.readFileSync(storeFile));
          } else {
            sendJSON(res, 200, {});
          }
          return;
        }
        if (req.method === "POST") {
          const body = await readBody(req);
          let parsed: unknown;
          try {
            parsed = JSON.parse(body || "{}");
          } catch {
            return sendJSON(res, 400, { error: "Invalid JSON payload" });
          }
          if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
            return sendJSON(res, 400, { error: "App store payload must be a JSON object" });
          }
          const tmpFile = `${storeFile}.tmp.${process.pid}.${Date.now()}`;
          fs.writeFileSync(tmpFile, JSON.stringify(parsed), "utf8");
          fs.renameSync(tmpFile, storeFile);
          return sendJSON(res, 200, { ok: true });
        }
        if (req.method === "DELETE") {
          if (fs.existsSync(storeFile)) fs.unlinkSync(storeFile);
          return sendJSON(res, 200, { ok: true });
        }
      }

      if (req.method === "POST" && pathname.startsWith("/api/app-rpc/")) {
        let appId: string;
        try {
          appId = decodeURIComponent(pathname.slice("/api/app-rpc/".length)).trim();
        } catch {
          return sendJSON(res, 400, { ok: false, error: "Invalid appId encoding" });
        }
        if (!appId) {
          return sendJSON(res, 400, { ok: false, error: "Missing appId" });
        }
        const body = await readJsonBody<{
          operation?: string;
          params?: Record<string, unknown>;
        }>(req);
        const result = await this.pluginHost.invokeAppRpc(appId, String(body.operation || ""), body.params || {});
        return sendJSON(res, 200, result);
      }

      if (req.method === "GET" && pathname === "/api/local-scan") {
        if (!this.isHostAdminAuthorized(req)) {
          return sendJSON(res, 403, { error: "Unauthorized" });
        }
        const targetDir = urlObj.searchParams.get("path") || "";
        return sendJSON(res, 200, scanLocalFolder(targetDir));
      }

      if (req.method === "GET" && pathname === "/api/img-cache") {
        const rawUrl = urlObj.searchParams.get("url") || "";
        return await this.handleArtworkCache(rawUrl, res);
      }

      if (req.method === "GET" && pathname === "/api/media-proxy") {
        const rawUrl = urlObj.searchParams.get("url") || "";
        return this.handleMediaProxy(rawUrl, req, res);
      }

      if (pathname === "/api/games") {
        if (req.method === "GET") {
          return sendJSON(res, 200, { games: this.listAllGames() });
        }
        if (req.method === "POST") {
          try {
            const spec = await readJsonBody<ImportGameSpec>(req);
            const games = await this.addCustomGame(spec);
            return sendJSON(res, 200, { games });
          } catch (err) {
            if (err instanceof PayloadTooLargeError || err instanceof InvalidJsonPayloadError) throw err;
            return sendJSON(res, 400, {
              error: err instanceof Error ? err.message : String(err)
            });
          }
        }
        if (req.method === "DELETE") {
          const id = urlObj.searchParams.get("id") || "";
          const games = this.removeCustomGame(id);
          return sendJSON(res, 200, { games });
        }
      }

      if (pathname === "/api/apps") {
        if (req.method === "GET") {
          return sendJSON(res, 200, { apps: this.listInstalledApps() });
        }
        if (req.method === "DELETE") {
          if (!this.isHostAdminAuthorized(req)) {
            return sendJSON(res, 403, { ok: false, error: "Unauthorized" });
          }
          const appId = (urlObj.searchParams.get("id") || "").trim();
          const result = this.uninstallInstalledApp(appId);
          if (result.ok) this.onAppsChanged?.();
          return sendJSON(res, result.ok ? 200 : 400, {
            ...result,
            apps: this.listInstalledApps()
          });
        }
      }

      if (pathname === "/api/market/sources") {
        if (req.method === "GET") {
          return sendJSON(res, 200, {
            officialUrl: OFFICIAL_MARKET_SOURCE_URL,
            sources: this.marketService.readSources()
          });
        }
        if (req.method === "POST") {
          if (!this.isHostAdminAuthorized(req)) {
            return sendJSON(res, 403, { ok: false, error: "Unauthorized" });
          }
          const body = await readJsonBody<{ url?: string }>(req);
          try {
            const added = await this.marketService.addSource(String(body.url || ""));
            return sendJSON(res, 200, {
              ok: true,
              officialUrl: OFFICIAL_MARKET_SOURCE_URL,
              ...added
            });
          } catch (err) {
            return sendJSON(res, 400, {
              ok: false,
              error: err instanceof Error ? err.message : String(err)
            });
          }
        }
        if (req.method === "DELETE") {
          if (!this.isHostAdminAuthorized(req)) {
            return sendJSON(res, 403, { ok: false, error: "Unauthorized" });
          }
          const id = (urlObj.searchParams.get("id") || "").trim();
          const result = this.marketService.removeSource(id);
          return sendJSON(res, 200, {
            officialUrl: OFFICIAL_MARKET_SOURCE_URL,
            ...result
          });
        }
      }

      if (pathname === "/api/market/refresh" && req.method === "POST") {
        const body = await readJsonBody<{ id?: string }>(req);
        const sources = await this.marketService.refreshSources(
          typeof body.id === "string" && body.id.trim() ? body.id.trim() : undefined
        );
        return sendJSON(res, 200, {
          ok: true,
          officialUrl: OFFICIAL_MARKET_SOURCE_URL,
          sources
        });
      }

      if (pathname === "/api/market/install" && req.method === "POST") {
        if (!this.isHostAdminAuthorized(req)) {
          return sendJSON(res, 403, { ok: false, error: "Unauthorized" });
        }
        const body = await readJsonBody<{
          sourceId?: string;
          app?: MarketAppEntry;
        }>(req);
        if (!body.app || typeof body.app !== "object") {
          return sendJSON(res, 400, { ok: false, error: "缺少 app 安装描述" });
        }
        try {
          const result = await this.marketService.installApp({
            sourceId: typeof body.sourceId === "string" ? body.sourceId : undefined,
            app: body.app
          });
          this.onAppsChanged?.();
          return sendJSON(res, 200, {
            ...result,
            apps: this.listInstalledApps()
          });
        } catch (err) {
          return sendJSON(res, 400, {
            ok: false,
            error: err instanceof Error ? err.message : String(err)
          });
        }
      }

      if (pathname === "/api/ai/config") {
        if (req.method === "GET") {
          return sendJSON(res, 200, this.aiHandlers?.getConfig() ?? { provider: "openai", baseURL: "", model: "", hasApiKey: false, maskedApiKey: "", enableHostCli: true, systemPromptExtra: "" });
        }
        if (req.method === "POST") {
          const patch = await readJsonBody<Record<string, unknown>>(req);
          return sendJSON(res, 200, { ok: true, config: this.aiHandlers?.saveConfig(patch) ?? {} });
        }
      }
      if (pathname === "/api/ai/test" && req.method === "POST") {
        const patch = await readJsonBody<Record<string, unknown>>(req);
        return sendJSON(res, 200, (await this.aiHandlers?.testConnection(patch)) ?? { ok: false, error: "AI 模块未启用" });
      }
      if (pathname === "/api/ai/history" && req.method === "GET") {
        return sendJSON(res, 200, this.aiHandlers?.getHistory() ?? { messages: [], running: false });
      }
      if (pathname === "/api/ai/clear" && req.method === "POST") {
        this.aiHandlers?.clearHistory();
        return sendJSON(res, 200, { ok: true });
      }
      if (pathname === "/api/ai/chat" && req.method === "POST") {
        const body = await readJsonBody<{ text?: string; includeScreen?: boolean }>(req);
        return sendJSON(
          res,
          200,
          (await this.aiHandlers?.chat(body.text || "", { includeScreen: Boolean(body.includeScreen) })) ?? {
            ok: false,
            error: "AI 模块未启用"
          }
        );
      }
      if (pathname === "/api/ui/screenshot" && req.method === "GET") {
        return sendJSON(
          res,
          200,
          (await this.aiHandlers?.captureScreen?.()) ?? { ok: false, error: "当前宿主未启用截屏能力" }
        );
      }

      if (pathname.startsWith("/api/ai/companion") || pathname === "/api/ai/tts" || pathname.startsWith("/api/ai/memory")) {
        const ch = this.companionHandlers;
        if (!ch) return sendJSON(res, 200, { ok: false, error: "伴侣模块未启用" });
        if (pathname === "/api/ai/companion/config") {
          if (req.method === "GET") return sendJSON(res, 200, ch.getConfig());
          if (req.method === "POST") {
            const patch = await readJsonBody<Record<string, unknown>>(req);
            return sendJSON(res, 200, { ok: true, config: ch.saveConfig(patch) });
          }
        }
        if (pathname === "/api/ai/companion/trigger" && req.method === "POST") {
          const body = await readJsonBody<{ trigger?: string; context?: Record<string, unknown> }>(req);
          return sendJSON(res, 200, await ch.trigger(String(body.trigger || ""), body.context || {}));
        }
        if (pathname === "/api/ai/companion/say" && req.method === "POST") {
          const body = await readJsonBody<{ text?: string; mood?: string; speak?: boolean }>(req);
          return sendJSON(res, 200, await ch.say(String(body.text || ""), body.mood, body.speak));
        }
        if (pathname === "/api/ai/tts" && req.method === "POST") {
          const body = await readJsonBody<{
            text?: string;
            mood?: string;
            purpose?: string;
            provider?: string;
          }>(req);
          return sendJSON(
            res,
            200,
            await ch.tts({ text: String(body.text || ""), mood: body.mood, purpose: body.purpose, provider: body.provider })
          );
        }
        if (pathname === "/api/ai/memory" && req.method === "GET") {
          return sendJSON(res, 200, ch.getMemory());
        }
        if (pathname === "/api/ai/memory/forget" && req.method === "POST") {
          return sendJSON(res, 200, ch.forgetMemory());
        }
      }
      if (pathname === "/api/ai/channel-tool" && req.method === "POST") {
        const body = await readJsonBody<{
          channelId?: string;
          tool?: string;
          args?: Record<string, unknown>;
        }>(req);
        return sendJSON(
          res,
          200,
          (await this.aiHandlers?.callChannelTool(body.channelId || "", body.tool || "", body.args || {})) ?? { ok: false }
        );
      }

      if (pathname === "/api/ui/apps" && req.method === "GET") {
        return sendJSON(res, 200, (await this.aiHandlers?.uiRpc("describeAllApps")) ?? []);
      }
      if (pathname === "/api/ui/focus") {
        if (req.method === "GET") {
          return sendJSON(res, 200, (await this.aiHandlers?.uiRpc("getSemanticSnapshot")) ?? {});
        }
        if (req.method === "POST") {
          const body = await readJsonBody<Record<string, unknown>>(req);
          return sendJSON(res, 200, (await this.aiHandlers?.uiRpc("actFocus", body)) ?? { ok: false });
        }
      }
      if (pathname === "/api/ui/launch" && req.method === "POST") {
        const body = await readJsonBody<{
          appId?: string;
          route?: string;
          params?: Record<string, unknown>;
        }>(req);
        return sendJSON(
          res,
          200,
          (await this.aiHandlers?.launchApp(body.appId || "home", body.route, body.params)) ?? { ok: false }
        );
      }
      if (pathname === "/api/ui/tool" && req.method === "POST") {
        const body = await readJsonBody<{
          appId?: string;
          tool?: string;
          args?: Record<string, unknown>;
        }>(req);
        return sendJSON(
          res,
          200,
          (await this.aiHandlers?.uiRpc("executeAppTool", {
            appId: body.appId || "",
            tool: body.tool || "",
            args: body.args || {}
          })) ?? { ok: false }
        );
      }
      if (pathname === "/api/ui/player" && req.method === "POST") {
        const body = await readJsonBody<{ action?: string; value?: number }>(req);
        return sendJSON(
          res,
          200,
          (await this.aiHandlers?.controlPlayer(body.action || "togglePlay", body.value)) ?? { ok: false }
        );
      }

      if (pathname === "/api/player/status" && req.method === "GET") {
        const status = this.playerHandlers?.getStatus() ?? {
          isActive: false,
          isPlaying: false,
          paused: true,
          isBuffering: false,
          buffering: false,
          currentTime: 0,
          position: 0,
          duration: 0,
          playbackRate: 1,
          rate: 1,
          isBoosting2x: false,
          audioTracks: [],
          selectedAudioTrack: 0,
          tracks: [],
          subtitleTracks: [],
          selectedSubtitleTrack: "no" as const,
          subDelay: 0,
          audioFilter: { nightMode: false, dialogueEnhance: false }
        };
        return sendJSON(res, 200, { ok: true, ...status });
      }
      if (pathname === "/api/player/open" && req.method === "POST") {
        let body: Partial<OpenPlayerOptions>;
        try {
          body = JSON.parse((await readBody(req)) || "{}") as Partial<OpenPlayerOptions>;
        } catch (err) {
          if (err instanceof PayloadTooLargeError) throw err;
          return sendJSON(res, 400, { ok: false, error: "Invalid JSON body" });
        }
        if (!body || typeof body !== "object" || Array.isArray(body) || !body.url || typeof body.url !== "string" || !body.url.trim()) {
          return sendJSON(res, 400, { ok: false, error: "Missing url" });
        }
        if (!this.playerHandlers) {
          return sendJSON(res, 503, { ok: false, error: "Player unavailable" });
        }
        return sendJSON(res, 200, await this.playerHandlers.open(body as OpenPlayerOptions));
      }
      if (pathname === "/api/player/command" && req.method === "POST") {
        let body: {
          action?: string;
          time?: number;
          delta?: number;
          rate?: number;
          active?: boolean;
          index?: number;
          trackId?: number | "no";
          seconds?: number;
          sub?: NativeSubtitleOption;
          filter?: NativeAudioFilterOptions;
        };
        try {
          body = JSON.parse((await readBody(req)) || "{}") as typeof body;
        } catch (err) {
          if (err instanceof PayloadTooLargeError) throw err;
          return sendJSON(res, 400, { ok: false, error: "Invalid JSON body" });
        }
        if (!body || typeof body !== "object" || Array.isArray(body) || !body.action || typeof body.action !== "string") {
          return sendJSON(res, 400, { ok: false, error: "Missing action" });
        }
        if (!this.playerHandlers) {
          return sendJSON(res, 503, { ok: false, error: "Player unavailable" });
        }
        return sendJSON(
          res,
          200,
          await this.playerHandlers.command({
            ...body,
            action: body.action
          })
        );
      }

      if (pathname === "/api/system/status" && req.method === "GET") {
        const refreshAudio = urlObj.searchParams.get("refreshAudio") === "1";
        const status = { ...(this.systemHandlers?.getStatus({ refreshAudio }) ?? {}) } as Record<string, unknown>;
        if (status.memoryTier !== "standard" && status.memoryTier !== "compact") {
          status.memoryTier = detectMemoryProfile().tier === "compact" ? "compact" : "standard";
        }
        if (typeof status.hdrSupported !== "boolean") {
          status.hdrSupported = Boolean(status.hdrEnabled);
        }
        if (typeof status.audioPassthroughSupported !== "boolean") {
          status.audioPassthroughSupported = Boolean(status.mpvAvailable || status.audioPassthrough);
        }
        if (!status.airplay) {
          const ux = this.uxplayManager?.getStatus();
          status.airplay = ux
            ? {
                available: ux.available,
                running: ux.running,
                mirroring: ux.mirroring,
                enabled: ux.enabled,
                name: ux.name
              }
            : {
                available: false,
                running: false,
                mirroring: false,
                enabled: true,
                name: String(status.hostname || "CoraOS")
              };
        }
        if (!status.dlna) {
          const dl = this.dlnaRenderer?.getStatus();
          status.dlna = dl
            ? {
                running: dl.running,
                enabled: dl.enabled,
                friendlyName: dl.friendlyName,
                udn: dl.udn,
                transportState: dl.transportState,
                title: dl.title
              }
            : {
                running: false,
                enabled: true,
                friendlyName: String(status.hostname || "CoraOS")
              };
        }
        if (!status.networkQuality) {
          status.networkQuality = {
            online: this.aerialCache.networkOnline && this.lanIPs.length > 0,
            weakNetwork: this.aerialCache.lowBandwidthHint,
            rttMs: this.aerialCache.lastRttMs
          };
        }
        if (!status.aerialCache) {
          status.aerialCache = this.aerialCache.getSummary();
        }
        return sendJSON(res, 200, status);
      }
      if (pathname === "/api/system/audio-passthrough" && req.method === "POST") {
        const body = await readJsonBody<{ enabled?: boolean }>(req);
        return sendJSON(res, 200, this.systemHandlers?.setAudioPassthrough(!!body.enabled) ?? { ok: false });
      }
      if (pathname === "/api/system/audio-device" && req.method === "POST") {
        const body = await readJsonBody<{ id?: string }>(req);
        return sendJSON(res, 200, (await this.systemHandlers?.selectAudioDevice(body.id || "")) ?? { ok: false });
      }
      if (pathname === "/api/system/wifi/scan" && req.method === "POST") {
        return sendJSON(res, 200, (await this.systemHandlers?.scanWifi()) ?? { supported: false, networks: [] });
      }
      if (pathname === "/api/system/wifi/connect" && req.method === "POST") {
        const body = await readJsonBody<{ ssid?: string; password?: string }>(req);
        return sendJSON(
          res,
          200,
          (await this.systemHandlers?.connectWifi(body.ssid || "", body.password || "")) ?? { ok: false }
        );
      }
      if (pathname === "/api/system/bluetooth/scan" && req.method === "POST") {
        return sendJSON(
          res,
          200,
          (await this.systemHandlers?.scanBluetooth()) ?? { supported: false, devices: [] }
        );
      }
      if (pathname === "/api/system/bluetooth/power" && req.method === "POST") {
        const body = await readJsonBody<{ enabled?: boolean }>(req);
        return sendJSON(
          res,
          200,
          (await this.systemHandlers?.setBluetoothPower?.(Boolean(body.enabled))) ?? {
            ok: false,
            error: "当前宿主未接入蓝牙开关控制"
          }
        );
      }
      if (pathname === "/api/system/bluetooth/pair" && req.method === "POST") {
        const body = await readJsonBody<{
          mac?: string;
          action?: "connect" | "disconnect" | "unpair";
        }>(req);
        return sendJSON(
          res,
          200,
          (await this.systemHandlers?.pairBluetooth(body.mac || "", body.action || "connect")) ?? { ok: false }
        );
      }
      if (pathname === "/api/system/power" && req.method === "POST") {
        const body = await readJsonBody<{
          action?: "sleep" | "reboot" | "poweroff" | "fullscreen" | "quit";
        }>(req);
        return sendJSON(
          res,
          200,
          (await this.systemHandlers?.powerAction(body.action || "fullscreen")) ?? { ok: false }
        );
      }
      if (pathname === "/api/system/volume" && req.method === "POST") {
        const body = await readJsonBody<{
          volume?: number;
          delta?: number;
          toggleMute?: boolean;
        }>(req);
        return sendJSON(res, 200, this.systemHandlers?.setVolume?.(body) ?? { ok: false });
      }
      if (pathname === "/api/system/prefs" && req.method === "POST") {
        const body = await readJsonBody<Record<string, unknown>>(req);
        return sendJSON(res, 200, (await this.systemHandlers?.savePrefs?.(body)) ?? { ok: true, prefs: body });
      }
      if (pathname === "/api/system/cache/clear" && req.method === "POST") {
        const body = await readJsonBody<{ target?: string }>(req);
        return sendJSON(
          res,
          200,
          this.systemHandlers?.clearCache?.(body.target || "artwork") ?? this.clearCache(body.target || "artwork")
        );
      }
      if (pathname === "/api/system/display/modes" && req.method === "GET") {
        return sendJSON(res, 200, { modes: (await this.systemHandlers?.listDisplayModes?.()) ?? [] });
      }
      if (pathname === "/api/system/deps" && req.method === "GET") {
        return sendJSON(res, 200, { deps: this.systemHandlers?.listDeps?.() ?? [] });
      }
      if (pathname === "/api/system/deps/install" && req.method === "POST") {
        if (!this.isHostAdminAuthorized(req)) {
          return sendJSON(res, 403, { ok: false, error: "Unauthorized" });
        }
        const body = await readJsonBody<{ id?: string }>(req);
        return sendJSON(
          res,
          200,
          (await this.systemHandlers?.installDep?.(body.id || "all_missing")) ?? {
            ok: false,
            installedIds: [],
            failedIds: [],
            message: "未挂载依赖安装服务"
          }
        );
      }
      if (pathname === "/api/system/display/mode" && req.method === "POST") {
        const body = await readJsonBody<{
          width: number;
          height: number;
          refreshHz: number;
        }>(req);
        return sendJSON(
          res,
          200,
          (await this.systemHandlers?.setDisplayMode?.(body)) ?? { ok: false }
        );
      }
      if (pathname === "/api/system/cec/action" && req.method === "POST") {
        const body = await readJsonBody<{ action?: "wake_tv" | "standby_tv" }>(req);
        return sendJSON(
          res,
          200,
          this.systemHandlers?.cecAction?.(body.action || "wake_tv") ?? { ok: false }
        );
      }
      if (pathname === "/api/system/drives" && req.method === "GET") {
        return sendJSON(res, 200, { drives: (await this.systemHandlers?.listDrives?.()) ?? [] });
      }
      if (pathname === "/api/system/drives/add-to-nas" && req.method === "POST") {
        if (!this.isHostAdminAuthorized(req)) {
          return sendJSON(res, 403, { ok: false, error: "Unauthorized" });
        }
        const body = await readJsonBody<{ name?: string; path?: string }>(req);
        const added = this.addNasStorageSource({
          name: body.name || path.basename(body.path || "外接存储"),
          baseURL: body.path || ""
        });
        return sendJSON(res, 200, added);
      }
      if (pathname === "/api/system/smb/mount" && req.method === "POST") {
        if (!this.isHostAdminAuthorized(req)) {
          return sendJSON(res, 403, { ok: false, error: "Unauthorized" });
        }
        const body = await readJsonBody<{
          url: string;
          username?: string;
          password?: string;
          addToNas?: boolean;
        }>(req);
        const mounted = (await this.systemHandlers?.mountSmb?.(body)) ?? {
          ok: false,
          error: "当前宿主未启用 SMB"
        };
        if (mounted.ok && body.addToNas !== false && mounted.localPath) {
          this.addNasStorageSource({
            name: mounted.name || "SMB 共享",
            baseURL: mounted.localPath
          });
        }
        return sendJSON(res, 200, mounted);
      }
      if (pathname === "/api/system/network-info" && req.method === "GET") {
        return sendJSON(res, 200, this.systemHandlers?.getNetworkInfo?.() ?? {});
      }
      if (pathname === "/api/system/speedtest" && req.method === "POST") {
        return sendJSON(res, 200, await this.runNetworkSpeedTest());
      }
      if (pathname === "/api/system/logs") {
        if (req.method === "DELETE") {
          sysLog.clear();
          return sendJSON(res, 200, { ok: true });
        }
        if (urlObj.searchParams.get("format") === "html") {
          const hostName = os.hostname().replace(/\.local$/, "") || "CoraOS";
          const html = sysLog.renderMobileHTML(hostName);
          res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
          res.end(html);
          return;
        }
        return sendJSON(res, 200, { entries: sysLog.list(120) });
      }
      if (pathname === "/api/system/lifecycle") {
        if (req.method === "GET") {
          return sendJSON(res, 200, this.systemHandlers?.getLifecycle?.() ?? { channels: [], hostMemoryMB: 0, systemFreeMB: 0, systemTotalMB: 0 });
        }
        if (req.method === "POST") {
          const body = await readJsonBody<{ action?: string; id?: string }>(req);
          return sendJSON(
            res,
            200,
            this.systemHandlers?.lifecycleAction?.({ action: body.action || "", id: body.id }) ?? { ok: false }
          );
        }
      }
      if (pathname === "/api/cloud/status" && req.method === "GET") {
        return sendJSON(res, 200, this.cloudHandlers?.getStatus() ?? { loggedIn: false, cloudUrl: "" });
      }
      if (pathname === "/api/cloud/pair/start" && req.method === "POST") {
        if (!this.isHostAdminAuthorized(req)) {
          return sendJSON(res, 403, { ok: false, error: "Unauthorized" });
        }
        const body = await readJsonBody<{ cloudUrl?: string }>(req);
        return sendJSON(
          res,
          200,
          (await this.cloudHandlers?.startPairing({ cloudUrl: body.cloudUrl })) ?? { ok: false, error: "云服务模块未就绪" }
        );
      }
      if (pathname === "/api/cloud/pair/poll" && req.method === "POST") {
        if (!this.isHostAdminAuthorized(req)) {
          return sendJSON(res, 403, { status: "error", error: "Unauthorized" });
        }
        const body = await readJsonBody<{ deviceSecret?: string }>(req);
        return sendJSON(
          res,
          200,
          (await this.cloudHandlers?.pollPairing({ deviceSecret: body.deviceSecret || "" })) ?? { status: "error" }
        );
      }
      if (pathname === "/api/cloud/login" && req.method === "POST") {
        if (!this.isHostAdminAuthorized(req)) {
          return sendJSON(res, 403, { ok: false, error: "Unauthorized" });
        }
        const body = await readJsonBody<{
          email?: string;
          password?: string;
          cloudUrl?: string;
        }>(req);
        return sendJSON(
          res,
          200,
          (await this.cloudHandlers?.login({
            email: body.email || "",
            password: body.password || "",
            cloudUrl: body.cloudUrl
          })) ?? { ok: false, error: "云服务模块未就绪" }
        );
      }
      if (pathname === "/api/cloud/sync" && req.method === "POST") {
        if (!this.isHostAdminAuthorized(req)) {
          return sendJSON(res, 403, { ok: false, error: "Unauthorized" });
        }
        return sendJSON(res, 200, (await this.cloudHandlers?.sync()) ?? { ok: false });
      }
      if (pathname === "/api/cloud/logout" && req.method === "POST") {
        if (!this.isHostAdminAuthorized(req)) {
          return sendJSON(res, 403, { ok: false, error: "Unauthorized" });
        }
        return sendJSON(res, 200, (await this.cloudHandlers?.logout()) ?? { ok: false });
      }

      if (pathname === "/api/system/wallpaper/pick" && req.method === "POST") {
        if (!this.isHostAdminAuthorized(req)) {
          return sendJSON(res, 403, { ok: false, error: "Unauthorized" });
        }
        const picked = await this.systemHandlers?.pickWallpaperFile?.();
        if (!picked || !picked.ok || !picked.filePath) {
          return sendJSON(res, 200, {
            ok: false,
            canceled: Boolean(picked?.canceled),
            error: picked?.error
          });
        }
        const registered = this.registerWallpaperFile(picked.filePath);
        return sendJSON(res, registered.ok ? 200 : 400, registered);
      }

      if (pathname === "/api/system/wallpaper/upload" && req.method === "POST") {
        if (!this.isHostAdminAuthorized(req)) {
          return sendJSON(res, 403, { ok: false, error: "Unauthorized" });
        }
        const rawName = urlObj.searchParams.get("name") || "wallpaper.mp4";
        const uploaded = await this.handleWallpaperUpload(req, rawName);
        return sendJSON(res, uploaded.ok ? 200 : 400, uploaded);
      }

      if (pathname === "/api/system/wallpaper" && req.method === "DELETE") {
        if (!this.isHostAdminAuthorized(req)) {
          return sendJSON(res, 403, { ok: false, error: "Unauthorized" });
        }
        this.clearWallpaperFiles();
        return sendJSON(res, 200, { ok: true });
      }

      if (pathname === "/api/system/wallpaper/media" && (req.method === "GET" || req.method === "HEAD")) {
        return this.serveWallpaperMedia(req, res);
      }

      if (pathname === "/api/screensaver/aerials" && req.method === "GET") {
        return sendJSON(res, 200, this.aerialCache.listAerials());
      }

      if (pathname === "/api/screensaver/video" && (req.method === "GET" || req.method === "HEAD")) {
        const id = urlObj.searchParams.get("id") || "";
        const target = this.aerialCache.resolveVideoStreamTarget(id);
        if (!target) {
          res.writeHead(404);
          res.end("Aerial Video Not Found");
          return;
        }
        return this.serveMediaFileWithRange(req, res, target.filePath, target.mime);
      }

      if (
        (pathname === "/api/screensaver/cache/refresh" || pathname === "/api/screensaver/aerials/refresh") &&
        req.method === "POST"
      ) {
        const body = await readJsonBody<{ force?: boolean; dirs?: string[] }>(req);
        const result = this.aerialCache.refreshCache({
          force: Boolean(body.force),
          dirs: Array.isArray(body.dirs) ? body.dirs : undefined
        });
        const list = this.aerialCache.listAerials();
        return sendJSON(res, 200, {
          ...list,
          started: result.started,
          skippedReason: result.skippedReason
        });
      }

      if (pathname === "/api/casting/status" && req.method === "GET") {
        return sendJSON(res, 200, {
          ok: true,
          dlna: this.dlnaRenderer?.getStatus() ?? { running: false, friendlyName: "CoraOS" },
          airplay: this.uxplayManager?.getStatus() ?? { available: false, running: false, name: "CoraOS" }
        });
      }

      if (pathname === "/api/casting/dlna/state" && req.method === "POST") {
        const body = await readJsonBody<{
          sessionId?: string;
          state?: DlnaTransportState;
          position?: number;
          duration?: number;
          reason?: string;
        }>(req);
        const state: DlnaTransportState =
          body.state === "PLAYING" ||
          body.state === "PAUSED_PLAYBACK" ||
          body.state === "STOPPED" ||
          body.state === "TRANSITIONING"
            ? body.state
            : "STOPPED";
        if (this.castingHandlers?.reportDlnaState) {
          return sendJSON(
            res,
            200,
            this.castingHandlers.reportDlnaState({
              sessionId: body.sessionId,
              state,
              position: body.position,
              duration: body.duration,
              reason: body.reason
            })
          );
        }
        return sendJSON(
          res,
          200,
          this.dlnaRenderer?.reportStateFromClient({
            sessionId: body.sessionId,
            state,
            position: body.position,
            duration: body.duration
          }) ?? { ok: true }
        );
      }

      if (pathname === "/api/casting/dlna/stop" && req.method === "POST") {
        if (this.castingHandlers?.stopDlna) {
          this.castingHandlers.stopDlna();
        } else {
          this.dlnaRenderer?.forceStopFromHost();
        }
        return sendJSON(res, 200, { ok: true });
      }

      if (pathname === "/api/casting/toggle" && req.method === "POST") {
        const body = await readJsonBody<{
          service?: "dlna" | "airplay";
          enabled?: boolean;
          name?: string;
        }>(req);
        const service = body.service === "airplay" ? "airplay" : "dlna";
        const enabled = body.enabled !== false;
        if (this.castingHandlers?.toggleService) {
          return sendJSON(res, 200, await this.castingHandlers.toggleService(service, enabled, body.name));
        }
        if (service === "dlna") {
          if (typeof body.name === "string") this.dlnaRenderer?.setFriendlyName(body.name);
          this.dlnaRenderer?.setEnabled(enabled);
        } else {
          if (typeof body.name === "string") this.uxplayManager?.setFriendlyName(body.name);
          this.uxplayManager?.setEnabled(enabled);
        }
        return sendJSON(res, 200, {
          ok: true,
          dlna: this.dlnaRenderer?.getStatus() ?? null,
          airplay: this.uxplayManager?.getStatus() ?? null
        });
      }

      if ((pathname === "/api/casting/dlna" || pathname === "/api/casting/airplay") && req.method === "POST") {
        const body = await readJsonBody<{
          action?: "start" | "stop" | "restart";
          name?: string;
        }>(req);
        const isAirplay = pathname === "/api/casting/airplay";
        const action = body.action || "restart";
        if (isAirplay) {
          if (typeof body.name === "string") this.uxplayManager?.setFriendlyName(body.name);
          if (action === "stop") this.uxplayManager?.setEnabled(false);
          else if (action === "start") this.uxplayManager?.setEnabled(true);
          else this.uxplayManager?.restart();
          return sendJSON(res, 200, { ok: true, airplay: this.uxplayManager?.getStatus() ?? null });
        }
        if (typeof body.name === "string") this.dlnaRenderer?.setFriendlyName(body.name);
        if (action === "stop") this.dlnaRenderer?.setEnabled(false);
        else if (action === "start") this.dlnaRenderer?.setEnabled(true);
        else {
          this.dlnaRenderer?.stop();
          this.dlnaRenderer?.start();
        }
        return sendJSON(res, 200, { ok: true, dlna: this.dlnaRenderer?.getStatus() ?? null });
      }

      if (pathname === "/api/system/network/config" && req.method === "POST") {
        if (!this.isHostAdminAuthorized(req)) {
          return sendJSON(res, 403, { ok: false, message: "Unauthorized" });
        }
        const body = await readJsonBody<{
          mode?: "auto" | "manual";
          ipAddress?: string;
          prefixLength?: number;
          gateway?: string;
          dns?: string;
        }>(req);
        return sendJSON(
          res,
          200,
          (await this.systemHandlers?.configureNetwork?.({
            mode: body.mode === "manual" ? "manual" : "auto",
            ipAddress: body.ipAddress,
            prefixLength: body.prefixLength,
            gateway: body.gateway,
            dns: body.dns
          })) ?? { ok: false, message: "当前平台不支持底层网络配置" }
        );
      }

      if (pathname === "/api/system/drives/eject" && req.method === "POST") {
        if (!this.isHostAdminAuthorized(req)) {
          return sendJSON(res, 403, { ok: false, message: "Unauthorized" });
        }
        const body = await readJsonBody<{ path?: string }>(req);
        return sendJSON(
          res,
          200,
          (await this.systemHandlers?.ejectDrive?.(String(body.path || ""))) ?? {
            ok: false,
            message: "当前平台不支持弹出磁盘"
          }
        );
      }

      if (pathname === "/api/system/os-admin" && req.method === "POST") {
        if (!this.isHostAdminAuthorized(req)) {
          return sendJSON(res, 403, { ok: false, message: "Unauthorized" });
        }
        const body = await readJsonBody<{
          action?: "set_hostname" | "set_timezone" | "set_ssh" | "factory_reset";
          value?: string;
        }>(req);
        if (!body.action) {
          return sendJSON(res, 400, { ok: false, message: "缺少系统管理动作" });
        }
        return sendJSON(
          res,
          200,
          (await this.systemHandlers?.osAdminAction?.({
            action: body.action,
            value: body.value
          })) ?? { ok: false, message: "当前平台不支持独立系统管理" }
        );
      }

      if (pathname === "/api/system/update/check" && req.method === "GET") {
        const rawMode = urlObj.searchParams.get("mode");
        const mode = rawMode === "app" || rawMode === "os-slot" ? rawMode : "auto";
        return sendJSON(
          res,
          200,
          (await this.systemHandlers?.checkUpdate?.(mode)) ?? { hasUpdate: false, message: "当前版本已就绪" }
        );
      }
      if (pathname === "/api/system/update/progress" && req.method === "GET") {
        return sendJSON(
          res,
          200,
          this.systemHandlers?.getUpdateProgress?.() ?? {
            active: false,
            stage: "idle",
            percent: 0,
            downloadedBytes: 0,
            totalBytes: null,
            speedBps: 0,
            targetVersion: null,
            assetName: null,
            updateTrack: null,
            message: "",
            error: null,
            updatedAt: Date.now()
          }
        );
      }
      if (pathname === "/api/system/update/apply" && req.method === "POST") {
        if (!this.isHostAdminAuthorized(req)) {
          return sendJSON(res, 403, { ok: false, message: "Unauthorized" });
        }
        const rawMode = urlObj.searchParams.get("mode");
        const mode = rawMode === "app" || rawMode === "os-slot" ? rawMode : "auto";
        if (urlObj.searchParams.get("async") === "1") {
          if (!this.systemHandlers?.applyUpdate) {
            return sendJSON(res, 200, { ok: false, message: "暂不支持在线更新" });
          }
          void this.systemHandlers.applyUpdate(mode).catch(() => {});
          await new Promise<void>((r) => setTimeout(r, 50));
          return sendJSON(res, 200, {
            ok: true,
            async: true,
            message: "已开始后台下载更新",
            progress: this.systemHandlers.getUpdateProgress?.() ?? null
          });
        }
        return sendJSON(
          res,
          200,
          (await this.systemHandlers?.applyUpdate?.(mode)) ?? { ok: false, message: "暂不支持在线更新" }
        );
      }

      if (pathname === "/api/state") {
        return sendJSON(res, 200, this.stateProvider ? this.stateProvider() : {});
      }

      if (pathname.startsWith("/api/hls/")) {
        const rel = pathname.slice("/api/hls/".length).split("/").filter((s) => s && s !== ".." && s !== ".");
        if (rel.length === 2 && (rel[0].startsWith("cora_av_") || rel[0].startsWith("mactv_av_"))) {
          const target = path.join(os.tmpdir(), rel[0], rel[1]);
          if (fs.existsSync(target)) {
            const ext = path.extname(target).toLowerCase();
            res.writeHead(200, {
              "Content-Type": MIME_MAP[ext] || "application/octet-stream",
              "Cache-Control": ext === ".m3u8" ? "no-cache, no-store" : "public, max-age=300"
            });
            fs.createReadStream(target).pipe(res);
            return;
          }
        }
        res.writeHead(404);
        res.end("Not Found");
        return;
      }

      if (pathname === "/apps" || pathname.startsWith("/apps/")) {
        const sub = pathname.replace(/^\/apps\/?/, "") || "index.html";
        if (this.hasSafeStaticEntry(this.roots.extraAppsRoot, sub)) {
          return serveStatic(this.roots.extraAppsRoot!, sub, res, false);
        }
        if (!this.roots.appsRoot) {
          res.writeHead(404);
          res.end("Not Found");
          return;
        }
        return serveStatic(this.roots.appsRoot, sub, res, false);
      }

      if (pathname.startsWith("/games/imported/")) {
        let sub: string;
        try {
          sub = decodeURIComponent(pathname.replace(/^\/games\/imported\/?/, ""));
        } catch {
          return sendJSON(res, 400, { ok: false, error: "Invalid path encoding" });
        }
        return await serveImportedGameAsset(this.roots.userDataDir, sub, res);
      }

      if (pathname === "/games" || pathname.startsWith("/games/")) {
        const sub = pathname.replace(/^\/games\/?/, "") || "index.html";
        if (this.hasSafeStaticEntry(this.roots.extraGamesRoot, sub)) {
          return serveStatic(this.roots.extraGamesRoot!, sub, res, false, true);
        }
        return serveStatic(this.roots.gamesRoot, sub, res, false, true);
      }

      if (pathname === "/tv" || pathname.startsWith("/tv/")) {
        const sub = pathname.replace(/^\/tv\/?/, "");
        return serveStatic(this.roots.tvWebUIRoot, sub || "index.html", res, true);
      }

      const rel = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
      return serveStatic(this.roots.remoteWebRoot, rel, res, true);
    } catch (err) {
      if (err instanceof PayloadTooLargeError) {
        if (!res.headersSent) {
          res.setHeader("Connection", "close");
          sendJSON(res, 413, { ok: false, error: err.message });
        }
        return;
      }
      if (err instanceof InvalidJsonPayloadError) {
        if (!res.headersSent) {
          sendJSON(res, 400, { ok: false, error: err.message });
        }
        return;
      }
      res.writeHead(500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }));
    }
  }

  private hasSafeStaticEntry(rootDir: string | undefined, relPath: string): boolean {
    if (!rootDir || !fs.existsSync(rootDir)) return false;
    try {
      const cleanRel = decodeURIComponent(relPath.split("?")[0]).replace(/^\/+/, "");
      const resolvedRoot = path.resolve(rootDir);
      const target = path.resolve(resolvedRoot, cleanRel);
      if (target !== resolvedRoot && !target.startsWith(resolvedRoot + path.sep)) {
        return false;
      }
      if (!fs.existsSync(target)) return false;
      const st = fs.statSync(target);
      if (st.isDirectory()) {
        return fs.existsSync(path.join(target, "index.html"));
      }
      return st.isFile();
    } catch {
      return false;
    }
  }

  private scanAppsDir(
    appsRoot: string | undefined,
    byId: Map<
      string,
      {
        id: string;
        name: string;
        description?: string;
        category?: string;
        tint?: string;
        version?: string;
        mtimeMs?: number;
        author?: string;
        runtime: AppPackageRuntime;
        entryUrl: string;
        styleUrl?: string;
        iconUrl?: string;
        iconLayers?: Array<{ src: string; depth: number }>;
        topShelfUrl?: string;
        capabilities?: string[];
        mediaProxy?: AppMediaProxyConfig;
        serverEntry?: string;
        drmProvider?: string;
        channel?: Record<string, unknown>;
        i18n?: Record<string, unknown>;
        repoUrl?: string;
        sourceId?: string;
        ai?: unknown;
        _dir?: string;
      }
    >
  ): void {
    if (!appsRoot || !fs.existsSync(appsRoot)) return;
    for (const ent of fs.readdirSync(appsRoot, { withFileTypes: true })) {
      const dir = path.join(appsRoot, ent.name);
      const isDir = ent.isDirectory() || (ent.isSymbolicLink() && (() => { try { return fs.statSync(dir).isDirectory(); } catch { return false; } })());
      if (!isDir) continue;
      const manifestFile = path.join(dir, "app.json");
      let meta: Record<string, unknown> = {};
      if (fs.existsSync(manifestFile)) {
        try {
          meta = JSON.parse(fs.readFileSync(manifestFile, "utf8")) as Record<string, unknown>;
        } catch {
          meta = {};
        }
      }

      const rawRuntime = typeof meta.runtime === "string" ? meta.runtime : "";
      const channelSpec = meta.channel && typeof meta.channel === "object" ? (meta.channel as Record<string, unknown>) : undefined;
      const runtime: AppPackageRuntime =
        rawRuntime === "cora-react" || rawRuntime === "web-channel" || rawRuntime === "web-app"
          ? rawRuntime
          : channelSpec
            ? "web-channel"
            : typeof meta.entry === "string" && (meta.entry.endsWith(".js") || meta.entry.endsWith(".mjs"))
              ? "cora-react"
              : "web-app";

      const defaultEntry = runtime === "cora-react" ? "dist/bundle.js" : "index.html";
      const entry = typeof meta.entry === "string" && meta.entry ? meta.entry : defaultEntry;
      if (runtime === "web-channel") {
        if (!channelSpec || typeof channelSpec.url !== "string" || !channelSpec.url) continue;
      } else if (!fs.existsSync(path.join(dir, entry))) {
        continue;
      }

      const id = typeof meta.id === "string" && meta.id ? meta.id : ent.name;
      const folderSeg = encodeURIComponent(ent.name);
      const toAssetUrl = (rel: string): string => {
        if (!rel) return "";
        if (/^https?:\/\//i.test(rel) || rel.startsWith("data:") || rel.startsWith("/")) return rel;
        return `/apps/${folderSeg}/${rel.replace(/^\.\//, "")}`;
      };

      const iconRel = typeof meta.icon === "string" ? meta.icon : fs.existsSync(path.join(dir, "icon.svg")) ? "icon.svg" : "";
      const styleRel = typeof meta.style === "string" ? meta.style : runtime === "cora-react" && fs.existsSync(path.join(dir, "dist", "style.css")) ? "dist/style.css" : "";
      const topShelfRel = typeof meta.topShelfEntry === "string" ? meta.topShelfEntry : "";

      const iconLayers = Array.isArray(meta.iconLayers)
        ? meta.iconLayers
            .filter((l): l is { src: string; depth?: number } => Boolean(l && typeof l === "object" && typeof (l as { src?: unknown }).src === "string"))
            .map((l) => ({ src: toAssetUrl(l.src), depth: typeof l.depth === "number" ? l.depth : 0 }))
        : undefined;

      const capabilities = Array.isArray(meta.capabilities) ? meta.capabilities.map(String).filter(Boolean) : undefined;
      const mediaProxy =
        meta.mediaProxy && typeof meta.mediaProxy === "object"
          ? (meta.mediaProxy as AppMediaProxyConfig)
          : undefined;
      const serverEntry = typeof meta.serverEntry === "string" && meta.serverEntry.trim() ? meta.serverEntry.trim() : undefined;
      const drmProvider = typeof meta.drmProvider === "string" && meta.drmProvider.trim() ? meta.drmProvider.trim() : undefined;

      let installMeta: { repoUrl?: string; sourceId?: string } = {};
      const installFile = path.join(dir, ".cora-install.json");
      if (fs.existsSync(installFile)) {
        try {
          installMeta = JSON.parse(fs.readFileSync(installFile, "utf8")) as { repoUrl?: string; sourceId?: string };
        } catch {
          /* ignore */
        }
      }

      let mtimeMs: number | undefined;
      try {
        const statTarget = runtime === "web-channel" ? manifestFile : path.join(dir, entry);
        if (fs.existsSync(statTarget)) mtimeMs = Math.floor(fs.statSync(statTarget).mtimeMs);
      } catch {
        /* ignore */
      }

      byId.set(id, {
        id,
        name: typeof meta.name === "string" && meta.name ? meta.name : ent.name,
        description: typeof meta.description === "string" ? meta.description : undefined,
        category: typeof meta.category === "string" ? meta.category : undefined,
        tint: typeof meta.tint === "string" ? meta.tint : undefined,
        version: typeof meta.version === "string" ? meta.version : undefined,
        mtimeMs,
        author: typeof meta.author === "string" ? meta.author : undefined,
        runtime,
        entryUrl: runtime === "web-channel" ? String(channelSpec?.url || "") : toAssetUrl(entry),
        styleUrl: styleRel && fs.existsSync(path.join(dir, styleRel)) ? toAssetUrl(styleRel) : undefined,
        iconUrl: iconRel ? toAssetUrl(iconRel) : iconLayers?.[0]?.src,
        iconLayers: iconLayers && iconLayers.length > 0 ? iconLayers : undefined,
        topShelfUrl: topShelfRel && fs.existsSync(path.join(dir, topShelfRel)) ? toAssetUrl(topShelfRel) : undefined,
        capabilities,
        mediaProxy,
        serverEntry,
        drmProvider,
        channel: channelSpec,
        i18n: meta.i18n && typeof meta.i18n === "object" ? (meta.i18n as Record<string, unknown>) : undefined,
        repoUrl: typeof installMeta.repoUrl === "string" ? installMeta.repoUrl : undefined,
        sourceId: typeof installMeta.sourceId === "string" ? installMeta.sourceId : undefined,
        ai: meta.ai && typeof meta.ai === "object" ? meta.ai : undefined,
        _dir: dir
      });
    }
  }

  public listInstalledApps(): Array<{
    id: string;
    name: string;
    description?: string;
    category?: string;
    tint?: string;
    version?: string;
    mtimeMs?: number;
    author?: string;
    runtime: AppPackageRuntime;
    entryUrl: string;
    styleUrl?: string;
    iconUrl?: string;
    iconLayers?: Array<{ src: string; depth: number }>;
    topShelfUrl?: string;
    capabilities?: string[];
    mediaProxy?: AppMediaProxyConfig;
    channel?: Record<string, unknown>;
    i18n?: Record<string, unknown>;
    repoUrl?: string;
    sourceId?: string;
    ai?: unknown;
  }> {
    const byId = new Map<string, ReturnType<LocalControlServer["listInstalledApps"]>[number] & { _dir?: string; serverEntry?: string; drmProvider?: string }>();
    this.scanAppsDir(this.roots.appsRoot, byId);
    this.scanAppsDir(this.roots.extraAppsRoot, byId);

    const descriptors: PluginPackageDescriptor[] = [];
    for (const item of byId.values()) {
      if (!item._dir) continue;
      descriptors.push({
        id: item.id,
        dir: item._dir,
        mediaProxy: item.mediaProxy,
        serverEntry: item.serverEntry,
        drmProvider: item.drmProvider
      });
    }
    this.pluginHost.syncInstalledPackages(descriptors);

    return Array.from(byId.values()).map(({ _dir, serverEntry: _se, drmProvider: _dp, ...rest }) => rest);
  }

  public getDynamicStreamingChannels(): StreamingChannel[] {
    const byId = new Map<string, ReturnType<LocalControlServer["listInstalledApps"]>[number] & { _dir?: string; serverEntry?: string; drmProvider?: string }>();
    this.scanAppsDir(this.roots.appsRoot, byId);
    this.scanAppsDir(this.roots.extraAppsRoot, byId);

    const descriptors: PluginPackageDescriptor[] = [];
    for (const item of byId.values()) {
      if (!item._dir) continue;
      descriptors.push({
        id: item.id,
        dir: item._dir,
        mediaProxy: item.mediaProxy,
        serverEntry: item.serverEntry,
        drmProvider: item.drmProvider
      });
    }
    this.pluginHost.syncInstalledPackages(descriptors);

    const channels: StreamingChannel[] = [];
    for (const app of byId.values()) {
      if (app.runtime !== "web-channel" || !app.channel || !app._dir) continue;
      const ch = app.channel;
      const url = typeof ch.url === "string" ? ch.url.trim() : "";
      if (!url) continue;

      const resolveAdapterFile = (rel: unknown, fallbackExt: string): string | undefined => {
        if (typeof rel !== "string" || !rel.trim()) return undefined;
        const clean = rel.trim();
        if (clean === "generic") {
          const genericFile = path.resolve(this.roots.remoteWebRoot, "..", "Adapters", "generic", `adapter.${fallbackExt}`);
          return fs.existsSync(genericFile) ? genericFile : undefined;
        }
        const resolvedRoot = path.resolve(app._dir!);
        const candidate = path.resolve(resolvedRoot, clean);
        if (!candidate.startsWith(resolvedRoot + path.sep)) return undefined;
        return fs.existsSync(candidate) ? candidate : undefined;
      };

      channels.push({
        id: app.id,
        title: app.name,
        subtitle: app.description || "",
        badge: app.category || "外部应用",
        url,
        adapterId: app.id,
        accentHex: typeof ch.accentHex === "string" ? ch.accentHex : app.tint || "#0A84FF",
        secondaryHex: typeof ch.secondaryHex === "string" ? ch.secondaryHex : "#0F172A",
        symbolName: typeof ch.symbolName === "string" ? ch.symbolName : "play.tv.fill",
        userAgentMode: ch.userAgent === "smart-tv" ? "smart-tv" : "desktop",
        allowedHosts: Array.isArray(ch.allowedHosts) ? ch.allowedHosts.map(String) : undefined,
        allowedPathPrefixes: Array.isArray(ch.allowedPathPrefixes) ? ch.allowedPathPrefixes.map(String) : undefined,
        playPathPrefixes: Array.isArray(ch.playPathPrefixes) ? ch.playPathPrefixes.map(String) : undefined,
        sceneHint: typeof ch.sceneHint === "string" ? (ch.sceneHint as TVSceneMode) : undefined,
        backBehavior: ch.backBehavior === "play-to-home" ? "play-to-home" : "history",
        preloadIsolation: Boolean(ch.preloadIsolation),
        searchUrlTemplate: typeof ch.searchUrlTemplate === "string" ? ch.searchUrlTemplate : undefined,
        adapterCssPath: resolveAdapterFile(ch.adapterCss, "css"),
        adapterJsPath: resolveAdapterFile(ch.adapterJs, "js")
      });
    }
    return channels;
  }

  public uninstallInstalledApp(appId: string): { ok: boolean; removedId?: string; error?: string } {
    const cleanId = String(appId || "").trim();
    if (!cleanId || cleanId.includes("/") || cleanId.includes("\\") || cleanId.includes("..")) {
      return { ok: false, error: "非法应用 ID" };
    }
    const candidateRoots = [this.roots.extraAppsRoot, this.roots.appsRoot].filter(
      (r): r is string => Boolean(r && fs.existsSync(r))
    );
    if (candidateRoots.length === 0) {
      return { ok: false, error: "运行时应用目录不存在" };
    }
    for (const appsRoot of candidateRoots) {
      const resolvedRoot = path.resolve(appsRoot);
      for (const ent of fs.readdirSync(appsRoot, { withFileTypes: true })) {
        if (!ent.isDirectory()) continue;
        const dir = path.resolve(appsRoot, ent.name);
        if (!dir.startsWith(resolvedRoot + path.sep)) continue;
        const manifestFile = path.join(dir, "app.json");
        let metaId = ent.name;
        if (fs.existsSync(manifestFile)) {
          try {
            const meta = JSON.parse(fs.readFileSync(manifestFile, "utf8")) as Record<string, unknown>;
            if (typeof meta.id === "string" && meta.id.trim()) metaId = meta.id.trim();
          } catch {
            /* ignore */
          }
        }
        if (ent.name === cleanId || metaId === cleanId) {
          try {
            fs.rmSync(dir, { recursive: true, force: true });
            return { ok: true, removedId: metaId };
          } catch (err) {
            const code = (err as NodeJS.ErrnoException)?.code;
            if (code === "EROFS" || code === "EACCES" || code === "EPERM") {
              return { ok: false, error: "系统内置示例应用在打包模式下为只读，无法物理删除" };
            }
            return { ok: false, error: (err as Error).message || "删除应用失败" };
          }
        }
      }
    }
    return { ok: false, error: `未找到可删除的运行时应用包：${cleanId}` };
  }

  private customGamesFile(): string {
    return path.join(this.roots.userDataDir, "custom_games.json");
  }

  private readCustomGames(): GameManifestItem[] {
    const file = this.customGamesFile();
    if (!fs.existsSync(file)) return [];
    try {
      const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as GameManifestItem[];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  private async addCustomGame(spec: ImportGameSpec): Promise<GameManifestItem[]> {
    const item = await importCustomGame(this.roots.userDataDir, spec);
    const list = this.readCustomGames();
    list.unshift(item);
    fs.writeFileSync(this.customGamesFile(), JSON.stringify(list, null, 2), "utf8");
    return this.listAllGames();
  }

  private removeCustomGame(id: string): GameManifestItem[] {
    const list = this.readCustomGames().filter((g) => g.id !== id);
    fs.writeFileSync(this.customGamesFile(), JSON.stringify(list, null, 2), "utf8");
    removeImportedGameFiles(this.roots.userDataDir, id);
    return this.listAllGames();
  }

  private scanGamesDir(gamesRoot: string | undefined, byId: Map<string, GameManifestItem>): void {
    if (!gamesRoot || !fs.existsSync(gamesRoot)) return;
    const entries = fs.readdirSync(gamesRoot, { withFileTypes: true });
    for (const ent of entries) {
      if (ent.isDirectory()) {
        const dir = path.join(gamesRoot, ent.name);
        const indexHtml = path.join(dir, "index.html");
        if (!fs.existsSync(indexHtml)) continue;
        const metaPath = path.join(dir, "game.json");
        let meta: Partial<GameManifestItem> = {};
        if (fs.existsSync(metaPath)) {
          try {
            meta = JSON.parse(fs.readFileSync(metaPath, "utf8")) as Partial<GameManifestItem>;
          } catch {
            /* ignore */
          }
        }
        const coverExists = fs.existsSync(path.join(dir, "cover.svg"));
        const item: GameManifestItem = {
          id: meta.id || ent.name,
          title: meta.title || ent.name,
          subtitle: meta.subtitle || "本地 HTML5 / JS 游戏作品",
          author: meta.author,
          genre: meta.genre || "街机游戏",
          players: meta.players || "1-2P",
          url: meta.url || `/games/${encodeURIComponent(ent.name)}/index.html`,
          cover: meta.cover || (coverExists ? `/games/${encodeURIComponent(ent.name)}/cover.svg` : undefined),
          tint: meta.tint || "#5E5CE6",
          controlsHint: meta.controlsHint,
          keymap: meta.keymap,
          builtin: ent.name === "neon-breaker" || ent.name === "astro-survivors"
        };
        byId.set(item.id, item);
      } else if (ent.isFile() && ent.name.endsWith(".html")) {
        const base = ent.name.replace(/\.html$/i, "");
        byId.set(base, {
          id: base,
          title: base,
          subtitle: "本地单文件 HTML5 游戏",
          genre: "街机游戏",
          players: "1-2P",
          url: `/games/${encodeURIComponent(ent.name)}`,
          tint: "#5E5CE6",
          builtin: false
        });
      }
    }
  }

  public listAllGames(): GameManifestItem[] {
    const byId = new Map<string, GameManifestItem>();
    this.scanGamesDir(this.roots.gamesRoot, byId);
    this.scanGamesDir(this.roots.extraGamesRoot, byId);
    return [...Array.from(byId.values()), ...this.readCustomGames()];
  }

  private async handleArtworkCache(rawUrl: string, res: http.ServerResponse) {
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      return sendJSON(res, 400, { error: "Invalid artwork URL" });
    }
    const dynamicImgRule = this.pluginHost.matchImageProxy(parsed.hostname);
    if (parsed.protocol !== "https:" || (!ALLOWED_ARTWORK_HOSTS.has(parsed.hostname.toLowerCase()) && !dynamicImgRule)) {
      return sendJSON(res, 400, { error: "Artwork host not allowed" });
    }

    const rawExt = path.extname(parsed.pathname).toLowerCase();
    const ext = ALLOWED_ARTWORK_EXTS.has(rawExt) ? rawExt : ".jpg";
    const fallbackMime = MIME_MAP[ext] || "image/jpeg";
    const hash = crypto.createHash("sha256").update(rawUrl).digest("hex");
    const cacheFile = path.join(this.artworkCacheDir, `${hash}${ext}`);

    const isOpaqueJpeg = (ext === ".jpg" || ext === ".jpeg") && fallbackMime === "image/jpeg";
    if (fs.existsSync(cacheFile)) {
      const stat = fs.statSync(cacheFile);
      if (stat.size > 0) {
        if (isOpaqueJpeg && stat.size > 900 * 1024 && this.artworkOptimizer) {
          try {
            const rawBuf = fs.readFileSync(cacheFile);
            const optimized = this.artworkOptimizer(rawBuf, fallbackMime, ext);
            if (optimized && optimized.length > 0 && optimized.length < rawBuf.length) {
              const tmpFile = `${cacheFile}.opt.${process.pid}.${Date.now()}`;
              fs.writeFileSync(tmpFile, optimized);
              fs.renameSync(tmpFile, cacheFile);
            }
          } catch {
            /* keep existing cached artwork if optimization fails */
          }
        }
        res.writeHead(200, {
          "Content-Type": fallbackMime,
          "Cache-Control": "public, max-age=31536000, immutable"
        });
        fs.createReadStream(cacheFile).pipe(res);
        return;
      }
    }

    let pending = this.inFlightArtwork.get(rawUrl);
    if (!pending) {
      pending = (async () => {
        try {
          const headers: Record<string, string> = dynamicImgRule?.headers ? { ...dynamicImgRule.headers } : {};
          const upstream = await hostFetch(rawUrl, { headers, credentials: "omit", signal: AbortSignal.timeout(15000) });
          if (!upstream.ok) return null;
          const ct = upstream.headers.get("content-type")?.split(";")[0].trim().toLowerCase() || "";
          const mime = ct.startsWith("image/") ? ct : fallbackMime;
          let buf: Buffer = Buffer.from(await upstream.arrayBuffer());
          if (buf.length === 0) return null;
          if (
            this.artworkOptimizer &&
            ext !== ".png" &&
            ext !== ".webp" &&
            mime !== "image/png" &&
            mime !== "image/webp" &&
            buf.byteLength > 450 * 1024
          ) {
            try {
              const optimized = this.artworkOptimizer(buf, mime, ext);
              if (optimized && optimized.length > 0 && optimized.length < buf.length) {
                buf = optimized;
              }
            } catch {
              /* fall back to original buffer */
            }
          }
          const tmpFile = `${cacheFile}.tmp.${process.pid}.${Date.now()}`;
          fs.writeFileSync(tmpFile, buf);
          fs.renameSync(tmpFile, cacheFile);
          return { filePath: cacheFile, mime };
        } catch {
          return null;
        } finally {
          this.inFlightArtwork.delete(rawUrl);
        }
      })();
      this.inFlightArtwork.set(rawUrl, pending);
    }

    const hit = await pending;
    if (!hit) {
      res.writeHead(502, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Bad Gateway");
      return;
    }

    res.writeHead(200, {
      "Content-Type": hit.mime,
      "Cache-Control": "public, max-age=31536000, immutable"
    });
    fs.createReadStream(hit.filePath).pipe(res);
  }

  private handleMediaProxy(rawUrl: string, req: http.IncomingMessage, res: http.ServerResponse, redirectsLeft = 3) {
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      if (!res.headersSent) sendJSON(res, 400, { error: "Invalid media URL" });
      return;
    }
    const dynamicMediaRule = this.pluginHost.matchMediaProxy(parsed.hostname);
    if (parsed.protocol !== "https:" || !dynamicMediaRule) {
      if (!res.headersSent) sendJSON(res, 400, { error: "Media host not allowed" });
      return;
    }

    const reqHeaders: Record<string, string> = { ...dynamicMediaRule.headers };
    if (typeof req.headers.range === "string" && req.headers.range) {
      reqHeaders.Range = req.headers.range;
    }

    const upstreamReq = https.request(
      parsed,
      { method: "GET", headers: reqHeaders, timeout: 20000 },
      (upstreamRes) => {
        upstreamReq.setTimeout(0);
        const status = upstreamRes.statusCode || 502;
        if ((status === 301 || status === 302 || status === 307 || status === 308) && upstreamRes.headers.location && redirectsLeft > 0) {
          upstreamRes.resume();
          try {
            const nextUrl = new URL(upstreamRes.headers.location, parsed).toString();
            this.handleMediaProxy(nextUrl, req, res, redirectsLeft - 1);
            return;
          } catch {
            /* fall through */
          }
        }
        const outHeaders: Record<string, string> = {};
        for (const key of ["content-type", "content-length", "content-range", "accept-ranges", "cache-control"]) {
          const val = upstreamRes.headers[key];
          if (typeof val === "string") outHeaders[key] = val;
        }
        if (!outHeaders["content-type"]) {
          outHeaders["content-type"] = dynamicMediaRule.defaultMediaMime || "video/mp4";
        }
        if (!outHeaders["accept-ranges"]) {
          outHeaders["accept-ranges"] = "bytes";
        }
        if (!res.headersSent && !res.destroyed) {
          res.writeHead(status, outHeaders);
        }
        upstreamRes.on("error", () => {
          if (!res.writableEnded) res.destroy();
        });
        upstreamRes.pipe(res);
      }
    );

    upstreamReq.on("timeout", () => {
      upstreamReq.destroy(new Error("Upstream timeout"));
    });
    upstreamReq.on("error", () => {
      if (!res.headersSent && !res.destroyed) {
        res.writeHead(502, { "Content-Type": "text/plain; charset=utf-8" });
      }
      if (!res.writableEnded && !res.destroyed) {
        res.end("Media proxy error");
      }
    });
    res.on("error", () => {
      upstreamReq.destroy();
    });
    res.on("close", () => {
      upstreamReq.destroy();
    });
    upstreamReq.end();
  }

  public getStorageStats() {
    let artworkCacheBytes = 0;
    let artworkCacheCount = 0;
    try {
      for (const name of fs.readdirSync(this.artworkCacheDir)) {
        const st = fs.statSync(path.join(this.artworkCacheDir, name));
        if (st.isFile()) {
          artworkCacheBytes += st.size;
          artworkCacheCount++;
        }
      }
    } catch {
      /* ignore */
    }

    let diskFreeBytes: number | null = null;
    let diskTotalBytes: number | null = null;
    try {
      let targetPath = this.roots.userDataDir;
      if (process.platform === "linux" && fs.existsSync("/data")) {
        const userSfs = fs.statfsSync(targetPath);
        const dataSfs = fs.statfsSync("/data");
        const userTotal = Number(userSfs.blocks) * Number(userSfs.bsize);
        const dataTotal = Number(dataSfs.blocks) * Number(dataSfs.bsize);
        if (dataTotal > userTotal) {
          targetPath = "/data";
        }
      }
      const sfs = fs.statfsSync(targetPath);
      diskFreeBytes = Number(sfs.bavail) * Number(sfs.bsize);
      diskTotalBytes = Number(sfs.blocks) * Number(sfs.bsize);
    } catch {
      /* ignore */
    }

    let mediaItemCount = 0;
    let scrapeCacheCount = 0;
    let negativeCacheCount = 0;
    try {
      const storePath = path.join(this.roots.userDataDir, "nas_store.json");
      if (fs.existsSync(storePath)) {
        const raw = JSON.parse(fs.readFileSync(storePath, "utf8")) as {
          items?: unknown[];
          scrapeCache?: Record<string, { status?: string }>;
        };
        mediaItemCount = Array.isArray(raw.items) ? raw.items.length : 0;
        if (raw.scrapeCache && typeof raw.scrapeCache === "object") {
          const vals = Object.values(raw.scrapeCache);
          scrapeCacheCount = vals.length;
          negativeCacheCount = vals.filter((v) => v?.status === "miss").length;
        }
      }
    } catch {
      /* ignore */
    }

    return {
      artworkCacheBytes,
      artworkCacheCount,
      diskFreeBytes,
      diskTotalBytes,
      mediaItemCount,
      scrapeCacheCount,
      negativeCacheCount
    };
  }

  public clearCache(target: string): { ok: boolean; freedBytes: number; removedEntries: number } {
    if (target === "aerial") {
      return this.aerialCache.clearCache();
    }
    if (target === "negative_scrape") {
      let removedEntries = 0;
      try {
        const storePath = path.join(this.roots.userDataDir, "nas_store.json");
        if (fs.existsSync(storePath)) {
          const raw = JSON.parse(fs.readFileSync(storePath, "utf8")) as {
            scrapeCache?: Record<string, { status?: string }>;
            dirSnapshots?: Record<string, unknown>;
          };
          if (raw.scrapeCache && typeof raw.scrapeCache === "object") {
            const nextCache: Record<string, { status?: string }> = {};
            for (const [k, v] of Object.entries(raw.scrapeCache)) {
              if (v?.status === "miss") removedEntries++;
              else nextCache[k] = v;
            }
            raw.scrapeCache = nextCache;
          }
          raw.dirSnapshots = {};
          fs.writeFileSync(storePath, JSON.stringify(raw), "utf8");
        }
      } catch {
        return { ok: false, freedBytes: 0, removedEntries: 0 };
      }
      return { ok: true, freedBytes: 0, removedEntries };
    }

    let freedBytes = 0;
    let removedEntries = 0;
    try {
      for (const name of fs.readdirSync(this.artworkCacheDir)) {
        const fp = path.join(this.artworkCacheDir, name);
        const st = fs.statSync(fp);
        if (st.isFile()) {
          freedBytes += st.size;
          fs.unlinkSync(fp);
          removedEntries++;
        }
      }
    } catch {
      return { ok: false, freedBytes, removedEntries };
    }
    return { ok: true, freedBytes, removedEntries };
  }

  public addNasStorageSource(spec: { name: string; baseURL: string }): { ok: boolean; alreadyExists?: boolean } {
    const cleanURL = spec.baseURL.trim();
    if (!cleanURL) return { ok: false };
    const storePath = path.join(this.roots.userDataDir, "nas_store.json");
    let store: Record<string, unknown> = {};
    if (fs.existsSync(storePath)) {
      try {
        store = JSON.parse(fs.readFileSync(storePath, "utf8")) as Record<string, unknown>;
      } catch {
        store = {};
      }
    }
    const servers = Array.isArray(store.servers) ? (store.servers as Array<Record<string, unknown>>) : [];
    if (servers.some((s) => s.baseURL === cleanURL)) {
      return { ok: true, alreadyExists: true };
    }
    servers.push({
      id: `${Date.now()}`,
      name: spec.name || path.basename(cleanURL) || "外接存储",
      baseURL: cleanURL,
      username: "",
      password: ""
    });
    store.servers = servers;
    fs.writeFileSync(storePath, JSON.stringify(store), "utf8");
    sysLog.info("Storage", `已添加存储源到 NAS 影院：${spec.name} (${cleanURL})`);
    return { ok: true, alreadyExists: false };
  }

  public async runNetworkSpeedTest() {
    const probeMs = async (url: string): Promise<number | null> => {
      const t0 = performance.now();
      try {
        await fetch(url, { method: "HEAD", signal: AbortSignal.timeout(5000) });
        return Math.round(performance.now() - t0);
      } catch {
        return null;
      }
    };

    const [tmdbRttMs, fanartRttMs] = await Promise.all([
      probeMs("https://api.themoviedb.org/3/configuration"),
      probeMs("https://webservice.fanart.tv/")
    ]);

    let nasMbps: number | null = null;
    let nasTarget = "未配置存储";
    try {
      const storePath = path.join(this.roots.userDataDir, "nas_store.json");
      if (fs.existsSync(storePath)) {
        const raw = JSON.parse(fs.readFileSync(storePath, "utf8")) as {
          servers?: Array<{ id?: string; name?: string; baseURL?: string; username?: string; password?: string }>;
          items?: Array<{ files?: Array<{ remoteURL?: string; sizeBytes?: number; serverID?: string }> }>;
        };
        const firstFile = raw.items?.flatMap((it) => it.files || []).find((f) => Boolean(f?.remoteURL));
        const srv =
          (firstFile?.serverID ? raw.servers?.find((s) => s.id === firstFile.serverID) : undefined) ??
          raw.servers?.[0];
        if (srv?.name) nasTarget = srv.name;
        if (firstFile?.remoteURL) {
          if (firstFile.remoteURL.startsWith("http")) {
            const headers: Record<string, string> = {
              Range: "bytes=0-8388607",
              "User-Agent": "Lavf/60.16.100"
            };
            if (srv?.username || srv?.password) {
              headers.Authorization = `Basic ${Buffer.from(`${srv.username || ""}:${srv.password || ""}`).toString("base64")}`;
            }
            let res = await fetch(firstFile.remoteURL, {
              headers,
              redirect: "manual",
              signal: AbortSignal.timeout(10_000)
            });
            // AList / OpenList 挂载网盘常见 302 跳转：跨源跳转时剥离 WebDAV Basic 认证头避免云端 CDN 拒签
            if ([301, 302, 303, 307, 308].includes(res.status)) {
              const loc = res.headers.get("location");
              if (loc) {
                const originHost = new URL(firstFile.remoteURL).host;
                const nextUrl = new URL(loc, firstFile.remoteURL);
                const nextHeaders: Record<string, string> = {
                  Range: "bytes=0-8388607",
                  "User-Agent": "Lavf/60.16.100"
                };
                if (nextUrl.host === originHost && headers.Authorization) {
                  nextHeaders.Authorization = headers.Authorization;
                }
                res = await fetch(nextUrl.toString(), {
                  headers: nextHeaders,
                  redirect: "follow",
                  signal: AbortSignal.timeout(10_000)
                });
              }
            }
            if (res.ok || res.status === 206) {
              // 响应头返回后再计时，准确测得真实流媒体吞吐带宽（排除网盘 API 首次签名 TTFB 干扰）
              const tStream = performance.now();
              const buf = await res.arrayBuffer();
              const sec = Math.max(0.01, (performance.now() - tStream) / 1000);
              if (buf.byteLength >= 65536) {
                nasMbps = Number(((buf.byteLength * 8) / sec / 1_000_000).toFixed(1));
              }
            }
          } else {
            const filePath = normalizeLocalFolderPath(firstFile.remoteURL);
            if (filePath && fs.existsSync(filePath)) {
              const t0 = performance.now();
              const fd = fs.openSync(filePath, "r");
              const buf = Buffer.allocUnsafe(Math.min(4 * 1024 * 1024, Math.max(65536, firstFile.sizeBytes || 1024 * 1024)));
              const bytesRead = fs.readSync(fd, buf, 0, buf.length, 0);
              fs.closeSync(fd);
              const sec = Math.max(0.005, (performance.now() - t0) / 1000);
              nasMbps = Number(((bytesRead * 8) / sec / 1_000_000).toFixed(1));
            }
          }
        }
      }
    } catch {
      /* ignore speedtest probe failure */
    }

    sysLog.info("Network", `测速完成：NAS=${nasMbps ?? "N/A"}Mbps, TMDB=${tmdbRttMs ?? "超时"}ms, Fanart=${fanartRttMs ?? "超时"}ms`);
    return { nasTarget, nasMbps, tmdbRttMs, fanartRttMs };
  }

  private get wallpaperMetaPath(): string {
    return path.join(this.wallpapersDir, "wallpaper_meta.json");
  }

  private resolveWallpaperSpec(filePath: string): { ext: string; kind: "video" | "image"; mime: string } | null {
    const ext = path.extname(filePath).toLowerCase();
    if (WALLPAPER_VIDEO_MIME[ext]) {
      return { ext, kind: "video", mime: WALLPAPER_VIDEO_MIME[ext] };
    }
    if (WALLPAPER_IMAGE_MIME[ext]) {
      return { ext, kind: "image", mime: WALLPAPER_IMAGE_MIME[ext] };
    }
    return null;
  }

  private clearStaleUploadedWallpapers(keepPath?: string) {
    try {
      for (const name of fs.readdirSync(this.wallpapersDir)) {
        if (!name.startsWith("uploaded_wallpaper")) continue;
        const full = path.join(this.wallpapersDir, name);
        if (keepPath && path.resolve(full) === path.resolve(keepPath)) continue;
        try {
          fs.unlinkSync(full);
        } catch {
          /* ignore */
        }
      }
    } catch {
      /* ignore */
    }
  }

  private writeWallpaperMeta(meta: WallpaperMeta) {
    fs.writeFileSync(this.wallpaperMetaPath, JSON.stringify(meta, null, 2), "utf8");
  }

  private registerWallpaperFile(filePath: string): {
    ok: boolean;
    url?: string;
    kind?: "video" | "image";
    name?: string;
    sizeBytes?: number;
    error?: string;
  } {
    const resolved = path.resolve(String(filePath || "").trim());
    if (!resolved || !fs.existsSync(resolved)) {
      return { ok: false, error: "所选壁纸文件不存在" };
    }
    const st = fs.statSync(resolved);
    if (!st.isFile()) {
      return { ok: false, error: "所选路径不是有效文件" };
    }
    const spec = this.resolveWallpaperSpec(resolved);
    if (!spec) {
      return { ok: false, error: "不支持该壁纸格式（支持 mp4 / webm / mov / m4v / gif / webp / png / jpg / avif）" };
    }
    const fileName = path.basename(resolved);
    const updatedAt = Date.now();
    this.writeWallpaperMeta({
      filePath: resolved,
      fileName,
      ext: spec.ext,
      kind: spec.kind,
      sizeBytes: st.size,
      updatedAt
    });
    return {
      ok: true,
      url: `/api/system/wallpaper/media?v=${updatedAt}`,
      kind: spec.kind,
      name: fileName,
      sizeBytes: st.size
    };
  }

  private handleWallpaperUpload(
    req: http.IncomingMessage,
    rawName: string
  ): Promise<{
    ok: boolean;
    url?: string;
    kind?: "video" | "image";
    name?: string;
    sizeBytes?: number;
    error?: string;
  }> {
    return new Promise((resolve) => {
      const safeName = path.basename(rawName || "wallpaper.mp4").replace(/[^a-zA-Z0-9._\-\u4e00-\u9fa5]/g, "_") || "wallpaper.mp4";
      const spec = this.resolveWallpaperSpec(safeName);
      if (!spec) {
        req.resume();
        resolve({ ok: false, error: "不支持该壁纸格式（支持 mp4 / webm / mov / m4v / gif / webp / png / jpg / avif）" });
        return;
      }

      const destPath = path.join(this.wallpapersDir, `uploaded_wallpaper${spec.ext}`);
      const tmpPath = `${destPath}.tmp.${Date.now()}`;
      const ws = fs.createWriteStream(tmpPath);
      let total = 0;
      let settled = false;

      const fail = (error: string) => {
        if (settled) return;
        settled = true;
        ws.destroy();
        try {
          if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
        } catch {
          /* ignore */
        }
        resolve({ ok: false, error });
      };

      req.on("data", (chunk: Buffer) => {
        if (settled) return;
        total += chunk.length;
        if (total > MAX_WALLPAPER_UPLOAD_BYTES) {
          req.pause();
          fail("壁纸文件超过 128 MB 上限");
          return;
        }
        if (!ws.write(chunk)) {
          req.pause();
        }
      });
      ws.on("drain", () => {
        if (!settled) req.resume();
      });
      req.on("end", () => {
        if (settled) return;
        ws.end(() => {
          if (settled) return;
          try {
            fs.renameSync(tmpPath, destPath);
            this.clearStaleUploadedWallpapers(destPath);
            const updatedAt = Date.now();
            this.writeWallpaperMeta({
              filePath: destPath,
              fileName: safeName,
              ext: spec.ext,
              kind: spec.kind,
              sizeBytes: total,
              updatedAt
            });
            settled = true;
            resolve({
              ok: true,
              url: `/api/system/wallpaper/media?v=${updatedAt}`,
              kind: spec.kind,
              name: safeName,
              sizeBytes: total
            });
          } catch (err) {
            fail(err instanceof Error ? err.message : String(err));
          }
        });
      });
      req.on("error", (err) => fail(err.message));
      ws.on("error", (err) => fail(err.message));
    });
  }

  private clearWallpaperFiles() {
    try {
      if (fs.existsSync(this.wallpaperMetaPath)) fs.unlinkSync(this.wallpaperMetaPath);
    } catch {
      /* ignore */
    }
    this.clearStaleUploadedWallpapers();
  }

  private serveWallpaperMedia(req: http.IncomingMessage, res: http.ServerResponse) {
    let meta: WallpaperMeta | null = null;
    try {
      if (fs.existsSync(this.wallpaperMetaPath)) {
        meta = JSON.parse(fs.readFileSync(this.wallpaperMetaPath, "utf8")) as WallpaperMeta;
      }
    } catch {
      meta = null;
    }
    if (!meta?.filePath || !fs.existsSync(meta.filePath)) {
      res.writeHead(404);
      res.end("Wallpaper Not Found");
      return;
    }
    const spec = this.resolveWallpaperSpec(meta.filePath);
    const contentType = spec?.mime || "application/octet-stream";
    return this.serveMediaFileWithRange(req, res, meta.filePath, contentType, "private, max-age=3600");
  }

  public serveMediaFileWithRange(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    filePath: string,
    contentType: string,
    cacheControl = "private, max-age=3600"
  ) {
    if (!filePath || !fs.existsSync(filePath)) {
      res.writeHead(404);
      res.end("Media Not Found");
      return;
    }
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) {
      res.writeHead(404);
      res.end("Media Not Found");
      return;
    }
    const total = stat.size;
    const rangeHeader = req.headers.range;

    if (rangeHeader && total > 0) {
      const m = /^bytes=(\d*)-(\d*)$/i.exec(String(rangeHeader).trim());
      if (!m) {
        res.writeHead(416, { "Content-Range": `bytes */${total}` });
        res.end();
        return;
      }
      const start = m[1] ? Number.parseInt(m[1], 10) : 0;
      const end = m[2] ? Math.min(total - 1, Number.parseInt(m[2], 10)) : total - 1;
      if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start > end || start >= total) {
        res.writeHead(416, { "Content-Range": `bytes */${total}` });
        res.end();
        return;
      }
      const chunkSize = end - start + 1;
      res.writeHead(206, {
        "Content-Range": `bytes ${start}-${end}/${total}`,
        "Accept-Ranges": "bytes",
        "Content-Length": chunkSize,
        "Content-Type": contentType,
        "Cache-Control": cacheControl
      });
      if (req.method === "HEAD") {
        res.end();
        return;
      }
      const stream = fs.createReadStream(filePath, { start, end });
      stream.on("error", () => {
        if (!res.writableEnded) res.destroy();
      });
      stream.pipe(res);
      return;
    }

    res.writeHead(200, {
      "Content-Type": contentType,
      "Content-Length": total,
      "Accept-Ranges": "bytes",
      "Cache-Control": cacheControl
    });
    if (req.method === "HEAD") {
      res.end();
      return;
    }
    const stream = fs.createReadStream(filePath);
    stream.on("error", () => {
      if (!res.writableEnded) res.destroy();
    });
    stream.pipe(res);
  }

  private resolveOpenSubtitlesApiKey(req: http.IncomingMessage, overrideKey?: string): string {
    const rawHeader = req.headers["x-opensubtitles-api-key"];
    const headerKey = (Array.isArray(rawHeader) ? rawHeader[0] : rawHeader || "").trim();
    const overrideClean = String(overrideKey || "").trim();
    const envKey = (process.env.OPENSUBTITLES_API_KEY || process.env.VITE_OPENSUBTITLES_API_KEY || "").trim();
    return headerKey || overrideClean || envKey;
  }

  private async handleSubtitlesSearch(req: http.IncomingMessage, urlObj: URL, res: http.ServerResponse) {
    const apiKey = this.resolveOpenSubtitlesApiKey(req, urlObj.searchParams.get("apiKey") || undefined);
    if (!apiKey) {
      return sendJSON(res, 400, { ok: false, items: [], error: "Missing OpenSubtitles API key" });
    }

    const mapped = new Map<string, string>();
    const rawQuery = (urlObj.searchParams.get("query") || "").trim().toLowerCase();
    if (rawQuery) mapped.set("query", rawQuery);

    const rawImdb = (urlObj.searchParams.get("imdbId") || "").trim().replace(/^tt/i, "").replace(/[^\d]/g, "");
    if (rawImdb) mapped.set("imdb_id", rawImdb);

    const rawTmdb = (urlObj.searchParams.get("tmdbId") || "").trim().replace(/[^\d]/g, "");
    if (rawTmdb) mapped.set("tmdb_id", rawTmdb);

    const rawSeason = (urlObj.searchParams.get("season") || "").trim().replace(/[^\d]/g, "");
    if (rawSeason) mapped.set("season_number", rawSeason);

    const rawEpisode = (urlObj.searchParams.get("episode") || "").trim().replace(/[^\d]/g, "");
    if (rawEpisode) mapped.set("episode_number", rawEpisode);

    const rawLangs = (urlObj.searchParams.get("languages") || "").trim().toLowerCase();
    if (rawLangs) mapped.set("languages", rawLangs);

    if (!mapped.has("query") && !mapped.has("imdb_id") && !mapped.has("tmdb_id")) {
      return sendJSON(res, 400, { ok: false, items: [], error: "Missing query, imdbId, or tmdbId" });
    }

    const sortedParams = new URLSearchParams();
    for (const [k, v] of Array.from(mapped.entries()).sort(([a], [b]) => a.localeCompare(b))) {
      sortedParams.set(k, v);
    }

    const base = this.openSubtitlesBaseUrl.replace(/\/+$/, "");
    const targetUrl = `${base}/subtitles?${sortedParams.toString()}`;

    try {
      const upstream = await hostFetch(targetUrl, {
        method: "GET",
        headers: {
          "Api-Key": apiKey,
          "User-Agent": "CoraOS v3.1.6",
          "X-User-Agent": "CoraOS v3.1.6",
          Accept: "application/json"
        },
        signal: AbortSignal.timeout(12000)
      });

      const rawText = await upstream.text();
      if (!upstream.ok) {
        const status = upstream.status >= 400 && upstream.status < 600 ? upstream.status : 502;
        return sendJSON(res, status, {
          ok: false,
          items: [],
          error: `OpenSubtitles search failed (${upstream.status}): ${rawText.slice(0, 200)}`
        });
      }

      const parsed = JSON.parse(rawText) as {
        data?: Array<{
          attributes?: {
            language?: string;
            download_count?: number;
            ratings?: number;
            fps?: number;
            release?: string;
            hearing_impaired?: boolean;
            files?: Array<{ file_id?: number; file_name?: string }>;
          };
        }>;
      };

      const items: Array<{
        fileId: number;
        fileName: string;
        language: string;
        downloadCount: number;
        ratings: number;
        fps?: number;
        release?: string;
        hearingImpaired?: boolean;
      }> = [];

      for (const entry of parsed.data || []) {
        const attr = entry?.attributes;
        const primaryFile = Array.isArray(attr?.files) ? attr.files[0] : undefined;
        const fileId = Number(primaryFile?.file_id);
        if (!Number.isInteger(fileId) || fileId <= 0) continue;
        items.push({
          fileId,
          fileName: String(primaryFile?.file_name || attr?.release || `subtitle-${fileId}`),
          language: String(attr?.language || ""),
          downloadCount: Number(attr?.download_count || 0),
          ratings: Number(attr?.ratings || 0),
          ...(typeof attr?.fps === "number" && attr.fps > 0 ? { fps: attr.fps } : {}),
          ...(typeof attr?.release === "string" && attr.release ? { release: attr.release } : {}),
          ...(typeof attr?.hearing_impaired === "boolean" ? { hearingImpaired: attr.hearing_impaired } : {})
        });
      }

      return sendJSON(res, 200, { ok: true, items });
    } catch (err) {
      return sendJSON(res, 502, {
        ok: false,
        items: [],
        error: err instanceof Error ? err.message : String(err)
      });
    }
  }

  private sanitizeSubtitleFileName(rawName: string, fileId: number, fallbackExt: string): string {
    const normalized = String(rawName || "").replace(/\\/g, "/");
    let base = path.posix.basename(normalized).replace(/\.\.+/g, "_");
    base = base.replace(/[^a-zA-Z0-9._\-\u4e00-\u9fa5]/g, "_").replace(/^[._]+/, "");
    const allowedExts = new Set([".srt", ".ass", ".ssa", ".vtt", ".sub"]);
    let ext = path.posix.extname(base).toLowerCase();
    let stem = ext ? base.slice(0, -ext.length) : base;
    if (!allowedExts.has(ext)) {
      ext = allowedExts.has(fallbackExt.toLowerCase()) ? fallbackExt.toLowerCase() : ".srt";
      stem = base || "subtitle";
    }
    stem = stem.replace(/[^a-zA-Z0-9._\-\u4e00-\u9fa5]/g, "_").slice(0, 80) || "subtitle";
    const prefixed = stem.startsWith(`${fileId}_`) ? `${stem}${ext}` : `${fileId}_${stem}${ext}`;
    return prefixed;
  }

  private async handleSubtitlesDownload(req: http.IncomingMessage, res: http.ServerResponse) {
    let body: { fileId?: unknown; fileName?: unknown; apiKey?: unknown } = {};
    try {
      const raw = await readBody(req);
      body = JSON.parse(raw || "{}") as { fileId?: unknown; fileName?: unknown; apiKey?: unknown };
    } catch (err) {
      if (err instanceof PayloadTooLargeError) throw err;
      return sendJSON(res, 400, { ok: false, error: "Invalid JSON request body" });
    }

    const fileId = Number(body.fileId);
    if (!Number.isInteger(fileId) || fileId <= 0) {
      return sendJSON(res, 400, { ok: false, error: "Invalid fileId" });
    }

    const apiKey = this.resolveOpenSubtitlesApiKey(
      req,
      typeof body.apiKey === "string" ? body.apiKey : undefined
    );
    if (!apiKey) {
      return sendJSON(res, 400, { ok: false, error: "Missing OpenSubtitles API key" });
    }

    const base = this.openSubtitlesBaseUrl.replace(/\/+$/, "");
    try {
      const upstream = await hostFetch(`${base}/download`, {
        method: "POST",
        headers: {
          "Api-Key": apiKey,
          "User-Agent": "CoraOS v3.1.6",
          "X-User-Agent": "CoraOS v3.1.6",
          Accept: "application/json",
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ file_id: fileId }),
        signal: AbortSignal.timeout(12000)
      });

      const rawText = await upstream.text();
      if (!upstream.ok) {
        const status = upstream.status >= 400 && upstream.status < 600 ? upstream.status : 502;
        return sendJSON(res, status, {
          ok: false,
          error: `OpenSubtitles download failed (${upstream.status}): ${rawText.slice(0, 200)}`
        });
      }

      const dlJson = JSON.parse(rawText) as { link?: string; file_name?: string };
      let linkUrl: URL;
      try {
        linkUrl = new URL(String(dlJson.link || "").trim());
        if (linkUrl.protocol !== "https:" && linkUrl.protocol !== "http:") {
          throw new Error("Unsupported protocol");
        }
      } catch {
        return sendJSON(res, 502, { ok: false, error: "OpenSubtitles did not return a valid download link" });
      }

      const fileResp = await hostFetch(linkUrl.toString(), {
        method: "GET",
        signal: AbortSignal.timeout(15000)
      });
      if (!fileResp.ok) {
        return sendJSON(res, 502, { ok: false, error: `Subtitle file fetch failed (${fileResp.status})` });
      }

      const buf = Buffer.from(await fileResp.arrayBuffer());
      const fallbackExt = path.posix.extname(linkUrl.pathname).toLowerCase() || ".srt";
      const rawCandidate =
        (typeof dlJson.file_name === "string" && dlJson.file_name.trim()) ||
        (typeof body.fileName === "string" && body.fileName.trim()) ||
        path.posix.basename(linkUrl.pathname) ||
        `subtitle_${fileId}${fallbackExt}`;
      const safeName = this.sanitizeSubtitleFileName(rawCandidate, fileId, fallbackExt);

      const resolvedCacheDir = path.resolve(this.subtitleCacheDir);
      const localPath = path.resolve(resolvedCacheDir, safeName);
      if (!localPath.startsWith(resolvedCacheDir + path.sep)) {
        return sendJSON(res, 400, { ok: false, error: "Invalid subtitle destination path" });
      }

      const tmpPath = `${localPath}.${crypto.randomBytes(4).toString("hex")}.tmp`;
      fs.writeFileSync(tmpPath, buf);
      fs.renameSync(tmpPath, localPath);

      const format = path.extname(safeName).slice(1).toLowerCase() || "srt";
      const content = buf.toString("utf8");

      return sendJSON(res, 200, {
        ok: true,
        localPath,
        fileName: safeName,
        format,
        content
      });
    } catch (err) {
      return sendJSON(res, 502, {
        ok: false,
        error: err instanceof Error ? err.message : String(err)
      });
    }
  }

  public static primaryLANAddress(): string {
    return detectLANAddresses().primaryIP;
  }
}

function readBody(req: http.IncomingMessage, maxBytes = MAX_BODY_BYTES): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;
    req.on("data", (c: Buffer) => {
      if (settled) return;
      total += c.length;
      if (total > maxBytes) {
        settled = true;
        chunks.length = 0;
        req.pause();
        reject(new PayloadTooLargeError());
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks).toString("utf8"));
    });
    req.on("error", (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
  });
}

async function readJsonBody<T = Record<string, unknown>>(
  req: http.IncomingMessage,
  maxBytes = MAX_BODY_BYTES
): Promise<T> {
  const raw = await readBody(req, maxBytes);
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw || "{}");
  } catch {
    throw new InvalidJsonPayloadError("Invalid JSON payload");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new InvalidJsonPayloadError("JSON payload must be an object");
  }
  return parsed as T;
}

function sendJSON(res: http.ServerResponse, status: number, payload: unknown) {
  const buf = Buffer.from(JSON.stringify(payload), "utf8");
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": buf.length
  });
  res.end(buf);
}

function serveStatic(root: string, rel: string, res: http.ServerResponse, spaFallback: boolean, injectGameLifecycle = false) {
  const cleanComps: string[] = [];
  for (const rawSeg of rel.split("/")) {
    let seg: string;
    try {
      seg = decodeURIComponent(rawSeg);
    } catch {
      res.writeHead(400);
      res.end("Bad Request");
      return;
    }
    if (!seg || seg === "." || seg === "..") continue;
    cleanComps.push(seg);
  }
  const resolvedRoot = path.resolve(root);
  let filePath = path.resolve(resolvedRoot, ...cleanComps);
  if (filePath !== resolvedRoot && !filePath.startsWith(resolvedRoot + path.sep)) {
    res.writeHead(403);
    res.end("Forbidden");
    return;
  }
  if (fs.existsSync(filePath) && fs.statSync(filePath).isDirectory()) {
    filePath = path.join(filePath, "index.html");
  }
  if (!fs.existsSync(filePath)) {
    if (spaFallback) {
      const idx = path.join(root, "index.html");
      if (fs.existsSync(idx)) {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        fs.createReadStream(idx).pipe(res);
        return;
      }
    }
    res.writeHead(404);
    res.end("Not Found");
    return;
  }
  const ext = path.extname(filePath).toLowerCase();
  if (injectGameLifecycle && (ext === ".html" || ext === ".htm")) {
    const patched = injectGameLifecyclePrelude(fs.readFileSync(filePath));
    res.writeHead(200, {
      "Content-Type": MIME_MAP[ext] || "text/html; charset=utf-8",
      "Cache-Control": "no-cache",
      "Content-Length": String(patched.length)
    });
    res.end(patched);
    return;
  }
  res.writeHead(200, { "Content-Type": MIME_MAP[ext] || "application/octet-stream" });
  fs.createReadStream(filePath).pipe(res);
}

function safeDecodeLocalUriComponent(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value.replace(/%[0-9A-Fa-f]{2}/g, (seq) => {
      try {
        return decodeURIComponent(seq);
      } catch {
        return seq;
      }
    });
  }
}

function normalizeLocalFolderPath(folderPath: string): string {
  const trimmed = (folderPath || "").trim();
  if (!trimmed) return "";
  if (!/^file:\/\//i.test(trimmed)) return trimmed;

  const stripped = trimmed.replace(/^file:\/\/localhost(?=\/)/i, "").replace(/^file:\/\//i, "");
  const safeDecoded = safeDecodeLocalUriComponent(stripped);
  let urlDecoded: string | null = null;
  try {
    urlDecoded = fileURLToPath(trimmed);
  } catch {
    urlDecoded = null;
  }

  if (/[#?]/.test(stripped)) {
    if (fs.existsSync(stripped)) return stripped;
    if (fs.existsSync(safeDecoded)) return safeDecoded;
    if (urlDecoded && fs.existsSync(urlDecoded)) return urlDecoded;
    return safeDecoded;
  }

  if (urlDecoded && fs.existsSync(urlDecoded)) return urlDecoded;
  if (fs.existsSync(stripped)) return stripped;
  if (fs.existsSync(safeDecoded)) return safeDecoded;
  return urlDecoded ?? safeDecoded;
}

function scanLocalFolder(folderPath: string) {
  const normalizedPath = normalizeLocalFolderPath(folderPath);
  if (!normalizedPath || !fs.existsSync(normalizedPath)) return [];
  const results: Array<{
    fileName: string;
    parentFolder: string;
    fullURL: string;
    sizeBytes: number;
    mtimeMs: number;
    subtitleURLs: string[];
  }> = [];

  const subsByBase = new Map<string, string[]>();
  const videoEntries: Array<{ filePath: string; fileName: string; parentFolder: string; sizeBytes: number; mtimeMs: number }> = [];

  function walk(dir: string, depth: number) {
    if (depth > 4) return;
    let items: fs.Dirent[];
    try {
      items = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const item of items) {
      if (item.name.startsWith(".")) continue;
      const full = path.join(dir, item.name);
      if (item.isDirectory()) {
        walk(full, depth + 1);
      } else if (item.isFile()) {
        const ext = path.extname(item.name).toLowerCase();
        if (SUB_EXTS.has(ext)) {
          const stem = path.basename(item.name, ext).toLowerCase();
          const list = subsByBase.get(stem) || [];
          list.push(pathToFileURL(full).href);
          subsByBase.set(stem, list);
        } else if (VIDEO_EXTS.has(ext)) {
          const st = fs.statSync(full);
          videoEntries.push({
            filePath: full,
            fileName: item.name,
            parentFolder: path.basename(dir),
            sizeBytes: st.size,
            mtimeMs: Math.floor(st.mtimeMs)
          });
        }
      }
    }
  }

  walk(normalizedPath, 0);
  for (const v of videoEntries) {
    const stem = path.basename(v.fileName, path.extname(v.fileName)).toLowerCase();
    results.push({
      fileName: v.fileName,
      parentFolder: v.parentFolder,
      fullURL: pathToFileURL(v.filePath).href,
      sizeBytes: v.sizeBytes,
      mtimeMs: v.mtimeMs,
      subtitleURLs: subsByBase.get(stem) || []
    });
  }
  return results;
}
