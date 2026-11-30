import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { detectMemoryProfile, type MemoryTier } from "./runtimeEnv";

const execFileAsync = promisify(execFile);

export type ContainerRuntimeKind = "docker" | "podman" | "none";

export interface ManagedContainerInfo {
  id: string;
  name: string;
  image: string;
  state: "running" | "exited" | "paused" | "created" | "restarting" | "other";
  status: string;
  ports: string;
  webUrl: string | null;
  presetId: string | null;
}

export interface ManagedHostUnitInfo {
  unit: string;
  title: string;
  category: "proxy" | "nas" | "network" | "container";
  installed: boolean;
  active: boolean;
  status: string;
}

export interface ServicePresetInfo {
  id: string;
  title: string;
  category: "nas" | "media" | "proxy" | "smarthome";
  description: string;
  image: string;
  containerName: string;
  defaultPort: number;
  memoryLimitMb: number;
  installed: boolean;
  running: boolean;
  webUrl: string | null;
}

export interface ServiceHostOverview {
  runtime: ContainerRuntimeKind;
  runtimeVersion: string | null;
  runtimeReady: boolean;
  runtimeHint: string;
  memoryTier: MemoryTier;
  recommendedServicesBudgetMB: number;
  containers: ManagedContainerInfo[];
  presets: ServicePresetInfo[];
  hostUnits: ManagedHostUnitInfo[];
}

interface PresetSpec {
  id: string;
  title: string;
  category: "nas" | "media" | "proxy" | "smarthome";
  description: string;
  image: string;
  containerName: string;
  defaultPort: number;
  ports: string[];
  memoryCompactMb: number;
  memoryBalancedMb: number;
  memoryFullMb: number;
  volumes: (dataDir: string) => string[];
  env?: string[];
  passDri?: boolean;
}

const SERVICE_PRESETS: PresetSpec[] = [
  {
    id: "alist",
    title: "AList 网盘 / WebDAV 网关",
    category: "nas",
    description: "聚合阿里云盘、夸克、115、本地磁盘为统一 WebDAV，直接供 NAS 影院播放",
    image: "xhofe/alist:latest",
    containerName: "coraos-alist",
    defaultPort: 5244,
    ports: ["5244:5244"],
    memoryCompactMb: 256,
    memoryBalancedMb: 512,
    memoryFullMb: 512,
    volumes: (dir) => [`${dir}:/opt/alist/data`]
  },
  {
    id: "jellyfin",
    title: "Jellyfin 家庭影院媒体库",
    category: "media",
    description: "自动刮削海报墙、支持多端播放与硬件转码的开源家庭影音服务器",
    image: "jellyfin/jellyfin:latest",
    containerName: "coraos-jellyfin",
    defaultPort: 8096,
    ports: ["8096:8096"],
    memoryCompactMb: 768,
    memoryBalancedMb: 1536,
    memoryFullMb: 2048,
    volumes: (dir) => [`${dir}/config:/config`, `${dir}/cache:/cache`, `${dir}/media:/media`],
    passDri: true
  },
  {
    id: "qbittorrent",
    title: "qBittorrent 离线下载中心",
    category: "nas",
    description: "支持磁力链接与 PT 站点的客厅后台下载服务，低内存稳定运行",
    image: "lscr.io/linuxserver/qbittorrent:latest",
    containerName: "coraos-qbittorrent",
    defaultPort: 8080,
    ports: ["8080:8080", "6881:6881", "6881:6881/udp"],
    memoryCompactMb: 384,
    memoryBalancedMb: 768,
    memoryFullMb: 1024,
    env: ["WEBUI_PORT=8080", "TZ=Asia/Shanghai"],
    volumes: (dir) => [`${dir}/config:/config`, `${dir}/downloads:/downloads`]
  },
  {
    id: "mihomo",
    title: "Mihomo (Clash) 网络代理",
    category: "proxy",
    description: "提供 7890 HTTP/SOCKS 代理端口与 9090 控制面板，与 CoraOS 全链路代理无缝联动",
    image: "metacubex/mihomo:latest",
    containerName: "coraos-mihomo",
    defaultPort: 9090,
    ports: ["7890:7890", "9090:9090"],
    memoryCompactMb: 128,
    memoryBalancedMb: 256,
    memoryFullMb: 256,
    volumes: (dir) => [`${dir}:/root/.config/mihomo`]
  },
  {
    id: "homeassistant",
    title: "Home Assistant 智能家居",
    category: "smarthome",
    description: "本地化全屋智能控制中枢，联动灯光、空调与影音场景",
    image: "ghcr.io/home-assistant/home-assistant:stable",
    containerName: "coraos-homeassistant",
    defaultPort: 8123,
    ports: ["8123:8123"],
    memoryCompactMb: 512,
    memoryBalancedMb: 1024,
    memoryFullMb: 1536,
    env: ["TZ=Asia/Shanghai"],
    volumes: (dir) => [`${dir}:/config`]
  }
];

