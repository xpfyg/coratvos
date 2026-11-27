import { exec } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { AIConfigStore, AIVisionMode } from "./aiConfig";
import { chatWithTools, type LLMImagePart, type LLMMessage, type LLMToolDefinition } from "./llmClient";

export interface ScreenCaptureResult {
  ok: boolean;
  source?: "mpv" | "channel" | "ui";
  channelId?: string;
  mimeType?: "image/jpeg" | "image/png";
  base64?: string;
  width?: number;
  height?: number;
  subtitleText?: string | null;
  error?: string;
}

export interface AgentChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  ts: number;
  tools?: Array<{
    name: string;
    args?: Record<string, unknown>;
    status: "running" | "done" | "error";
    summary?: string;
  }>;
  error?: string;
}

export interface AgentStreamEvent {
  type: "thinking" | "tool_call" | "tool_result" | "assistant_message" | "error" | "done";
  runId: string;
  tool?: string;
  args?: Record<string, unknown>;
  summary?: string;
  ok?: boolean;
  text?: string;
  error?: string;
  message?: AgentChatMessage;
}

export interface AgentHostCapabilities {
  projectRoot: string;
  getSystemStatus: () => Record<string, unknown>;
  getServerSnapshot: () => Record<string, unknown>;
  uiRpc: (method: string, params?: Record<string, unknown>) => Promise<unknown>;
  launchApp: (appId: string, route?: string, params?: Record<string, unknown>) => Promise<unknown>;
  callChannelTool: (channelId: string, tool: string, args: Record<string, unknown>) => Promise<unknown>;
  getChannelSemantic: () => Promise<unknown>;
  captureScreen?: (opts?: { includeSubtitles?: boolean }) => Promise<ScreenCaptureResult>;
  getMemorySummary?: () => string;
  remember?: (text: string) => void;
  controlPlayer: (action: string, value?: number) => Promise<unknown>;
  controlSystem: (action: string, value?: unknown) => Promise<unknown>;
  onEvent: (ev: AgentStreamEvent) => void;
}

const BLOCKED_CLI_PATTERNS = [
  /\brm\s+-rf\s+\/($|\s)/i,
  /\bmkfs\./i,
  /\bdd\s+if=/i,
  /:\(\)\s*\{\s*:\|\:&\s*\}/,
  /\bformat\s+[a-z]:/i
];

