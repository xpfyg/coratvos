import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export type QishuiOperation =
  | "login_status"
  | "logout"
  | "login_qr_key"
  | "login_qr_create"
  | "login_qr_check"
  | "login_qr_cancel"
  | "search"
  | "search_playlists"
  | "song_detail"
  | "audio"
  | "lyrics"
  | "user_playlists"
  | "playlist_detail"
  | "playlist_tracks"
  | "artist_detail"
  | "artist_songs"
  | "feed"
  | "feed_modes"
  | "liked_songs"
  | "like_song"
  | "recent_played"
  | "check_tracks"
  | "dislike_song";

export type QishuiErrorCode =
  | "unsupported"
  | "invalid-response"
  | "auth-required"
  | "unavailable"
  | "network"
  | "not-playable";

export type QishuiBridgeResult<T = unknown> =
  | { ok: true; data: T }
  | { ok: false; error: { code: QishuiErrorCode; message: string; upstreamCode?: string; stage?: string } };

interface QishuiUser {
  id: string;
  nickname: string;
  avatar?: unknown;
  isVip: boolean;
}

interface QishuiSession {
  version: 1;
  deviceId: string;
  userId: string;
  user: QishuiUser;
  ticket: string;
  guardKey: string;
  guardCert: string;
  guardTsSign: string;
  accessCode: string;
  openId: string;
  expiresAt: number;
}

export const QISHUI_UA = "LunaOpenSDK/1.0.10";
const QISHUI_PREFIX = "/api/luna/v1/platform";
const QISHUI_CLIENT_KEY = "aw4bbxfujo741d09";
const QISHUI_COMMON: Record<string, string> = {
  aid: "765213",
  app_id: "765213",
  app_name: "byte_autoservice_lite",
  version_code: "100010",
  version_name: "1.0.10",
  channel: "bydSong",
  sdk_aid: "753999",
  caller_name: "luna_open_sdk",
  sdk_version_code: "100000100",
  sdk_version_name: "0.0.1",
  sdk_channel: "Test",
  vehicle_type: "BYD",
  device_brand: "BYD",
  device_type: "BYD",
  device_platform: "android",
  resolution: "1920x1080",
  os_version: "13",
  ac: "wifi"
};

export const QISHUI_MEDIA_HOSTS = [
  "365yg.com",
  "douyinvod.com",
  "douyinscdn.com",
  "bytefcdn.com",
  "bytecdn.cn",
  "byteicdn.com",
  "ibytedtos.com",
  "pstatp.com",
  "snssdk.com",
  "bytedance.com",
  "bytetos.com",
  "volcvideo.com",
  "volccdn.com",
  "volces.com",
  "volcengineapi.com",
  "douyin.com",
  "qishui.com",
  "zijieapi.com",
  "zjcdn.com"
];

export const QISHUI_IMAGE_HOSTS = [
  "byteimg.com",
  "douyinpic.com",
  "douyinstatic.com",
  "pstatp.com",
  "snssdk.com",
  "ibytedtos.com",
  "qishui.com"
];

const AUTH_CODES = new Set([28001003, 28001007, 28001008, 10007]);
const RETRYABLE_READS = new Set([
  "/search/",
  "/playlist/detail/",
  "/media/mget/",
  "/media/mcheck/",
  "/artist/detail/",
  "/artist/tracks/",
  "/feed/mode/",
  "/feed/song-tab/"
]);

class QishuiProtocolError extends Error {
  public stage?: string;
  constructor(
    public readonly code: QishuiErrorCode,
    message: string,
    public readonly upstreamCode?: string
  ) {
    super(message);
  }
}

export function isTrustedQishuiHost(hostname: string, allowList: readonly string[]): boolean {
  const host = hostname.toLowerCase();
  return allowList.some((allowed) => host === allowed || host.endsWith(`.${allowed}`));
}

function isAccountId(v: unknown): v is string {
  return typeof v === "string" && v.length > 0 && v.length <= 512 && !/[\s\x00-\x1f\x7f]/u.test(v);
}

function isQishuiDeviceId(v: unknown): v is string {
  return typeof v === "string" && /^\d{19}$/.test(v);
}

function createQishuiDeviceId(): string {
  return ((crypto.randomBytes(8).readBigUInt64BE() % 9000000000000000000n) + 1000000000000000000n).toString();
}

function mediaIdOf(value: unknown): string {
  if (typeof value !== "string" || !/^\d{1,30}$/.test(value)) {
    throw new QishuiProtocolError("invalid-response", "Invalid Qishui media ID");
  }
  return value;
}

function der(tag: number, ...values: Buffer[]): Buffer {
  const value = Buffer.concat(values);
  const length =
    value.length < 128
      ? Buffer.from([value.length])
      : value.length < 256
        ? Buffer.from([0x81, value.length])
        : Buffer.from([0x82, value.length >> 8, value.length & 255]);
  return Buffer.concat([Buffer.from([tag]), length, value]);
}

function createQishuiGuard(): { guardKey: string; csr: string } {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const subject = der(
    0x30,
    ...[
      [3, "bd-ticket-guard"],
      [11, ""],
      [10, ""]
    ].map(([id, val]) =>
      der(0x31, der(0x30, der(6, Buffer.from([0x55, 4, Number(id)])), der(12, Buffer.from(String(val)))))
    )
  );
  const info = der(
    0x30,
    der(2, Buffer.from([0])),
    subject,
    publicKey.export({ type: "spki", format: "der" }) as Buffer,
    der(0xa0)
  );
  const algorithm = der(0x30, der(6, Buffer.from("2a8648ce3d040302", "hex")));
  const req = der(0x30, info, algorithm, der(3, Buffer.from([0]), crypto.sign("sha256", info, privateKey)));
  const b64 = req.toString("base64").match(/.{1,64}/g)?.join("\n") || "";
  const pem = `-----BEGIN CERTIFICATE REQUEST-----\n${b64}\n-----END CERTIFICATE REQUEST-----\n`;
  return {
    guardKey: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    csr: Buffer.from(pem).toString("base64")
  };
}

