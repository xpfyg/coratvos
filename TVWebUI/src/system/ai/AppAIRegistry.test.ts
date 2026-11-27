import { afterEach, describe, expect, it, vi } from "vitest";
import { FocusEngine } from "../focus/FocusEngine";
import { AppAIRegistry } from "./AppAIRegistry";
import type { AppManifest } from "../apps/types";

describe("Semantic FocusEngine & AppAIRegistry", () => {
  afterEach(() => {
    AppAIRegistry.setApps([]);
    AppAIRegistry.clearAppRuntime("demo-app");
  });

  it("extracts semantic focus snapshot and executes target focus/select", () => {
    const onSelect = vi.fn();
    const mockEl = {
      textContent: "立即播放",
      getAttribute: () => null,
      getBoundingClientRect: () => ({ left: 100, top: 100, width: 200, height: 60 })
    } as unknown as HTMLElement;

    FocusEngine.pushScope("test-scope");
    FocusEngine.register({
      id: "btn-play",
      el: mockEl,
      scopes: ["test-scope"],
      aiLabel: "立即播放电影",
      aiRole: "button",
      handlers: { onSelect }
    });

    const snap = FocusEngine.getSemanticSnapshot();
    expect(snap.activeScope).toBe("test-scope");
    expect(snap.items.some((i) => i.id === "btn-play" && i.label === "立即播放电影" && i.role === "button")).toBe(true);

    const res = FocusEngine.actByTarget("播放电影", "select");
    expect(res.ok).toBe(true);
    expect(res.id).toBe("btn-play");
    expect(onSelect).toHaveBeenCalledTimes(1);

    FocusEngine.unregister("btn-play");
    FocusEngine.popScope("test-scope");
  });

  it("describes apps and runs both static manifest tools and live mounted handlers", async () => {
    const apps: AppManifest[] = [
      {
        id: "demo-app",
        kind: "installed",
        name: "演示应用",
        description: "测试应用",
        tint: "#0EA5E9",
        entryUrl: "/apps/demo-app/index.html",
        icon: { layers: [{ src: "bg.svg", depth: 0 }] },
        ai: {
          summary: "用于测试 AI-First 规范",
          tools: [
            {
              name: "ping",
              description: "静态工具测试",
              handler: (args) => ({ ok: true, echo: args.msg || "pong" })
            }
          ]
        }
      }
    ];

    AppAIRegistry.setApps(apps);
    AppAIRegistry.setLiveContext("demo-app", { screen: "home", count: 3 });

    const offLive = AppAIRegistry.registerLiveHandler(
      "demo-app",
      "add_item",
      (args) => ({ ok: true, added: args.title }),
      { name: "add_item", description: "添加条目" }
    );

    const described = await AppAIRegistry.describeAllApps();
    expect(described).toHaveLength(1);
    expect(described[0].liveContext).toEqual({ screen: "home", count: 3 });
    expect(described[0].tools.map((t) => t.name)).toEqual(["ping", "add_item"]);

    const pingRes = await AppAIRegistry.executeAppTool("demo-app", "ping", { msg: "cora" });
    expect(pingRes).toEqual({ ok: true, echo: "cora" });

    const addRes = await AppAIRegistry.executeAppTool("demo-app", "add_item", { title: "测试卡片" });
    expect(addRes).toEqual({ ok: true, added: "测试卡片" });

    offLive();
  });
});
