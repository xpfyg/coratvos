import fs from "node:fs";
import path from "node:path";
import { maskApiKey } from "./aiConfig";

export type TTSProvider = "off" | "cloud" | "mimo" | "doubao";

export interface StoredCompanionConfig {
  /** 伴侣总开关（光灵形象 + 主动互动） */
  enabled: boolean;
  /** 桌面选片犹豫、每日问候等空隙时刻主动搭话 */
  proactive: boolean;
  /** 播放暂停凝视时的轻提示 */
  pausePeek: boolean;
  /** 陪看模式：播放中定时看画面接一句 */
  watchAlong: boolean;
  watchAlongIntervalMin: number;
  /** 语音播报 */
  ttsProvider: TTSProvider;
  /** Cora 回答也用语音读出 */
  speakReplies: boolean;
  cloud: { baseURL: string; apiKey: string; voice: string };
  mimo: { baseURL: string; apiKey: string; model: string; voice: string; style: string };
  doubao: { appId: string; accessToken: string; cluster: string; voiceType: string; speedRatio: number };
}

export interface PublicCompanionConfig {
  enabled: boolean;
  proactive: boolean;
  pausePeek: boolean;
  watchAlong: boolean;
  watchAlongIntervalMin: number;
  ttsProvider: TTSProvider;
  speakReplies: boolean;
  cloud: { baseURL: string; voice: string; hasApiKey: boolean; maskedApiKey: string };
  mimo: { baseURL: string; model: string; voice: string; style: string; hasApiKey: boolean; maskedApiKey: string };
  doubao: {
    appId: string;
    cluster: string;
    voiceType: string;
    speedRatio: number;
    hasAccessToken: boolean;
    maskedAccessToken: string;
  };
}

const DEFAULTS: StoredCompanionConfig = {
  enabled: true,
  proactive: true,
  pausePeek: true,
  watchAlong: false,
  watchAlongIntervalMin: 6,
  ttsProvider: "off",
  speakReplies: true,
  cloud: {
    baseURL: "",
    apiKey: "",
    voice: ""
  },
  mimo: {
    baseURL: "https://api.xiaomimimo.com/v1",
    apiKey: "",
    model: "mimo-v2.5-tts",
    voice: "冰糖",
    style: "像坐在沙发旁的朋友，轻松、温柔、带一点俏皮，语速自然"
  },
  doubao: {
    appId: "",
    accessToken: "",
    cluster: "volcano_tts",
    voiceType: "zh_female_shuangkuaisisi_moon_bigtts",
    speedRatio: 1.0
  }
};

const str = (v: unknown, fallback: string) => (typeof v === "string" ? v.trim() : fallback);
const bool = (v: unknown, fallback: boolean) => (typeof v === "boolean" ? v : fallback);

export class CompanionConfigStore {
  private readonly filePath: string;
  private config: StoredCompanionConfig;

  constructor(userDataDir: string) {
    fs.mkdirSync(userDataDir, { recursive: true });
    this.filePath = path.join(userDataDir, "companion_config.json");
    let parsed: Partial<StoredCompanionConfig> = {};
    if (fs.existsSync(this.filePath)) {
      try {
        parsed = JSON.parse(fs.readFileSync(this.filePath, "utf8")) as Partial<StoredCompanionConfig>;
      } catch {
        parsed = {};
      }
    }
    const envMimoKey = (process.env.MIMO_API_KEY || process.env.MIMO_TTS_API_KEY || "").trim();
    const envDoubaoId = (process.env.DOUBAO_TTS_APPID || "").trim();
    const envDoubaoToken = (process.env.DOUBAO_TTS_TOKEN || "").trim();
    const envTtsProvider = (process.env.CORA_TTS_PROVIDER || "").trim();
    const defaultTtsProvider: TTSProvider =
      envTtsProvider === "cloud" || envTtsProvider === "mimo" || envTtsProvider === "doubao" || envTtsProvider === "off"
        ? envTtsProvider
        : envMimoKey
          ? "mimo"
          : envDoubaoId && envDoubaoToken
            ? "doubao"
            : DEFAULTS.ttsProvider;
    this.config = this.merge(
      {
        ...DEFAULTS,
        ttsProvider: defaultTtsProvider,
        mimo: {
          ...DEFAULTS.mimo,
          baseURL: (process.env.MIMO_BASE_URL || DEFAULTS.mimo.baseURL).trim(),
          apiKey: envMimoKey,
          model: (process.env.MIMO_TTS_MODEL || DEFAULTS.mimo.model).trim(),
          voice: (process.env.MIMO_TTS_VOICE || DEFAULTS.mimo.voice).trim()
        },
        doubao: {
          ...DEFAULTS.doubao,
          appId: envDoubaoId,
          accessToken: envDoubaoToken
        }
      },
      parsed as Record<string, unknown>
    );
  }