function qishuiGuardHeaders(credential: QishuiSession, apiPath: string): Record<string, string> {
  const key = crypto.createPrivateKey(credential.guardKey);
  const timestamp = Math.floor(Date.now() / 1000);
  const content = `ticket=${credential.ticket}&path=${QISHUI_PREFIX}${apiPath}&timestamp=${timestamp}`;
  return {
    "access-token": credential.ticket,
    "bd-ticket-guard-version": "1",
    "bd-ticket-guard-client-cert": credential.guardCert,
    "bd-ticket-guard-client-data": Buffer.from(
      JSON.stringify({
        ts_sign: credential.guardTsSign,
        req_content: "ticket,path,timestamp",
        req_sign: crypto.sign("sha256", Buffer.from(content), key).toString("base64"),
        timestamp
      })
    ).toString("base64")
  };
}

function readQishuiGuard(raw: string | null): { ticket: string; guardTsSign: string; guardCert: string } {
  if (!raw || raw.length > 65536) throw new QishuiProtocolError("invalid-response", "Invalid guard header");
  const data = JSON.parse(Buffer.from(raw, "base64").toString("utf8")) as Record<string, unknown>;
  for (const k of ["ticket", "ts_sign", "client_cert"]) {
    if (typeof data[k] !== "string" || !(data[k] as string) || (data[k] as string).length > 16384) {
      throw new QishuiProtocolError("invalid-response", "Invalid guard fields");
    }
  }
  const cert = data.client_cert as string;
  return {
    ticket: data.ticket as string,
    guardTsSign: data.ts_sign as string,
    guardCert: cert.includes("-----BEGIN") ? Buffer.from(cert).toString("base64") : cert
  };
}

function qishuiCredentialExpiry(raw: unknown): number {
  const value = Number(raw || 0);
  const expires =
    value > 1e12
      ? value
      : value > 1e9
        ? value * 1000
        : value > 0
          ? Date.now() + value * 1000
          : Date.now() + 6 * 3600000;
  return Number.isFinite(expires) && expires > Date.now() ? expires : Date.now() + 6 * 3600000;
}

function qrParams(): Record<string, string> {
  return {
    aid: "1128",
    client_key: QISHUI_CLIENT_KEY,
    scope:
      "user_info,luna.openapi.platform.interaction,luna.openapi.platform.me_tab,luna.commerce.openapi_platform.vip_info",
    state: "",
    next: "",
    jump_type: "native",
    optional_scope_check: "",
    optional_scope_uncheck: "",
    customize_params: '{"source":"pc_auth","not_skip_confirm":"true"}',
    source_from: "native",
    device_platform: "android",
    app_identity: crypto.createHash("md5").update("com.luna.music.car").digest("hex"),
    signature: "cf9024ea72d9c71813238b13ea107a3d"
  };
}

function publicTrack(raw: Record<string, unknown>): Record<string, unknown> {
  const entity = raw.entity as Record<string, unknown> | undefined;
  const media = entity?.media as Record<string, unknown> | undefined;
  const track = (raw.track_entity ||
    media?.track_entity ||
    entity?.track ||
    raw.track ||
    raw) as Record<string, unknown>;
  const base = (track.base_info as Record<string, unknown> | undefined) || {};
  const id = String(base.id || track.id || "");
  if (!id) throw new QishuiProtocolError("invalid-response", "Qishui track identity is missing");
  return {
    id,
    base_info: track.base_info,
    related_info: track.related_info,
    display_info: track.display_info,
    commerce_info: track.commerce_info
  };
}

function checkedJson(data: unknown): Record<string, unknown> {
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new QishuiProtocolError("invalid-response", "Invalid Qishui response");
  }
  const rec = data as Record<string, unknown>;
  const nested = rec.data as Record<string, unknown> | undefined;
  const code = Number(rec.err_no ?? nested?.error_code ?? 0);
  if (code) {
    throw new QishuiProtocolError(
      AUTH_CODES.has(code) ? "auth-required" : "unavailable",
      `Qishui rejected the request (${code})`,
      String(code)
    );
  }
  return rec;
}

function getSafeStorage(): {
  isEncryptionAvailable: () => boolean;
  encryptString: (plain: string) => Buffer;
  decryptString: (cipher: Buffer) => string;
} | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require("electron") as { safeStorage?: ReturnType<typeof getSafeStorage> };
    return mod?.safeStorage ?? null;
  } catch {
    return null;
  }
}

interface PendingQr {
  token: string;
  qr: string;
  expiresAt: number;
  task?: Promise<unknown>;
}

interface FeedQueueState {
  count: number;
  selectedAt: number;
}

interface CursorMark {
  cursor: string;
  previous?: CursorMark;
}

interface PlaylistCursorEntry {
  at: number;
  positions: Map<number, CursorMark>;
  collection?: unknown;
}

interface ClientTokenEntry {
  task: Promise<string>;
  replacement?: ClientTokenEntry;
}

export class QishuiService {
  private readonly storePath: string;
  private deviceId: string;
  private session: QishuiSession | null = null;
  private revision = 0;
  private tokenEntry: ClientTokenEntry | undefined;
  private pendingQr = new Map<string, PendingQr>();
  private qrGen = 0;
  private refreshingUser: Promise<QishuiUser | null> | null = null;

  private feedQueues = new Map<string, FeedQueueState>();
  private feedActiveKeys = new Map<string, string>();
  private feedTotal = 0;
  private feedGen = 0;
  private feedPending: Promise<unknown> = Promise.resolve();
  private playlistCursors = new Map<string, PlaylistCursorEntry>();
  private playlistCursorAccount = "";

