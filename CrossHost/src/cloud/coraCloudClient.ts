import fs from "node:fs";
import path from "node:path";
import { hostFetch } from "../system/runtimeEnv";

export interface CoraCloudSafeStorage {
  isEncryptionAvailable: () => boolean;
  encryptString: (plainText: string) => Buffer;
  decryptString: (encrypted: Buffer) => string;
}

export interface CloudProvisionPayload {
  cloudToken?: string;
  account: {
    id?: string;
    email: string;
    displayName: string;
    proPlan: "none" | "annual" | "lifetime" | "oem";
    proExpiresAt: string | null;
    licenseKey: string | null;
    aiCreditsBalance: number;
    aiCreditsUsed: number;
  };
  aiGateway: {
    provider: "openai";
    baseURL: string;
    model: string;
    apiKey?: string;
  };
}

export interface CoraCloudPublicStatus {
  loggedIn: boolean;
  cloudUrl: string;
  email: string;
  displayName: string;
  proPlan: "none" | "annual" | "lifetime" | "oem";
  proExpiresAt: string | null;
  licenseKey: string | null;
  aiCreditsBalance: number;
  aiCreditsUsed: number;
  aiGatewayBaseURL: string;
  aiModel: string;
  lastSyncedAt: number;
}

interface PersistedCloudState {
  cloudUrl: string;
  encryptedTokenBase64?: string;
  plainToken?: string;
  email: string;
  displayName: string;
  proPlan: "none" | "annual" | "lifetime" | "oem";
  proExpiresAt: string | null;
  licenseKey: string | null;
  aiCreditsBalance: number;
  aiCreditsUsed: number;
  aiGatewayBaseURL: string;
  aiModel: string;
  lastSyncedAt: number;
}

const DEFAULT_CLOUD_URL = "https://coratvos.netlify.app";

function normalizeCloudUrl(raw?: string): string {
  const clean = (raw || "").trim().replace(/\/+$/, "");
  if (!clean) return DEFAULT_CLOUD_URL;
  try {
    const u = new URL(clean);
    if (u.protocol === "http:" || u.protocol === "https:") {
      return `${u.origin}${u.pathname === "/" ? "" : u.pathname}`;
    }
  } catch {
    /* ignore invalid URL */
  }
  return DEFAULT_CLOUD_URL;
}

/**
 * CoraOS 官网云端账号客户端：
 * 负责电视端 6 位扫码配对、邮箱密码直登、Pro 授权自动激活、以及 Cora Cloud AI 免配置注入。
 */
export class CoraCloudClient {
  private readonly filePath: string;
  private safeStorage?: CoraCloudSafeStorage;
  private state: PersistedCloudState;
  private onProvisioned?: (payload: CloudProvisionPayload) => void | Promise<void>;

  constructor(
    userDataDir: string,
    opts?: {
      safeStorage?: CoraCloudSafeStorage;
      onProvisioned?: (payload: CloudProvisionPayload) => void | Promise<void>;
    }
  ) {
    fs.mkdirSync(userDataDir, { recursive: true });
    this.filePath = path.join(userDataDir, "cloud_account.json");
    this.safeStorage = opts?.safeStorage;
    this.onProvisioned = opts?.onProvisioned;
    this.state = this.load();
  }

  public setSafeStorage(storage?: CoraCloudSafeStorage): void {
    this.safeStorage = storage;
  }

  public setOnProvisioned(cb: (payload: CloudProvisionPayload) => void | Promise<void>): void {
    this.onProvisioned = cb;
  }

  public get isLoggedIn(): boolean {
    return Boolean(this.readToken() && this.state.email);
  }

  private emptyState(cloudUrl?: string): PersistedCloudState {
    return {
      cloudUrl: normalizeCloudUrl(cloudUrl || process.env.CORA_CLOUD_URL),
      email: "",
      displayName: "",
      proPlan: "none",
      proExpiresAt: null,
      licenseKey: null,
      aiCreditsBalance: 0,
      aiCreditsUsed: 0,
      aiGatewayBaseURL: "",
      aiModel: "cora-omni",
      lastSyncedAt: 0
    };
  }

  private load(): PersistedCloudState {
    const base = this.emptyState();
    if (!fs.existsSync(this.filePath)) return base;
    try {
      const parsed = JSON.parse(fs.readFileSync(this.filePath, "utf8")) as Partial<PersistedCloudState>;
      return {
        ...base,
        ...parsed,
        cloudUrl: normalizeCloudUrl(process.env.CORA_CLOUD_URL || parsed.cloudUrl)
      };
    } catch {
      return base;
    }
  }

