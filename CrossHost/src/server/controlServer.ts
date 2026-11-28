import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import os from "node:os";
import path from "node:path";
import { WebSocket, WebSocketServer } from "ws";
import { isTrustedQishuiHost, QISHUI_IMAGE_HOSTS, QISHUI_MEDIA_HOSTS, QISHUI_UA, QishuiService } from "../qishui/qishuiService";
import { sysLog } from "../system/systemLogger";
import type { ConnectedPlayerInfo, GameManifestItem, RemoteCommand, ServerStateSnapshot } from "../types";
import {
  GAME_MIME_MAP,
  importCustomGame,
  injectGameLifecyclePrelude,
  removeImportedGameFiles,
  serveImportedGameAsset,
  type ImportGameSpec
} from "./gameImporter";
import { detectLANAddresses, loadOrCreateDeviceId, MdnsResponder, type NetworkChangeInfo } from "./networkDiscovery";

const VIDEO_EXTS = new Set([
  ".mp4", ".mkv", ".mov", ".m4v", ".avi", ".ts", ".m2ts", ".webm", ".flv", ".wmv", ".mpg", ".mpeg"
]);
const SUB_EXTS = new Set([".srt", ".ass", ".ssa", ".vtt"]);
const ALLOWED_ARTWORK_HOSTS = new Set(["image.tmdb.org", "assets.fanart.tv"]);
const ALLOWED_ARTWORK_EXTS = new Set([".jpg", ".jpeg", ".png", ".webp", ".svg"]);
const DOUBAN_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36";
const QQVIDEO_UA = DOUBAN_UA;
const QQVIDEO_IMAGE_HOSTS = ["qpic.cn", "gtimg.cn", "gtimg.com", "qlogo.cn"];
const QQVIDEO_MEDIA_HOSTS = ["tc.qq.com", "gtimg.com", "gtimg.cn", "ugcbsy.qq.com", "video.qq.com"];

function isHostInSuffixList(hostname: string, suffixes: readonly string[]): boolean {
  const host = hostname.toLowerCase();
  return suffixes.some((s) => host === s || host.endsWith(`.${s}`));
}

function isDoubanHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return host === "doubanio.com" || host.endsWith(".doubanio.com");
}

function isQQVideoImageHost(hostname: string): boolean {
  return isHostInSuffixList(hostname, QQVIDEO_IMAGE_HOSTS);
}

function isQQVideoMediaHost(hostname: string): boolean {
  return isHostInSuffixList(hostname, QQVIDEO_MEDIA_HOSTS);
}

function isAllowedArtworkHost(hostname: string): boolean {
  return (
    ALLOWED_ARTWORK_HOSTS.has(hostname.toLowerCase()) ||
    isDoubanHost(hostname) ||
    isTrustedQishuiHost(hostname, QISHUI_IMAGE_HOSTS) ||
    isQQVideoImageHost(hostname)
  );
}

