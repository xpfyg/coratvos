import { useEffect, type RefObject } from "react";
import { FocusEngine } from "../focus/FocusEngine";
import { duration, prefersReducedMotion } from "./tokens";

/**
 * 焦点视差：把遥控器手指位置 / 鼠标位置 / 空闲呼吸平滑成 CSS 变量 --tx / --ty（-1..1），
 * 由样式决定如何使用（倾斜、图层位移、镜面高光）。只在 active（获得焦点）时运行 rAF。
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
    const focusedAt = performance.now();

    const onMove = (e: MouseEvent) => {
      const r = el.getBoundingClientRect();
      pointer = {
        x: ((e.clientX - r.left) / r.width) * 2 - 1,
        y: ((e.clientY - r.top) / r.height) * 2 - 1,
        ts: performance.now()
      };
    };
    const onLeave = () => {
      pointer = null;
    };
    if (active) {
      el.addEventListener("mousemove", onMove);
      el.addEventListener("mouseleave", onLeave);
    }

    const K = 170; // 刚度
    const C = 20; // 阻尼

    const step = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;

      let tx = 0;
      let ty = 0;
      if (active) {
        const t = FocusEngine.tilt;
        const idleFor = (now - Math.max(FocusEngine.lastInputTs, focusedAt)) / 1000;
        if (pointer && now - pointer.ts < 2500) {
          tx = pointer.x;
          ty = pointer.y;
        } else if (t.active && now - t.ts < 1200) {
          tx = t.x;
          ty = t.y;
        } else if (idleFor > duration.idleDriftDelay) {
          // 空闲呼吸：极轻微的利萨如漂移
          const s = now / 1000;
          const ramp = Math.min(1, (idleFor - duration.idleDriftDelay) / 1.5);
          tx = Math.sin(s * 0.75) * 0.32 * ramp;
          ty = Math.cos(s * 0.55) * 0.22 * ramp;
        }
      }

      vx += (K * (tx - x) - C * vx) * dt;
      vy += (K * (ty - y) - C * vy) * dt;
      x += vx * dt;
      y += vy * dt;
      el.style.setProperty("--tx", x.toFixed(4));
      el.style.setProperty("--ty", y.toFixed(4));

      const settled = !active && Math.abs(x) < 0.002 && Math.abs(y) < 0.002 && Math.abs(vx) < 0.01;
      if (settled) {
        el.style.setProperty("--tx", "0");
        el.style.setProperty("--ty", "0");
        return;
      }
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);

    return () => {
      cancelAnimationFrame(raf);
      el.removeEventListener("mousemove", onMove);
      el.removeEventListener("mouseleave", onLeave);
    };
  }, [ref, active]);
}
