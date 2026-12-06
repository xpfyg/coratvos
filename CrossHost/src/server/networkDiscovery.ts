import { Bonjour, type Browser, type Service } from "bonjour-service";
import multicastDns, { type MdnsAnswer, type MdnsInstance } from "multicast-dns";
import crypto from "node:crypto";
import dgram from "node:dgram";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import os from "node:os";
import path from "node:path";

const VIRTUAL_IFACE_PREFIXES = [
  "utun",
  "tun",
  "tap",
  "ppp",
  "docker",
  "br-",
  "veth",
  "virbr",
  "vmnet",
  "vboxnet",
  "wsl",
  "tailscale",
  "zerotier",
  "awdl",
  "llw",
  "lo"
];

export function isVirtualInterfaceName(name: string): boolean {
  const lower = name.toLowerCase();
  if (VIRTUAL_IFACE_PREFIXES.some((p) => lower.startsWith(p))) return true;
  if (lower.includes("virtual") || lower.includes("hyper-v") || lower.includes("vethernet")) return true;
  return false;
}

export function isPrivateLanIPv4(ip: string): boolean {
  const parts = ip.split(".").map((s) => Number(s));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  const [a, b] = parts;
  if (a === 127 || a === 0) return false;
  if (a === 169 && b === 254) return false; // Link-local
  if (a === 198 && (b === 18 || b === 19)) return false; // VPN / benchmark tunnel
  if (a === 100 && b >= 64 && b <= 127) return false; // CGNAT / Tailscale
  return a === 192 && b === 168 ? true : a === 10 ? true : a === 172 && b >= 16 && b <= 31;
}

function interfaceScore(ifaceName: string, ip: string, preferredRouteIP: string | null): number {
  let score = 0;
  if (preferredRouteIP && ip === preferredRouteIP) score += 200;
  const lower = ifaceName.toLowerCase();
  if (/^(en0|en1|wlan\d*|wlp\w*|eth\d*|enp\w*|wi-fi|ethernet)/.test(lower)) score += 60;
  else if (lower.startsWith("en")) score += 40;
  if (ip.startsWith("192.168.")) score += 30;
  else if (ip.startsWith("10.")) score += 20;
  else if (ip.startsWith("172.")) score += 15;
  return score;
}

export function loadOrCreateDeviceId(userDataDir: string): string {
  fs.mkdirSync(userDataDir, { recursive: true });
  const idFile = path.join(userDataDir, "device_id.txt");
  if (fs.existsSync(idFile)) {
    const existing = fs.readFileSync(idFile, "utf8").trim().toLowerCase();
    if (/^[0-9a-f]{8,32}$/.test(existing)) return existing;
  }
  const generated = crypto.randomBytes(4).toString("hex");
  fs.writeFileSync(idFile, generated, "utf8");
  return generated;
}

export function probePreferredRouteIP(): Promise<string | null> {
  return new Promise((resolve) => {
    try {
      const sock = dgram.createSocket("udp4");
      let settled = false;
      const done = (val: string | null) => {
        if (settled) return;
        settled = true;
        try {
          sock.close();
        } catch {
          /* ignore */
        }
        resolve(val);
      };
      sock.once("error", () => done(null));
      sock.connect(53, "223.5.5.5", () => {
        try {
          const addr = sock.address();
          done(typeof addr === "object" && addr.address ? addr.address : null);
        } catch {
          done(null);
        }
      });
      setTimeout(() => done(null), 250);
    } catch {
      resolve(null);
    }
  });
}