  constructor(userDataDir: string) {
    fs.mkdirSync(userDataDir, { recursive: true });
    this.storePath = path.join(userDataDir, "qishui_session.json");
    const loaded = this.readDiskState();
    this.deviceId = loaded.deviceId;
    this.session = loaded.session;
  }

  private readDiskState(): { deviceId: string; session: QishuiSession | null } {
    let deviceId = "";
    let session: QishuiSession | null = null;
    if (fs.existsSync(this.storePath)) {
      try {
        const raw = JSON.parse(fs.readFileSync(this.storePath, "utf8")) as {
          deviceId?: string;
          sealed?: string;
          session?: QishuiSession;
        };
        if (isQishuiDeviceId(raw.deviceId)) deviceId = raw.deviceId;
        if (raw.sealed) {
          const ss = getSafeStorage();
          if (ss?.isEncryptionAvailable()) {
            const parsed = JSON.parse(ss.decryptString(Buffer.from(raw.sealed, "base64"))) as QishuiSession;
            if (parsed?.version === 1 && isAccountId(parsed.userId) && parsed.ticket) session = parsed;
          }
        } else if (raw.session?.version === 1 && isAccountId(raw.session.userId) && raw.session.ticket) {
          session = raw.session;
        }
      } catch {
        /* ignore corrupted store */
      }
    }
    if (!deviceId) {
      deviceId = createQishuiDeviceId();
      this.writeDiskState(deviceId, session);
    }
    return { deviceId, session };
  }

  private writeDiskState(deviceId: string, session: QishuiSession | null) {
    try {
      const payload: Record<string, unknown> = { deviceId };
      if (session) {
        const ss = getSafeStorage();
        if (ss?.isEncryptionAvailable()) {
          payload.sealed = ss.encryptString(JSON.stringify(session)).toString("base64");
        } else {
          payload.session = session;
        }
      }
      const tmp = `${this.storePath}.tmp.${process.pid}.${Date.now()}`;
      fs.writeFileSync(tmp, JSON.stringify(payload), { encoding: "utf8", mode: 0o600 });
      fs.renameSync(tmp, this.storePath);
    } catch {
      /* ignore write errors */
    }
  }

  private saveSession(next: QishuiSession) {
    this.session = { ...next, version: 1 };
    this.revision += 1;
    this.writeDiskState(this.deviceId, this.session);
  }

  private clearSession() {
    this.session = null;
    this.revision += 1;
    this.writeDiskState(this.deviceId, null);
  }

  private clearAccountCaches() {
    this.feedGen += 1;
    this.feedQueues.clear();
    this.feedActiveKeys.clear();
    this.feedTotal = 0;
    this.playlistCursors.clear();
  }

  private buildQuery(baseUrl: string, extras: Record<string, string | number> = {}, devId = this.deviceId): string {
    const params = new URLSearchParams({
      ...QISHUI_COMMON,
      device_id: devId,
      did: devId,
      iid: devId,
      vehicle_id: `qishui-${devId}`,
      _timestamp: String(Math.floor(Date.now() / 1000)),
      _nonce: String(crypto.randomBytes(2).readUInt16BE())
    });
    for (const [k, v] of Object.entries(extras)) params.set(k, String(v));
    return `${baseUrl}?${params}`;
  }

  private async http(
    url: string,
    opts: { body?: unknown; headers?: Record<string, string>; form?: boolean } = {}
  ): Promise<{ data: Record<string, unknown>; headers: Headers }> {
    let response: Response;
    try {
      const hasBody = opts.body !== undefined;
      const bodyStr = hasBody
        ? opts.form
          ? new URLSearchParams(opts.body as Record<string, string>).toString()
          : JSON.stringify(opts.body)
        : undefined;
      response = await fetch(url, {
        method: hasBody ? "POST" : "GET",
        credentials: "omit",
        redirect: "error",
        signal: AbortSignal.timeout(25000),
        headers: {
          "user-agent": QISHUI_UA,
          ...(hasBody
            ? { "content-type": opts.form ? "application/x-www-form-urlencoded" : "application/json" }
            : {}),
          ...opts.headers
        },
        ...(bodyStr !== undefined ? { body: bodyStr } : {})
      });
    } catch {
      throw new QishuiProtocolError("network", "Qishui service could not be reached");
    }
    if (!response.ok) {
      const code: QishuiErrorCode =
        response.status === 429 ? "unavailable" : response.status === 401 || response.status === 403 ? "auth-required" : "network";
      throw new QishuiProtocolError(code, `Qishui HTTP ${response.status}`);
    }
    try {
      return { data: checkedJson(await response.json()), headers: response.headers };
    } catch (err) {
      if (err instanceof QishuiProtocolError) throw err;
      throw new QishuiProtocolError("invalid-response", "Qishui response is not JSON");
    }
  }

  private acquireClientToken() {
    if (!this.tokenEntry) {
      const entry: ClientTokenEntry = {
        task: this.http(
          this.buildQuery(`https://open.qishui.com${QISHUI_PREFIX}/client/token/get/`, { trigger_type: "cold_start" })
        )
          .then(({ data }) => {
            if (typeof data.client_token !== "string" || !data.client_token) {
              throw new QishuiProtocolError("invalid-response", "Client token is missing");
            }
            return data.client_token;
          })
          .catch((err) => {
            if (this.tokenEntry === entry) this.tokenEntry = undefined;
            throw err;
          })
      };
      this.tokenEntry = entry;
    }
    return this.tokenEntry;
  }

