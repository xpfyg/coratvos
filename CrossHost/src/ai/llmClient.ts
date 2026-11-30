import { hostFetch } from "../system/runtimeEnv";
import type { StoredAIConfig } from "./aiConfig";

export interface LLMToolDefinition {
  name: string;
  description: string;
  parameters: {
    type: "object";
    properties: Record<string, unknown>;
    required?: string[];
  };
}

export interface LLMImagePart {
  mimeType: "image/jpeg" | "image/png";
  base64: string;
  source?: "mpv" | "channel" | "ui";
  width?: number;
  height?: number;
}

export type LLMMessage =
  | { role: "user"; content: string; images?: LLMImagePart[] }
  | {
      role: "assistant";
      content: string;
      toolCalls?: Array<{ id: string; name: string; args: Record<string, unknown> }>;
    }
  | { role: "tool"; toolCallId: string; name: string; content: string; images?: LLMImagePart[] };

export interface LLMResponse {
  text: string;
  toolCalls: Array<{ id: string; name: string; args: Record<string, unknown> }>;
}

function trimSlash(url: string): string {
  return url.replace(/\/+$/, "");
}

function safeParseArgs(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      /* ignore */
    }
  }
  return {};
}

function hasAnyImages(messages: LLMMessage[]): boolean {
  return messages.some((m) => (m.role === "user" || m.role === "tool") && !!m.images && m.images.length > 0);
}

function stripImagesWithNote(messages: LLMMessage[]): LLMMessage[] {
  let lastImgIdx = -1;
  messages.forEach((m, idx) => {
    if ((m.role === "user" || m.role === "tool") && m.images && m.images.length > 0) {
      lastImgIdx = idx;
    }
  });
  const note =
    "\n[注：当前配置的模型不支持直接输入图像像素，已降级为纯界面语义上下文；如需看图识人/识字可在设置切换 Qwen-VL / Gemini / Claude / GPT-4o 等多模态模型]";
  return messages.map((m, idx) => {
    if ((m.role === "user" || m.role === "tool") && m.images?.length) {
      const { images: _dropped, ...rest } = m;
      return idx === lastImgIdx ? { ...rest, content: `${rest.content}${note}` } : rest;
    }
    return m;
  });
}

async function dispatchProvider(
  config: StoredAIConfig,
  systemPrompt: string,
  messages: LLMMessage[],
  tools: LLMToolDefinition[]
): Promise<LLMResponse> {
  if (config.provider === "anthropic") {
    return callAnthropic(config, systemPrompt, messages, tools);
  }
  if (config.provider === "gemini") {
    return callGemini(config, systemPrompt, messages, tools);
  }
  return callOpenAI(config, systemPrompt, messages, tools);
}

export async function chatWithTools(
  config: StoredAIConfig,
  systemPrompt: string,
  messages: LLMMessage[],
  tools: LLMToolDefinition[]
): Promise<LLMResponse> {
  try {
    return await dispatchProvider(config, systemPrompt, messages, tools);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    // 若纯文本模型（如 deepseek-chat）因不支持 image_url 报 400/415/422，自动剥离图片降级为纯语义重试一次
    if (hasAnyImages(messages) && /HTTP (400|415|422):/i.test(msg)) {
      return await dispatchProvider(config, systemPrompt, stripImagesWithNote(messages), tools);
    }
    throw err;
  }
}

