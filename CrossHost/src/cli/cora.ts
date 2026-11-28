#!/usr/bin/env node
import fs from "node:fs";
import process from "node:process";

const args = process.argv.slice(2);
const jsonFlag = args.includes("--json");
const cleanArgs = args.filter((a) => a !== "--json");

async function resolveBaseUrl(): Promise<string> {
  if (process.env.CORA_HOST_URL) {
    return process.env.CORA_HOST_URL.replace(/\/+$/, "");
  }
  const basePort = Number(process.env.CORA_PORT || 8765);
  for (let i = 0; i < 10; i++) {
    const candidate = `http://127.0.0.1:${basePort + i}`;
    try {
      const res = await fetch(`${candidate}/api/state`, { signal: AbortSignal.timeout(450) });
      if (res.ok) return candidate;
    } catch {
      /* try next port */
    }
  }
  throw new Error("未检测到正在运行的 CoraOS 宿主，请先启动 ./start.sh 或设置 CORA_HOST_URL");
}

async function reqJson(base: string, pathname: string, method = "GET", body?: unknown): Promise<unknown> {
  const headers: Record<string, string> = {};
  if (body) headers["Content-Type"] = "application/json";
  const adminToken = process.env.CORA_ADMIN_TOKEN?.trim();
  if (adminToken) headers["X-Cora-Token"] = adminToken;

  const res = await fetch(`${base}${pathname}`, {
    method,
    headers: Object.keys(headers).length > 0 ? headers : undefined,
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(60_000)
  });
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    return { raw: text, status: res.status };
  }
}

function printOut(data: unknown) {
  if (jsonFlag || typeof data !== "string") {
    console.log(JSON.stringify(data, null, 2));
  } else {
    console.log(data);
  }
}

function showHelp() {
  console.log(`CoraOS 原生命令行工具 (cora)

用法：
  cora status                                查看系统状态、当前应用与播放进度
  cora apps                                  列出全部 TVOS 应用及 AI 声明能力
  cora open <appId> [route]                  启动指定 TV 应用（如 nas-cinema / app-store / cora-board）
  cora home                                  返回 CoraOS 桌面首页
  cora back                                  发送返回键
  cora focus [list|up|down|left|right|select|target <名称>]
                                             读取屏幕焦点树或直接操控焦点
  cora screen [output.jpg]                   抓取当前电视实时画面（mpv 电影帧 / 网页频道 / 桌面）
  cora tool <appId> <tool> [jsonArgs]        直接调用某个 TV 应用暴露的 AI 工具
  cora player <toggle|seek <秒>|delta <秒>|rate <倍速>|audio <编号>|stop>
                                             原生控制当前播放器
  cora volume <0-100|+N|-N|mute>             调节系统音量或静音
  cora hud <open|close|toggle>               打开/关闭屏幕上的 Cora 边缘光
  cora config [show|set --provider <p> --base-url <u> --model <m> --key <k> --vision <auto|always|off>]
                                             查看或配置大模型 API Key 与看屏模式
  cora ask [--screen] <自然语言指令...>       向 Cora AI Agent 下达原生指令（--screen 强制附带当前画面）
  cora say <文字> [--mood happy|curious|sleepy|surprised|peek] [--mute]
                                             让电视上的 Cora 光灵说一句话（可语音播报）
  cora companion [show|set --watch on|off --interval <分钟> --proactive on|off --tts off|mimo|doubao
                 --mimo-key <k> --voice <音色> --doubao-appid <id> --doubao-token <t> --doubao-voice <voice_type>]
                                             查看或配置电视伴侣与语音大模型
  cora memory [show|forget]                  查看或清空当前成员的伴侣记忆
  cora help                                  显示本帮助

选项：
  --json                                     以原始 JSON 输出
  环境变量 CORA_HOST_URL                      指定远程 CoraOS 主机地址（默认自动探测 127.0.0.1:8765）`);
}