  private async platform(
    apiPath: string,
    body: Record<string, unknown> = {},
    credential?: QishuiSession | true
  ): Promise<Record<string, unknown>> {
    let resolvedCred = credential === true ? this.session : credential;
    if (credential === true && !resolvedCred) {
      throw new QishuiProtocolError("auth-required", "Sign in to Qishui first");
    }
    const account = resolvedCred || this.session;
    const rev = this.revision;

    const send = async (headers: Record<string, string>) => {
      const { data } = await this.http(
        this.buildQuery(`https://open.douyin.com${QISHUI_PREFIX}${apiPath}`, {}, account?.deviceId),
        {
          body: { ...body, common_params: { ...(account?.userId ? { user_id: account.userId } : {}) } },
          headers
        }
      );
      if (!data.data || typeof data.data !== "object") {
        throw new QishuiProtocolError("invalid-response", "Qishui data is missing");
      }
      return data.data as Record<string, unknown>;
    };

    if (resolvedCred) {
      return send(qishuiGuardHeaders(resolvedCred, apiPath));
    }

    let token = this.acquireClientToken();
    for (let attempt = 0; ; attempt++) {
      const accessToken = await token.task;
      if (attempt && rev !== this.revision) {
        throw new QishuiProtocolError("unavailable", "Qishui account changed during request");
      }
      try {
        return await send({ "access-token": accessToken });
      } catch (err) {
        if (!(err instanceof QishuiProtocolError) || err.upstreamCode !== "28001008") throw err;
        if (this.tokenEntry === token) this.tokenEntry = undefined;
        if (attempt || !RETRYABLE_READS.has(apiPath)) throw err;
        token = this.tokenEntry || (token.replacement ||= this.acquireClientToken());
      }
    }
  }

  private async command(apiPath: string, body: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    const cred = this.session;
    if (!cred) throw new QishuiProtocolError("auth-required", "Sign in to Qishui first");
    const { data } = await this.http(
      this.buildQuery(`https://open.douyin.com${QISHUI_PREFIX}${apiPath}`, {}, cred.deviceId),
      {
        body: { ...body, common_params: { ...(cred.userId ? { user_id: cred.userId } : {}) } },
        headers: qishuiGuardHeaders(cred, apiPath)
      }
    );
    return data.data && typeof data.data === "object" ? (data.data as Record<string, unknown>) : {};
  }

  private async exchangeTicket(
    access: Record<string, unknown>,
    guard: { guardKey: string; csr?: string; guardCert?: string },
    devId: string
  ): Promise<Omit<QishuiSession, "version" | "userId" | "user">> {
    const accessCode = String(access.access_code || "");
    if (!accessCode) throw new QishuiProtocolError("invalid-response", "Access code is missing");
    const openId = String(access.open_id || access.open_uid || "");
    const response = await this.http(
      `https://open-client.douyin.com/passport/open/get_access_ticket/?${new URLSearchParams({
        aid: "1128",
        client_key: QISHUI_CLIENT_KEY,
        device_platform: "android"
      })}`,
      {
        body: { access_code: accessCode, open_id: openId },
        form: true,
        headers: {
          "bd-ticket-guard-version": "1",
          ...(guard.csr
            ? { "bd-ticket-guard-client-csr": guard.csr }
            : { "bd-ticket-guard-client-cert": guard.guardCert || "" })
        }
      }
    );
    const guardInfo = readQishuiGuard(response.headers.get("bd-ticket-guard-server-data"));
    return {
      deviceId: devId,
      guardKey: guard.guardKey,
      ...guardInfo,
      accessCode,
      openId,
      expiresAt: qishuiCredentialExpiry(access.expires_time)
    };
  }

  private async fetchMe(cred: QishuiSession): Promise<QishuiUser> {
    const res = await this.platform("/me/info/", {}, cred);
    const user = (res.my_info as Record<string, unknown> | undefined) || {};
    if (!isAccountId(user.id)) throw new QishuiProtocolError("invalid-response", "Qishui did not identify user");
    return {
      id: String(user.id),
      nickname: String(user.nickname || ""),
      avatar: user.medium_avatar_url || user.avatar_url || user.thumb_avatar_url,
      isVip: user.is_vip === true
    };
  }

  private async refreshLoginStatus(): Promise<QishuiUser | null> {
    const old = this.session;
    if (!old) return null;
    const rev = this.revision;
    const signOut = () => {
      if (rev !== this.revision) return;
      this.clearSession();
      this.clearAccountCaches();
    };
    try {
      let candidate = old;
      if (old.expiresAt < Date.now() + 3600000) {
        const res = await this.http(
          this.buildQuery(`https://open.qishui.com${QISHUI_PREFIX}/access/code/refresh/`, { access_code: old.accessCode }, old.deviceId)
        );
        const access = (res.data.data || res.data) as Record<string, unknown>;
        const nextCred = await this.exchangeTicket(
          { ...access, open_id: access.open_id || access.open_uid || old.openId },
          old,
          old.deviceId
        );
        candidate = { ...old, ...nextCred };
      }
      const user = await this.fetchMe(candidate);
      if (user.id !== old.userId) {
        signOut();
        throw new QishuiProtocolError("auth-required", "Qishui account identity changed");
      }
      if (rev !== this.revision) return null;
      this.saveSession({ ...candidate, userId: user.id, user });
      return user;
    } catch (err) {
      if (err instanceof QishuiProtocolError && err.code === "auth-required" && err.upstreamCode) {
        signOut();
      }
      throw err;
    }
  }

  private trustedMediaUrl(raw: unknown): string | null {
    if (typeof raw !== "string" || !raw) return null;
    try {
      const url = new URL(raw);
      if (
        url.protocol !== "https:" ||
        url.username ||
        url.password ||
        (url.port && url.port !== "443") ||
        !isTrustedQishuiHost(url.hostname, QISHUI_MEDIA_HOSTS)
      ) {
        return null;
      }
      return url.href;
    } catch {
      return null;
    }
  }