const AGENT_TOOLS: LLMToolDefinition[] = [
  {
    name: "inspect_screen",
    description:
      "截取当前电视实时像素画面（自动识别 mpv 电影帧、B站/网页频道画面或 CoraOS 桌面/游戏画面）并附带当前焦点语义状态。当用户询问画面内容（如人物/演员/穿搭/文字/PPT/弹窗/游戏战况）或需要结合真实视觉画面做操作决策时调用。",
    parameters: {
      type: "object",
      properties: {
        includeSubtitles: {
          type: "boolean",
          description: "截取电影帧时是否包含当前字幕，默认 true"
        }
      }
    }
  },
  {
    name: "remember_preference",
    description:
      "把当前家庭成员的长期偏好或重要事实记进 Cora 的记忆（例如“不喜欢恐怖片”“周末爱看科幻”“孩子 9 点要睡觉”），之后的推荐与陪伴搭话都会参考。仅在用户明确表达偏好或要求记住时调用。",
    parameters: {
      type: "object",
      properties: {
        fact: { type: "string", description: "一句话描述的偏好或事实，不超过 40 字" }
      },
      required: ["fact"]
    }
  },
  {
    name: "get_tv_state",
    description: "获取当前 CoraOS 电视系统实时状态、当前激活应用、播放器进度以及屏幕可聚焦元素语义树",
    parameters: { type: "object", properties: {} }
  },
  {
    name: "list_tv_apps",
    description: "列出 CoraOS 桌面上所有内置应用、Web 频道（B站/YouTube/爱奇艺等）与已安装的扩展 TV 应用，及每个应用向 AI 声明的工具和实时上下文",
    parameters: { type: "object", properties: {} }
  },
  {
    name: "launch_tv_app",
    description: "启动 CoraOS 上的指定电视应用，或返回桌面首页（appId='home'）",
    parameters: {
      type: "object",
      properties: {
        appId: { type: "string", description: "应用 ID，例如 nas-cinema、ai-arcade、tv-settings、bilibili、youtube-tv、cora-board 或 home" },
        route: { type: "string", description: "可选深链路由，例如 play / tab" },
        params: { type: "object", description: "可选路由参数，例如 { query: '银翼杀手' } 或 { tab: 'ai' }" }
      },
      required: ["appId"]
    }
  },
  {
    name: "call_app_tool",
    description: "直接调用某个 CoraOS 应用暴露的 AI 技能（如 nas-cinema 的 play_media/list_media，bilibili 的 search_videos/open_video/player_control，cora-board 的 add_card 等）",
    parameters: {
      type: "object",
      properties: {
        appId: { type: "string", description: "目标应用 ID" },
        tool: { type: "string", description: "工具名称" },
        args: { type: "object", description: "传给该工具的参数对象" }
      },
      required: ["appId", "tool"]
    }
  },
  {
    name: "screen_navigate",
    description: "模拟遥控器在当前界面导航、返回，或按名称聚焦并点击屏幕上任意按钮/海报/图标",
    parameters: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: ["up", "down", "left", "right", "select", "back", "home", "focus_target", "select_target"],
          description: "导航动作"
        },
        target: { type: "string", description: "当 action 为 focus_target 或 select_target 时要匹配的元素标题或 ID" }
      },
      required: ["action"]
    }
  },
  {
    name: "control_player",
    description: "控制当前正在播放的视频（NAS 影院或 B站/网页频道）：暂停/继续、快进快退、跳转进度、调倍速、切音轨或停止播放",
    parameters: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: ["togglePlay", "seekDelta", "seekTo", "setRate", "selectAudioTrack", "stop"],
          description: "播控动作"
        },
        value: { type: "number", description: "秒数、倍速或音轨编号" }
      },
      required: ["action"]
    }
  },
  {
    name: "control_system",
    description: "控制电视主机硬件与桌面系统：调节音量、静音、开关杜比源码直通、切换全屏、启动屏保或休眠",
    parameters: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: ["set_volume", "mute", "set_passthrough", "scan_wifi", "scan_bluetooth", "fullscreen", "screensaver", "sleep"],
          description: "系统控制动作"
        },
        value: { description: "可选值，例如音量 0-100 或源码直通布尔值" }
      },
      required: ["action"]
    }
  },
  {
    name: "create_tv_app",
    description: "为 CoraOS 现场生成一个全新的 Web TVOS 应用安装到 Apps/<id>/ 并刷新桌面，立即出现在首页并可启动",
    parameters: {
      type: "object",
      properties: {
        id: { type: "string", description: "kebab-case 应用 ID，如 weather-tv" },
        name: { type: "string", description: "应用中文名（不超过6字）" },
        description: { type: "string", description: "一句话简介" },
        tint: { type: "string", description: "主题色 Hex，如 #0EA5E9" },
        html: { type: "string", description: "完整的 index.html 源码，支持遥控器按钮与 window.CoraApp SDK" },
        launchNow: { type: "boolean", description: "创建后是否立即打开" }
      },
      required: ["id", "name", "html"]
    }
  },
  {
    name: "create_tv_game",
    description: "为游戏工坊现场生成一个支持键盘与手机无线手柄的 HTML5 小游戏并保存到 Games/<id>/",
    parameters: {
      type: "object",
      properties: {
        id: { type: "string", description: "游戏目录 ID，如 neon-snake" },
        title: { type: "string", description: "游戏名称" },
        subtitle: { type: "string", description: "一句话玩法介绍" },
        html: { type: "string", description: "完整的单文件 HTML5 游戏代码" },
        launchNow: { type: "boolean", description: "是否立即进入游戏开玩" }
      },
      required: ["id", "title", "html"]
    }
  },
  {
    name: "exec_cli",
    description: "在当前 CoraOS 主机上通过原生 CLI / Shell 执行命令（包括 ./cora CLI 与宿主 OS 命令，如查询网络、系统状态、管理文件等）",
    parameters: {
      type: "object",
      properties: {
        command: { type: "string", description: "要执行的命令行指令" }
      },
      required: ["command"]
    }
  }
];