export function detectLANAddresses(preferredRouteIP: string | null = null): {
  primaryIP: string;
  lanIPs: string[];
} {
  const nets = os.networkInterfaces();
  const candidates: Array<{ ip: string; score: number }> = [];
  const fallbackIPs: string[] = [];

  for (const [ifaceName, addrs] of Object.entries(nets)) {
    if (!addrs) continue;
    const isVirtual = isVirtualInterfaceName(ifaceName);
    for (const addr of addrs) {
      if (addr.family !== "IPv4" || addr.internal) continue;
      if (addr.address.startsWith("169.254.") || addr.address.startsWith("127.")) continue;
      if (!isVirtual && isPrivateLanIPv4(addr.address)) {
        candidates.push({
          ip: addr.address,
          score: interfaceScore(ifaceName, addr.address, preferredRouteIP)
        });
      } else if (!isVirtual) {
        fallbackIPs.push(addr.address);
      }
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  const uniqueLan = Array.from(new Set([...candidates.map((c) => c.ip), ...fallbackIPs]));
  return {
    primaryIP: uniqueLan[0] || "127.0.0.1",
    lanIPs: uniqueLan
  };
}

export interface NetworkChangeInfo {
  primaryIP: string;
  lanIPs: string[];
}

export class MdnsResponder {
  private mdns: MdnsInstance | null = null;
  private bonjour: Bonjour | null = null;
  private watcher: NodeJS.Timeout | null = null;
  private announceTimers: NodeJS.Timeout[] = [];
  private preferredRouteIP: string | null = null;
  private currentPrimaryIP = "127.0.0.1";
  private currentLanSignature = "";
  private port = 8765;
  private onNetworkChange?: (info: NetworkChangeInfo) => void;

  public readonly mdnsHost = "coraos.local";
  public readonly shortMdnsHost: string;

  constructor(private readonly deviceId: string) {
    this.shortMdnsHost = `coraos-${deviceId.slice(0, 4)}.local`;
  }

  public get primaryIP(): string {
    return this.currentPrimaryIP;
  }

  public get lanIPs(): string[] {
    return detectLANAddresses(this.preferredRouteIP).lanIPs;
  }

  public async start(port: number, onNetworkChange?: (info: NetworkChangeInfo) => void) {
    this.port = port;
    this.onNetworkChange = onNetworkChange;
    this.preferredRouteIP = await probePreferredRouteIP();
    const initial = detectLANAddresses(this.preferredRouteIP);
    this.currentPrimaryIP = initial.primaryIP;
    this.currentLanSignature = `${initial.primaryIP}|${initial.lanIPs.join(",")}`;

    this.rebindResponders();
    this.scheduleGratuitousAnnouncements();

    if (this.watcher) clearInterval(this.watcher);
    this.watcher = setInterval(() => {
      void this.pollNetwork();
    }, 8000);
  }

  public stop() {
    if (this.watcher) clearInterval(this.watcher);
    this.watcher = null;
    for (const t of this.announceTimers) clearTimeout(t);
    this.announceTimers = [];
    this.teardownResponders();
  }

  private async pollNetwork() {
    const nextRouteIP = await probePreferredRouteIP();
    this.preferredRouteIP = nextRouteIP;
    const detected = detectLANAddresses(nextRouteIP);
    const sig = `${detected.primaryIP}|${detected.lanIPs.join(",")}`;
    if (sig !== this.currentLanSignature) {
      this.currentPrimaryIP = detected.primaryIP;
      this.currentLanSignature = sig;
      this.rebindResponders();
      this.scheduleGratuitousAnnouncements();
      this.onNetworkChange?.(detected);
    }
  }

  private rebindResponders() {
    this.teardownResponders();
    this.startMdnsSocket();
    this.startBonjour();
  }

  private teardownResponders() {
    try {
      this.bonjour?.unpublishAll?.();
      this.bonjour?.destroy?.();
    } catch {
      /* ignore */
    }
    this.bonjour = null;
    try {
      this.mdns?.destroy();
    } catch {
      /* ignore */
    }
    this.mdns = null;
  }

  private startMdnsSocket() {
    try {
      const m = multicastDns({ reuseAddr: true });
      m.on("error", () => {
        /* ignore UDP socket error on restricted networks */
      });
      m.on("query", (packet) => {
        if (!packet.questions || this.currentPrimaryIP === "127.0.0.1") return;
        const answers: MdnsAnswer[] = [];
        for (const q of packet.questions) {
          const qName = (q.name || "").replace(/\.$/, "").toLowerCase();
          const qType = String(q.type || "").toUpperCase();
          if ((qType === "A" || qType === "ANY") && (qName === this.mdnsHost || qName === this.shortMdnsHost)) {
            answers.push({
              name: qName,
              type: "A",
              class: "IN",
              ttl: 30,
              flush: true,
              data: this.currentPrimaryIP
            });
          }
        }
        if (answers.length > 0) {
          try {
            m.respond(answers);
          } catch {
            /* ignore */
          }
        }
      });
      this.mdns = m;
    } catch {
      this.mdns = null;
    }
  }

  private scheduleGratuitousAnnouncements() {
    for (const t of this.announceTimers) clearTimeout(t);
    this.announceTimers = [];
    if (this.currentPrimaryIP === "127.0.0.1") return;
    const sendBurst = () => {
      if (!this.mdns || this.currentPrimaryIP === "127.0.0.1") return;
      try {
        this.mdns.respond([
          { name: this.mdnsHost, type: "A", class: "IN", ttl: 30, flush: true, data: this.currentPrimaryIP },
          { name: this.shortMdnsHost, type: "A", class: "IN", ttl: 30, flush: true, data: this.currentPrimaryIP }
        ]);
      } catch {
        /* ignore */
      }
    };
    sendBurst();
    this.announceTimers.push(setTimeout(sendBurst, 400));
    this.announceTimers.push(setTimeout(sendBurst, 1200));
  }

  private startBonjour() {
    try {
      const bj = new Bonjour();
      const hostTitle = os.hostname().replace(/\.local$/i, "") || "CoraOS";
      const lanIPs = this.lanIPs;
      const txt = {
        id: this.deviceId,
        ip: this.currentPrimaryIP,
        ips: lanIPs.join(","),
        port: String(this.port),
        host: hostTitle,
        mdns: this.mdnsHost
      };
      bj.publish({ name: `${hostTitle}-${this.deviceId.slice(0, 4)}`, type: "coraos", port: this.port, txt });
      bj.publish({ name: `${hostTitle}-${this.deviceId.slice(0, 4)}`, type: "mactv", port: this.port, txt });
      bj.publish({ name: `CoraOS-${this.deviceId.slice(0, 4)}`, type: "http", port: this.port, txt });
      this.bonjour = bj;
    } catch {
      this.bonjour = null;
    }
  }
}

export interface DiscoveredWebDAVService {
  name: string;
  host: string;
  port: number;
  path: string;
  url: string;
  protocol: "http" | "https";
  vendorHint?: string;
  source: "mdns" | "probe";
}

export interface WebDAVProbeTarget {
  host: string;
  port: number;
  protocol?: "http" | "https";
  paths?: string[];
  name?: string;
  vendorHint?: string;
}

export interface DiscoverWebDAVOptions {
  mdnsTimeoutMs?: number;
  connectTimeoutMs?: number;
  probeTimeoutMs?: number;
  disableMdns?: boolean;
  probeHosts?: string[];
  probeTargets?: WebDAVProbeTarget[];
}

const WEBDAV_DEFAULT_PROBE_PORTS: Array<{ port: number; protocol: "http" | "https"; paths: string[] }> = [
  { port: 5244, protocol: "http", paths: ["/dav"] },
  { port: 5005, protocol: "http", paths: ["/", "/dav"] },
  { port: 5006, protocol: "https", paths: ["/", "/dav"] }
];

function normalizeWebDavPath(rawPath: string | undefined): string {
  const trimmed = String(rawPath || "/").trim();
  if (!trimmed || trimmed === "/") return "/";
  const withLead = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  return withLead.replace(/\/+$/, "") || "/";
}

function formatWebDavUrl(protocol: "http" | "https", host: string, port: number, normPath: string): string {
  const hostBracket = host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
  return `${protocol}://${hostBracket}:${port}${normPath}`;
}

function inferVendorHint(
  rawText: string,
  port: number
): string | undefined {
  const s = rawText.toLowerCase();
  if (s.includes("openlist")) return "OpenList";
  if (s.includes("alist")) return "AList";
  if (s.includes("synology") || s.includes("diskstation") || s.includes("dsm")) return "Synology";
  if (s.includes("fnos") || s.includes("feiniu") || s.includes("trim")) return "fnOS";
  if (s.includes("qnap") || s.includes("qts")) return "QNAP";
  if (s.includes("ugreen") || s.includes("ugos")) return "UGREEN";
  if (s.includes("nextcloud")) return "Nextcloud";
  if (s.includes("owncloud")) return "ownCloud";
  if (port === 5244) return "AList / OpenList";
  if (port === 5005 || port === 5006) return "Synology / fnOS";
  return undefined;
}

function resolveMdnsIPv4(service: Service): string | null {
  const addrs = Array.isArray(service.addresses) ? service.addresses : [];
  const privateV4 = addrs.find((a) => isPrivateLanIPv4(a));
  if (privateV4) return privateV4;
  const anyV4 = addrs.find((a) => /^\d{1,3}(?:\.\d{1,3}){3}$/.test(a) && !a.startsWith("127."));
  if (anyV4) return anyV4;
  const ref = service.referer?.address;
  if (ref && /^\d{1,3}(?:\.\d{1,3}){3}$/.test(ref) && !ref.startsWith("127.")) return ref;
  const h = String(service.host || "").replace(/\.$/, "").trim();
  return h || null;
}

async function runConcurrent<T>(
  items: T[],
  concurrency: number,
  worker: (item: T) => Promise<void>
): Promise<void> {
  if (items.length === 0) return;
  let index = 0;
  const count = Math.min(Math.max(1, concurrency), items.length);
  const runners = Array.from({ length: count }, async () => {
    while (index < items.length) {
      const item = items[index++];
      await worker(item);
    }
  });
  await Promise.all(runners);
}

function checkTcpPort(host: string, port: number, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    const sock = new net.Socket();
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      sock.destroy();
      resolve(ok);
    };
    sock.setTimeout(timeoutMs);
    sock.once("connect", () => finish(true));
    sock.once("timeout", () => finish(false));
    sock.once("error", () => finish(false));
    try {
      sock.connect(port, host);
    } catch {
      finish(false);
    }
  });
}

