/**
 * 空间导航纯函数：给定当前矩形与候选矩形，找出指定方向上最合适的下一个焦点。
 * 评分 = 主轴距离 + 次轴偏移 × 权重；与当前元素在次轴上有投影重叠的候选优先。
 */
export type Direction = "up" | "down" | "left" | "right";

export interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface Candidate<T = string> {
  id: T;
  rect: Rect;
}

const center = (r: Rect) => ({ x: r.left + r.width / 2, y: r.top + r.height / 2 });

function overlap(a0: number, a1: number, b0: number, b1: number): number {
  return Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));
}

export function scoreCandidate(from: Rect, to: Rect, dir: Direction): number | null {
  const fc = center(from);
  const tc = center(to);
  const EPS = 1;

  let primary: number;
  let secondary: number;
  let ov: number;

  switch (dir) {
    case "right":
      if (to.left + EPS < from.left + from.width * 0.5 || tc.x <= fc.x + EPS) return null;
      primary = Math.max(0, to.left - (from.left + from.width));
      secondary = Math.abs(tc.y - fc.y);
      ov = overlap(from.top, from.top + from.height, to.top, to.top + to.height);
      break;
    case "left":
      if (to.left + to.width - EPS > from.left + from.width * 0.5 || tc.x >= fc.x - EPS) return null;
      primary = Math.max(0, from.left - (to.left + to.width));
      secondary = Math.abs(tc.y - fc.y);
      ov = overlap(from.top, from.top + from.height, to.top, to.top + to.height);
      break;
    case "down":
      if (to.top + EPS < from.top + from.height * 0.5 || tc.y <= fc.y + EPS) return null;
      primary = Math.max(0, to.top - (from.top + from.height));
      secondary = Math.abs(tc.x - fc.x);
      ov = overlap(from.left, from.left + from.width, to.left, to.left + to.width);
      break;
    case "up":
      if (to.top + to.height - EPS > from.top + from.height * 0.5 || tc.y >= fc.y - EPS) return null;
      primary = Math.max(0, from.top - (to.top + to.height));
      secondary = Math.abs(tc.x - fc.x);
      ov = overlap(from.left, from.left + from.width, to.left, to.left + to.width);
      break;
  }

  // 有投影重叠的候选强烈优先（同一行/列）
  const alignedBonus = ov > 0 ? 0 : 10000;
  return alignedBonus + primary + secondary * 2.2;
}

export function findNext<T>(from: Rect, candidates: Candidate<T>[], dir: Direction): T | null {
  let best: T | null = null;
  let bestScore = Infinity;
  for (const c of candidates) {
    const s = scoreCandidate(from, c.rect, dir);
    if (s !== null && s < bestScore) {
      bestScore = s;
      best = c.id;
    }
  }
  return best;
}

/** 最靠左上的候选（作为某个作用域的默认焦点） */
export function topLeftMost<T>(candidates: Candidate<T>[]): T | null {
  let best: T | null = null;
  let bestScore = Infinity;
  for (const c of candidates) {
    const s = c.rect.top * 4 + c.rect.left;
    if (s < bestScore) {
      bestScore = s;
      best = c.id;
    }
  }
  return best;
}