export async function testAIConnection(config: StoredAIConfig): Promise<{ ok: boolean; reply?: string; error?: string }> {
  try {
    const res = await chatWithTools(
      config,
      "You are CoraOS connectivity probe. Reply briefly with OK.",
      [{ role: "user", content: "Reply OK" }],
      []
    );
    return { ok: true, reply: res.text.trim() || "OK" };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

async function callOpenAI(
  config: StoredAIConfig,
  systemPrompt: string,
  messages: LLMMessage[],
  tools: LLMToolDefinition[]
): Promise<LLMResponse> {
  const base = trimSlash(config.baseURL || "https://api.openai.com/v1");
  const url = base.endsWith("/chat/completions") ? base : `${base}/chat/completions`;

  const oaiMessages: Array<Record<string, unknown>> = [{ role: "system", content: systemPrompt }];
  let pendingToolImages: LLMImagePart[] = [];

  const flushToolImages = () => {
    if (pendingToolImages.length === 0) return;
    oaiMessages.push({
      role: "user",
      content: [
        { type: "text", text: "[系统实时画面帧]" },
        ...pendingToolImages.map((img) => ({
          type: "image_url",
          image_url: { url: `data:${img.mimeType};base64,${img.base64}` }
        }))
      ]
    });
    pendingToolImages = [];
  };

  for (const m of messages) {
    if (m.role !== "tool") {
      flushToolImages();
    }
    if (m.role === "user") {
      if (m.images && m.images.length > 0) {
        oaiMessages.push({
          role: "user",
          content: [
            { type: "text", text: m.content },
            ...m.images.map((img) => ({
              type: "image_url",
              image_url: { url: `data:${img.mimeType};base64,${img.base64}` }
            }))
          ]
        });
      } else {
        oaiMessages.push({ role: "user", content: m.content });
      }
    } else if (m.role === "assistant") {
      const entry: Record<string, unknown> = { role: "assistant", content: m.content || null };
      if (m.toolCalls && m.toolCalls.length > 0) {
        entry.tool_calls = m.toolCalls.map((tc) => ({
          id: tc.id,
          type: "function",
          function: { name: tc.name, arguments: JSON.stringify(tc.args) }
        }));
      }
      oaiMessages.push(entry);
    } else if (m.role === "tool") {
      oaiMessages.push({ role: "tool", tool_call_id: m.toolCallId, content: m.content });
      if (m.images && m.images.length > 0) {
        pendingToolImages.push(...m.images);
      }
    }
  }
  flushToolImages();

  const body: Record<string, unknown> = {
    model: config.model,
    messages: oaiMessages,
    temperature: 0.3
  };
  if (tools.length > 0) {
    body.tools = tools.map((t) => ({
      type: "function",
      function: { name: t.name, description: t.description, parameters: t.parameters }
    }));
  }

  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (config.apiKey) headers.Authorization = `Bearer ${config.apiKey}`;

  const res = await hostFetch(url, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(45_000)
  });

  const rawText = await res.text();
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}: ${rawText.slice(0, 240)}`);
  }

  const json = JSON.parse(rawText) as {
    choices?: Array<{
      message?: {
        content?: string | null;
        tool_calls?: Array<{ id?: string; function?: { name?: string; arguments?: string } }>;
      };
    }>;
  };
  const msg = json.choices?.[0]?.message;
  const toolCalls = (msg?.tool_calls || []).map((tc, idx) => ({
    id: tc.id || `call_${Date.now()}_${idx}`,
    name: tc.function?.name || "",
    args: safeParseArgs(tc.function?.arguments)
  }));
  return {
    text: msg?.content || "",
    toolCalls: toolCalls.filter((t) => t.name)
  };
}

async function callAnthropic(
  config: StoredAIConfig,
  systemPrompt: string,
  messages: LLMMessage[],
  tools: LLMToolDefinition[]
): Promise<LLMResponse> {
  const base = trimSlash(config.baseURL || "https://api.anthropic.com");
  const url = base.endsWith("/v1/messages") ? base : `${base}/v1/messages`;

  const antMessages: Array<Record<string, unknown>> = [];
  for (const m of messages) {
    if (m.role === "user") {
      if (m.images && m.images.length > 0) {
        antMessages.push({
          role: "user",
          content: [
            ...m.images.map((img) => ({
              type: "image",
              source: { type: "base64", media_type: img.mimeType, data: img.base64 }
            })),
            { type: "text", text: m.content }
          ]
        });
      } else {
        antMessages.push({ role: "user", content: m.content });
      }
    } else if (m.role === "assistant") {
      const blocks: Array<Record<string, unknown>> = [];
      if (m.content) blocks.push({ type: "text", text: m.content });
      for (const tc of m.toolCalls || []) {
        blocks.push({ type: "tool_use", id: tc.id, name: tc.name, input: tc.args });
      }
      antMessages.push({ role: "assistant", content: blocks.length ? blocks : [{ type: "text", text: "" }] });
    } else if (m.role === "tool") {
      const prev = antMessages[antMessages.length - 1];
      const toolContent: unknown =
        m.images && m.images.length > 0
          ? [
              { type: "text", text: m.content },
              ...m.images.map((img) => ({
                type: "image",
                source: { type: "base64", media_type: img.mimeType, data: img.base64 }
              }))
            ]
          : m.content;
      const block = { type: "tool_result", tool_use_id: m.toolCallId, content: toolContent };
      if (prev && prev.role === "user" && Array.isArray(prev.content)) {
        (prev.content as Array<Record<string, unknown>>).push(block);
      } else {
        antMessages.push({ role: "user", content: [block] });
      }
    }
  }

  const body: Record<string, unknown> = {
    model: config.model,
    max_tokens: 4096,
    system: systemPrompt,
    messages: antMessages
  };
  if (tools.length > 0) {
    body.tools = tools.map((t) => ({
      name: t.name,
      description: t.description,
      input_schema: t.parameters
    }));
  }

  const res = await hostFetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": config.apiKey,
      "anthropic-version": "2023-06-01"
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(45_000)
  });

  const rawText = await res.text();
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}: ${rawText.slice(0, 240)}`);
  }

  const json = JSON.parse(rawText) as {
    content?: Array<{ type?: string; text?: string; id?: string; name?: string; input?: unknown }>;
  };
  const texts: string[] = [];
  const toolCalls: Array<{ id: string; name: string; args: Record<string, unknown> }> = [];
  for (const blk of json.content || []) {
    if (blk.type === "text" && blk.text) texts.push(blk.text);
    else if (blk.type === "tool_use" && blk.name) {
      toolCalls.push({
        id: blk.id || `ant_${Date.now()}`,
        name: blk.name,
        args: safeParseArgs(blk.input)
      });
    }
  }
  return { text: texts.join("\n"), toolCalls };
}