  private async resolveTrackAudio(track: Record<string, unknown>, requestedQuality = "standard") {
    const player = track.player_info as Record<string, unknown> | undefined;
    if (!player) throw new QishuiProtocolError("not-playable", "Qishui returned no player information");

    const levels: Record<string, "standard" | "high" | "lossless" | "hires"> = {
      medium: "standard",
      higher: "high",
      highest: "high",
      lossless: "lossless",
      hi_res: "hires"
    };
    const rank = (v: string) => ["standard", "high", "lossless", "hires"].indexOf(v);
    const isEnc = (item: Record<string, unknown>) => {
      const ei = item.encrypt_info as Record<string, unknown> | undefined;
      return Boolean(ei?.encrypt || ei?.spade_a || item.PlayAuth || Number(item.Encrypt || 0));
    };

    for (const variant of ["full", "preview"] as const) {
      const variantObj = player[variant] as Record<string, unknown> | undefined;
      const info = variantObj?.video_model_info as Record<string, unknown> | undefined;
      if (!info) continue;

      const candidates: Array<{ url: string; quality: string; bitrate: number }> = [];
      const add = (rawUrl: unknown, q: unknown, bitrate: unknown) => {
        const u = this.trustedMediaUrl(rawUrl);
        if (u) {
          candidates.push({ url: u, quality: levels[String(q || "")] || "standard", bitrate: Number(bitrate || 0) });
        }
      };

      if (info.video_model) {
        const model =
          typeof info.video_model === "string"
            ? (JSON.parse(info.video_model) as Record<string, unknown>)
            : (info.video_model as Record<string, unknown>);
        const list = Array.isArray(model?.video_list) ? (model.video_list as Array<Record<string, unknown>>) : [];
        for (const item of list) {
          if (isEnc(item) || !item.main_url) continue;
          const meta = item.video_meta as Record<string, unknown> | undefined;
          add(item.main_url, meta?.quality, meta?.bitrate);
        }
      }

      if (!candidates.length && info.url_player_info) {
        const infoUrl = this.trustedMediaUrl(info.url_player_info);
        if (infoUrl) {
          const { data } = await this.http(infoUrl);
          const list =
            (data.Result as Record<string, unknown> | undefined)?.Data &&
            ((data.Result as Record<string, unknown>).Data as Record<string, unknown>).PlayInfoList;
          const fallbackList =
            list || (data.data as Record<string, unknown> | undefined)?.PlayInfoList || data.PlayInfoList;
          if (Array.isArray(fallbackList)) {
            for (const item of fallbackList as Array<Record<string, unknown>>) {
              if (isEnc(item) || !item.MainPlayUrl) continue;
              add(item.MainPlayUrl, item.Quality, item.Bitrate);
            }
          }
        }
      }

      if (!candidates.length) continue;

      const allowed = candidates.filter((c) => rank(c.quality) <= rank(requestedQuality));
      const picked = (allowed.length ? allowed : candidates).sort(
        (a, b) => rank(b.quality) - rank(a.quality) || b.bitrate - a.bitrate
      )[0];
      const clipStartMs = Number((variantObj?.duration as Record<string, unknown> | undefined)?.start_ms);
      const exp = Number(info.expire_at);
      return {
        url: picked.url,
        quality: picked.quality,
        fetchedAt: Date.now(),
        ...(exp > Date.now() / 1000 ? { expiresAt: exp * 1000 } : {}),
        preview: variant === "preview",
        ...(variant === "preview" && Number.isFinite(clipStartMs) && clipStartMs > 0 ? { clipStartMs } : {})
      };
    }

    throw new QishuiProtocolError("unsupported", "Qishui returned protected audio only");
  }

  private async fetchTrack(id: string): Promise<Record<string, unknown>> {
    const data = await this.platform("/media/mget/", { media_list: [{ id, type: "track" }], card_context: {} });
    const list = Array.isArray(data.media_list) ? (data.media_list as Array<Record<string, unknown>>) : null;
    if (!list) throw new QishuiProtocolError("invalid-response", "Qishui media_list is missing");
    const hit = list.find((item) => {
      const t = item.track_entity as Record<string, unknown> | undefined;
      const b = t?.base_info as Record<string, unknown> | undefined;
      return String(item.media_id || b?.id || "") === id;
    });
    if (!hit?.track_entity) throw new QishuiProtocolError("not-playable", "Qishui did not return the track");
    return hit.track_entity as Record<string, unknown>;
  }

  private async search(query: string, type: "track" | "playlist", limit: number, offset: number) {
    if (!query) return { items: [], hasMore: false, nextOffset: offset };
    const items: unknown[] = [];
    const searchId = crypto.randomUUID();
    let cursor = offset;
    let more = false;
    while (items.length < limit) {
      const data = await this.platform("/search/", {
        q: query,
        cursor: String(cursor),
        search_id: searchId,
        from_search_id: searchId,
        search_method: "input",
        search_type: type,
        search_scene: "normal",
        scene_name: "search",
        ab_param: "",
        last_viewed_media: {}
      });
      const groups = Array.isArray(data.result_groups) ? (data.result_groups as Array<Record<string, unknown>>) : [];
      const group = groups.find((g) => g.id === `${type}s`) || groups[0];
      if (!group) break;
      const batch = (Array.isArray(group.data) ? (group.data as Array<Record<string, unknown>>) : [])
        .map((row) => (row.entity as Record<string, unknown> | undefined)?.[type])
        .filter(Boolean);
      const remaining = limit - items.length;
      items.push(...batch.slice(0, remaining));
      more = batch.length > remaining || group.has_more === true;
      if (!batch.length || !more || items.length === limit) break;
      const next = Number(group.next_cursor);
      if (!Number.isSafeInteger(next) || next <= cursor) break;
      cursor = next;
    }
    return {
      items: type === "track" ? items.map((x) => publicTrack(x as Record<string, unknown>)) : items,
      hasMore: more && items.length > 0,
      nextOffset: offset + items.length
    };
  }