function shouldAutoAttachScreen(userText: string, visionMode: AIVisionMode, force?: boolean): boolean {
  if (force) return true;
  if (visionMode === "off") return false;
  if (visionMode === "always") return true;
  return /画面|屏幕|图里|图中|视频里|电影里|片子里|镜头|这是谁|他是谁|她是谁|这是什么|那是什么|演员|角色|穿的|衣服|牌子|写的什么|字幕|台词|右上|左上|右下|左下|中间这|弹窗|报错|二维码|看一眼|看看现在|当前界面|当前页|截图|怎么过|战况|局势|on\s*screen|what\s+is\s+this|who\s+is\s+(this|he|she)/i.test(
    userText
  );
}

export class CoraAgentRuntime {
  private history: AgentChatMessage[] = [];
  private llmMessages: LLMMessage[] = [];
  private running = false;

  constructor(
    private readonly configStore: AIConfigStore,
    private readonly host: AgentHostCapabilities
  ) {}

  public getHistory() {
    return { messages: this.history, running: this.running };
  }

  public clearHistory() {
    this.history = [];
    this.llmMessages = [];
  }

  public async chat(
    userText: string,
    opts?: { includeScreen?: boolean }
  ): Promise<{ ok: boolean; message?: AgentChatMessage; error?: string }> {
    const clean = userText.trim();
    if (!clean) return { ok: false, error: "输入不能为空" };
    if (this.running) return { ok: false, error: "Cora 正在处理上一条指令，请稍候" };

    const cfg = this.configStore.getRaw();
    if (!cfg.apiKey && !this.configStore.isLocalOllama()) {
      return {
        ok: false,
        error: "尚未配置 AI API Key，请前往「系统设置 → Cora 智能体」或手机遥控器中配置。"
      };
    }

    this.running = true;
    const runId = crypto.randomUUID().slice(0, 8);
    const userMsg: AgentChatMessage = {
      id: `u_${Date.now()}`,
      role: "user",
      content: clean,
      ts: Date.now()
    };
    this.history.push(userMsg);

    const traceList: NonNullable<AgentChatMessage["tools"]> = [];
    this.host.onEvent({ type: "thinking", runId });

    let attachedImages: LLMImagePart[] | undefined;
    let promptText = clean;

    if (shouldAutoAttachScreen(clean, cfg.visionMode, opts?.includeScreen) && this.host.captureScreen) {
      const traceItem = {
        name: "inspect_screen",
        args: { auto: true },
        status: "running" as "running" | "done" | "error",
        summary: ""
      };
      traceList.push(traceItem);
      this.host.onEvent({ type: "tool_call", runId, tool: "inspect_screen", args: { auto: true } });
      try {
        const snap = this.host.getServerSnapshot();
        const shot = await this.host.captureScreen({ includeSubtitles: true });
        if (shot.ok && shot.base64) {
          attachedImages = [
            {
              mimeType: shot.mimeType || "image/jpeg",
              base64: shot.base64,
              source: shot.source,
              width: shot.width,
              height: shot.height
            }
          ];
          const ctxLine = `[当前画面快照来源=${shot.source}, 场景=${snap.scene}, 当前应用=${snap.activeAppName}${shot.subtitleText ? `, 当前字幕="${shot.subtitleText}"` : ""}]`;
          promptText = `${ctxLine}\n${clean}`;
          traceItem.status = "done";
          traceItem.summary = `${shot.source} (${shot.width || "?"}x${shot.height || "?"})`;
          this.host.onEvent({ type: "tool_result", runId, tool: "inspect_screen", ok: true, summary: traceItem.summary });
        } else {
          traceItem.status = "error";
          traceItem.summary = shot.error || "无可用画面";
          this.host.onEvent({ type: "tool_result", runId, tool: "inspect_screen", ok: false, summary: traceItem.summary });
        }
      } catch (err) {
        traceItem.status = "error";
        traceItem.summary = err instanceof Error ? err.message : String(err);
        this.host.onEvent({ type: "tool_result", runId, tool: "inspect_screen", ok: false, summary: traceItem.summary });
      }
    }

    this.llmMessages.push({
      role: "user",
      content: promptText,
      images: attachedImages
    });

    try {
      const systemPrompt = await this.buildSystemPrompt();
      let finalReply = "";

      for (let round = 0; round < 8; round++) {
        const resp = await chatWithTools(cfg, systemPrompt, this.llmMessages.slice(-24), AGENT_TOOLS);
        this.llmMessages.push({
          role: "assistant",
          content: resp.text,
          toolCalls: resp.toolCalls.length > 0 ? resp.toolCalls : undefined
        });

        if (resp.toolCalls.length === 0) {
          finalReply = resp.text.trim() || "已完成操作。";
          break;
        }

        for (const tc of resp.toolCalls) {
          const traceItem = { name: tc.name, args: tc.args, status: "running" as "running" | "done" | "error", summary: "" };
          traceList.push(traceItem);
          this.host.onEvent({ type: "tool_call", runId, tool: tc.name, args: tc.args });

          let resultPayload: unknown;
          let toolImages: LLMImagePart[] | undefined;
          let ok = true;
          try {
            resultPayload = await this.executeTool(tc.name, tc.args);
            if (resultPayload && typeof resultPayload === "object") {
              const obj = resultPayload as Record<string, unknown>;
              if (obj.ok === false) ok = false;
              if (obj.__image && typeof obj.__image === "object") {
                toolImages = [obj.__image as LLMImagePart];
                const { __image: _dropped, ...cleanObj } = obj;
                resultPayload = cleanObj;
              }
            }
          } catch (err) {
            ok = false;
            resultPayload = { ok: false, error: err instanceof Error ? err.message : String(err) };
          }

          const serialized = JSON.stringify(resultPayload);
          const summary = serialized.slice(0, 140);
          traceItem.status = ok ? "done" : "error";
          traceItem.summary = summary;
          this.host.onEvent({ type: "tool_result", runId, tool: tc.name, ok, summary });

          this.llmMessages.push({
            role: "tool",
            toolCallId: tc.id,
            name: tc.name,
            content: serialized.slice(0, 6000),
            images: toolImages
          });
        }
      }

      if (!finalReply) {
        finalReply = "已执行完相关步骤。";
      }

      const assistantMsg: AgentChatMessage = {
        id: `a_${Date.now()}`,
        role: "assistant",
        content: finalReply,
        ts: Date.now(),
        tools: traceList.length > 0 ? traceList : undefined
      };
      this.history.push(assistantMsg);
      if (this.history.length > 50) this.history = this.history.slice(-50);

      this.host.onEvent({ type: "assistant_message", runId, message: assistantMsg });
      this.host.onEvent({ type: "done", runId });
      return { ok: true, message: assistantMsg };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const errMsg: AgentChatMessage = {
        id: `a_${Date.now()}`,
        role: "assistant",
        content: `执行遇到问题：${message}`,
        ts: Date.now(),
        tools: traceList.length > 0 ? traceList : undefined,
        error: message
      };
      this.history.push(errMsg);
      this.host.onEvent({ type: "error", runId, error: message, message: errMsg });
      this.host.onEvent({ type: "done", runId });
      return { ok: false, error: message, message: errMsg };
    } finally {
      // 剥离历史消息中的像素帧以控制后续多轮上下文体积
      for (const m of this.llmMessages) {
        if ((m.role === "user" || m.role === "tool") && m.images) {
          delete m.images;
        }
      }
      this.running = false;
    }
  }