async function callGemini(
  config: StoredAIConfig,
  systemPrompt: string,
  messages: LLMMessage[],
  tools: LLMToolDefinition[]
): Promise<LLMResponse> {
  const base = trimSlash(config.baseURL || "https://generativelanguage.googleapis.com");
  const modelName = config.model.startsWith("models/") ? config.model : `models/${config.model}`;
  const url = `${base}/v1beta/${modelName}:generateContent?key=${encodeURIComponent(config.apiKey)}`;

  const contents: Array<Record<string, unknown>> = [];
  for (const m of messages) {
    if (m.role === "user") {
      const parts: Array<Record<string, unknown>> = [];
      for (const img of m.images || []) {
        parts.push({ inlineData: { mimeType: img.mimeType, data: img.base64 } });
      }
      parts.push({ text: m.content });
      contents.push({ role: "user", parts });
    } else if (m.role === "assistant") {
      const parts: Array<Record<string, unknown>> = [];
      if (m.content) parts.push({ text: m.content });
      for (const tc of m.toolCalls || []) {
        parts.push({ functionCall: { name: tc.name, args: tc.args } });
      }
      contents.push({ role: "model", parts: parts.length ? parts : [{ text: "" }] });
    } else if (m.role === "tool") {
      let parsedResp: unknown;
      try {
        parsedResp = JSON.parse(m.content);
      } catch {
        parsedResp = { output: m.content };
      }
      const parts: Array<Record<string, unknown>> = [{ functionResponse: { name: m.name, response: parsedResp } }];
      for (const img of m.images || []) {
        parts.push({ inlineData: { mimeType: img.mimeType, data: img.base64 } });
      }
      contents.push({ role: "user", parts });
    }
  }

  const body: Record<string, unknown> = {
    systemInstruction: { parts: [{ text: systemPrompt }] },
    contents
  };
  if (tools.length > 0) {
    body.tools = [
      {
        functionDeclarations: tools.map((t) => ({
          name: t.name,
          description: t.description,
          parameters: t.parameters
        }))
      }
    ];
  }

  const res = await hostFetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(45_000)
  });

  const rawText = await res.text();
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}: ${rawText.slice(0, 240)}`);
  }

  const json = JSON.parse(rawText) as {
    candidates?: Array<{
      content?: {
        parts?: Array<{
          text?: string;
          functionCall?: { name?: string; args?: unknown };
        }>;
      };
    }>;
  };
  const parts = json.candidates?.[0]?.content?.parts || [];
  const texts: string[] = [];
  const toolCalls: Array<{ id: string; name: string; args: Record<string, unknown> }> = [];
  parts.forEach((p, idx) => {
    if (p.text) texts.push(p.text);
    if (p.functionCall?.name) {
      toolCalls.push({
        id: `gem_${Date.now()}_${idx}`,
        name: p.functionCall.name,
        args: safeParseArgs(p.functionCall.args)
      });
    }
  });
  return { text: texts.join("\n"), toolCalls };
}
