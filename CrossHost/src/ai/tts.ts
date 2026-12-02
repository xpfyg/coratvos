import crypto from "node:crypto";
import { hostFetch } from "../system/runtimeEnv";
import type { StoredCompanionConfig, TTSProvider } from "./companionConfig";

export interface TTSResult {
  ok: boolean;
  provider?: TTSProvider;
  mimeType?: string;
  base64?: string;
  error?: string;
  skipped?: boolean;
}

/** 语气提示：由伴侣情绪映射到语音大模型的风格指令 */
const MOOD_STYLE: Record<string, string> = {
  happy: "开心、轻快，带一点笑意",
  curious: "好奇、俏皮，语尾微微上扬",
  sleepy: "慵懒、轻声，像快睡着了",
  surprised: "惊喜，但音量克制",
  thinking: "认真、平稳",
  peek: "轻声细语，像怕打扰对方"
};

function cleanForSpeech(text: string): string {
  return text
    .replace(/`{1,3}[^`]*`{1,3}/g, "")
    .replace(/[*_#>]/g, "")
    .replace(/https?:\/\/\S+/g, "链接")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 300);
}

/** Cora Cloud 高可用语音合成网关（支持云端多厂商自动切换与熔断） */
async function synthCloud(cfg: StoredCompanionConfig["cloud"], text: string, mood?: string): Promise<TTSResult> {
  if (!cfg.baseURL || !cfg.apiKey) {
    return { ok: false, provider: "cloud", error: "未连接 Cora Cloud 云端语音网关" };
  }
  const base = cfg.baseURL.replace(/\/+$/, "");
  const url = base.endsWith("/tts") ? base : `${base}/tts`;
  const res = await hostFetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${cfg.apiKey}`
    },
    body: JSON.stringify({
      text,
      mood,
      ...(cfg.voice ? { voice: cfg.voice } : {})
    }),
    signal: AbortSignal.timeout(20_000)
  });
  const json = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    mimeType?: string;
    base64?: string;
    error?: { message?: string } | string;
  };
  if (!res.ok || !json.ok || !json.base64) {
    const errMsg =
      typeof json.error === "string" ? json.error : json.error?.message || `HTTP ${res.status}`;
    return { ok: false, provider: "cloud", error: `Cora Cloud TTS 失败: ${errMsg}` };
  }
  return {
    ok: true,
    provider: "cloud",
    mimeType: json.mimeType || "audio/mpeg",
    base64: json.base64
  };
}

/**
 * 小米 MiMo-TTS（OpenAI Chat Completions 兼容格式）
 * 目标文本放在 assistant 消息里，user 消息用于风格指令
 */
async function synthMimo(cfg: StoredCompanionConfig["mimo"], text: string, mood?: string): Promise<TTSResult> {
  if (!cfg.apiKey) return { ok: false, provider: "mimo", error: "未配置 MiMo API Key" };
  const base = cfg.baseURL.replace(/\/+$/, "");
  const url = base.endsWith("/chat/completions") ? base : `${base}/chat/completions`;
  const style = [cfg.style, mood ? MOOD_STYLE[mood] : ""].filter(Boolean).join("；");
  const messages: Array<Record<string, string>> = [];
  if (style) messages.push({ role: "user", content: style });
  messages.push({ role: "assistant", content: text });

  const res = await hostFetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "api-key": cfg.apiKey,
      Authorization: `Bearer ${cfg.apiKey}`
    },
    body: JSON.stringify({
      model: cfg.model || "mimo-v2.5-tts",
      messages,
      audio: { format: "mp3", voice: cfg.voice || "mimo_default" }
    }),
    signal: AbortSignal.timeout(20_000)
  });
  const raw = await res.text();
  if (!res.ok) return { ok: false, provider: "mimo", error: `HTTP ${res.status}: ${raw.slice(0, 200)}` };
  try {
    const json = JSON.parse(raw) as { choices?: Array<{ message?: { audio?: { data?: string } } }> };
    const data = json.choices?.[0]?.message?.audio?.data;
    if (!data) return { ok: false, provider: "mimo", error: "MiMo 未返回音频数据" };
    return { ok: true, provider: "mimo", mimeType: "audio/mpeg", base64: data };
  } catch {
    return { ok: false, provider: "mimo", error: "MiMo 返回格式无法解析" };
  }
}