async function main() {
  const cmd = cleanArgs[0] || "help";
  if (cmd === "help" || cmd === "-h" || cmd === "--help") {
    showHelp();
    return;
  }

  const base = await resolveBaseUrl();

  switch (cmd) {
    case "status": {
      const [state, sys] = await Promise.all([
        reqJson(base, "/api/state"),
        reqJson(base, "/api/system/status")
      ]);
      printOut({ state, system: sys });
      return;
    }

    case "apps": {
      const [uiApps, installed] = await Promise.all([
        reqJson(base, "/api/ui/apps").catch(() => null),
        reqJson(base, "/api/apps")
      ]);
      const installedList = Array.isArray((installed as { apps?: unknown[] })?.apps)
        ? ((installed as { apps: unknown[] }).apps)
        : [];
      const uiList = Array.isArray(uiApps)
        ? uiApps
        : Array.isArray((uiApps as { apps?: unknown[] })?.apps)
          ? ((uiApps as { apps: unknown[] }).apps)
          : [];
      printOut({
        apps: uiList.length > 0 ? uiList : installedList,
        installedApps: installedList
      });
      return;
    }

    case "open": {
      const appId = cleanArgs[1];
      const route = cleanArgs[2];
      if (!appId) throw new Error("用法: cora open <appId> [route]");
      const res = await reqJson(base, "/api/ui/launch", "POST", { appId, route });
      printOut(res);
      return;
    }

    case "home": {
      printOut(await reqJson(base, "/api/cmd", "POST", { type: "home" }));
      return;
    }

    case "back": {
      printOut(await reqJson(base, "/api/cmd", "POST", { type: "nav", key: "back" }));
      return;
    }

    case "focus": {
      const sub = cleanArgs[1] || "list";
      if (sub === "list") {
        printOut(await reqJson(base, "/api/ui/focus"));
      } else if (sub === "target") {
        const target = cleanArgs.slice(2).join(" ");
        if (!target) throw new Error("用法: cora focus target <名称>");
        printOut(await reqJson(base, "/api/ui/focus", "POST", { action: "select_target", target }));
      } else {
        printOut(await reqJson(base, "/api/ui/focus", "POST", { action: sub }));
      }
      return;
    }

    case "screen": {
      const outPath = cleanArgs[1];
      const shot = (await reqJson(base, "/api/ui/screenshot")) as {
        ok?: boolean;
        source?: string;
        channelId?: string;
        mimeType?: string;
        base64?: string;
        width?: number;
        height?: number;
        subtitleText?: string | null;
        error?: string;
      };
      if (outPath && shot.ok && shot.base64) {
        fs.writeFileSync(outPath, Buffer.from(shot.base64, "base64"));
      }
      printOut({
        ok: !!shot.ok,
        source: shot.source,
        channelId: shot.channelId,
        width: shot.width,
        height: shot.height,
        subtitleText: shot.subtitleText,
        savedTo: outPath && shot.ok && shot.base64 ? outPath : undefined,
        error: shot.error
      });
      if (!shot.ok) process.exitCode = 1;
      return;
    }

    case "say": {
      const rest = cleanArgs.slice(1);
      let mood: string | undefined;
      const words: string[] = [];
      let speak = true;
      for (let i = 0; i < rest.length; i++) {
        if (rest[i] === "--mood" && rest[i + 1]) {
          mood = rest[i + 1];
          i++;
        } else if (rest[i] === "--mute") {
          speak = false;
        } else {
          words.push(rest[i]);
        }
      }
      const text = words.join(" ").trim();
      if (!text) throw new Error("用法: cora say <文字> [--mood happy] [--mute]");
      printOut(await reqJson(base, "/api/ai/companion/say", "POST", { text, mood, speak }));
      return;
    }

    case "companion": {
      const sub = cleanArgs[1] || "show";
      if (sub === "show") {
        printOut(await reqJson(base, "/api/ai/companion/config"));
        return;
      }
      if (sub === "set") {
        const onOff = (v: string) => v === "on" || v === "true" || v === "1";
        const patch: Record<string, unknown> = {};
        const mimo: Record<string, unknown> = {};
        const doubao: Record<string, unknown> = {};
        for (let i = 2; i < cleanArgs.length; i++) {
          const flag = cleanArgs[i];
          const val = cleanArgs[i + 1];
          if (val === undefined) break;
          if (flag === "--enabled") patch.enabled = onOff(val);
          else if (flag === "--watch") patch.watchAlong = onOff(val);
          else if (flag === "--interval") patch.watchAlongIntervalMin = Number(val);
          else if (flag === "--proactive") patch.proactive = onOff(val);
          else if (flag === "--pause-peek") patch.pausePeek = onOff(val);
          else if (flag === "--tts") patch.ttsProvider = val;
          else if (flag === "--speak-replies") patch.speakReplies = onOff(val);
          else if (flag === "--mimo-key") mimo.apiKey = val;
          else if (flag === "--mimo-url") mimo.baseURL = val;
          else if (flag === "--voice") mimo.voice = val;
          else if (flag === "--doubao-appid") doubao.appId = val;
          else if (flag === "--doubao-token") doubao.accessToken = val;
          else if (flag === "--doubao-voice") doubao.voiceType = val;
          else continue;
          i++;
        }
        if (Object.keys(mimo).length) patch.mimo = mimo;
        if (Object.keys(doubao).length) patch.doubao = doubao;
        printOut(await reqJson(base, "/api/ai/companion/config", "POST", patch));
        return;
      }
      throw new Error("用法: cora companion [show | set --watch on --tts mimo --mimo-key ...]");
    }

    case "memory": {
      const sub = cleanArgs[1] || "show";
      if (sub === "forget") printOut(await reqJson(base, "/api/ai/memory/forget", "POST", {}));
      else printOut(await reqJson(base, "/api/ai/memory"));
      return;
    }

    case "tool": {
      const appId = cleanArgs[1];
      const tool = cleanArgs[2];
      const rawArgs = cleanArgs[3] ? JSON.parse(cleanArgs[3]) : {};
      if (!appId || !tool) throw new Error("用法: cora tool <appId> <tool> [jsonArgs]");
      printOut(await reqJson(base, "/api/ui/tool", "POST", { appId, tool, args: rawArgs }));
      return;
    }

    case "player": {
      const sub = cleanArgs[1] || "toggle";
      const val = cleanArgs[2] !== undefined ? Number(cleanArgs[2]) : undefined;
      const map: Record<string, string> = {
        toggle: "togglePlay",
        seek: "seekTo",
        delta: "seekDelta",
        rate: "setRate",
        audio: "selectAudioTrack",
        stop: "stop"
      };
      const action = map[sub] || sub;
      printOut(await reqJson(base, "/api/ui/player", "POST", { action, value: val }));
      return;
    }

    case "volume": {
      const v = cleanArgs[1];
      if (!v) throw new Error("用法: cora volume <0-100|+N|-N|mute>");
      if (v === "mute") {
        printOut(await reqJson(base, "/api/system/volume", "POST", { toggleMute: true }));
      } else if (v.startsWith("+") || v.startsWith("-")) {
        printOut(await reqJson(base, "/api/system/volume", "POST", { delta: Number(v) }));
      } else {
        printOut(await reqJson(base, "/api/system/volume", "POST", { volume: Number(v) }));
      }
      return;
    }

    case "hud": {
      const act = cleanArgs[1] || "toggle";
      printOut(await reqJson(base, "/api/cmd", "POST", { type: "ai", action: act }));
      return;
    }

    case "config": {
      const sub = cleanArgs[1] || "show";
      if (sub === "show") {
        printOut(await reqJson(base, "/api/ai/config"));
        return;
      }
      if (sub === "set") {
        const patch: Record<string, unknown> = {};
        for (let i = 2; i < cleanArgs.length; i++) {
          const flag = cleanArgs[i];
          const val = cleanArgs[i + 1];
          if (flag === "--provider" && val) { patch.provider = val; i++; }
          else if (flag === "--base-url" && val) { patch.baseURL = val; i++; }
          else if (flag === "--model" && val) { patch.model = val; i++; }
          else if (flag === "--key" && val) { patch.apiKey = val; i++; }
          else if (flag === "--cli" && val) { patch.enableHostCli = val === "true" || val === "1"; i++; }
          else if (flag === "--vision" && val) { patch.visionMode = val; i++; }
        }
        printOut(await reqJson(base, "/api/ai/config", "POST", patch));
        return;
      }
      throw new Error("用法: cora config [show | set --provider ... --base-url ... --model ... --key ... --vision ...]");
    }

    case "ask": {
      const rawPromptArgs = cleanArgs.slice(1);
      const includeScreen = rawPromptArgs.includes("--screen");
      const text = rawPromptArgs.filter((a) => a !== "--screen").join(" ").trim();
      if (!text) throw new Error("用法: cora ask [--screen] <自然语言指令>");
      const res = (await reqJson(base, "/api/ai/chat", "POST", { text, includeScreen })) as {
        ok?: boolean;
        message?: { content?: string };
        error?: string;
      };
      if (jsonFlag) {
        printOut(res);
      } else if (res.ok && res.message?.content) {
        console.log(res.message.content);
      } else {
        console.error(res.error || JSON.stringify(res));
        process.exitCode = 1;
      }
      return;
    }

    default:
      throw new Error(`未知命令：${cmd}，请运行 cora help 查看用法`);
  }
}

main().catch((err) => {
  console.error(`[cora] ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