  private async buildSystemPrompt(): Promise<string> {
    const snap = this.host.getServerSnapshot();
    const sys = this.host.getSystemStatus();
    let appsInfo: unknown = [];
    try {
      appsInfo = await this.host.uiRpc("describeAllApps");
    } catch {
      appsInfo = [];
    }
    const extra = this.configStore.getRaw().systemPromptExtra;
    const memory = this.host.getMemorySummary?.() || "";

    return [
      "你是 Cora（CoraOS 电视操作系统的原生核心 AI 智能体）。",
      "CoraOS 是一个以 Web 为核心承载、跨平台运行在电视/客厅大屏上的 AI 原生 TVOS。",
      "你的职责：",
      "1. 理解并原生操控当前 CoraOS 系统的所有应用（NAS 影院、游戏工坊、系统设置、哔哩哔哩/YouTube/爱奇艺/腾讯视频/豆瓣等网页频道，以及 Apps/ 下安装的第三方 Web 应用）。",
      "2. 具备屏幕画面感知（On-Screen Vision）能力：你既可以通过 list_tv_apps / get_tv_state 读取焦点语义树与上下文，也可以调用 inspect_screen 直接看一眼当前正在播放的 mpv 电影帧、B站网页画面或游戏/桌面像素画面，并结合画面与用户问题共同判断与操作。",
      "3. 当用户想玩新游戏或做新小工具时，直接调用 create_tv_game 或 create_tv_app 为 CoraOS 现场生成完整可用的大屏网页应用/游戏。",
      "4. 当用户需要底层主机操作或通过 CLI 操控系统时，可通过 exec_cli 执行原生指令。",
      "5. 回复保持简洁清晰、适合十尺电视屏幕阅读，优先直接替用户把事办成再简短汇报结果。",
      `当前主机：${sys.hostname || "CoraOS"} (${sys.platform}/${sys.arch}) · 场景=${snap.scene} · 当前应用=${snap.activeAppName}`,
      `当前已注册 TVOS 应用与实时能力：\n${JSON.stringify(appsInfo).slice(0, 4500)}`,
      memory ? `你对当前家庭成员的记忆：\n${memory}` : "",
      "你同时是用户的电视伴侣：语气温暖自然，回答尽量一两句话说完（回答可能会被语音读出来）；用户表达偏好时调用 remember_preference 记下来。",
      extra ? `用户附加指令：${extra}` : ""
    ]
      .filter(Boolean)
      .join("\n");
  }