  private getPlaylistMark(id: string, ownerId: string): PlaylistCursorEntry {
    const user = this.session?.userId || "";
    if (user !== this.playlistCursorAccount) {
      this.playlistCursors.clear();
      this.playlistCursorAccount = user;
    }
    const key = `${id}:${ownerId}`;
    let entry = this.playlistCursors.get(key);
    if (entry && Date.now() - entry.at > 5 * 60_000) entry = undefined;
    this.playlistCursors.delete(key);
    entry ||= { at: Date.now(), positions: new Map() };
    this.playlistCursors.set(key, entry);
    while (this.playlistCursors.size > 32) {
      const oldest = this.playlistCursors.keys().next().value;
      if (oldest) this.playlistCursors.delete(oldest);
      else break;
    }
    return entry;
  }

  private async playlistPage(id: string, ownerId: string, limit: number, offset: number) {
    const marks = this.getPlaylistMark(id, ownerId);
    let lineage: CursorMark = { cursor: "0" };
    let consumed = 0;
    for (const [pos, mark] of marks.positions) {
      if (pos <= offset && pos > consumed) {
        consumed = pos;
        lineage = mark;
      }
    }
    let cursor = lineage.cursor;
    const seen = new Set<string>();
    for (let anc: CursorMark | undefined = lineage; anc; anc = anc.previous) seen.add(anc.cursor);

    const items: unknown[] = [];
    let collection: unknown = consumed ? marks.collection : undefined;
    let hasMore = false;
    let pages = 0;

    while (items.length < limit && pages < 500) {
      pages++;
      seen.add(cursor);
      const data = await this.platform("/playlist/detail/", {
        playlist_id: id,
        owner_id: ownerId || "",
        count: 100,
        cursor,
        type: null
      });
      collection ||= data.playlist;
      if (cursor === "0") marks.collection = data.playlist;
      const batch = Array.isArray(data.media_entities) ? (data.media_entities as Array<Record<string, unknown>>) : [];
      const start = Math.max(0, offset - consumed);
      const remaining = limit - items.length;
      items.push(...batch.slice(start, start + remaining).map(publicTrack));
      consumed += batch.length;
      const next = String(data.next_cursor ?? "");
      const upstreamMore = data.has_more === true;
      const unused = consumed > offset + items.length;
      hasMore = unused || upstreamMore;
      if (upstreamMore && seen.has(next)) break;
      if (upstreamMore && batch.length && next) {
        lineage = { cursor: next, previous: lineage };
        marks.positions.set(consumed, lineage);
      }
      if (!upstreamMore || items.length === limit || !batch.length || !next) break;
      cursor = next;
    }

    return { items, collection, hasMore: hasMore && items.length > 0, nextOffset: offset + items.length };
  }

  private async fetchUserPlaylists(limit: number, offset: number) {
    const items: Array<Record<string, unknown>> = [];
    for (const [apiPath, field, owned] of [
      ["/me/playlist/", "playlists", true],
      ["/me/collection/mixed/", "mixed_collections", false]
    ] as const) {
      let cursor = "";
      const seen = new Set<string>();
      for (let p = 0; p < 500; p++) {
        seen.add(cursor);
        const data = await this.platform(apiPath, { count: 100, cursor, item_types: ["playlist"] }, true);
        const rows = (data[field] ?? (apiPath === "/me/playlist/" ? data.playlist_list : undefined)) as
          | Array<Record<string, unknown>>
          | undefined;
        for (const row of Array.isArray(rows) ? rows : []) {
          const pl = (row.playlist as Record<string, unknown> | undefined) || row;
          const base = pl.base_info as Record<string, unknown> | undefined;
          if (base?.id) items.push({ ...pl, isOwned: owned });
        }
        if (!data.has_more) break;
        const next = String(data.next_cursor ?? "");
        if (!next || seen.has(next) || !rows?.length) break;
        cursor = next;
      }
    }
    const unique = [
      ...new Map(items.map((it) => [String((it.base_info as Record<string, unknown>).id), it])).values()
    ];
    return {
      items: unique.slice(offset, offset + limit),
      total: unique.length,
      nextOffset: offset + Math.min(limit, Math.max(0, unique.length - offset)),
      hasMore: offset + limit < unique.length
    };
  }

  private async fetchLikedSongs() {
    let cursor = "";
    const seen = new Set<string>();
    let likedPlaylist: { id: string; ownerId: string } | null = null;
    for (let i = 0; i < 20; i++) {
      seen.add(cursor);
      const data = await this.platform("/me/playlist/", { count: 100, cursor }, true);
      const rows = (data.playlists || data.playlist_list || []) as Array<Record<string, unknown>>;
      for (const row of rows) {
        const pl = (row?.playlist as Record<string, unknown> | undefined) || row || {};
        const base = (pl.base_info as Record<string, unknown> | undefined) || {};
        if (Number(base.type) === 1 && base.id) {
          likedPlaylist = { id: String(base.id), ownerId: String(base.owner_id || "") };
          break;
        }
      }
      if (likedPlaylist || data.has_more !== true) break;
      const next = String(data.next_cursor ?? "");
      if (!next || seen.has(next)) break;
      cursor = next;
    }
    if (!likedPlaylist) throw new QishuiProtocolError("invalid-response", "Qishui liked playlist not found");

    const ids = new Set<string>();
    cursor = "";
    seen.clear();
    let whole = false;
    for (let count = 0; count < 500; count++) {
      seen.add(cursor);
      const data = await this.platform("/playlist/detail/", {
        playlist_id: likedPlaylist.id,
        owner_id: likedPlaylist.ownerId,
        count: 100,
        cursor,
        type: 1
      });
      const media = (data.media_entities || data.media_list || []) as Array<Record<string, unknown>>;
      for (const item of media) {
        ids.add(String(publicTrack(item).id));
      }
      if (data.has_more !== true) {
        whole = true;
        break;
      }
      const next = String(data.next_cursor ?? "");
      if (!next || seen.has(next)) break;
      cursor = next;
    }
    return { ids: [...ids], whole, total: ids.size };
  }

