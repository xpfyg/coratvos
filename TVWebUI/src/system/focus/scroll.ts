import type { Rect } from "./spatial";

export type TVScrollMode = "auto" | "center" | "nearest" | "top" | "none";

interface PendingScrollTarget {
  left: number;
  top: number;
  expiresAt: number;
}

const pendingScrollMap = new WeakMap<HTMLElement, PendingScrollTarget>();
const PENDING_TTL_MS = 320;

export function isScrollableAxis(overflowValue: string, scrollSize: number, clientSize: number): boolean {
  const scrollableOverflow = overflowValue === "auto" || overflowValue === "scroll" || overflowValue === "overlay";
  return scrollableOverflow && scrollSize > clientSize + 2;
}

function getDesignUnitPx(): number {
  if (typeof window === "undefined") return 1;
  return Math.min(window.innerWidth / 1920, window.innerHeight / 1080) || 1;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function getPendingTarget(scroller: HTMLElement): PendingScrollTarget | null {
  const entry = pendingScrollMap.get(scroller);
  if (!entry) return null;
  if (typeof performance !== "undefined" && performance.now() > entry.expiresAt) {
    pendingScrollMap.delete(scroller);
    return null;
  }
  return entry;
}

function hasScrollDisabledAncestor(el: HTMLElement): boolean {
  let cur: HTMLElement | null = el;
  while (cur) {
    if (cur.getAttribute?.("data-tv-scroll") === "none") return true;
    cur = cur.parentElement;
  }
  return false;
}

/**
 * 智能双向视口滚动引擎：
 * - 严格只滚动 `overflow: auto | scroll | overlay` 的可滚动容器，永不误滚 `overflow: hidden | clip`
 * - 支持自动吸顶（回到列表顶部时完整露出首屏标题/海报）、平滑居中及安全边距
 * - 记录 pending target 供 `getCompensatedRect` 抵消连按方向键时的平滑动画中间态坐标漂移
 */
export function scrollElementIntoView(el: HTMLElement | null, mode: TVScrollMode = "auto"): void {
  if (!el || mode === "none") return;
  if (typeof window === "undefined" || typeof getComputedStyle !== "function") return;
  if (typeof el.getBoundingClientRect !== "function") return;
  if (hasScrollDisabledAncestor(el)) return;

  const u = getDesignUnitPx();
  const safePadY = 72 * u;
  const safePadX = 90 * u;

  let cur: HTMLElement | null = el.parentElement;
  while (cur && cur !== document.documentElement) {
    const style = getComputedStyle(cur);
    const canScrollY = isScrollableAxis(style.overflowY, cur.scrollHeight, cur.clientHeight);
    const canScrollX = isScrollableAxis(style.overflowX, cur.scrollWidth, cur.clientWidth);

    if (canScrollY || canScrollX) {
      const elRect = el.getBoundingClientRect();
      const scrollerRect = cur.getBoundingClientRect();
      const maxTop = Math.max(0, cur.scrollHeight - cur.clientHeight);
      const maxLeft = Math.max(0, cur.scrollWidth - cur.clientWidth);

      const pending = getPendingTarget(cur);
      const baseTop = pending ? pending.top : cur.scrollTop;
      const baseLeft = pending ? pending.left : cur.scrollLeft;

      let nextTop = cur.scrollTop;
      let nextLeft = cur.scrollLeft;

      if (canScrollY) {
        const itemTop = elRect.top - scrollerRect.top + cur.scrollTop;
        if (mode === "top" || (mode === "auto" && itemTop < cur.clientHeight * 0.42)) {
          nextTop = 0;
        } else if (mode === "nearest") {
          const itemBottom = itemTop + elRect.height;
          if (itemTop - safePadY < baseTop) {
            nextTop = itemTop - safePadY;
          } else if (itemBottom + safePadY > baseTop + cur.clientHeight) {
            nextTop = itemBottom + safePadY - cur.clientHeight;
          } else {
            nextTop = baseTop;
          }
        } else {
          nextTop = itemTop - (cur.clientHeight - elRect.height) / 2;
        }
        nextTop = clamp(nextTop, 0, maxTop);
      }

      if (canScrollX) {
        const itemLeft = elRect.left - scrollerRect.left + cur.scrollLeft;
        if (mode === "top" || (mode === "auto" && itemLeft < cur.clientWidth * 0.28)) {
          nextLeft = 0;
        } else if (mode === "nearest") {
          const itemRight = itemLeft + elRect.width;
          if (itemLeft - safePadX < baseLeft) {
            nextLeft = itemLeft - safePadX;
          } else if (itemRight + safePadX > baseLeft + cur.clientWidth) {
            nextLeft = itemRight + safePadX - cur.clientWidth;
          } else {
            nextLeft = baseLeft;
          }
        } else {
          nextLeft = itemLeft - (cur.clientWidth - elRect.width) / 2;
        }
        nextLeft = clamp(nextLeft, 0, maxLeft);
      }

      const deltaY = Math.abs(nextTop - cur.scrollTop);
      const deltaX = Math.abs(nextLeft - cur.scrollLeft);
      if (deltaY > 2 || deltaX > 2) {
        const now = typeof performance !== "undefined" ? performance.now() : Date.now();
        pendingScrollMap.set(cur, { left: nextLeft, top: nextTop, expiresAt: now + PENDING_TTL_MS });
        if (typeof cur.scrollTo === "function") {
          cur.scrollTo({ left: nextLeft, top: nextTop, behavior: "smooth" });
        } else {
          cur.scrollLeft = nextLeft;
          cur.scrollTop = nextTop;
        }
      }
    }

    if (cur === document.body) break;
    cur = cur.parentElement;
  }
}

/**
 * 读取带平滑滚动目标补偿的视觉矩形，防止连按方向键时因滚动动画尚未结束而算偏候选焦点。
 */
export function getCompensatedRect(el: HTMLElement | null): Rect {
  if (!el || typeof el.getBoundingClientRect !== "function") {
    return { left: 0, top: 0, width: 100, height: 40 };
  }
  const r = el.getBoundingClientRect();
  let dx = 0;
  let dy = 0;
  let cur = el.parentElement;
  while (cur && cur !== document.documentElement) {
    const pending = getPendingTarget(cur);
    if (pending) {
      dx += cur.scrollLeft - pending.left;
      dy += cur.scrollTop - pending.top;
    }
    cur = cur.parentElement;
  }
  return {
    left: r.left + dx,
    top: r.top + dy,
    width: r.width,
    height: r.height
  };
}
