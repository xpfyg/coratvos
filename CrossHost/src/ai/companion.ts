import type { AIConfigStore } from "./aiConfig";
import type { CompanionConfigStore } from "./companionConfig";
import type { CompanionMemory } from "./companionMemory";
import type { ScreenCaptureResult } from "./coraAgent";
import { chatWithTools, type LLMImagePart } from "./llmClient";

export type CompanionMood = "idle" | "happy" | "curious" | "thinking" | "sleepy" | "surprised" | "peek";
export type CompanionTrigger = "greeting" | "hesitation" | "pause" | "watch_along" | "say";

export interface CompanionEvent {
  type: "companion";
  runId: string;
  trigger: CompanionTrigger;
  text: string;
  mood: CompanionMood;
  /** 是否用语音读出（暂停轻提示只做视觉，不出声） */
  speak: boolean;
  /** 展示时长（毫秒） */
  ttlMs: number;
}

export interface CompanionHost {
  getSnapshot: () => {
    scene: string;
    activeAppName: string;
    activeChannelId?: string | null;
    player: { title: string; currentTime: number; duration: number; paused: boolean };
  };
  getProfile: () => { id: string; name: string; isKids: boolean };
  getLocale?: () => "zh-CN" | "zh-TW" | "en" | "ja";
  isNativeVideoPlaying: () => boolean;
  captureScreen?: () => Promise<ScreenCaptureResult>;
  /** Agent 正在执行或用户已唤起 Cora 时，伴侣保持安静 */
  isBusy: () => boolean;
  emit: (ev: CompanionEvent) => void;
}

const PLAY_SCENES = /play|channel|video|watch/i;

const PERSONA = [
  "你是 Cora，CoraOS 电视里的流体光灵伴侣，像坐在沙发旁的老朋友。",
  "性格：温暖、机灵、克制，偶尔俏皮；绝不说教、绝不推销、绝不剧透关键情节。",
  "只输出一行 JSON：{\"text\": \"...\", \"mood\": \"happy|curious|thinking|sleepy|surprised|peek\"}。",
  "text 必须是口语化中文短句，不超过 24 个字，不带表情符号和引号。",
  "如果此刻没有值得说的，输出 {\"text\": \"[SKIP]\", \"mood\": \"idle\"}。"
].join("\n");

const MOODS: CompanionMood[] = ["idle", "happy", "curious", "thinking", "sleepy", "surprised", "peek"];