  private save(): void {
    try {
      fs.writeFileSync(this.filePath, JSON.stringify(this.state, null, 2), "utf8");
    } catch {
      /* ignore write error */
    }
  }

  private writeToken(rawToken: string): void {
    if (!rawToken) {
      delete this.state.encryptedTokenBase64;
      delete this.state.plainToken;
      return;
    }
    try {
      if (this.safeStorage?.isEncryptionAvailable()) {
        this.state.encryptedTokenBase64 = this.safeStorage.encryptString(rawToken).toString("base64");
        delete this.state.plainToken;
        return;
      }
    } catch {
      /* fallback below */
    }
    this.state.plainToken = rawToken;
    delete this.state.encryptedTokenBase64;
  }

  private readToken(): string {
    if (this.state.encryptedTokenBase64 && this.safeStorage?.isEncryptionAvailable()) {
      try {
        return this.safeStorage.decryptString(Buffer.from(this.state.encryptedTokenBase64, "base64"));
      } catch {
        /* ignore corrupted ciphertext */
      }
    }
    return this.state.plainToken || "";
  }

  public getPublicStatus(): CoraCloudPublicStatus {
    return {
      loggedIn: this.isLoggedIn,
      cloudUrl: this.state.cloudUrl,
      email: this.state.email,
      displayName: this.state.displayName,
      proPlan: this.state.proPlan,
      proExpiresAt: this.state.proExpiresAt,
      licenseKey: this.state.licenseKey,
      aiCreditsBalance: this.state.aiCreditsBalance,
      aiCreditsUsed: this.state.aiCreditsUsed,
      aiGatewayBaseURL: this.state.aiGatewayBaseURL,
      aiModel: this.state.aiModel,
      lastSyncedAt: this.state.lastSyncedAt
    };
  }

  public async setCloudUrl(cloudUrl: string): Promise<CoraCloudPublicStatus> {
    this.state.cloudUrl = normalizeCloudUrl(cloudUrl);
    this.save();
    return this.getPublicStatus();
  }

