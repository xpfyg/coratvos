import React, { useCallback, useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { FocusEngine } from "../focus/FocusEngine";
import { NativeBridge, type AIStreamEvent } from "../bridge/nativeBridge";
import type { CompanionMood } from "../bridge/types";
import { useSystem } from "../apps/AppManager";
import { Speech } from "./speech";
import "./cora-spirit.css";

/**
 * Cora 流体光灵 —— 电视伴侣的形象本体
 *
 * - 平时静静浮在桌面右上角，眼神跟随遥控器焦点
 * - 深夜或久未操作会打盹；焦点每次移动它都会轻轻“注意到”
 * - 选片犹豫、每日问候、暂停凝视、陪看模式时探出来说一句（可语音）
 * - Agent 思考时眼睛望向上方、流光加速；说话时随语音音量呼吸
 */

type SpiritMood = CompanionMood | "talking";

const HESITATE_WINDOW_MS = 25_000;
const HESITATE_MIN_MOVES = 8;
const HESITATE_COOLDOWN_MS = 4 * 60_000;

export const CoraSpirit: React.FC<{ suppressed?: boolean }> = ({ suppressed = false }) => {
  const { phase, activeApp, aiOpen } = useSystem();
  const rootRef = useRef<HTMLDivElement | null>(null);
  const orbRef = useRef<HTMLDivElement | null>(null);
  const [mood, setMood] = useState<SpiritMood>("idle");
  const [line, setLine] = useState<{ id: string; text: string } | null>(null);
  const [agentBusy, setAgentBusy] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [noticed, setNoticed] = useState(0);
  const lineTimer = useRef<number | null>(null);
  const moodTimer = useRef<number | null>(null);
  const focusTrail = useRef<Array<{ ts: number; label: string }>>([]);
  const lastHesitateTs = useRef(0);
  const phaseRef = useRef(phase);
  phaseRef.current = phase;
  const appRef = useRef(activeApp?.id);
  appRef.current = activeApp?.id;

  const onHome = phase === "home";

  // ---------------- 视线追随焦点 ----------------
  const lookAt = useCallback((x: number, y: number) => {
    const orb = orbRef.current;
    if (!orb) return;
    const r = orb.getBoundingClientRect();
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    const dx = x - cx;
    const dy = y - cy;
    const dist = Math.max(1, Math.hypot(dx, dy));
    const k = Math.min(1, dist / 600);
    orb.style.setProperty("--look-x", `${((dx / dist) * k).toFixed(3)}`);
    orb.style.setProperty("--look-y", `${((dy / dist) * k).toFixed(3)}`);
  }, []);

  useEffect(() => {
    const follow = () => {
      const rect = FocusEngine.getFocusedRect();
      if (rect) lookAt(rect.left + rect.width / 2, rect.top + rect.height / 2);
      setNoticed((n) => n + 1);

      // 选片犹豫：短时间内在桌面 / 影院海报间来回翻动却没有打开任何内容
      const inBrowse = phaseRef.current === "home" || (phaseRef.current === "open" && appRef.current === "nas-cinema");
      if (!inBrowse) {
        focusTrail.current = [];
        return;
      }
      const now = Date.now();
      const label = FocusEngine.getFocusedLabel();
      focusTrail.current = [...focusTrail.current.filter((f) => now - f.ts < HESITATE_WINDOW_MS), { ts: now, label }];
      const distinct = new Set(focusTrail.current.map((f) => f.label).filter(Boolean));
      if (
        focusTrail.current.length >= HESITATE_MIN_MOVES &&
        distinct.size >= 4 &&
        now - focusTrail.current[0].ts > 12_000 &&
        now - lastHesitateTs.current > HESITATE_COOLDOWN_MS
      ) {
        lastHesitateTs.current = now;
        const browsed = Array.from(distinct).slice(-8);
        const seconds = Math.round((now - focusTrail.current[0].ts) / 1000);
        focusTrail.current = [];
        void NativeBridge.companion
          .trigger("hesitation", {
            where: phaseRef.current === "home" ? "桌面" : "NAS 影院片库",
            seconds,
            focusedLabel: label,
            browsed
          })
          .catch(() => {});
      }
    };
    return FocusEngine.subscribe(follow);
  }, [lookAt]);

  // 空闲短窗口内偶尔环顾四周；超过 45 秒无操作后保持平静平视，避免持续唤醒合成器
  useEffect(() => {
    if (suppressed) return;
    const id = window.setInterval(() => {
      const idleMs = performance.now() - FocusEngine.lastInputTs;
      if (idleMs < 6000) return;
      if (idleMs > 45_000) {
        const orb = orbRef.current;
        if (orb && (orb.style.getPropertyValue("--look-x") !== "0" || orb.style.getPropertyValue("--look-y") !== "0.06")) {
          orb.style.setProperty("--look-x", "0");
          orb.style.setProperty("--look-y", "0.06");
        }
        return;
      }
      const w = window.innerWidth;
      const h = window.innerHeight;
      lookAt(Math.random() * w, h * (0.3 + Math.random() * 0.6));
    }, 8000);
    return () => window.clearInterval(id);
  }, [lookAt, suppressed]);

  // 打盹：深夜，或长时间无人操作
  const [drowsy, setDrowsy] = useState(false);
  useEffect(() => {
    const check = () => {
      const h = new Date().getHours();
      const idleLong = performance.now() - FocusEngine.lastInputTs > 3 * 60_000;
      setDrowsy(idleLong || h >= 23 || h < 6);
    };
    check();
    const id = window.setInterval(check, 15_000);
    const unsub = FocusEngine.subscribe(check);
    return () => {
      window.clearInterval(id);
      unsub();
    };
  }, []);

  // ---------------- 说话音量驱动呼吸 ----------------
  useEffect(() => Speech.subscribe(setSpeaking), []);
  useEffect(() => {
    if (!speaking) {
      orbRef.current?.style.setProperty("--amp", "0");
      return;
    }
    let raf = 0;
    const tick = () => {
      orbRef.current?.style.setProperty("--amp", Speech.amp.toFixed(3));
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [speaking]);

  // ---------------- 伴侣台词 ----------------
  const showLine = useCallback((text: string, nextMood: SpiritMood, ttlMs: number) => {
    if (lineTimer.current) window.clearTimeout(lineTimer.current);
    if (moodTimer.current) window.clearTimeout(moodTimer.current);
    setLine({ id: `${Date.now()}`, text });
    setMood(nextMood);
    lineTimer.current = window.setTimeout(() => setLine(null), ttlMs);
    moodTimer.current = window.setTimeout(() => setMood("idle"), ttlMs + 600);
  }, []);

  useEffect(() => {
    return NativeBridge.ai.onEvent((ev: AIStreamEvent) => {
      if (ev.type === "thinking") setAgentBusy(true);
      else if (ev.type === "done") setAgentBusy(false);
      else if (ev.type === "companion" && ev.text) {
        showLine(ev.text, ev.mood || "happy", ev.ttlMs || 5000);
        if (ev.speak) void Speech.speak(ev.text, { mood: ev.mood, purpose: "companion" });
      }
    });
  }, [showLine]);

  // 每日第一次见面打个招呼（宿主按成员档案每天去重）
  useEffect(() => {
    const t = window.setTimeout(() => {
      if (phaseRef.current === "home") void NativeBridge.companion.trigger("greeting").catch(() => {});
    }, 3500);
    return () => window.clearTimeout(t);
  }, []);

  // 用户唤起 Cora 时让位给边缘光，并停止伴侣语音
  useEffect(() => {
    if (aiOpen) {
      setLine(null);
      Speech.stop();
    }
  }, [aiOpen]);

  // 焦点每次移动，光灵轻轻“注意到”
  const [pulse, setPulse] = useState(false);
  useEffect(() => {
    if (noticed === 0) return;
    setPulse(true);
    const t = window.setTimeout(() => setPulse(false), 260);
    return () => window.clearTimeout(t);
  }, [noticed]);

  const effectiveMood: SpiritMood = speaking
    ? "talking"
    : agentBusy
      ? "thinking"
      : mood !== "idle"
        ? mood
        : drowsy
          ? "sleepy"
          : "idle";

  // 仅在桌面常驻；其他场景只有搭话时探出来；屏保激活时完全退避
  const visible = !suppressed && !aiOpen && (onHome || !!line || speaking);

  return (
    <AnimatePresence>
      {visible && (
        <motion.div
          ref={rootRef}
          key="cora-spirit"
          className={`cora-spirit ${onHome ? "is-home" : "is-floating"}`}
          initial={{ opacity: 0, scale: 0.6, y: -16 }}
          animate={{ opacity: 1, scale: 1, y: 0 }}
          exit={{ opacity: 0, scale: 0.7, y: -10 }}
          transition={{ type: "spring", stiffness: 260, damping: 22 }}
          aria-hidden
        >
          <AnimatePresence mode="wait">
            {line && (
              <motion.div
                key={line.id}
                className="cora-spirit-bubble"
                initial={{ opacity: 0, x: 18, scale: 0.92 }}
                animate={{ opacity: 1, x: 0, scale: 1 }}
                exit={{ opacity: 0, x: 10, scale: 0.96 }}
                transition={{ type: "spring", stiffness: 300, damping: 28 }}
              >
                {line.text}
              </motion.div>
            )}
          </AnimatePresence>

          <div ref={orbRef} className={`cora-orb ${pulse ? "is-noticing" : ""}`} data-mood={effectiveMood}>
            <div className="cora-orb-aura" />
            <div className="cora-orb-body">
              <div className="cora-orb-swirl" />
              <div className="cora-orb-core" />
              <div className="cora-orb-sheen" />
              <div className="cora-orb-eyes">
                <span className="cora-eye is-left" />
                <span className="cora-eye is-right" />
              </div>
            </div>
            {effectiveMood === "sleepy" && <span className="cora-orb-zzz">z</span>}
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