const ALLOWLISTED_HOST_UNITS: Array<{ unit: string; title: string; category: ManagedHostUnitInfo["category"] }> = [
  { unit: "docker", title: "Docker 容器引擎", category: "container" },
  { unit: "mihomo", title: "Mihomo 系统代理服务", category: "proxy" },
  { unit: "sing-box", title: "sing-box 网络代理服务", category: "proxy" },
  { unit: "tailscaled", title: "Tailscale 异地组网 VPN", category: "network" },
  { unit: "smbd", title: "Samba (SMB) 局域网文件共享", category: "nas" },
  { unit: "avahi-daemon", title: "Avahi mDNS 局域网广播", category: "network" }
];

const SAFE_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$/;

function resolveBinary(name: "docker" | "podman"): string | null {
  const candidates =
    process.platform === "darwin"
      ? [
          path.join(os.homedir(), ".orbstack/bin", name),
          `/opt/homebrew/bin/${name}`,
          `/usr/local/bin/${name}`,
          `/Applications/Docker.app/Contents/Resources/bin/${name}`
        ]
      : process.platform === "win32"
        ? [`C:\\Program Files\\Docker\\Docker\\resources\\bin\\${name}.exe`]
        : [`/usr/bin/${name}`, `/usr/local/bin/${name}`];

  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  return null;
}

function parseFirstHostPort(portsRaw: string): number | null {
  if (!portsRaw) return null;
  const m = portsRaw.match(/(?:0\.0\.0\.0|\[::\]|127\.0\.0\.1):(\d+)->/);
  if (m) return Number(m[1]);
  return null;
}

function normalizeContainerState(raw: string): ManagedContainerInfo["state"] {
  const s = raw.trim().toLowerCase();
  if (s === "running") return "running";
  if (s === "exited") return "exited";
  if (s === "paused") return "paused";
  if (s === "created") return "created";
  if (s === "restarting") return "restarting";
  return "other";
}

function presetMemoryLimitMb(spec: PresetSpec, tier: MemoryTier): number {
  if (tier === "compact") return spec.memoryCompactMb;
  if (tier === "balanced") return spec.memoryBalancedMb;
  return spec.memoryFullMb;
}

/**
 * CoraOS 家庭娱乐与 NAS 伴生服务管理器：
 * 统一抽象 Docker / Podman 容器运行时与 Linux systemd 系统服务，
 * 并依据 4GB/8GB/16GB+ 内存档位自动施加 cgroup `--memory` 配额上限，防止后台服务拖垮前台 TVOS。
 */
export class ServiceHostManager {
  private readonly servicesDataRoot: string;

  constructor(userDataDir: string) {
    this.servicesDataRoot = path.join(userDataDir, "Services");
  }

  private async detectRuntime(): Promise<{ kind: ContainerRuntimeKind; bin: string | null; version: string | null; ready: boolean }> {
    for (const kind of ["docker", "podman"] as const) {
      const bin = resolveBinary(kind) ?? kind;
      try {
        const { stdout } = await execFileAsync(bin, ["version", "--format", "{{.Server.Version}}"], {
          timeout: 3000
        });
        const ver = stdout.trim().split(/\r?\n/)[0]?.trim() || "";
        if (ver) {
          return { kind, bin, version: ver, ready: true };
        }
      } catch {
        // Check if CLI exists even if daemon is stopped
        if (resolveBinary(kind)) {
          return { kind, bin, version: null, ready: false };
        }
      }
    }
    return { kind: "none", bin: null, version: null, ready: false };
  }

