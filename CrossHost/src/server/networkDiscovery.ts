import { Bonjour } from "bonjour-service";
import multicastDns, { type MdnsAnswer, type MdnsInstance } from "multicast-dns";
import crypto from "node:crypto";
import dgram from "node:dgram";
import fs from "node:fs";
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
    }, 2000);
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