function sendHttpRequest(
  protocol: "http" | "https",
  host: string,
  port: number,
  reqPath: string,
  method: "PROPFIND" | "OPTIONS",
  timeoutMs: number
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string } | null> {
  return new Promise((resolve) => {
    let settled = false;
    const done = (val: { status: number; headers: http.IncomingHttpHeaders; body: string } | null) => {
      if (settled) return;
      settled = true;
      resolve(val);
    };
    const transport = protocol === "https" ? https : http;
    const reqOpts: https.RequestOptions = {
      hostname: host,
      port,
      path: reqPath,
      method,
      timeout: timeoutMs,
      headers: {
        "User-Agent": "CoraOS/3.1.6",
        Accept: "*/*",
        ...(method === "PROPFIND" ? { Depth: "0" } : {})
      },
      ...(protocol === "https" ? { rejectUnauthorized: false } : {})
    };
    const req = transport.request(reqOpts, (res) => {
      const chunks: Buffer[] = [];
      let total = 0;
      res.on("data", (c: Buffer) => {
        if (total < 4096) {
          chunks.push(c);
          total += c.length;
        }
      });
      res.on("end", () => {
        done({
          status: res.statusCode || 0,
          headers: res.headers,
          body: Buffer.concat(chunks).toString("utf8")
        });
      });
      res.on("error", () => done(null));
    });
    req.on("timeout", () => {
      req.destroy();
      done(null);
    });
    req.on("error", () => done(null));
    req.end();
  });
}