  public async request(operation: string, raw: Record<string, unknown> = {}): Promise<QishuiBridgeResult> {
    try {
      const limit = Math.min(Math.max(1, Number(raw.limit ?? 30) || 30), 100);
      const offset = Math.max(0, Number(raw.offset ?? 0) || 0);

      let data: unknown;
      switch (operation as QishuiOperation) {
        case "login_qr_key": {
          const mine = ++this.qrGen;
          for (const [k, v] of this.pendingQr) if (v.expiresAt <= Date.now()) this.pendingQr.delete(k);
          this.pendingQr.clear();
          const res = await this.http(`https://open.douyin.com/oauth/get_qrcode/?${new URLSearchParams(qrParams())}`);
          const qrData = res.data.data as Record<string, unknown> | undefined;
          if (!qrData?.token || !qrData?.qrcode) throw new QishuiProtocolError("invalid-response", "QR code missing");
          if (mine !== this.qrGen) throw new QishuiProtocolError("unavailable", "Sign-in cancelled");
          const key = crypto.randomBytes(16).toString("hex");
          this.pendingQr.set(key, {
            token: String(qrData.token),
            qr: `data:image/png;base64,${String(qrData.qrcode)}`,
            expiresAt: Date.now() + 300_000
          });
          data = { key };
          break;
        }
        case "login_qr_create": {
          const entry = this.pendingQr.get(String(raw.key || ""));
          if (!entry || entry.expiresAt <= Date.now()) throw new QishuiProtocolError("unavailable", "QR session expired");
          data = { imageUrl: entry.qr };
          break;
        }
        case "login_qr_check": {
          const key = String(raw.key || "");
          const entry = this.pendingQr.get(key);
          if (!entry || entry.expiresAt <= Date.now()) {
            data = { state: "expired" };
            break;
          }
          if (!entry.task) {
            const rev = this.revision;
            entry.task = (async () => {
              const res = await this.http(
                `https://open.douyin.com/oauth/check_qrcode/?${new URLSearchParams({
                  ...qrParams(),
                  token: entry.token,
                  timestamp: String(Date.now())
                })}`
              );
              const q = res.data.data as Record<string, unknown> | undefined;
              const status = String(q?.status || "");
              if (status !== "confirmed") {
                if (status === "expired" || status === "refused") this.pendingQr.delete(key);
                return status === "refused"
                  ? { state: "error", failure: { case: "refused" } }
                  : { state: status === "new" ? "waiting" : status };
              }
              const code = String(q?.code || q?.auth_code || "");
              if (!code) throw new QishuiProtocolError("invalid-response", "Authorization code missing");
              const accessRes = await this.http(
                this.buildQuery(`https://open.qishui.com${QISHUI_PREFIX}/access/code/get/`, { auth_code: code })
              );
              const access = (accessRes.data.data || accessRes.data) as Record<string, unknown>;
              const guard = createQishuiGuard();
              const ticketInfo = await this.exchangeTicket(access, guard, this.deviceId);
              const provisional: QishuiSession = {
                version: 1,
                ...ticketInfo,
                userId: "",
                user: { id: "", nickname: "", isVip: false }
              };
              const user = await this.fetchMe(provisional);
              if (this.pendingQr.get(key) !== entry || this.revision !== rev) return { state: "expired" };
              this.saveSession({ ...provisional, userId: user.id, user });
              this.pendingQr.delete(key);
              this.clearAccountCaches();
              return { state: "confirmed" };
            })().finally(() => {
              entry.task = undefined;
            });
          }
          data = await entry.task;
          break;
        }
        case "login_qr_cancel":
          this.pendingQr.delete(String(raw.key || ""));
          data = null;
          break;
        case "login_status":
          if (!this.refreshingUser) {
            this.refreshingUser = this.refreshLoginStatus().finally(() => {
              this.refreshingUser = null;
            });
          }
          data = await this.refreshingUser;
          break;
        case "logout":
          this.qrGen += 1;
          this.pendingQr.clear();
          this.clearSession();
          this.clearAccountCaches();
          data = null;
          break;
        case "search":
          data = await this.search(String(raw.query || "").trim(), "track", limit, offset);
          break;
        case "search_playlists":
          data = await this.search(String(raw.query || "").trim(), "playlist", limit, offset);
          break;
        case "song_detail":
          data = publicTrack(await this.fetchTrack(mediaIdOf(raw.id)));
          break;
        case "lyrics": {
          const tr = await this.fetchTrack(mediaIdOf(raw.id));
          data = (tr.display_info as Record<string, unknown> | undefined)?.lyric_info || {};
          break;
        }
        case "audio": {
          const quality = typeof raw.quality === "string" ? raw.quality : "standard";
          data = await this.resolveTrackAudio(await this.fetchTrack(mediaIdOf(raw.id)), quality);
          break;
        }
        case "playlist_detail":
        case "playlist_tracks": {
          const pageRes = await this.playlistPage(
            mediaIdOf(raw.id),
            typeof raw.ownerId === "string" ? raw.ownerId : "",
            limit,
            offset
          );
          data = operation === "playlist_detail" ? pageRes.collection || null : pageRes;
          break;
        }
        case "user_playlists":
          data = await this.fetchUserPlaylists(limit, offset);
          break;
        case "artist_detail": {
          const res = await this.platform("/artist/detail/", { artist_id: mediaIdOf(raw.id) });
          data = res.artist_info;
          break;
        }
        case "artist_songs": {
          const res = await this.platform("/artist/tracks/", {
            artist_id: mediaIdOf(raw.id),
            count: 50,
            cursor: "0"
          });
          const tracks = (Array.isArray(res.tracks) ? res.tracks : []).map((t) =>
            publicTrack(t as Record<string, unknown>)
          );
          data = {
            items: tracks.slice(offset, offset + limit),
            total: tracks.length,
            nextOffset: Math.min(offset + limit, tracks.length),
            hasMore: offset + limit < tracks.length
          };
          break;
        }
        case "feed_modes": {
          const res = await this.platform("/feed/mode/");
          const blocks = Array.isArray(res.feed_mode_block)
            ? (res.feed_mode_block as Array<Record<string, unknown>>)
            : [];
          data = blocks.flatMap((block) =>
            (Array.isArray(block.feed_mode) ? (block.feed_mode as Array<Record<string, unknown>>) : []).flatMap(
              (item) => {
                const mode = (item.entity as Record<string, unknown> | undefined)?.feed_mode as
                  | Record<string, unknown>
                  | undefined;
                const id = (mode?.scene_mode as Record<string, unknown> | undefined)?.scene_mode_id;
                return id == null
                  ? []
                  : [{ id: String(id), name: String(mode?.text || ""), group: String(block.title || ""), coverUrl: mode?.url_info }];
              }
            )
          );
          break;
        }
        case "feed": {
          const mine = this.feedGen;
          const runFeed = async () => {
            if (mine !== this.feedGen) throw new QishuiProtocolError("unavailable", "Qishui account changed");
            const scene = raw.scene != null ? String(raw.scene) : undefined;
            const preference = typeof raw.preference === "string" ? raw.preference : undefined;
            const queue = raw.queue === "explore" ? "explore" : "fm";
            const key = `${queue}:${scene ?? preference ?? "default"}`;
            if (this.feedQueues.size > 100) this.feedQueues.clear();
            const prev = this.feedQueues.get(key);
            const state: FeedQueueState =
              raw.first === true || !prev || this.feedActiveKeys.get(queue) !== key
                ? { count: 0, selectedAt: Date.now() }
                : prev;
            const res = await this.platform("/feed/song-tab/", {
              played_media: [],
              is_first_request: state.count === 0,
              with_client_cache: state.count !== 0,
              is_did_first_request: false,
              count: limit,
              feed_preference: {
                scene_mode_id: scene == null ? null : Number(scene),
                scene_mode_select_time: scene == null ? null : state.selectedAt,
                preference_mode: preference || null,
                total_request_count: ++this.feedTotal,
                preference_mode_request_count: state.count + 1,
                current_mode_request_count: state.count + 1
              }
            });
            const rawItems = Array.isArray(res.items) ? (res.items as Array<Record<string, unknown>>) : [];
            if (mine !== this.feedGen) throw new QishuiProtocolError("unavailable", "Qishui account changed");
            this.feedActiveKeys.set(queue, key);
            state.count += 1;
            this.feedQueues.set(key, state);
            return {
              items: rawItems.filter((it) => !it.type || it.type === "track").map(publicTrack),
              hasMore: res.has_more === true
            };
          };
          const out = this.feedPending.then(runFeed, runFeed);
          this.feedPending = out.catch(() => {});
          data = await out;
          break;
        }
        case "liked_songs":
          data = await this.fetchLikedSongs();
          break;
        case "like_song": {
          const trackId = mediaIdOf(raw.id);
          if (raw.liked) {
            await this.command("/media/collect/", {
              media: [{ id: trackId, type: "track" }],
              scene: "",
              collect_action: 1
            });
          } else {
            await this.command("/media/cancel/collect/", { media: [{ id: trackId, type: "track" }] });
          }
          data = null;
          break;
        }
        case "dislike_song": {
          const trackId = mediaIdOf(raw.id);
          await this.command("/dislike/", {
            item_id: trackId,
            author_ids: [],
            dislike_item_type: "track",
            action_type: raw.disliked ? 0 : 1
          });
          data = null;
          break;
        }
        case "recent_played": {
          const collected: unknown[] = [];
          let cursor = "";
          let consumed = 0;
          let hasMore = false;
          for (let i = 0; i < 50; i++) {
            const res = await this.platform("/me/recent-played/", { count: 100, cursor, media_type: "track", scene: "me_tab" }, true);
            const rows = Array.isArray(res.media) ? (res.media as Array<Record<string, unknown>>) : [];
            for (const row of rows) {
              const media = row.media as Record<string, unknown> | undefined;
              if (!media?.track_entity) continue;
              const tr = publicTrack(media);
              if (consumed >= offset && collected.length < limit) collected.push(tr);
              consumed++;
            }
            const upMore = res.has_more === true;
            hasMore = consumed > offset + collected.length || upMore;
            if (!upMore || collected.length >= limit) break;
            const next = String(res.next_cursor ?? "");
            if (!next || next === cursor) break;
            cursor = next;
          }
          data = { items: collected, hasMore: hasMore && collected.length > 0, nextOffset: offset + collected.length };
          break;
        }
        case "check_tracks": {
          const ids = Array.isArray(raw.ids) ? [...new Set(raw.ids.map(mediaIdOf))].slice(0, 100) : [];
          const res = await this.platform("/media/mcheck/", {
            media_list: ids.map((id) => ({ id, type: "track" }))
          });
          const rows = Array.isArray(res.media_status_list)
            ? (res.media_status_list as Array<Record<string, unknown>>)
            : [];
          data = {
            statuses: rows.map((row) => ({
              id: String(row.id ?? ""),
              riskResult: Number((row.risk_info as Record<string, unknown> | undefined)?.risk_result ?? -1),
              status: Number((row.risk_info as Record<string, unknown> | undefined)?.status ?? 0)
            }))
          };
          break;
        }
        default:
          throw new QishuiProtocolError("unsupported", `Unsupported Qishui operation: ${operation}`);
      }

      return { ok: true, data };
    } catch (err) {
      if (err instanceof QishuiProtocolError) {
        return {
          ok: false,
          error: {
            code: err.code,
            message: err.message,
            ...(err.upstreamCode ? { upstreamCode: err.upstreamCode } : {}),
            ...(err.stage ? { stage: err.stage } : {})
          }
        };
      }
      return {
        ok: false,
        error: { code: "invalid-response", message: err instanceof Error ? err.message : "Qishui request failed" }
      };
    }
  }
}
