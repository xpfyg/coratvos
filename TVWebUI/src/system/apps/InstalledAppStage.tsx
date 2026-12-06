import React, { useEffect, useLayoutEffect, useRef } from "react";
import { FocusScope } from "../focus/react";
import { FocusEngine } from "../focus/FocusEngine";
import { findNext, topLeftMost, type Candidate, type Direction } from "../focus/spatial";
import { scrollElementIntoView } from "../focus/scroll";
import { InputRouter } from "../input/InputRouter";
import { attachTextInputDocument, isEditableTextElement } from "../input/textInputBridge";
import { NativeBridge } from "../bridge/nativeBridge";
import { AppAIRegistry, type RuntimeToolSpec } from "../ai/AppAIRegistry";
import type { InstalledAppManifest, LaunchParams } from "./types";

interface Props {
  app: InstalledAppManifest;
  launch: LaunchParams;
  active?: boolean;
  onExit: () => void;
}

/**
 * 运行在 CoraOS 沙盒中的第三方 / AI 生成 Web TVOS 应用容器（window.CoraApp v2.0）。
 * 自动注入能力：
 *   - 2D 空间几何焦点导航 + 智能视口滚动（扫描 [data-cora-focusable] / button / a[href] / input）
 *   - CoraApp.storage.load() / save() 宿主持久化存储
 *   - CoraApp.setContext(obj) & CoraApp.registerTool(...) 原生 AI 技能注册
 */
