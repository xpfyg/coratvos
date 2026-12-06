import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { FocusScope, useFocusable } from "../focus/react";
import { NativeBridge, type AIConfigSnapshot, type AIStreamEvent } from "../bridge/nativeBridge";
import { useSystem } from "../apps/AppManager";
import { InputRouter } from "../input/InputRouter";
import { useI18n } from "../i18n";
import { Speech } from "./speech";
import "./cora-hud.css";

/**
 * Cora 边缘光（Edge Glow）
 *
 * 不是对话框：没有聊天记录、没有面板。
 * - 唤起：屏幕四周浮现流动的光环，底部只出现一条极简输入胶囊
 * - 思考 / 执行：光环加速流动，底部一行字说明 Cora 正在做什么
 * - 回答：一行字幕浮现，数秒后随光环一起退去
 * - 由手机 / CLI 触发的 Agent 任务同样会点亮边缘光 —— AI 是系统的一等公民
 */

type Phase = "idle" | "listening" | "thinking" | "acting" | "speaking" | "error";

const EASE_OUT = [0.32, 0.72, 0, 1] as const;

export const CoraAgentHUD: React.FC<{ open: boolean; onClose: () => void }> = ({ open, onClose }) => {
  const { launch, apps } = useSystem();
  const { t } = useI18n();
  const [config, setConfig] = useState<AIConfigSnapshot | null>(null);
  const [phase, setPhase] = useState<Phase>("idle");
  const [caption, setCaption] = useState("");
  const [echo, setEcho] = useState("");
  const [input, setInput] = useState("");
  const fadeTimer = useRef<number | null>(null);
  const appsRef = useRef(apps);
  appsRef.current = apps;
  const openRef = useRef(open);
  openRef.current = open;
  const phaseRef = useRef<Phase>(phase);
  phaseRef.current = phase;

  const clearFade = () => {
    if (fadeTimer.current !== null) {
      window.clearTimeout(fadeTimer.current);
      fadeTimer.current = null;
    }
  };

  /** 回答 / 报错展示一段时间后，光环与字幕一起退去 */
  const scheduleRetreat = useCallback(
    (ms: number) => {
      clearFade();
      fadeTimer.current = window.setTimeout(() => {
        setPhase("idle");
        setCaption("");
        setEcho("");
        if (openRef.current) onClose();
      }, ms);
    },
    [onClose]
  );

  const appName = (id: unknown) => {
    const s = String(id ?? "");
    if (!s || s === "home") return t("hud.desktop");
    return appsRef.current.find((a) => a.id === s)?.name ?? s;
  };

  const describeTool = (tool: string, args?: Record<string, unknown>): string => {
    switch (tool) {
      case "inspect_screen":
        return t("hud.toolInspect");
      case "get_tv_state":
        return t("hud.toolState");
      case "list_tv_apps":
        return t("hud.toolApps");
      case "launch_tv_app":
        return args?.appId === "home" ? t("hud.toolHome") : t("hud.toolLaunch", { name: appName(args?.appId) });
      case "call_app_tool":
        return t("hud.toolAppAction", { name: appName(args?.appId) });
      case "screen_navigate":
        return t("hud.toolNav");
      case "control_player":
        return t("hud.toolPlayer");
      case "control_system":
        return t("hud.toolSystem");
      case "exec_cli":
        return t("hud.toolCli");
      default:
        return t("hud.toolDefault");
    }
  };

  // 唤起时读取配置，进入「聆听」
  useEffect(() => {
    if (!open) return;
    clearFade();
    NativeBridge.sound("ai");
    setPhase((p) => (p === "idle" || p === "speaking" || p === "error" ? "listening" : p));
    void NativeBridge.ai.getConfig().then(setConfig).catch(() => {});
  }, [open]);

  // 主动收起：若没有任务在跑，立即退回 idle
  useEffect(() => {
    if (open) return;
    setPhase((p) => (p === "listening" ? "idle" : p));
    setInput("");
    setRemoteVoice(null);
  }, [open]);

  // 订阅 Agent 事件流（无论是否由本机唤起：手机 / CLI 触发也会点亮边缘光）
  useEffect(() => {
    return NativeBridge.ai.onEvent((ev: AIStreamEvent) => {
      if (ev.type === "thinking") {
        clearFade();
        setPhase("thinking");
        setCaption("");
      } else if (ev.type === "tool_call" && ev.tool) {
        clearFade();
        setPhase("acting");
        setCaption(describeTool(ev.tool, ev.args));
      } else if (ev.type === "assistant_message" && ev.message) {
        const text = ev.message.content || t("hud.okReply");
        setPhase("speaking");
        setCaption(text);
        void Speech.speak(text, { purpose: "reply" });
        scheduleRetreat(Math.min(9000, Math.max(3800, text.length * 140)));
      } else if (ev.type === "error") {
        setPhase("error");
        setCaption(ev.error || ev.message?.content || t("hud.errorFallback"));
        scheduleRetreat(5200);
      } else if (ev.type === "done") {
        if (phaseRef.current === "thinking" || phaseRef.current === "acting") {
          scheduleRetreat(600);
        }
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scheduleRetreat]);

  useEffect(() => () => clearFade(), []);

  // 手机遥控器 / 网页频道覆盖胶囊动作：voice 实时转写、submit 提交文本
  const [remoteVoice, setRemoteVoice] = useState<string | null>(null);
  const sendRef = useRef<(overrideText?: string) => Promise<void>>(async () => {});
  useEffect(() => {
    return NativeBridge.onRemoteCommand((cmd) => {
      if (cmd.type !== "ai") return;
      if (cmd.action === "submit") {
        if (cmd.text?.trim()) {
          void sendRef.current(cmd.text);
        }
        return;
      }
      if (cmd.action !== "voice") return;
      const text = cmd.text || "";
      switch (cmd.stringValue) {
        case "start":
          clearFade();
          Speech.stop();
          setCaption("");
          setEcho("");
          setPhase("listening");
          setRemoteVoice(text);
          break;
        case "partial":
          setRemoteVoice(text);
          break;
        case "end":
          setRemoteVoice(null);
          if (text.trim()) {
            setEcho(text.trim());
            setPhase("thinking");
          }
          break;
        case "cancel":
          setRemoteVoice(null);
          break;
      }
    });
  }, []);

  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useLayoutEffect(() => {
    if (!open) return;
    const offModal = InputRouter.pushModalOverlay("ai");
    const offBack = InputRouter.pushBackHandler(() => {
      onCloseRef.current();
      return true;
    });
    return () => {
      offBack();
      offModal();
    };
  }, [open]);

  const busy = phase === "thinking" || phase === "acting";
  const visible = open || phase !== "idle";
  const needsKey = open && config !== null && !config.hasApiKey;
  const showInput = open && !busy && phase !== "speaking" && !needsKey;
  const lineText = needsKey ? "尚未配置 API Key · 按 OK 前往设置" : caption;

  const send = async (overrideText?: string) => {
    const text = (overrideText ?? input).trim();
    if (!text || busy) return;
    setInput("");
    setEcho(text);
    setCaption("");
    setPhase("thinking");
    clearFade();
    try {
      const res = await NativeBridge.ai.sendMessage(text);
      if (!res.ok && res.error) {
        setPhase("error");
        setCaption(res.error);
        scheduleRetreat(5200);
      } else if (res.message?.content && phaseRef.current !== "speaking") {
        // 事件流未送达时（例如非原生宿主）用 HTTP 返回兜底展示回答
        const replyText = res.message.content;
        setPhase("speaking");
        setCaption(replyText);
        void Speech.speak(replyText, { purpose: "reply" });
        scheduleRetreat(Math.min(9000, Math.max(3800, replyText.length * 140)));
      }
    } catch {
      setPhase("error");
      setCaption("连接 Cora 服务失败");
      scheduleRetreat(4200);
    }
  };
  sendRef.current = send;

  // 通知宿主同步全局系统级边缘光与底部胶囊到任何原生 Web 频道之上（保持全屏不缩小）
  useEffect(() => {
    NativeBridge.ai.setHudState({
      visible,
      captureInput: open,
      phase,
      echo: visible && busy ? echo : "",
      lineText: visible && !showInput ? lineText : "",
      showInput,
      needsKey,
      remoteVoice
    });
  }, [visible, open, phase, busy, echo, lineText, showInput, needsKey, remoteVoice]);

  const goSettings = () => {
    onClose();
    launch("tv-settings", { route: "tab", params: { tab: "ai" } });
  };

  return (
    <>
      <AnimatePresence>
        {visible && (
          <motion.div
            key="cora-edge"
            className="cora-edge"
            data-phase={phase}
            aria-hidden
            initial={{ opacity: 0, clipPath: "inset(100% 0% 0% 0%)" }}
            animate={{ opacity: 1, clipPath: "inset(0% 0% 0% 0%)" }}
            exit={{ opacity: 0, clipPath: "inset(0% 0% 100% 0%)" }}
            transition={{ duration: 0.62, ease: EASE_OUT }}
          >
            <div className="cora-edge-blur is-bloom">
              <div className="cora-edge-ring" />
            </div>
            <div className="cora-edge-blur is-glow">
              <div className="cora-edge-ring" />
            </div>
            <div className="cora-edge-ring is-line" />
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {visible && (lineText || echo || showInput) && (
          <motion.div
            key="cora-scrim"
            className="cora-bottom-scrim"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.4, ease: EASE_OUT }}
          />
        )}
      </AnimatePresence>

      <div className="cora-bottom" data-phase={phase}>
        <AnimatePresence mode="popLayout">
          {visible && echo && busy && (
            <motion.div
              key={`echo-${echo}`}
              className="cora-echo"
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -8 }}
              transition={{ duration: 0.36, ease: EASE_OUT }}
            >
              {echo}
            </motion.div>
          )}
        </AnimatePresence>

        <AnimatePresence mode="wait">
          {visible && lineText && !showInput && (
            <motion.div
              key={`line-${phase}-${lineText}`}
              className={`cora-line ${phase === "speaking" ? "is-answer" : ""} ${phase === "error" ? "is-error" : ""}`}
              initial={{ opacity: 0, y: 18, filter: "blur(10px)" }}
              animate={{ opacity: 1, y: 0, filter: "blur(0px)" }}
              exit={{ opacity: 0, y: -10, filter: "blur(8px)" }}
              transition={{ duration: 0.42, ease: EASE_OUT }}
            >
              {lineText}
            </motion.div>
          )}
        </AnimatePresence>

        <AnimatePresence>
          {open && (showInput || needsKey) && (
            <FocusScope id="cora-hud" active={open}>
              <motion.div
                key="cora-pill"
                initial={{ opacity: 0, y: 24, scale: 0.94 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: 16, scale: 0.96 }}
                transition={{ type: "spring", stiffness: 320, damping: 30 }}
              >
                {needsKey ? (
                  <KeyHintTrigger onSelect={goSettings} />
                ) : remoteVoice !== null ? (
                  <div className="cora-pill is-voice">
                    <span className="cora-pill-orb" />
                    <span className={`cora-voice-text ${remoteVoice ? "" : "is-placeholder"}`}>
                      {remoteVoice ? (remoteVoice.length > 28 ? `…${remoteVoice.slice(-28)}` : remoteVoice) : t("hud.listening")}
                    </span>
                    <span className="cora-voice-bars" aria-hidden>
                      <i />
                      <i />
                      <i />
                      <i />
                    </span>
                  </div>
                ) : (
                  <CoraPill value={input} onChange={setInput} onSubmit={() => void send()} />
                )}
              </motion.div>
            </FocusScope>
          )}
        </AnimatePresence>
      </div>
    </>
  );
};

/** 极简输入胶囊：没有边框、没有按钮，只有一枚呼吸光点与一行文字 */
const CoraPill: React.FC<{ value: string; onChange: (v: string) => void; onSubmit: () => void }> = ({
  value,
  onChange,
  onSubmit
}) => {
  const { t } = useI18n();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const { ref, focusSelf } = useFocusable<HTMLDivElement>({
    autoFocus: true,
    aiLabel: t("cc.tileCoraTitle"),
    aiRole: "textbox",
    onSelect: () => inputRef.current?.focus()
  });

  useEffect(() => {
    const t = window.setTimeout(() => inputRef.current?.focus(), 60);
    return () => window.clearTimeout(t);
  }, []);

  return (
    <div ref={ref} className="cora-pill" onClick={() => inputRef.current?.focus()}>
      <span className="cora-pill-orb" />
      <input
        ref={inputRef}
        type="text"
        value={value}
        spellCheck={false}
        autoComplete="off"
        onFocus={focusSelf}
        onChange={(e) => onChange(e.target.value)}
        placeholder={t("hud.inputPlaceholder")}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            onSubmit();
          }
        }}
      />
    </div>
  );
};

const KeyHintTrigger: React.FC<{ onSelect: () => void }> = ({ onSelect }) => {
  const { ref } = useFocusable<HTMLDivElement>({
    autoFocus: true,
    aiLabel: "前往配置 Cora API Key",
    aiRole: "button",
    onSelect
  });
  return <div ref={ref} className="cora-key-hint-anchor" onClick={onSelect} />;
};
