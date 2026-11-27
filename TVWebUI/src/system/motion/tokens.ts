/**
 * CoraOS Motion Tokens ·「有重量的弹簧」
 * 所有位移/缩放动效必须使用以下弹簧之一；透明度类使用 ease.fade。
 */
import type { Transition } from "motion/react";

export const spring = {
  /** 焦点抬起 / 放大：≈180ms 到位，轻微过冲 */
  focus: { type: "spring", stiffness: 420, damping: 30, mass: 0.9 },
  /** 行列滚动、焦点跟随 */
  move: { type: "spring", stiffness: 300, damping: 34, mass: 1 },
  /** 应用启动/返回的共享元素转场 ≈450ms */
  launch: { type: "spring", stiffness: 220, damping: 28, mass: 1 },
  /** Sheet / 抽屉 / 模态 */
  sheet: { type: "spring", stiffness: 260, damping: 30, mass: 1 }
} satisfies Record<string, Transition>;

export const ease = {
  out: [0.32, 0.72, 0, 1] as [number, number, number, number],
  inOut: [0.65, 0, 0.35, 1] as [number, number, number, number],
  /** 启动/返回：起步干脆、收尾极长的指数减速，全程连续无停顿 */
  launch: [0.22, 0.9, 0.24, 1] as [number, number, number, number]
};

/**
 * 应用启动 / 返回时间轴（单一 progress 0↔1 驱动卡片、首页缩放压暗、闪屏与内容交叉淡入）。
 * 使用固定时长缓动而非弹簧：弹簧的收尾长尾会在转场中段形成可感知的停顿。
 */
export const launchTiming = {
  open: { duration: 0.56, ease: ease.launch },
  close: { duration: 0.46, ease: ease.launch }
};

export const duration = {
  fade: 0.32,
  shelfCrossfade: 0.6,
  ambient: 0.9,
  kenBurns: 14,
  shelfAutoAdvance: 8,
  idleDriftDelay: 3,
  toast: 1.8
};

export const fade: Transition = { duration: duration.fade, ease: ease.out };

/** 文字逐行上浮的错峰 */
export const stagger = 0.04;

export const prefersReducedMotion = (): boolean =>
  typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