const MIME_MAP: Record<string, string> = {
  ...GAME_MIME_MAP,
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".m3u8": "application/vnd.apple.mpegurl",
  ".m4s": "video/iso.segment"
};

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
  getStatus: () => Record<string, unknown>;
  setAudioPassthrough: (enabled: boolean) => { ok: boolean; audioPassthrough: boolean };
  selectAudioDevice: (id: string) => Promise<{ ok: boolean }>;
  scanWifi: () => Promise<unknown>;
  connectWifi: (ssid: string, password: string) => Promise<{ ok: boolean; error?: string }>;
  scanBluetooth: () => Promise<unknown>;
  setBluetoothPower?: (enabled: boolean) => Promise<{ ok: boolean; powered?: boolean; error?: string }>;
  pairBluetooth: (mac: string, action: "connect" | "disconnect" | "unpair") => Promise<{ ok: boolean; error?: string }>;
  powerAction: (action: "sleep" | "reboot" | "poweroff" | "fullscreen") => Promise<{ ok: boolean }>;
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
  checkUpdate?: () => Promise<Record<string, unknown>>;
  applyUpdate?: () => Promise<{ ok: boolean; message: string }>;
  getLifecycle?: () => Record<string, unknown>;
  lifecycleAction?: (spec: { action: string; id?: string }) => Record<string, unknown>;
  listDeps?: () => unknown[];
  installDep?: (id: string) => Promise<unknown>;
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
  private inFlightArtwork = new Map<string, Promise<{ filePath: string; mime: string } | null>>();
  private readonly qishuiService: QishuiService;
  public readonly deviceId: string;
  private readonly mdnsResponder: MdnsResponder;

  public port = 8765;
  public stateProvider?: () => ServerStateSnapshot;
  public onCommand?: (cmd: RemoteCommand) => void;
  public onPlayersChanged?: (players: ConnectedPlayerInfo[]) => void;
  public onNetworkChanged?: (info: NetworkChangeInfo) => void;
  public systemHandlers?: SystemRouteHandlers;
  public aiHandlers?: AIRouteHandlers;
  public companionHandlers?: CompanionRouteHandlers;

  constructor(private readonly roots: ServerRoots) {
    fs.mkdirSync(this.roots.userDataDir, { recursive: true });
    this.artworkCacheDir = path.join(this.roots.userDataDir, "artwork_cache");
    fs.mkdirSync(this.artworkCacheDir, { recursive: true });
    this.qishuiService = new QishuiService(this.roots.userDataDir);
    this.deviceId = loadOrCreateDeviceId(this.roots.userDataDir);
    this.mdnsResponder = new MdnsResponder(this.deviceId);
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
        return candidate;
      }
    }
    throw new Error("Unable to bind control server port");
  }

  public broadcastState(snapshot: ServerStateSnapshot) {
    this.broadcastJSON(snapshot);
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
    this.server?.close();
    this.server = null;
  }

  private tryListen(port: number): Promise<boolean> {
    return new Promise((resolve) => {
      const srv = http.createServer((req, res) => {
        void this.handleHTTP(req, res);
      });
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
    const wss = new WebSocketServer({ server: srv, path: "/ws", perMessageDeflate: false });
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
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Private-Network", "true");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
    res.setHeader("Cache-Control", "no-cache");

    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }

    const urlObj = new URL(req.url || "/", "http://127.0.0.1");
    const pathname = urlObj.pathname;

    try {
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
        const body = await readBody(req);
        const cmd = JSON.parse(body || "{}") as RemoteCommand;
        this.onCommand?.(cmd);
        return sendJSON(res, 200, { ok: true });
      }

      if (req.method === "POST" && pathname === "/api/proxy") {
        const body = await readBody(req);
        const spec = JSON.parse(body || "{}") as {
          url: string;
          method?: string;
          headers?: Record<string, string>;
          body?: string;
        };
        try {
          const upstream = await fetch(spec.url, {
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
          const body = await readBody(req);
          fs.writeFileSync(storePath, body, "utf8");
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

      if (req.method === "POST" && pathname === "/api/qishui") {
        const body = JSON.parse((await readBody(req)) || "{}") as {
          operation?: string;
          params?: Record<string, unknown>;
        };
        const result = await this.qishuiService.request(String(body.operation || ""), body.params || {});
        return sendJSON(res, 200, result);
      }

      if (req.method === "GET" && pathname === "/api/local-scan") {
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
            const spec = JSON.parse((await readBody(req)) || "{}") as ImportGameSpec;
            const games = await this.addCustomGame(spec);
            return sendJSON(res, 200, { games });
          } catch (err) {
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
          const appId = (urlObj.searchParams.get("id") || "").trim();
          const result = this.uninstallInstalledApp(appId);
          return sendJSON(res, result.ok ? 200 : 400, {
            ...result,
            apps: this.listInstalledApps()
          });
        }
      }

      if (pathname === "/api/ai/config") {
        if (req.method === "GET") {
          return sendJSON(res, 200, this.aiHandlers?.getConfig() ?? { provider: "openai", baseURL: "", model: "", hasApiKey: false, maskedApiKey: "", enableHostCli: true, systemPromptExtra: "" });
        }
        if (req.method === "POST") {
          const patch = JSON.parse((await readBody(req)) || "{}") as Record<string, unknown>;
          return sendJSON(res, 200, { ok: true, config: this.aiHandlers?.saveConfig(patch) ?? {} });
        }
      }
      if (pathname === "/api/ai/test" && req.method === "POST") {
        const patch = JSON.parse((await readBody(req)) || "{}") as Record<string, unknown>;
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
        const body = JSON.parse((await readBody(req)) || "{}") as { text?: string; includeScreen?: boolean };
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
            const patch = JSON.parse((await readBody(req)) || "{}") as Record<string, unknown>;
            return sendJSON(res, 200, { ok: true, config: ch.saveConfig(patch) });
          }
        }
        if (pathname === "/api/ai/companion/trigger" && req.method === "POST") {
          const body = JSON.parse((await readBody(req)) || "{}") as { trigger?: string; context?: Record<string, unknown> };
          return sendJSON(res, 200, await ch.trigger(String(body.trigger || ""), body.context || {}));
        }
        if (pathname === "/api/ai/companion/say" && req.method === "POST") {
          const body = JSON.parse((await readBody(req)) || "{}") as { text?: string; mood?: string; speak?: boolean };
          return sendJSON(res, 200, await ch.say(String(body.text || ""), body.mood, body.speak));
        }
        if (pathname === "/api/ai/tts" && req.method === "POST") {
          const body = JSON.parse((await readBody(req)) || "{}") as {
            text?: string;
            mood?: string;
            purpose?: string;
            provider?: string;
          };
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
        const body = JSON.parse((await readBody(req)) || "{}") as {
          channelId?: string;
          tool?: string;
          args?: Record<string, unknown>;
        };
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
          const body = JSON.parse((await readBody(req)) || "{}") as Record<string, unknown>;
          return sendJSON(res, 200, (await this.aiHandlers?.uiRpc("actFocus", body)) ?? { ok: false });
        }
      }
      if (pathname === "/api/ui/launch" && req.method === "POST") {
        const body = JSON.parse((await readBody(req)) || "{}") as {
          appId?: string;
          route?: string;
          params?: Record<string, unknown>;
        };
        return sendJSON(
          res,
          200,
          (await this.aiHandlers?.launchApp(body.appId || "home", body.route, body.params)) ?? { ok: false }
        );
      }
      if (pathname === "/api/ui/tool" && req.method === "POST") {
        const body = JSON.parse((await readBody(req)) || "{}") as {
          appId?: string;
          tool?: string;
          args?: Record<string, unknown>;
        };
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
        const body = JSON.parse((await readBody(req)) || "{}") as { action?: string; value?: number };
        return sendJSON(
          res,
          200,
          (await this.aiHandlers?.controlPlayer(body.action || "togglePlay", body.value)) ?? { ok: false }
        );
      }

      if (pathname === "/api/system/status" && req.method === "GET") {
        return sendJSON(res, 200, this.systemHandlers?.getStatus() ?? {});
      }
      if (pathname === "/api/system/audio-passthrough" && req.method === "POST") {
        const body = JSON.parse((await readBody(req)) || "{}") as { enabled?: boolean };
        return sendJSON(res, 200, this.systemHandlers?.setAudioPassthrough(!!body.enabled) ?? { ok: false });
      }
      if (pathname === "/api/system/audio-device" && req.method === "POST") {
        const body = JSON.parse((await readBody(req)) || "{}") as { id?: string };
        return sendJSON(res, 200, (await this.systemHandlers?.selectAudioDevice(body.id || "")) ?? { ok: false });
      }
      if (pathname === "/api/system/wifi/scan" && req.method === "POST") {
        return sendJSON(res, 200, (await this.systemHandlers?.scanWifi()) ?? { supported: false, networks: [] });
      }
      if (pathname === "/api/system/wifi/connect" && req.method === "POST") {
        const body = JSON.parse((await readBody(req)) || "{}") as { ssid?: string; password?: string };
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
        const body = JSON.parse((await readBody(req)) || "{}") as { enabled?: boolean };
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
        const body = JSON.parse((await readBody(req)) || "{}") as {
          mac?: string;
          action?: "connect" | "disconnect" | "unpair";
        };
        return sendJSON(
          res,
          200,
          (await this.systemHandlers?.pairBluetooth(body.mac || "", body.action || "connect")) ?? { ok: false }
        );
      }
      if (pathname === "/api/system/power" && req.method === "POST") {
        const body = JSON.parse((await readBody(req)) || "{}") as {
          action?: "sleep" | "reboot" | "poweroff" | "fullscreen";
        };
        return sendJSON(
          res,
          200,
          (await this.systemHandlers?.powerAction(body.action || "fullscreen")) ?? { ok: false }
        );
      }
      if (pathname === "/api/system/volume" && req.method === "POST") {
        const body = JSON.parse((await readBody(req)) || "{}") as {
          volume?: number;
          delta?: number;
          toggleMute?: boolean;
        };
        return sendJSON(res, 200, this.systemHandlers?.setVolume?.(body) ?? { ok: false });
      }
      if (pathname === "/api/system/prefs" && req.method === "POST") {
        const body = JSON.parse((await readBody(req)) || "{}") as Record<string, unknown>;
        return sendJSON(res, 200, (await this.systemHandlers?.savePrefs?.(body)) ?? { ok: true, prefs: body });
      }
      if (pathname === "/api/system/cache/clear" && req.method === "POST") {
        const body = JSON.parse((await readBody(req)) || "{}") as { target?: string };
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
        const body = JSON.parse((await readBody(req)) || "{}") as { id?: string };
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
        const body = JSON.parse((await readBody(req)) || "{}") as {
          width: number;
          height: number;
          refreshHz: number;
        };
        return sendJSON(
          res,
          200,
          (await this.systemHandlers?.setDisplayMode?.(body)) ?? { ok: false }
        );
      }
      if (pathname === "/api/system/cec/action" && req.method === "POST") {
        const body = JSON.parse((await readBody(req)) || "{}") as { action?: "wake_tv" | "standby_tv" };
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
        const body = JSON.parse((await readBody(req)) || "{}") as { name?: string; path?: string };
        const added = this.addNasStorageSource({
          name: body.name || path.basename(body.path || "外接存储"),
          baseURL: body.path || ""
        });
        return sendJSON(res, 200, added);
      }
      if (pathname === "/api/system/smb/mount" && req.method === "POST") {
        const body = JSON.parse((await readBody(req)) || "{}") as {
          url: string;
          username?: string;
          password?: string;
          addToNas?: boolean;
        };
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
          const body = JSON.parse((await readBody(req)) || "{}") as { action?: string; id?: string };
          return sendJSON(
            res,
            200,
            this.systemHandlers?.lifecycleAction?.({ action: body.action || "", id: body.id }) ?? { ok: false }
          );
        }
      }
      if (pathname === "/api/system/update/check" && req.method === "GET") {
        return sendJSON(
          res,
          200,
          (await this.systemHandlers?.checkUpdate?.()) ?? { hasUpdate: false, message: "当前版本已就绪" }
        );
      }
      if (pathname === "/api/system/update/apply" && req.method === "POST") {
        return sendJSON(
          res,
          200,
          (await this.systemHandlers?.applyUpdate?.()) ?? { ok: false, message: "暂不支持在线更新" }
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
        const sub = decodeURIComponent(pathname.replace(/^\/games\/imported\/?/, ""));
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
        tint?: string;
        version?: string;
        author?: string;
        entryUrl: string;
        iconUrl?: string;
        ai?: unknown;
      }
    >
  ): void {
    if (!appsRoot || !fs.existsSync(appsRoot)) return;
    for (const ent of fs.readdirSync(appsRoot, { withFileTypes: true })) {
      if (!ent.isDirectory()) continue;
      const dir = path.join(appsRoot, ent.name);
      const manifestFile = path.join(dir, "app.json");
      let meta: Record<string, unknown> = {};
      if (fs.existsSync(manifestFile)) {
        try {
          meta = JSON.parse(fs.readFileSync(manifestFile, "utf8")) as Record<string, unknown>;
        } catch {
          meta = {};
        }
      }
      const entry = typeof meta.entry === "string" && meta.entry ? meta.entry : "index.html";
      if (!fs.existsSync(path.join(dir, entry))) continue;
      const id = typeof meta.id === "string" && meta.id ? meta.id : ent.name;
      const iconRel = typeof meta.icon === "string" ? meta.icon : fs.existsSync(path.join(dir, "icon.svg")) ? "icon.svg" : "";
      byId.set(id, {
        id,
        name: typeof meta.name === "string" && meta.name ? meta.name : ent.name,
        description: typeof meta.description === "string" ? meta.description : undefined,
        tint: typeof meta.tint === "string" ? meta.tint : undefined,
        version: typeof meta.version === "string" ? meta.version : undefined,
        author: typeof meta.author === "string" ? meta.author : undefined,
        entryUrl: `/apps/${encodeURIComponent(ent.name)}/${entry}`,
        iconUrl: iconRel ? `/apps/${encodeURIComponent(ent.name)}/${iconRel}` : undefined,
        ai: meta.ai && typeof meta.ai === "object" ? meta.ai : undefined
      });
    }
  }

  public listInstalledApps(): Array<{
    id: string;
    name: string;
    description?: string;
    tint?: string;
    version?: string;
    author?: string;
    entryUrl: string;
    iconUrl?: string;
    ai?: unknown;
  }> {
    const byId = new Map<
      string,
      {
        id: string;
        name: string;
        description?: string;
        tint?: string;
        version?: string;
        author?: string;
        entryUrl: string;
        iconUrl?: string;
        ai?: unknown;
      }
    >();
    this.scanAppsDir(this.roots.appsRoot, byId);
    this.scanAppsDir(this.roots.extraAppsRoot, byId);
    return Array.from(byId.values());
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
    if (parsed.protocol !== "https:" || !isAllowedArtworkHost(parsed.hostname)) {
      return sendJSON(res, 400, { error: "Artwork host not allowed" });
    }

    const rawExt = path.extname(parsed.pathname).toLowerCase();
    const ext = ALLOWED_ARTWORK_EXTS.has(rawExt) ? rawExt : ".jpg";
    const fallbackMime = MIME_MAP[ext] || "image/jpeg";
    const hash = crypto.createHash("sha256").update(rawUrl).digest("hex");
    const cacheFile = path.join(this.artworkCacheDir, `${hash}${ext}`);

    if (fs.existsSync(cacheFile) && fs.statSync(cacheFile).size > 0) {
      res.writeHead(200, {
        "Content-Type": fallbackMime,
        "Cache-Control": "public, max-age=31536000, immutable"
      });
      fs.createReadStream(cacheFile).pipe(res);
      return;
    }

    let pending = this.inFlightArtwork.get(rawUrl);
    if (!pending) {
      pending = (async () => {
        try {
          const headers: Record<string, string> = isDoubanHost(parsed.hostname)
            ? { "User-Agent": DOUBAN_UA, Referer: "https://movie.douban.com/" }
            : isQQVideoImageHost(parsed.hostname)
              ? { "User-Agent": QQVIDEO_UA, Referer: "https://v.qq.com/" }
              : {};
          const upstream = await fetch(rawUrl, { headers, credentials: "omit", signal: AbortSignal.timeout(15000) });
          if (!upstream.ok) return null;
          const ct = upstream.headers.get("content-type")?.split(";")[0].trim().toLowerCase() || "";
          const mime = ct.startsWith("image/") ? ct : fallbackMime;
          const buf = Buffer.from(await upstream.arrayBuffer());
          if (buf.length === 0) return null;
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
    const isDouban = isDoubanHost(parsed.hostname);
    const isQishui = isTrustedQishuiHost(parsed.hostname, QISHUI_MEDIA_HOSTS);
    const isQQVideo = isQQVideoMediaHost(parsed.hostname);
    if (parsed.protocol !== "https:" || (!isDouban && !isQishui && !isQQVideo)) {
      if (!res.headersSent) sendJSON(res, 400, { error: "Media host not allowed" });
      return;
    }

    const reqHeaders: Record<string, string> = isDouban
      ? { "User-Agent": DOUBAN_UA, Referer: "https://movie.douban.com/" }
      : isQQVideo
        ? { "User-Agent": QQVIDEO_UA, Referer: "https://v.qq.com/" }
        : { "User-Agent": QISHUI_UA };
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
          outHeaders["content-type"] = isDouban || isQQVideo ? "video/mp4" : "audio/mp4";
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
      const sfs = fs.statfsSync(this.roots.userDataDir);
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
          servers?: Array<{ name?: string; baseURL?: string; username?: string; password?: string }>;
          items?: Array<{ files?: Array<{ remoteURL?: string; sizeBytes?: number; serverID?: string }> }>;
        };
        const srv = raw.servers?.[0];
        if (srv?.name) nasTarget = srv.name;
        const firstFile = raw.items?.[0]?.files?.[0];
        if (firstFile?.remoteURL) {
          if (firstFile.remoteURL.startsWith("http")) {
            const headers: Record<string, string> = { Range: "bytes=0-2097151" };
            if (srv?.username || srv?.password) {
              headers.Authorization = `Basic ${Buffer.from(`${srv.username || ""}:${srv.password || ""}`).toString("base64")}`;
            }
            const t0 = performance.now();
            const res = await fetch(firstFile.remoteURL, { headers, signal: AbortSignal.timeout(8000) });
            const buf = await res.arrayBuffer();
            const sec = Math.max(0.01, (performance.now() - t0) / 1000);
            if (buf.byteLength > 0) {
              nasMbps = Number(((buf.byteLength * 8) / sec / 1_000_000).toFixed(1));
            }
          } else {
            const filePath = firstFile.remoteURL.replace(/^file:\/\//, "");
            if (fs.existsSync(filePath)) {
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

  public static primaryLANAddress(): string {
    return detectLANAddresses().primaryIP;
  }
}

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
  });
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
  const cleanComps = rel.split("/").filter((s) => s && s !== ".." && s !== ".");
  let filePath = path.join(root, ...cleanComps);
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

function scanLocalFolder(folderPath: string) {
  if (!folderPath || !fs.existsSync(folderPath)) return [];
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
          list.push(`file://${full}`);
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

  walk(folderPath, 0);
  for (const v of videoEntries) {
    const stem = path.basename(v.fileName, path.extname(v.fileName)).toLowerCase();
    results.push({
      fileName: v.fileName,
      parentFolder: v.parentFolder,
      fullURL: `file://${v.filePath}`,
      sizeBytes: v.sizeBytes,
      mtimeMs: v.mtimeMs,
      subtitleURLs: subsByBase.get(stem) || []
    });
  }
  return results;
}