  private async listContainers(bin: string, lanHost: string): Promise<ManagedContainerInfo[]> {
    try {
      const { stdout } = await execFileAsync(
        bin,
        ["ps", "-a", "--format", "{{.ID}}\t{{.Names}}\t{{.Image}}\t{{.State}}\t{{.Status}}\t{{.Ports}}"],
        { timeout: 4000 }
      );
      const lines = stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      const out: ManagedContainerInfo[] = [];
      for (const line of lines) {
        const [id = "", name = "", image = "", stateRaw = "", status = "", ports = ""] = line.split("\t");
        if (!id || !name) continue;
        const preset = SERVICE_PRESETS.find((p) => p.containerName === name);
        const port = parseFirstHostPort(ports) ?? (preset ? preset.defaultPort : null);
        const state = normalizeContainerState(stateRaw);
        out.push({
          id,
          name,
          image,
          state,
          status,
          ports,
          webUrl: state === "running" && port ? `http://${lanHost}:${port}` : null,
          presetId: preset?.id ?? null
        });
      }
      return out;
    } catch {
      return [];
    }
  }

  private async listHostUnits(): Promise<ManagedHostUnitInfo[]> {
    if (process.platform !== "linux") return [];
    const results: ManagedHostUnitInfo[] = [];
    for (const item of ALLOWLISTED_HOST_UNITS) {
      try {
        const { stdout } = await execFileAsync(
          "systemctl",
          ["show", `${item.unit}.service`, "--property=LoadState,ActiveState,SubState"],
          { timeout: 2000 }
        );
        const load = stdout.match(/^LoadState=(.*)$/m)?.[1]?.trim() || "";
        const active = stdout.match(/^ActiveState=(.*)$/m)?.[1]?.trim() || "";
        const sub = stdout.match(/^SubState=(.*)$/m)?.[1]?.trim() || "";
        const installed = load === "loaded";
        results.push({
          unit: item.unit,
          title: item.title,
          category: item.category,
          installed,
          active: active === "active",
          status: installed ? `${active}${sub ? ` (${sub})` : ""}` : "未安装"
        });
      } catch {
        results.push({
          unit: item.unit,
          title: item.title,
          category: item.category,
          installed: false,
          active: false,
          status: "未检测到"
        });
      }
    }
    return results;
  }

  public async getOverview(lanHost = "127.0.0.1"): Promise<ServiceHostOverview> {
    const mem = detectMemoryProfile();
    const budgetMB = mem.tier === "compact" ? 1024 : mem.tier === "balanced" ? 2560 : 6144;
    const rt = await this.detectRuntime();
    const containers = rt.ready && rt.bin ? await this.listContainers(rt.bin, lanHost) : [];
    const hostUnits = await this.listHostUnits();

    const presets: ServicePresetInfo[] = SERVICE_PRESETS.map((spec) => {
      const match = containers.find((c) => c.name === spec.containerName);
      return {
        id: spec.id,
        title: spec.title,
        category: spec.category,
        description: spec.description,
        image: spec.image,
        containerName: spec.containerName,
        defaultPort: spec.defaultPort,
        memoryLimitMb: presetMemoryLimitMb(spec, mem.tier),
        installed: Boolean(match),
        running: match?.state === "running",
        webUrl: match?.webUrl ?? null
      };
    });

    const runtimeHint =
      rt.ready
        ? `${rt.kind === "docker" ? "Docker" : "Podman"} ${rt.version} 运行中 · 后台服务内存配额建议 ≤ ${budgetMB}MB`
        : rt.kind !== "none"
          ? `检测到 ${rt.kind} CLI 但守护进程未启动，请先启动 Docker/OrbStack 服务`
          : process.platform === "darwin"
            ? "未检测到容器引擎，安装 OrbStack 或 Docker Desktop 后即可一键承载 AList / Jellyfin / Mihomo"
            : "未检测到 Docker/Podman，安装 Docker 后即可在电视端一键部署 NAS 与代理服务";

    return {
      runtime: rt.kind,
      runtimeVersion: rt.version,
      runtimeReady: rt.ready,
      runtimeHint,
      memoryTier: mem.tier,
      recommendedServicesBudgetMB: budgetMB,
      containers,
      presets,
      hostUnits
    };
  }