/** 豆包语音合成大模型（火山引擎 openspeech HTTP 非流式接口） */
async function synthDoubao(cfg: StoredCompanionConfig["doubao"], text: string): Promise<TTSResult> {
  if (!cfg.appId || !cfg.accessToken) return { ok: false, provider: "doubao", error: "未配置豆包 AppID / Access Token" };
  const res = await hostFetch("https://openspeech.bytedance.com/api/v1/tts", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      // 火山引擎约定格式为 "Bearer;{token}"
      Authorization: `Bearer;${cfg.accessToken}`
    },
    body: JSON.stringify({
      app: { appid: cfg.appId, token: cfg.accessToken, cluster: cfg.cluster || "volcano_tts" },
      user: { uid: "coraos-tv" },
      audio: {
        voice_type: cfg.voiceType,
        encoding: "mp3",
        speed_ratio: cfg.speedRatio || 1.0,
        volume_ratio: 1.0,
        pitch_ratio: 1.0
      },
      request: {
        reqid: crypto.randomUUID(),
        text,
        text_type: "plain",
        operation: "query"
      }
    }),
    signal: AbortSignal.timeout(20_000)
  });
  const raw = await res.text();
  if (!res.ok) return { ok: false, provider: "doubao", error: `HTTP ${res.status}: ${raw.slice(0, 200)}` };
  try {
    const json = JSON.parse(raw) as { code?: number; message?: string; data?: string };
    if (json.code !== 3000 || !json.data) {
      return { ok: false, provider: "doubao", error: `豆包合成失败(${json.code}): ${json.message || ""}` };
    }
    return { ok: true, provider: "doubao", mimeType: "audio/mpeg", base64: json.data };
  } catch {
    return { ok: false, provider: "doubao", error: "豆包返回格式无法解析" };
  }
}

export async function synthesizeSpeech(
  cfg: StoredCompanionConfig,
  text: string,
  opts?: { mood?: string; providerOverride?: TTSProvider }
): Promise<TTSResult> {
  const preferred = opts?.providerOverride ?? cfg.ttsProvider;
  const clean = cleanForSpeech(text);
  if (!clean) return { ok: false, skipped: true, error: "文本为空" };
  if (preferred === "off") return { ok: false, skipped: true, error: "语音播报未开启" };

  // Build ordered failover chain: preferred first, then any other configured channels
  const allProviders: Array<"cloud" | "mimo" | "doubao"> = ["cloud", "mimo", "doubao"];
  const configured = new Set<"cloud" | "mimo" | "doubao">();
  if (cfg.cloud?.baseURL && cfg.cloud?.apiKey) configured.add("cloud");
  if (cfg.mimo?.apiKey) configured.add("mimo");
  if (cfg.doubao?.appId && cfg.doubao?.accessToken) configured.add("doubao");

  const chain: Array<"cloud" | "mimo" | "doubao"> = [];
  chain.push(preferred);
  for (const p of allProviders) {
    if (p !== preferred && configured.has(p)) chain.push(p);
  }

  let lastResult: TTSResult = { ok: false, provider: preferred, error: "语音合成失败" };
  for (const candidate of chain) {
    try {
      const res =
        candidate === "cloud"
          ? await synthCloud(cfg.cloud, clean, opts?.mood)
          : candidate === "mimo"
            ? await synthMimo(cfg.mimo, clean, opts?.mood)
            : await synthDoubao(cfg.doubao, clean);
      if (res.ok) return res;
      lastResult = res;
    } catch (err) {
      lastResult = { ok: false, provider: candidate, error: err instanceof Error ? err.message : String(err) };
    }
  }
  return lastResult;
}
