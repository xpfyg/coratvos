import fs from "node:fs";
import path from "node:path";

export type AIProviderType = "openai" | "anthropic" | "gemini";
export type AIVisionMode = "auto" | "always" | "off";

export interface StoredAIConfig {
  provider: AIProviderType;
  baseURL: string;
  apiKey: string;
  model: string;
  enableHostCli: boolean;
  visionMode: AIVisionMode;
  systemPromptExtra: string;
}

export interface PublicAIConfig {
  provider: AIProviderType;
  baseURL: string;
  model: string;
  hasApiKey: boolean;
  maskedApiKey: string;
  enableHostCli: boolean;
  visionMode: AIVisionMode;
  systemPromptExtra: string;
}

const DEFAULT_CONFIG: StoredAIConfig = {
  provider: "openai",
  baseURL: "https://api.deepseek.com/v1",
  apiKey: "",
  model: "deepseek-chat",
  enableHostCli: true,
  visionMode: "auto",
  systemPromptExtra: ""
};

export function maskApiKey(key: string): string {
  const k = key.trim();
  if (!k) return "";
  if (k.length <= 8) return "****";
  return `${k.slice(0, 4)}…${k.slice(-4)}`;
}

export class AIConfigStore {
  private readonly filePath: string;
  private config: StoredAIConfig;

  constructor(userDataDir: string) {
    fs.mkdirSync(userDataDir, { recursive: true });
    this.filePath = path.join(userDataDir, "ai_config.json");
    this.config = this.load();
  }

  private load(): StoredAIConfig {
    let parsed: Partial<StoredAIConfig> = {};
    if (fs.existsSync(this.filePath)) {
      try {
        parsed = JSON.parse(fs.readFileSync(this.filePath, "utf8")) as Partial<StoredAIConfig>;
      } catch {
        parsed = {};
      }
    }
    const envKey =
      process.env.CORA_AI_API_KEY ||
      process.env.DEEPSEEK_API_KEY ||
      process.env.OPENAI_API_KEY ||
      process.env.ANTHROPIC_API_KEY ||
      process.env.GEMINI_API_KEY ||
      "";
    const envProvider = process.env.CORA_AI_PROVIDER;
    const rawProvider = parsed.provider || envProvider;
    const provider: AIProviderType =
      rawProvider === "anthropic" || rawProvider === "gemini" || rawProvider === "openai"
        ? rawProvider
        : DEFAULT_CONFIG.provider;
    const visionMode: AIVisionMode =
      parsed.visionMode === "always" || parsed.visionMode === "off" || parsed.visionMode === "auto"
        ? parsed.visionMode
        : DEFAULT_CONFIG.visionMode;
    return {
      provider,
      baseURL: (parsed.baseURL || process.env.CORA_AI_BASE_URL || DEFAULT_CONFIG.baseURL).trim(),
      apiKey: (parsed.apiKey || envKey || "").trim(),
      model: (parsed.model || process.env.CORA_AI_MODEL || DEFAULT_CONFIG.model).trim(),
      enableHostCli: typeof parsed.enableHostCli === "boolean" ? parsed.enableHostCli : DEFAULT_CONFIG.enableHostCli,
      visionMode,
      systemPromptExtra: typeof parsed.systemPromptExtra === "string" ? parsed.systemPromptExtra : ""
    };
  }

  public getRaw(): StoredAIConfig {
    return { ...this.config };
  }

  public getPublic(): PublicAIConfig {
    return {
      provider: this.config.provider,
      baseURL: this.config.baseURL,
      model: this.config.model,
      hasApiKey: !!this.config.apiKey || this.isLocalOllama(),
      maskedApiKey: this.config.apiKey ? maskApiKey(this.config.apiKey) : this.isLocalOllama() ? "本地免密" : "",
      enableHostCli: this.config.enableHostCli,
      visionMode: this.config.visionMode,
      systemPromptExtra: this.config.systemPromptExtra
    };
  }

  public isLocalOllama(): boolean {
    return /127\.0\.0\.1|localhost/.test(this.config.baseURL) && this.config.baseURL.includes("11434");
  }

  public update(patch: Partial<StoredAIConfig>): PublicAIConfig {
    const nextProvider: AIProviderType =
      patch.provider === "anthropic" || patch.provider === "gemini" || patch.provider === "openai"
        ? patch.provider
        : this.config.provider;
    const nextVisionMode: AIVisionMode =
      patch.visionMode === "always" || patch.visionMode === "off" || patch.visionMode === "auto"
        ? patch.visionMode
        : this.config.visionMode;
    this.config = {
      provider: nextProvider,
      baseURL: typeof patch.baseURL === "string" && patch.baseURL.trim() ? patch.baseURL.trim() : this.config.baseURL,
      apiKey: typeof patch.apiKey === "string" ? patch.apiKey.trim() : this.config.apiKey,
      model: typeof patch.model === "string" && patch.model.trim() ? patch.model.trim() : this.config.model,
      enableHostCli: typeof patch.enableHostCli === "boolean" ? patch.enableHostCli : this.config.enableHostCli,
      visionMode: nextVisionMode,
      systemPromptExtra:
        typeof patch.systemPromptExtra === "string" ? patch.systemPromptExtra : this.config.systemPromptExtra
    };
    try {
      fs.writeFileSync(this.filePath, JSON.stringify(this.config, null, 2), "utf8");
    } catch {
      /* ignore write error */
    }
    return this.getPublic();
  }
}
