import type React from "react";
import type { ReactAppManifest } from "./types";
import type { AppProps } from "./types";

type AppComponent = React.ComponentType<AppProps>;
const resolved = new Map<string, AppComponent>();
const pending = new Map<string, Promise<AppComponent>>();

/** 预加载应用模块（图标获焦时调用），保证启动转场第一帧之前内容已可同步渲染 */
export function preloadApp(app: ReactAppManifest): Promise<AppComponent> {
  const hit = resolved.get(app.id);
  if (hit) return Promise.resolve(hit);
  let p = pending.get(app.id);
  if (!p) {
    p = app.entry().then((m) => {
      resolved.set(app.id, m.default);
      return m.default;
    });
    pending.set(app.id, p);
  }
  return p;
}

export function getResolvedApp(id: string): AppComponent | undefined {
  return resolved.get(id);
}