export const InstalledAppStage: React.FC<Props> = ({ app, launch, active = true, onExit }) => {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const cleanupsRef = useRef<Array<() => void>>([]);
  const activeNodeRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!active) return;
    NativeBridge.syncRemoteState({ scene: "app.installed", activeAppName: app.name });
  }, [app.name, active]);

  useLayoutEffect(() => {
    if (!active) return;
    return InputRouter.pushBackHandler(() => {
      if (InputRouter.isModalOverlayActive()) return false;
      onExit();
      return true;
    });
  }, [onExit, active]);

  useLayoutEffect(() => {
    if (!active) return;
    return InputRouter.pushCommandHandler((cmd) => {
      if (cmd.type !== "nav") return false;
      if (InputRouter.isModalOverlayActive()) return false;
      const doc = iframeRef.current?.contentDocument;
      if (!doc) return false;

      const focusables = getIframeFocusables(doc);
      if (focusables.length === 0) return false;

      let cur = activeNodeRef.current;
      if (!cur || !doc.contains(cur)) {
        const candidates: Candidate<HTMLElement>[] = focusables.map((el) => ({
          id: el,
          rect: el.getBoundingClientRect()
        }));
        cur = topLeftMost(candidates);
        if (cur) highlightIframeElement(focusables, cur);
        activeNodeRef.current = cur;
        return true;
      }

      if (cmd.key === "select") {
        cur.click();
        return true;
      }

      if (cmd.key === "up" || cmd.key === "down" || cmd.key === "left" || cmd.key === "right") {
        const from = cur.getBoundingClientRect();
        const candidates: Candidate<HTMLElement>[] = focusables
          .filter((el) => el !== cur)
          .map((el) => ({ id: el, rect: el.getBoundingClientRect() }));
        const next = findNext(from, candidates, cmd.key as Direction);
        if (next) {
          activeNodeRef.current = next;
          highlightIframeElement(focusables, next);
        }
        return true;
      }

      return false;
    });
  }, [active]);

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
    activeNodeRef.current = null;

    try {
      const win = iframe.contentWindow as (Window & { CoraApp?: unknown }) | null;
      const doc = iframe.contentDocument;
      if (!win || !doc) return;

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
        version: "2.0",
        appId: app.id,
        launchParams: launch,
        storage: {
          load: () => NativeBridge.appStore.load(app.id),
          save: (data: Record<string, unknown>) => NativeBridge.appStore.save(app.id, data),
          clear: () => NativeBridge.appStore.clear(app.id)
        },
        launchApp(targetAppId: string, params?: LaunchParams) {
          AppAIRegistry.getController().launch(targetAppId, params);
        },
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

      const offScan = AppAIRegistry.registerLiveHandler(
        app.id,
        "get_page_state",
        () => {
          const nodes = getIframeFocusables(doc).map((el, i) => ({
            index: i,
            label: getNodeLabel(el)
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
            picked = nodes.find((el) => getNodeLabel(el).toLowerCase().includes(target));
          }
          if (!picked) return { ok: false, error: `未找到按钮: ${target || idx}` };
          activeNodeRef.current = picked;
          highlightIframeElement(nodes, picked);
          picked.click();
          return { ok: true, clicked: getNodeLabel(picked) };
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

      const initialNodes = getIframeFocusables(doc);
      if (initialNodes.length > 0) {
        const first = topLeftMost(initialNodes.map((el) => ({ id: el, rect: el.getBoundingClientRect() })));
        if (first) {
          activeNodeRef.current = first;
          highlightIframeElement(initialNodes, first);
        }
      }

      win.dispatchEvent(new CustomEvent("cora:ready", { detail: { appId: app.id, launch, version: "2.0" } }));
      cleanupsRef.current.push(attachTextInputDocument(doc));
      const resolveEditableTarget = (target: EventTarget | null): HTMLElement | null => {
        const el = target as HTMLElement | null;
        if (!el || typeof el !== "object") return null;
        const tag = String(el.tagName || "").toUpperCase();
        if (tag === "SELECT") return el;
        const ce =
          typeof el.closest === "function"
            ? el.closest<HTMLElement>("[contenteditable]:not([contenteditable='false'])")
            : null;
        if (ce) return ce;
        return isEditableTextElement(el) ? el : null;
      };
      const dispatchWindowKey = (e: KeyboardEvent) => {
        window.dispatchEvent(
          new KeyboardEvent(e.type, {
            key: e.key,
            code: e.code,
            keyCode: e.keyCode,
            ctrlKey: e.ctrlKey,
            metaKey: e.metaKey,
            shiftKey: e.shiftKey,
            altKey: e.altKey,
            repeat: e.repeat,
            bubbles: true,
            cancelable: true
          })
        );
      };
      const relayHotkey = (e: KeyboardEvent) => {
        const editableEl = resolveEditableTarget(e.target);
        const isEditable = Boolean(editableEl);
        if (isEditable && editableEl && !e.metaKey && !e.ctrlKey && !e.altKey) {
          const tag = String(editableEl.tagName || "").toUpperCase();
          const isContentEditable =
            Boolean(editableEl.isContentEditable) ||
            (typeof editableEl.closest === "function" &&
              Boolean(editableEl.closest("[contenteditable]:not([contenteditable='false'])")));
          const isMultilineContentEditable =
            isContentEditable && editableEl.getAttribute?.("aria-multiline") !== "false";

          if (e.key === "Escape" || e.key === "BrowserBack") {
            e.preventDefault();
            e.stopPropagation();
            if (e.type === "keydown") {
              editableEl.blur?.();
            }
            return;
          }
          if (e.key === "Enter" && tag !== "TEXTAREA" && !isMultilineContentEditable) {
            e.preventDefault();
            e.stopPropagation();
            if (e.type === "keydown") {
              editableEl.blur?.();
            }
            return;
          }
          if ((e.key === "ArrowUp" || e.key === "ArrowDown") && tag !== "TEXTAREA" && tag !== "SELECT") {
            e.preventDefault();
            e.stopPropagation();
            if (e.type === "keydown") {
              editableEl.blur?.();
              dispatchWindowKey(e);
            }
            return;
          }
        }
        const isNavOrBack =
          !isEditable &&
          !e.metaKey &&
          !e.ctrlKey &&
          !e.altKey &&
          (e.key === "Escape" ||
            e.key === "BrowserBack" ||
            e.key === "Backspace" ||
            e.key === "ArrowUp" ||
            e.key === "ArrowDown" ||
            e.key === "ArrowLeft" ||
            e.key === "ArrowRight" ||
            e.key === "Enter" ||
            e.key === " " ||
            e.key === "Spacebar");
        const isSys =
          isNavOrBack ||
          e.key === "F8" ||
          e.key === "F9" ||
          e.key === "Home" ||
          e.key === "BrowserHome" ||
          e.key === "AudioVolumeUp" ||
          e.key === "VolumeUp" ||
          e.key === "AudioVolumeDown" ||
          e.key === "VolumeDown" ||
          e.key === "AudioVolumeMute" ||
          e.key === "VolumeMute" ||
          e.key === "MediaPlayPause" ||
          e.key === "MediaTrackNext" ||
          e.key === "MediaTrackPrevious" ||
          e.key === "Tab" ||
          ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") ||
          ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === "c") ||
          ((e.metaKey || e.ctrlKey) && e.key === "Escape") ||
          (e.altKey && e.key === "Tab");
        if (!isSys) return;
        e.preventDefault();
        e.stopPropagation();
        dispatchWindowKey(e);
      };
      win.addEventListener("keydown", relayHotkey, true);
      win.addEventListener("keyup", relayHotkey, true);
      cleanupsRef.current.push(() => {
        try {
          win.removeEventListener("keydown", relayHotkey, true);
          win.removeEventListener("keyup", relayHotkey, true);
        } catch {
          /* ignore */
        }
      });
      FocusEngine.markInput();
    } catch {
      /* 跨域安装应用静默降级 */
    }
  };

  return (
    <FocusScope id={`installed:${app.id}`} active={active}>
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

function getNodeLabel(el: HTMLElement): string {
  const raw =
    el.getAttribute("data-cora-label") ||
    el.getAttribute("aria-label") ||
    el.textContent ||
    el.tagName;
  return raw.replace(/\s+/g, " ").trim().slice(0, 80);
}

function getIframeFocusables(doc: Document): HTMLElement[] {
  const nodes = Array.from(
    doc.querySelectorAll<HTMLElement>("[data-cora-focusable], button, a[href], input, [role='button'], [tabindex='0']")
  );
  return nodes.filter((el) => {
    const r = el.getBoundingClientRect();
    return r.width > 4 && r.height > 4;
  });
}

function highlightIframeElement(nodes: HTMLElement[], target: HTMLElement) {
  for (const n of nodes) {
    if (n === target) {
      n.setAttribute("data-cora-active", "true");
      n.focus({ preventScroll: true });
      scrollElementIntoView(n, "auto");
    } else {
      n.removeAttribute("data-cora-active");
    }
  }
}