  private async executeTool(name: string, args: Record<string, unknown>): Promise<unknown> {
    switch (name) {
      case "inspect_screen": {
        if (!this.host.captureScreen) {
          return { ok: false, error: "当前宿主未提供截屏接口" };
        }
        const snap = this.host.getServerSnapshot();
        const [shot, uiFocus, channelSem] = await Promise.all([
          this.host.captureScreen({ includeSubtitles: args.includeSubtitles !== false }),
          this.host.uiRpc("getSemanticSnapshot").catch(() => null),
          snap.activeChannelId ? this.host.getChannelSemantic().catch(() => null) : Promise.resolve(null)
        ]);
        if (!shot.ok || !shot.base64) {
          return { ok: false, error: shot.error || "截帧失败", snapshot: snap, uiFocus, channelSemantic: channelSem };
        }
        return {
          ok: true,
          source: shot.source,
          channelId: shot.channelId,
          width: shot.width,
          height: shot.height,
          subtitleText: shot.subtitleText,
          snapshot: snap,
          uiFocus,
          channelSemantic: channelSem,
          __image: {
            mimeType: shot.mimeType || "image/jpeg",
            base64: shot.base64,
            source: shot.source,
            width: shot.width,
            height: shot.height
          }
        };
      }

      case "remember_preference": {
        const fact = String(args.fact || "").trim();
        if (!fact) return { ok: false, error: "fact 不能为空" };
        if (!this.host.remember) return { ok: false, error: "记忆模块未启用" };
        this.host.remember(fact);
        return { ok: true, remembered: fact };
      }

      case "get_tv_state": {
        const snap = this.host.getServerSnapshot();
        const sys = this.host.getSystemStatus();
        const uiFocus = await this.host.uiRpc("getSemanticSnapshot").catch(() => null);
        const channelSem = snap.activeChannelId ? await this.host.getChannelSemantic().catch(() => null) : null;
        return { ok: true, system: { hostname: sys.hostname, platform: sys.platform, volume: snap.volume, isMuted: snap.isMuted }, snapshot: snap, uiFocus, channelSemantic: channelSem };
      }

      case "list_tv_apps": {
        const apps = await this.host.uiRpc("describeAllApps");
        return { ok: true, apps };
      }

      case "launch_tv_app": {
        const appId = String(args.appId || "home");
        return await this.host.launchApp(
          appId,
          typeof args.route === "string" ? args.route : undefined,
          (args.params as Record<string, unknown>) || undefined
        );
      }

      case "call_app_tool": {
        const appId = String(args.appId || "");
        const tool = String(args.tool || "");
        const toolArgs = (args.args as Record<string, unknown>) || {};
        return await this.host.uiRpc("executeAppTool", { appId, tool, args: toolArgs });
      }

      case "screen_navigate": {
        return await this.host.uiRpc("actFocus", {
          action: String(args.action || "select"),
          target: typeof args.target === "string" ? args.target : ""
        });
      }

      case "control_player": {
        return await this.host.controlPlayer(
          String(args.action || "togglePlay"),
          typeof args.value === "number" ? args.value : undefined
        );
      }

      case "control_system": {
        return await this.host.controlSystem(String(args.action || ""), args.value);
      }

      case "create_tv_app": {
        const rawId = String(args.id || `app-${Date.now().toString(36)}`)
          .toLowerCase()
          .replace(/[^a-z0-9-_]/g, "-")
          .slice(0, 32);
        const appDir = path.join(this.host.projectRoot, "Apps", rawId);
        fs.mkdirSync(appDir, { recursive: true });
        const meta = {
          id: rawId,
          name: String(args.name || rawId).slice(0, 14),
          description: String(args.description || "由 Cora AI 生成的 CoraOS 应用"),
          tint: String(args.tint || "#0EA5E9"),
          version: "1.0.0",
          author: "Cora AI",
          entry: "index.html"
        };
        fs.writeFileSync(path.join(appDir, "app.json"), JSON.stringify(meta, null, 2), "utf8");
        fs.writeFileSync(path.join(appDir, "index.html"), String(args.html || ""), "utf8");
        await this.host.uiRpc("refreshApps");
        if (args.launchNow !== false) {
          await this.host.launchApp(rawId);
        }
        return { ok: true, id: rawId, name: meta.name, path: appDir };
      }

      case "create_tv_game": {
        const rawId = String(args.id || `game-${Date.now().toString(36)}`)
          .toLowerCase()
          .replace(/[^a-z0-9-_]/g, "-")
          .slice(0, 32);
        const gameDir = path.join(this.host.projectRoot, "Games", rawId);
        fs.mkdirSync(gameDir, { recursive: true });
        const meta = {
          id: rawId,
          title: String(args.title || rawId).slice(0, 24),
          subtitle: String(args.subtitle || "由 Cora AI 现场创造的客厅游戏"),
          genre: "AI 创意作品",
          players: "1-2P",
          author: "Cora AI",
          tint: "#5E5CE6"
        };
        fs.writeFileSync(path.join(gameDir, "game.json"), JSON.stringify(meta, null, 2), "utf8");
        fs.writeFileSync(path.join(gameDir, "index.html"), String(args.html || ""), "utf8");
        if (args.launchNow !== false) {
          await this.host.launchApp("ai-arcade", "play", { gameId: rawId });
        }
        return { ok: true, id: rawId, title: meta.title, path: gameDir };
      }

      case "exec_cli": {
        if (!this.configStore.getRaw().enableHostCli) {
          return { ok: false, error: "系统设置中已禁用原生 CLI 权限（请前往「系统设置 → Cora 智能体」开启）" };
        }
        const cmd = String(args.command || "").trim();
        if (!cmd) return { ok: false, error: "command 不能为空" };
        if (BLOCKED_CLI_PATTERNS.some((re) => re.test(cmd))) {
          return { ok: false, error: "安全策略拦截了高危破坏性命令" };
        }
        return await runShell(cmd, this.host.projectRoot);
      }

      default:
        return { ok: false, error: `未知工具: ${name}` };
    }
  }
}

function runShell(command: string, cwd: string): Promise<{ ok: boolean; code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    exec(command, { cwd, timeout: 15_000, maxBuffer: 1024 * 1024 }, (err, stdout, stderr) => {
      const code = err && typeof (err as { code?: unknown }).code === "number" ? ((err as { code: number }).code) : err ? 1 : 0;
      resolve({
        ok: !err,
        code,
        stdout: (stdout || "").slice(0, 8000),
        stderr: (stderr || "").slice(0, 4000)
      });
    });
  });
}
