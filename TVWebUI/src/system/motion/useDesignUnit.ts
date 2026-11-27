import { useEffect, useState } from "react";

const compute = () => Math.min(window.innerWidth / 1920, window.innerHeight / 1080);

/** 1 个设计像素对应的屏幕像素（与 CSS --u 一致：1920×1080 等比适配，取较小边） */
export function useDesignUnit(): number {
  const [u, setU] = useState(compute);
  useEffect(() => {
    const on = () => setU(compute());
    window.addEventListener("resize", on);
    return () => window.removeEventListener("resize", on);
  }, []);
  return u;
}

/** 视口高度（随窗口变化） */
export function useViewportHeight(): number {
  const [h, setH] = useState(() => window.innerHeight);
  useEffect(() => {
    const on = () => setH(window.innerHeight);
    window.addEventListener("resize", on);
    return () => window.removeEventListener("resize", on);
  }, []);
  return h;
}

export const designUnit = compute;