  public async controlContainer(
    id: string,
    action: "start" | "stop" | "restart"
  ): Promise<{ ok: boolean; message: string }> {
    const cleanId = (id || "").trim();
    if (!SAFE_ID_RE.test(cleanId)) {
      return { ok: false, message: "无效的容器标识" };
    }
    if (action !== "start" && action !== "stop" && action !== "restart") {
      return { ok: false, message: "不支持的操作类型" };
    }
    const rt = await this.detectRuntime();
    if (!rt.ready || !rt.bin) {
      return { ok: false, message: "容器运行时未就绪" };
    }
    try {
      await execFileAsync(rt.bin, [action, cleanId], { timeout: 25_000 });
      const label = action === "start" ? "已启动" : action === "stop" ? "已停止" : "已重启";
      return { ok: true, message: `容器 ${cleanId} ${label}` };
    } catch (err) {
      return { ok: false, message: `容器操作失败: ${err instanceof Error ? err.message : String(err)}` };
    }
  }

  public async deployPreset(
    presetId: string,
    lanHost = "127.0.0.1"
  ): Promise<{ ok: boolean; message: string; containerName?: string; webUrl?: string }> {
    const spec = SERVICE_PRESETS.find((p) => p.id === presetId);
    if (!spec) {
      return { ok: false, message: `未知的预设服务: ${presetId}` };
    }
    const rt = await this.detectRuntime();
    if (!rt.ready || !rt.bin) {
      return { ok: false, message: "未检测到运行中的 Docker / Podman 引擎" };
    }

    // If container already exists, simply start it
    const existing = await this.listContainers(rt.bin, lanHost);
    const match = existing.find((c) => c.name === spec.containerName);
    if (match) {
      if (match.state === "running") {
        return {
          ok: true,
          message: `${spec.title} 已在运行中`,
          containerName: spec.containerName,
          webUrl: `http://${lanHost}:${spec.defaultPort}`
        };
      }
      const res = await this.controlContainer(match.name, "start");
      return {
        ...res,
        containerName: spec.containerName,
        webUrl: res.ok ? `http://${lanHost}:${spec.defaultPort}` : undefined
      };
    }

    const mem = detectMemoryProfile();
    const memLimitMb = presetMemoryLimitMb(spec, mem.tier);
    const dataDir = path.join(this.servicesDataRoot, spec.id);
    fs.mkdirSync(dataDir, { recursive: true });
    for (const v of spec.volumes(dataDir)) {
      const hostPath = v.split(":")[0];
      if (hostPath) fs.mkdirSync(hostPath, { recursive: true });
    }

    const args = [
      "run",
      "-d",
      "--name",
      spec.containerName,
      "--restart",
      "unless-stopped",
      "--memory",
      `${memLimitMb}m`
    ];
    for (const p of spec.ports) {
      args.push("-p", p);
    }
    for (const v of spec.volumes(dataDir)) {
      args.push("-v", v);
    }
    for (const e of spec.env ?? []) {
      args.push("-e", e);
    }
    if (spec.passDri && process.platform === "linux" && fs.existsSync("/dev/dri")) {
      args.push("--device", "/dev/dri:/dev/dri");
    }
    args.push(spec.image);

    try {
      await execFileAsync(rt.bin, args, { timeout: 180_000 });
      return {
        ok: true,
        message: `${spec.title} 已部署并启动（内存上限 ${memLimitMb}MB）`,
        containerName: spec.containerName,
        webUrl: `http://${lanHost}:${spec.defaultPort}`
      };
    } catch (err) {
      return {
        ok: false,
        message: `部署 ${spec.title} 失败: ${err instanceof Error ? err.message : String(err)}`
      };
    }
  }

  public async controlHostUnit(
    unit: string,
    action: "start" | "stop" | "restart"
  ): Promise<{ ok: boolean; message: string }> {
    if (process.platform !== "linux") {
      return { ok: false, message: "systemd 服务控制仅支持 LinuxTVOS" };
    }
    const cleanUnit = (unit || "").trim();
    if (!ALLOWLISTED_HOST_UNITS.some((u) => u.unit === cleanUnit)) {
      return { ok: false, message: `不允许控制系统服务: ${cleanUnit}` };
    }
    if (action !== "start" && action !== "stop" && action !== "restart") {
      return { ok: false, message: "不支持的服务操作" };
    }
    try {
      await execFileAsync("systemctl", [action, `${cleanUnit}.service`], { timeout: 15_000 });
      return { ok: true, message: `服务 ${cleanUnit} 已执行 ${action}` };
    } catch (err) {
      return { ok: false, message: `服务控制失败（可能需要 polkit/sudo 权限）: ${err instanceof Error ? err.message : String(err)}` };
    }
  }
}