async function probeWebDavEndpoint(
  protocol: "http" | "https",
  host: string,
  port: number,
  rawPath: string,
  timeoutMs: number
): Promise<{ path: string; vendorHint?: string } | null> {
  const normPath = normalizeWebDavPath(rawPath);
  const propRes = await sendHttpRequest(protocol, host, port, normPath, "PROPFIND", timeoutMs);
  if (!propRes) return null;

  const davHeader = String(propRes.headers["dav"] || "");
  const wwwAuth = String(propRes.headers["www-authenticate"] || "");
  const serverHeader = String(propRes.headers["server"] || "");
  let confirmed = false;
  let extraHeaderText = "";

  if (propRes.status === 207) {
    confirmed = true;
  } else if (propRes.status === 200) {
    if (davHeader || /<[^>]*multistatus/i.test(propRes.body) || /xmlns[^=]*=\s*["']DAV:/i.test(propRes.body)) {
      confirmed = true;
    }
  } else if (propRes.status === 401) {
    if (wwwAuth || davHeader) {
      confirmed = true;
    } else {
      const optRes = await sendHttpRequest(protocol, host, port, normPath, "OPTIONS", timeoutMs);
      if (optRes) {
        const optDav = String(optRes.headers["dav"] || "");
        const optAllow = String(optRes.headers["allow"] || "");
        const optServer = String(optRes.headers["server"] || "");
        extraHeaderText = `${optDav} ${optServer}`;
        if (optDav || /\bPROPFIND\b/i.test(optAllow)) {
          confirmed = true;
        }
      }
    }
  }

  if (!confirmed) return null;
  const vendorHint = inferVendorHint(`${wwwAuth} ${serverHeader} ${extraHeaderText}`, port);
  return { path: normPath, vendorHint };
}

export async function discoverWebDAVServices(opts: DiscoverWebDAVOptions = {}): Promise<DiscoveredWebDAVService[]> {
  const mdnsTimeoutMs = Math.max(200, Math.min(5000, opts.mdnsTimeoutMs ?? 1200));
  const connectTimeoutMs = Math.max(100, Math.min(2000, opts.connectTimeoutMs ?? 350));
  const probeTimeoutMs = Math.max(300, Math.min(4000, opts.probeTimeoutMs ?? 1200));

  const mdnsServices: DiscoveredWebDAVService[] = [];
  const mdnsHostHints = new Map<string, { name?: string; vendorHint?: string }>();
  const extraTargets: WebDAVProbeTarget[] = [];

  if (!opts.disableMdns) {
    let bj: Bonjour | null = null;
    const browsers: Browser[] = [];
    try {
      bj = new Bonjour(undefined, () => {});
      const recordHostHint = (ip: string, svc: Service) => {
        if (!isPrivateLanIPv4(ip)) return;
        const cleanName = String(svc.name || "").trim();
        const hint = inferVendorHint(`${cleanName} ${svc.host || ""} ${JSON.stringify(svc.txt || {})}`, svc.port || 0);
        const prev = mdnsHostHints.get(ip);
        mdnsHostHints.set(ip, {
          name: prev?.name || cleanName || undefined,
          vendorHint: prev?.vendorHint || hint
        });
      };

      for (const type of ["webdav", "webdavs", "smb", "http"] as const) {
        const b = bj.find({ type }, (svc: Service) => {
          const host = resolveMdnsIPv4(svc);
          if (!host) return;
          recordHostHint(host, svc);

          if (type === "webdav" || type === "webdavs") {
            const port = Number(svc.port) || (type === "webdavs" ? 5006 : 5005);
            const protocol: "http" | "https" =
              type === "webdavs" || port === 5006 || port === 443 ? "https" : "http";
            const txtPath =
              typeof svc.txt?.path === "string"
                ? svc.txt.path
                : typeof svc.txt?.u === "string"
                  ? svc.txt.u
                  : "/";
            const normPath = normalizeWebDavPath(txtPath);
            const vendorHint = inferVendorHint(`${svc.name || ""} ${svc.host || ""}`, port);
            mdnsServices.push({
              name: String(svc.name || vendorHint || `WebDAV (${host})`).trim(),
              host,
              port,
              path: normPath,
              url: formatWebDavUrl(protocol, host, port, normPath),
              protocol,
              ...(vendorHint ? { vendorHint } : {}),
              source: "mdns"
            });
          } else if (type === "http" && (svc.port === 5244 || svc.port === 5005 || svc.port === 5006)) {
            const def = WEBDAV_DEFAULT_PROBE_PORTS.find((p) => p.port === svc.port);
            if (def) {
              extraTargets.push({
                host,
                port: def.port,
                protocol: def.protocol,
                paths: def.paths,
                name: String(svc.name || "").trim() || undefined
              });
            }
          }
        });
        browsers.push(b);
      }

      await new Promise<void>((resolve) => setTimeout(resolve, mdnsTimeoutMs));
    } catch {
      /* mDNS browse unavailable on restricted network */
    } finally {
      for (const b of browsers) {
        try {
          b.stop();
        } catch {
          /* ignore */
        }
      }
      try {
        bj?.destroy();
      } catch {
        /* ignore */
      }
    }
  }

  const probedServices: DiscoveredWebDAVService[] = [];
  const candidateTargets: WebDAVProbeTarget[] = [];

  if (Array.isArray(opts.probeTargets)) {
    candidateTargets.push(...opts.probeTargets);
  } else {
    const hostSet = new Set<string>();
    if (Array.isArray(opts.probeHosts)) {
      for (const h of opts.probeHosts) {
        if (h && h.trim()) hostSet.add(h.trim());
      }
    } else {
      const routeIP = await probePreferredRouteIP();
      const { lanIPs } = detectLANAddresses(routeIP);
      for (const lanIP of lanIPs) {
        if (!isPrivateLanIPv4(lanIP)) continue;
        const parts = lanIP.split(".");
        const prefix = `${parts[0]}.${parts[1]}.${parts[2]}`;
        for (let last = 1; last <= 254; last++) {
          hostSet.add(`${prefix}.${last}`);
        }
      }
      for (const mdnsIp of mdnsHostHints.keys()) {
        hostSet.add(mdnsIp);
      }
    }

    for (const host of hostSet) {
      for (const def of WEBDAV_DEFAULT_PROBE_PORTS) {
        candidateTargets.push({
          host,
          port: def.port,
          protocol: def.protocol,
          paths: def.paths
        });
      }
    }
    for (const t of extraTargets) {
      if (!candidateTargets.some((c) => c.host === t.host && c.port === t.port)) {
        candidateTargets.push(t);
      }
    }
  }

  // Phase 1: fast concurrent TCP connect check
  const reachableTargets: WebDAVProbeTarget[] = [];
  await runConcurrent(candidateTargets, 64, async (target) => {
    const open = await checkTcpPort(target.host, target.port, connectTimeoutMs);
    if (open) reachableTargets.push(target);
  });

  // Phase 2: PROPFIND / OPTIONS WebDAV handshake on open ports
  await runConcurrent(reachableTargets, 16, async (target) => {
    const protocol: "http" | "https" =
      target.protocol || (target.port === 5006 || target.port === 443 ? "https" : "http");
    const paths = target.paths?.length
      ? target.paths
      : target.port === 5244
        ? ["/dav"]
        : ["/", "/dav"];
    for (const candidatePath of paths) {
      const hit = await probeWebDavEndpoint(protocol, target.host, target.port, candidatePath, probeTimeoutMs);
      if (hit) {
        const mdnsHint = mdnsHostHints.get(target.host);
        const vendorHint = target.vendorHint || hit.vendorHint || mdnsHint?.vendorHint;
        const friendlyName =
          target.name ||
          mdnsHint?.name ||
          (vendorHint ? `${vendorHint} (${target.host})` : `WebDAV (${target.host}:${target.port})`);
        probedServices.push({
          name: friendlyName,
          host: target.host,
          port: target.port,
          path: hit.path,
          url: formatWebDavUrl(protocol, target.host, target.port, hit.path),
          protocol,
          ...(vendorHint ? { vendorHint } : {}),
          source: "probe"
        });
        break;
      }
    }
  });

  // Deduplicate by normalized protocol://host:port/path (prefer mdns metadata if both found)
  const deduped = new Map<string, DiscoveredWebDAVService>();
  for (const svc of [...mdnsServices, ...probedServices]) {
    const key = `${svc.protocol}://${svc.host}:${svc.port}${svc.path}`;
    const existing = deduped.get(key);
    if (!existing) {
      deduped.set(key, svc);
    } else if (!existing.vendorHint && svc.vendorHint) {
      deduped.set(key, { ...existing, vendorHint: svc.vendorHint });
    }
  }

  return Array.from(deduped.values()).sort((a, b) => {
    if (a.source !== b.source) return a.source === "mdns" ? -1 : 1;
    if (a.host !== b.host) return a.host.localeCompare(b.host);
    if (a.port !== b.port) return a.port - b.port;
    return a.path.localeCompare(b.path);
  });
}