function parseLine(raw: string): { text: string; mood: CompanionMood } | null {
  const trimmed = raw.trim();
  let text = "";
  let mood: CompanionMood = "happy";
  const jsonMatch = trimmed.match(/\{[\s\S]*\}/);
  if (jsonMatch) {
    try {
      const obj = JSON.parse(jsonMatch[0]) as { text?: string; mood?: string };
      text = String(obj.text || "").trim();
      if (obj.mood && (MOODS as string[]).includes(obj.mood)) mood = obj.mood as CompanionMood;
    } catch {
      text = trimmed;
    }
  } else {
    text = trimmed;
  }
  text = text.replace(/^["'“”「」]+|["'“”「」]+$/g, "").split(/\n/)[0].trim();
  if (!text || /\[SKIP\]/i.test(text)) return null;
  return { text: text.slice(0, 40), mood };
}

function timeOfDay(d = new Date()): string {
  const h = d.getHours();
  if (h < 5) return "深夜";
  if (h < 9) return "清晨";
  if (h < 12) return "上午";
  if (h < 14) return "中午";
  if (h < 18) return "下午";
  if (h < 23) return "晚上";
  return "深夜";
}

const WEEK = ["日", "一", "二", "三", "四", "五", "六"];

/**
 * Cora 伴侣引擎：决定「什么时候」说「什么」。
 * 铁律：看正片时默认隐身，只在空隙时刻搭话；陪看模式需用户主动开启。
 */
export class CompanionEngine {
  private lastProactiveTs = 0;
  private lastWatchAlongTs = 0;
  private pausedSince = 0;
  private pausePeekedForCurrent = false;
  private lastPeekTs = 0;
  private lastRecordTs = 0;
  private generating = false;
  private timer: NodeJS.Timeout | null = null;
  private seq = 0;

  constructor(
    private readonly aiConfig: AIConfigStore,
    private readonly config: CompanionConfigStore,
    private readonly memory: CompanionMemory,
    private readonly host: CompanionHost
  ) {}

  public start() {
    if (this.timer) return;
    this.timer = setInterval(() => void this.tick(), 1000);
  }

  public stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private nextRunId() {
    this.seq += 1;
    return `c${Date.now().toString(36)}${this.seq}`;
  }

  private emit(trigger: CompanionTrigger, text: string, mood: CompanionMood, speak = true) {
    this.host.emit({
      type: "companion",
      runId: this.nextRunId(),
      trigger,
      text,
      mood,
      speak,
      ttlMs: Math.min(9000, Math.max(3600, text.length * 220))
    });
  }

  private llmReady(): boolean {
    const raw = this.aiConfig.getRaw();
    return !!raw.apiKey || this.aiConfig.isLocalOllama();
  }

  private async generate(situation: string, image?: LLMImagePart): Promise<{ text: string; mood: CompanionMood } | null> {
    if (!this.llmReady()) return null;
    const profile = this.host.getProfile();
    const mem = this.memory.summary(profile.id);
    const locale = this.host.getLocale?.() || "zh-CN";
    const langDirective: Record<string, string> = {
      "zh-CN": "请用口语化简体中文短句输出。",
      "zh-TW": "請用口語化繁體中文短句輸出。",
      en: "Output the JSON `text` field in warm, natural conversational English (under 14 words).",
      ja: "JSON の `text` フィールドは自然で親しみやすい日本語（24文字以内）で出力してください。"
    };
    const sys = [
      PERSONA,
      langDirective[locale] || langDirective["zh-CN"],
      profile.isKids ? "当前是儿童账户：语气更童趣、用词简单，只聊适合孩子的内容。" : `当前家庭成员：${profile.name}。`,
      mem ? `你记得：\n${mem}` : ""
    ]
      .filter(Boolean)
      .join("\n");
    try {
      const resp = await chatWithTools(
        this.aiConfig.getRaw(),
        sys,
        [{ role: "user", content: situation, images: image ? [image] : undefined }],
        []
      );
      return parseLine(resp.text);
    } catch {
      return null;
    }
  }

  /** 来自 UI 或 CLI 的触发 */
  public async trigger(kind: CompanionTrigger, ctx: Record<string, unknown> = {}): Promise<{ ok: boolean; text?: string; reason?: string }> {
    const cfg = this.config.getRaw();
    if (kind === "say") {
      const text = String(ctx.text || "").trim();
      if (!text) return { ok: false, reason: "text 为空" };
      const mood = (MOODS as string[]).includes(String(ctx.mood)) ? (ctx.mood as CompanionMood) : "happy";
      this.emit("say", text.slice(0, 60), mood, ctx.speak !== false);
      return { ok: true, text };
    }
    if (!cfg.enabled || !cfg.proactive) return { ok: false, reason: "伴侣主动互动已关闭" };
    if (this.host.isBusy()) return { ok: false, reason: "Cora 正忙" };
    if (this.generating) return { ok: false, reason: "正在组织语言" };

    const now = Date.now();
    const profile = this.host.getProfile();

    if (kind === "greeting") {
      const today = new Date().toISOString().slice(0, 10);
      if (!this.memory.markGreeted(profile.id, today)) return { ok: false, reason: "今天已问候" };
    } else if (kind === "hesitation") {
      if (now - this.lastProactiveTs < 4 * 60_000) return { ok: false, reason: "冷却中" };
    } else {
      return { ok: false, reason: "不支持的触发" };
    }

    this.generating = true;
    try {
      const line = kind === "greeting" ? await this.greetingLine() : await this.hesitationLine(ctx);
      if (!line) return { ok: false, reason: "此刻无话可说" };
      this.lastProactiveTs = Date.now();
      this.emit(kind, line.text, line.mood, true);
      return { ok: true, text: line.text };
    } finally {
      this.generating = false;
    }
  }

  private async greetingLine(): Promise<{ text: string; mood: CompanionMood } | null> {
    const d = new Date();
    const tod = timeOfDay(d);
    const profile = this.host.getProfile();
    const unfinished = this.memory.unfinished(profile.id);
    const llm = await this.generate(
      `情境：${profile.name}今天第一次打开电视，现在是星期${WEEK[d.getDay()]}${tod} ${d.getHours()}点。用一句话打招呼，可以顺带一个今晚看什么/玩什么的轻建议。`
    );
    if (llm) return llm;
    if (tod === "深夜") return { text: "这么晚还来看我呀，早点休息哦", mood: "sleepy" };
    if (unfinished) return { text: `${tod}好，《${unfinished.title}》还没看完哦`, mood: "happy" };
    if (d.getDay() === 5 && d.getHours() >= 17) return { text: "周五晚上啦，来部电影犒劳自己？", mood: "happy" };
    return { text: `${tod}好呀，今天想看点什么？`, mood: "happy" };
  }

  private async hesitationLine(ctx: Record<string, unknown>): Promise<{ text: string; mood: CompanionMood } | null> {
    const profile = this.host.getProfile();
    const unfinished = this.memory.unfinished(profile.id);
    const focused = String(ctx.focusedLabel || "");
    const browsed = Array.isArray(ctx.browsed) ? (ctx.browsed as unknown[]).map(String).slice(0, 8) : [];
    const llm = await this.generate(
      [
        `情境：用户在${String(ctx.where || "桌面")}来回翻了 ${Number(ctx.seconds || 20)} 秒还没决定看什么。`,
        focused ? `当前停在「${focused}」。` : "",
        browsed.length ? `刚刚翻过：${browsed.join("、")}。` : "",
        "给一个很轻的建议帮他做决定（可以是继续没看完的、或基于偏好推荐刚翻过的某个），不要列清单。"
      ].join("")
    );
    if (llm) return llm;
    if (unfinished) {
      const remain = Math.max(1, Math.round((unfinished.duration - unfinished.position) / 60));
      return { text: `纠结看啥？《${unfinished.title}》还剩 ${remain} 分钟`, mood: "curious" };
    }
    if (focused) return { text: `「${focused.slice(0, 10)}」看起来不错哦`, mood: "curious" };
    return null;
  }

  private async tick() {
    const cfg = this.config.getRaw();
    const snap = this.host.getSnapshot();
    const p = snap.player;
    const inPlayback = PLAY_SCENES.test(snap.scene) || this.host.isNativeVideoPlaying() || !!snap.activeChannelId;
    const hasMedia = !!p.title && p.duration > 0;
    const now = Date.now();

    // 1) 观看记忆（所有档案下都记录，每 15 秒节流）
    if (hasMedia && p.currentTime > 30 && now - this.lastRecordTs > 15_000) {
      this.lastRecordTs = now;
      this.memory.recordWatch(this.host.getProfile().id, {
        title: p.title,
        app: snap.activeAppName || "CoraOS",
        position: p.currentTime,
        duration: p.duration
      });
    }

    if (!cfg.enabled || this.host.isBusy()) {
      this.pausedSince = 0;
      return;
    }

    // 2) 暂停凝视：暂停超过 8 秒，轻轻探头（不出声）
    if (inPlayback && hasMedia && p.paused) {
      if (!this.pausedSince) {
        this.pausedSince = now;
        this.pausePeekedForCurrent = false;
      }
      if (
        cfg.pausePeek &&
        !this.pausePeekedForCurrent &&
        now - this.pausedSince > 8000 &&
        now - this.lastPeekTs > 2 * 60_000
      ) {
        this.pausePeekedForCurrent = true;
        this.lastPeekTs = now;
        this.emit("pause", "想知道画面里是什么？按 Tab 问我", "peek", false);
      }
    } else {
      this.pausedSince = 0;
    }

    // 3) 陪看模式：播放中按设定间隔看一眼画面接一句
    const intervalMs = cfg.watchAlongIntervalMin * 60_000;
    if (
      cfg.watchAlong &&
      inPlayback &&
      hasMedia &&
      !p.paused &&
      !this.generating &&
      now - this.lastWatchAlongTs > intervalMs
    ) {
      this.lastWatchAlongTs = now;
      void this.watchAlong(snap);
    }
  }

  private async watchAlong(snap: ReturnType<CompanionHost["getSnapshot"]>) {
    this.generating = true;
    try {
      let image: LLMImagePart | undefined;
      let subtitle = "";
      if (this.host.captureScreen && this.aiConfig.getRaw().visionMode !== "off") {
        const shot = await this.host.captureScreen().catch(() => null);
        if (shot?.ok && shot.base64) {
          image = { mimeType: shot.mimeType || "image/jpeg", base64: shot.base64, source: shot.source };
          subtitle = shot.subtitleText || "";
        }
      }
      const pct = snap.player.duration > 0 ? Math.round((snap.player.currentTime / snap.player.duration) * 100) : 0;
      const line = await this.generate(
        [
          `情境：你正陪用户在${snap.activeAppName}看《${snap.player.title}》，进度约 ${pct}%。`,
          subtitle ? `当前字幕：「${subtitle}」。` : "",
          image ? "附图是此刻的画面。" : "",
          "像一起看的朋友那样轻轻接一句（感叹、吐槽、冷知识都行），不剧透后续；画面平淡就输出 [SKIP]。"
        ].join(""),
        image
      );
      if (line && !this.host.isBusy()) this.emit("watch_along", line.text, line.mood, true);
    } finally {
      this.generating = false;
    }
  }
}
