import { useEffect, type RefObject } from "react";
import { FocusEngine } from "../focus/FocusEngine";
import { prefersReducedMotion } from "./tokens";

/**
 * 焦点视差：把遥控器手指位置 / 鼠标位置平滑成 CSS 变量 --tx / --ty（-1..1），
 * 由样式决定如何使用（倾斜、图层位移、镜面高光）。
 * 采用事件按需唤醒机制：仅在焦点移动或鼠标悬停期间运行 rAF，收敛回正后立即彻底停止 rAF（静置 0 FPS）。
 */
export function useParallax(ref: RefObject<HTMLElement | null>, active: boolean) {
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (prefersReducedMotion()) {
      el.style.setProperty("--tx", "0");
      el.style.setProperty("--ty", "0");
      return;
    }

    let x = parseFloat(el.style.getPropertyValue("--tx")) || 0;
    let y = parseFloat(el.style.getPropertyValue("--ty")) || 0;
    let vx = 0;
    let vy = 0;
    let raf = 0;
    let last = performance.now();
    let pointer: { x: number; y: number; ts: number } | null = null;

    const K = 170; // 刚度
    const C = 20; // 阻尼

    const ensureRunning = () => {
      if (raf !== 0) return;
      last = performance.now();
      raf = requestAnimationFrame(step);
    };

    const onMove = (e: MouseEvent) => {
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return;
      pointer = {
        x: ((e.clientX - r.left) / r.width) * 2 - 1,
        y: ((e.clientY - r.top) / r.height) * 2 - 1,
        ts: performance.now()
      };
      ensureRunning();
    };
    const onLeave = () => {
      pointer = null;
      ensureRunning();
    };

    let unsubFocus: (() => void) | null = null;
    if (active) {
      el.addEventListener("mousemove", onMove);
      el.addEventListener("mouseleave", onLeave);
      unsubFocus = FocusEngine.subscribe(() => {
        if (FocusEngine.tilt.active) ensureRunning();
      });
    }

    const step = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;

      let tx = 0;
      let ty = 0;
      let waitingPointerExpiry = false;
      if (active) {
        const t = FocusEngine.tilt;
        if (pointer && now - pointer.ts < 1800) {
          tx = pointer.x;
          ty = pointer.y;
          waitingPointerExpiry = true;
        } else if (t.active && now - t.ts < 900) {
          tx = t.x;
          ty = t.y;
          waitingPointerExpiry = true;
        } else {
          pointer = null;
        }
      }

      vx += (K * (tx - x) - C * vx) * dt;
      vy += (K * (ty - y) - C * vy) * dt;
      x += vx * dt;
      y += vy * dt;
      el.style.setProperty("--tx", x.toFixed(4));
      el.style.setProperty("--ty", y.toFixed(4));

      const settled =
        !waitingPointerExpiry &&
        Math.abs(tx - x) < 0.002 &&
        Math.abs(ty - y) < 0.002 &&
        Math.abs(vx) < 0.01 &&
        Math.abs(vy) < 0.01;
      if (settled) {
        x = tx;
        y = ty;
        vx = 0;
        vy = 0;
        el.style.setProperty("--tx", tx === 0 ? "0" : tx.toFixed(4));
        el.style.setProperty("--ty", ty === 0 ? "0" : ty.toFixed(4));
        raf = 0;
        return;
      }
      raf = requestAnimationFrame(step);
    };

    const hasInitialMotion =
      Math.abs(x) > 0.002 ||
      Math.abs(y) > 0.002 ||
      (active && FocusEngine.tilt.active && performance.now() - FocusEngine.tilt.ts < 900);
    if (hasInitialMotion) {
      ensureRunning();
    } else if (!active) {
      el.style.setProperty("--tx", "0");
      el.style.setProperty("--ty", "0");
    }

    return () => {
      if (raf !== 0) cancelAnimationFrame(raf);
      raf = 0;
      unsubFocus?.();
      el.removeEventListener("mousemove", onMove);
      el.removeEventListener("mouseleave", onLeave);
    };
  }, [ref, active]);
}