  private merge(base: StoredCompanionConfig, patch: Record<string, unknown>): StoredCompanionConfig {
    const cloudPatch = (patch.cloud && typeof patch.cloud === "object" ? patch.cloud : {}) as Record<string, unknown>;
    const mimoPatch = (patch.mimo && typeof patch.mimo === "object" ? patch.mimo : {}) as Record<string, unknown>;
    const doubaoPatch = (patch.doubao && typeof patch.doubao === "object" ? patch.doubao : {}) as Record<string, unknown>;
    const provider: TTSProvider =
      patch.ttsProvider === "cloud" ||
      patch.ttsProvider === "mimo" ||
      patch.ttsProvider === "doubao" ||
      patch.ttsProvider === "off"
        ? patch.ttsProvider
        : base.ttsProvider;
    const interval = Number(patch.watchAlongIntervalMin);
    const speed = Number(doubaoPatch.speedRatio);
    return {
      enabled: bool(patch.enabled, base.enabled),
      proactive: bool(patch.proactive, base.proactive),
      pausePeek: bool(patch.pausePeek, base.pausePeek),
      watchAlong: bool(patch.watchAlong, base.watchAlong),
      watchAlongIntervalMin: Number.isFinite(interval) && interval > 0 ? Math.max(2, Math.min(30, Math.round(interval))) : base.watchAlongIntervalMin,
      ttsProvider: provider,
      speakReplies: bool(patch.speakReplies, base.speakReplies),
      cloud: {
        baseURL: str(cloudPatch.baseURL, base.cloud.baseURL),
        apiKey:
          typeof cloudPatch.apiKey === "string" && cloudPatch.apiKey.trim()
            ? cloudPatch.apiKey.trim()
            : cloudPatch.apiKey === null
              ? ""
              : base.cloud.apiKey,
        voice: typeof cloudPatch.voice === "string" ? cloudPatch.voice.trim() : base.cloud.voice
      },
      mimo: {
        baseURL: str(mimoPatch.baseURL, base.mimo.baseURL) || base.mimo.baseURL,
        // 空字符串表示保留现有密钥（与 AI Key 行为一致），传 null 才清空
        apiKey: typeof mimoPatch.apiKey === "string" && mimoPatch.apiKey.trim() ? mimoPatch.apiKey.trim() : mimoPatch.apiKey === null ? "" : base.mimo.apiKey,
        model: str(mimoPatch.model, base.mimo.model) || base.mimo.model,
        voice: str(mimoPatch.voice, base.mimo.voice) || base.mimo.voice,
        style: typeof mimoPatch.style === "string" ? mimoPatch.style : base.mimo.style
      },
      doubao: {
        appId: str(doubaoPatch.appId, base.doubao.appId),
        accessToken:
          typeof doubaoPatch.accessToken === "string" && doubaoPatch.accessToken.trim()
            ? doubaoPatch.accessToken.trim()
            : doubaoPatch.accessToken === null
              ? ""
              : base.doubao.accessToken,
        cluster: str(doubaoPatch.cluster, base.doubao.cluster) || base.doubao.cluster,
        voiceType: str(doubaoPatch.voiceType, base.doubao.voiceType) || base.doubao.voiceType,
        speedRatio: Number.isFinite(speed) && speed > 0 ? Math.max(0.5, Math.min(2, speed)) : base.doubao.speedRatio
      }
    };
  }

  public getRaw(): StoredCompanionConfig {
    return JSON.parse(JSON.stringify(this.config)) as StoredCompanionConfig;
  }

  public getPublic(): PublicCompanionConfig {
    const c = this.config;
    return {
      enabled: c.enabled,
      proactive: c.proactive,
      pausePeek: c.pausePeek,
      watchAlong: c.watchAlong,
      watchAlongIntervalMin: c.watchAlongIntervalMin,
      ttsProvider: c.ttsProvider,
      speakReplies: c.speakReplies,
      cloud: {
        baseURL: c.cloud.baseURL,
        voice: c.cloud.voice,
        hasApiKey: !!c.cloud.apiKey,
        maskedApiKey: maskApiKey(c.cloud.apiKey)
      },
      mimo: {
        baseURL: c.mimo.baseURL,
        model: c.mimo.model,
        voice: c.mimo.voice,
        style: c.mimo.style,
        hasApiKey: !!c.mimo.apiKey,
        maskedApiKey: maskApiKey(c.mimo.apiKey)
      },
      doubao: {
        appId: c.doubao.appId,
        cluster: c.doubao.cluster,
        voiceType: c.doubao.voiceType,
        speedRatio: c.doubao.speedRatio,
        hasAccessToken: !!c.doubao.accessToken,
        maskedAccessToken: maskApiKey(c.doubao.accessToken)
      }
    };
  }

  public update(patch: Record<string, unknown>): PublicCompanionConfig {
    this.config = this.merge(this.config, patch);
    try {
      fs.writeFileSync(this.filePath, JSON.stringify(this.config, null, 2), "utf8");
    } catch {
      /* ignore */
    }
    return this.getPublic();
  }
}
