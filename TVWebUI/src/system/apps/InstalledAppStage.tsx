import React, { useEffect, useRef } from "react";
import { FocusScope } from "../focus/react";
import { FocusEngine } from "../focus/FocusEngine";
import { InputRouter } from "../input/InputRouter";
import { NativeBridge } from "../bridge/nativeBridge";
import { AppAIRegistry, type RuntimeToolSpec } from "../ai/AppAIRegistry";
import type { InstalledAppManifest, LaunchParams } from "./types";

interface Props {
  app: InstalledAppManifest;
  launch: LaunchParams;
  onExit: () => void;
}

/**
 * 运行在 CoraOS 沙盒中的第三方 / AI 生成 Web TVOS 应用容器。
 * 自动注入 window.CoraApp SDK：
 *   - 空间焦点导航（自动扫描 button / a[href] / [data-cora-focusable]）
 *   - CoraApp.setContext(obj) 上报实时语义状态
 *   - CoraApp.registerTool(name, desc, fn, params?) 向系统 Cora Agent 暴露原生技能
 */
export const InstalledAppStage: React.FC<Props> = ({ app, launch, onExit }) => {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const cleanupsRef = useRef<Array<() => void>>([]);
  const activeNavIndexRef = useRef(0);

  useEffect(() => {
    NativeBridge.syncRemoteState({ scene: "app.installed", activeAppName: app.name });
  }, [app.name]);

  useEffect(() => {
    return InputRouter.pushBackHandler(() => {
      onExit();
      return true;
    });
  }, [onExit]);

  useEffect(() => {
    return InputRouter.pushCommandHandler((cmd) => {
      if (cmd.type !== "nav") return false;
      const win = iframeRef.current?.contentWindow;
      const doc = iframeRef.current?.contentDocument;
      if (!win || !doc) return false;

      if (cmd.key === "back") {
        onExit();
        return true;
      }

      const focusables = getIframeFocusables(doc);
      if (focusables.length === 0) return false;

      if (cmd.key === "select") {
        const cur = focusables[Math.min(activeNavIndexRef.current, focusables.length - 1)];
        if (cur) cur.click();
        return true;
      }

      if (cmd.key === "right" || cmd.key === "down") {
        activeNavIndexRef.current = (activeNavIndexRef.current + 1) % focusables.length;
        highlightIframeNode(focusables, activeNavIndexRef.current);
        return true;
      }

      if (cmd.key === "left" || cmd.key === "up") {
        activeNavIndexRef.current = (activeNavIndexRef.current - 1 + focusables.length) % focusables.length;
        highlightIframeNode(focusables, activeNavIndexRef.current);
        return true;
      }

      return false;
    });
  }, [onExit]);

  useEffect(() => {
    return () => {
      for (const fn of cleanupsRef.current) fn();
      cleanupsRef.current = [];
      AppAIRegistry.clearAppRuntime(app.id);
    };
  }, [app.id]);

  const handleLoad = () => {
    const iframe = iframeRef.current;
    if (!iframe) return;
    for (const fn of cleanupsRef.current) fn();
    cleanupsRef.current = [];

    try {
      const win = iframe.contentWindow as (Window & { CoraApp?: unknown }) | null;
      const doc = iframe.contentDocument;
      if (!win || !doc) return;

      // 注入极简焦点高亮样式
      if (!doc.getElementById("cora-app-focus-style")) {
        const style = doc.createElement("style");
        style.id = "cora-app-focus-style";
        style.textContent = `
          [data-cora-active="true"] {
            outline: 3px solid rgba(255,255,255,0.95) !important;
            outline-offset: 4px !important;
            transform: scale(1.04);
            transition: transform 180ms ease;
          }
        `;
        doc.head?.appendChild(style);
      }

      win.CoraApp = {
        appId: app.id,
        launchParams: launch,
        setContext(ctx: Record<string, unknown>) {
          AppAIRegistry.setLiveContext(app.id, ctx || {});
        },
        registerTool(
          name: string,
          description: string,
          handler: (args: Record<string, unknown>) => Promise<unknown> | unknown,
          parameters?: RuntimeToolSpec["parameters"]
        ) {
          const off = AppAIRegistry.registerLiveHandler(app.id, name, handler, {
            name,
            description,
            parameters
          });
          cleanupsRef.current.push(off);
        },
        toast(text: string) {
          AppAIRegistry.getController().toast(text);
        },
        exit() {
          onExit();
        }
      };

      // 内置默认语义扫描工具，让所有安装的 Web App 天生支持 AI 查看页面与点击按钮
      const offScan = AppAIRegistry.registerLiveHandler(
        app.id,
        "get_page_state",
        () => {
          const nodes = getIframeFocusables(doc).map((el, i) => ({
            index: i,
            label: (el.textContent || el.getAttribute("aria-label") || el.tagName).replace(/\s+/g, " ").trim().slice(0, 80)
          }));
          return {
            ok: true,
            appId: app.id,
            title: doc.title || app.name,
            liveContext: AppAIRegistry.describeAllApps(),
            focusableItems: nodes
          };
        },
        { name: "get_page_state", description: "读取当前安装的 TV 应用页面文本与可点击按钮列表" }
      );
      cleanupsRef.current.push(offScan);

      const offClick = AppAIRegistry.registerLiveHandler(
        app.id,
        "click_element",
        (args) => {
          const target = String(args.target || "").trim().toLowerCase();
          const nodes = getIframeFocusables(doc);
          const idx = Number(args.index);
          let picked: HTMLElement | undefined;
          if (Number.isInteger(idx) && idx >= 0 && idx < nodes.length) {
            picked = nodes[idx];
          } else if (target) {
            picked = nodes.find((el) =>
              (el.textContent || el.getAttribute("aria-label") || "").toLowerCase().includes(target)
            );
          }
          if (!picked) return { ok: false, error: `未找到按钮: ${target || idx}` };
          picked.click();
          return { ok: true, clicked: (picked.textContent || "").trim().slice(0, 60) };
        },
        {
          name: "click_element",
          description: "在当前 TV 应用中按文字或序号点击某个元素",
          parameters: {
            target: { type: "string", description: "按钮或卡片文字" },
            index: { type: "number", description: "元素序号（可选）" }
          }
        }
      );
      cleanupsRef.current.push(offClick);

      win.dispatchEvent(new CustomEvent("cora:ready", { detail: { appId: app.id, launch } }));
      FocusEngine.markInput();
    } catch {
      /* 跨域安装应用静默降级 */
    }
  };

  return (
    <FocusScope id={`installed:${app.id}`}>
      <div style={{ position: "fixed", inset: 0, background: "#050507" }}>
        <iframe
          ref={iframeRef}
          src={app.entryUrl}
          title={app.name}
          onLoad={handleLoad}
          style={{ width: "100%", height: "100%", border: "none", display: "block" }}
        />
      </div>
    </FocusScope>
  );
};

function getIframeFocusables(doc: Document): HTMLElement[] {
  const nodes = Array.from(
    doc.querySelectorAll<HTMLElement>("[data-cora-focusable], button, a[href], input, [role='button'], [tabindex='0']")
  );
  return nodes.filter((el) => {
    const r = el.getBoundingClientRect();
    return r.width > 4 && r.height > 4;
  });
}

function highlightIframeNode(nodes: HTMLElement[], idx: number) {
  nodes.forEach((n, i) => {
    if (i === idx) {
      n.setAttribute("data-cora-active", "true");
      n.focus();
      n.scrollIntoView({ behavior: "smooth", block: "nearest" });
    } else {
      n.removeAttribute("data-cora-active");
    }
  });
}