  public async startDevicePairing(device: {
    deviceId: string;
    deviceName: string;
    platform: string;
    cloudUrl?: string;
  }): Promise<{
    ok: boolean;
    userCode?: string;
    deviceSecret?: string;
    verificationUrl?: string;
    expiresIn?: number;
    intervalSeconds?: number;
    error?: string;
  }> {
    if (device.cloudUrl) {
      this.state.cloudUrl = normalizeCloudUrl(device.cloudUrl);
      this.save();
    }
    const endpoint = `${this.state.cloudUrl}/api/tv/device-code`;
    try {
      const res = await hostFetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          deviceId: device.deviceId,
          deviceName: device.deviceName,
          platform: device.platform
        }),
        signal: AbortSignal.timeout(12_000)
      });
      const data = (await res.json().catch(() => ({}))) as {
        userCode?: string;
        deviceSecret?: string;
        verificationUrl?: string;
        expiresIn?: number;
        intervalSeconds?: number;
        error?: string;
      };
      if (!res.ok || !data.userCode || !data.deviceSecret) {
        return { ok: false, error: data.error || `申请电视配对码失败 (${res.status})` };
      }
      return {
        ok: true,
        userCode: data.userCode,
        deviceSecret: data.deviceSecret,
        verificationUrl: data.verificationUrl,
        expiresIn: data.expiresIn ?? 600,
        intervalSeconds: data.intervalSeconds ?? 3
      };
    } catch (err) {
      return { ok: false, error: `无法连接官网云端 (${this.state.cloudUrl}): ${err instanceof Error ? err.message : String(err)}` };
    }
  }

  public async pollDevicePairing(deviceSecret: string): Promise<{
    status: "pending" | "approved" | "expired" | "error";
    accountStatus?: CoraCloudPublicStatus;
    error?: string;
  }> {
    const endpoint = `${this.state.cloudUrl}/api/tv/device-poll`;
    try {
      const res = await hostFetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ deviceSecret }),
        signal: AbortSignal.timeout(10_000)
      });
      const data = (await res.json().catch(() => ({}))) as Partial<CloudProvisionPayload> & {
        status?: string;
        error?: string;
      };
      if (data.status === "pending") {
        return { status: "pending" };
      }
      if (data.status === "approved" && data.cloudToken && data.account && data.aiGateway) {
        await this.applyProvisioned(data as CloudProvisionPayload);
        return { status: "approved", accountStatus: this.getPublicStatus() };
      }
      if (res.status === 404 || res.status === 410 || data.status === "expired") {
        return { status: "expired", error: "二维码已过期，请重新生成" };
      }
      return { status: "pending" };
    } catch (err) {
      return { status: "error", error: err instanceof Error ? err.message : String(err) };
    }
  }

  public async loginWithPassword(spec: {
    email: string;
    password: string;
    cloudUrl?: string;
    deviceId: string;
    deviceName: string;
    platform: string;
  }): Promise<{ ok: boolean; status?: CoraCloudPublicStatus; error?: string }> {
    if (spec.cloudUrl) {
      this.state.cloudUrl = normalizeCloudUrl(spec.cloudUrl);
      this.save();
    }
    const endpoint = `${this.state.cloudUrl}/api/tv/login`;
    try {
      const res = await hostFetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: spec.email,
          password: spec.password,
          deviceId: spec.deviceId,
          deviceName: spec.deviceName,
          platform: spec.platform
        }),
        signal: AbortSignal.timeout(12_000)
      });
      const data = (await res.json().catch(() => ({}))) as Partial<CloudProvisionPayload> & { error?: string };
      if (!res.ok || !data.cloudToken || !data.account || !data.aiGateway) {
        return { ok: false, error: data.error || `官网登录失败 (${res.status})` };
      }
      await this.applyProvisioned(data as CloudProvisionPayload);
      return { ok: true, status: this.getPublicStatus() };
    } catch (err) {
      return { ok: false, error: `无法连接官网云端 (${this.state.cloudUrl}): ${err instanceof Error ? err.message : String(err)}` };
    }
  }

  public async syncAccount(): Promise<{ ok: boolean; status: CoraCloudPublicStatus; error?: string }> {
    const token = this.readToken();
    if (!token) {
      return { ok: false, status: this.getPublicStatus(), error: "尚未登录官网账号" };
    }
    const endpoint = `${this.state.cloudUrl}/api/tv/sync`;
    try {
      const res = await hostFetch(endpoint, {
        method: "GET",
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(10_000)
      });
      if (res.status === 401) {
        this.state = this.emptyState(this.state.cloudUrl);
        this.save();
        return { ok: false, status: this.getPublicStatus(), error: "设备已在官网控制台解绑，请重新登录" };
      }
      const data = (await res.json().catch(() => ({}))) as Partial<CloudProvisionPayload> & { error?: string };
      if (!res.ok || !data.account || !data.aiGateway) {
        return { ok: false, status: this.getPublicStatus(), error: data.error || `同步失败 (${res.status})` };
      }
      await this.applyProvisioned({
        cloudToken: token,
        account: data.account,
        aiGateway: { ...data.aiGateway, apiKey: token }
      });
      return { ok: true, status: this.getPublicStatus() };
    } catch (err) {
      return { ok: false, status: this.getPublicStatus(), error: err instanceof Error ? err.message : String(err) };
    }
  }

  public async logout(): Promise<{ ok: boolean; status: CoraCloudPublicStatus }> {
    const token = this.readToken();
    const url = this.state.cloudUrl;
    if (token) {
      void hostFetch(`${url}/api/tv/unbind`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(5000)
      }).catch(() => {});
    }
    this.state = this.emptyState(url);
    this.save();
    return { ok: true, status: this.getPublicStatus() };
  }

  private async applyProvisioned(payload: CloudProvisionPayload): Promise<void> {
    if (payload.cloudToken) {
      this.writeToken(payload.cloudToken);
    }
    this.state.email = payload.account.email;
    this.state.displayName = payload.account.displayName;
    this.state.proPlan = payload.account.proPlan;
    this.state.proExpiresAt = payload.account.proExpiresAt;
    this.state.licenseKey = payload.account.licenseKey;
    this.state.aiCreditsBalance = payload.account.aiCreditsBalance;
    this.state.aiCreditsUsed = payload.account.aiCreditsUsed;
    this.state.aiGatewayBaseURL = payload.aiGateway.baseURL;
    this.state.aiModel = payload.aiGateway.model;
    this.state.lastSyncedAt = Date.now();
    this.save();

    if (this.onProvisioned) {
      await this.onProvisioned({
        ...payload,
        cloudToken: payload.cloudToken || this.readToken(),
        aiGateway: {
          ...payload.aiGateway,
          apiKey: payload.aiGateway.apiKey || payload.cloudToken || this.readToken()
        }
      });
    }
  }
}
