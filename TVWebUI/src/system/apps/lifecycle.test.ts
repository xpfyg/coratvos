import { describe, expect, it } from "vitest";
import type { AppManifest } from "./types";
import {
  evictOldestKeepAlive,
  recordAppLaunch,
  recordAppQuit,
  recordAppSuspend,
  recordQuitAll,
  type AppLifecycleEntry
} from "./lifecycle";

function mockApp(id: string, kind: "react" | "web" | "installed" = "react"): AppManifest {
  if (kind === "web") {
    return {
      id,
      kind: "web",
      channelId: id,
      name: id,
      tint: "#111",
      icon: { layers: [{ src: "/a.svg", depth: 0 }] }
    };
  }
  return {
    id,
    kind: "react",
    name: id,
    tint: "#111",
    icon: { layers: [{ src: "/a.svg", depth: 0 }] },
    entry: async () => ({ default: () => null })
  };
}

describe("tvOS App Lifecycle & LRU Memory Management", () => {
  it("caps keep-alive React UI instances to MAX_KEEPALIVE_UI_APPS (2) in LRU order", () => {
    const a1 = mockApp("nas-cinema");
    const a2 = mockApp("ai-arcade");
    const a3 = mockApp("tv-settings");

    let list: AppLifecycleEntry[] = [];
    list = recordAppLaunch(list, a1, {}, 100);
    list = recordAppSuspend(list, a1.id, 110);
    list = recordAppLaunch(list, a2, {}, 200);
    list = recordAppSuspend(list, a2.id, 210);
    list = recordAppLaunch(list, a3, {}, 300);

    // a3 (active) + a2 (most recent suspended) stay keepAlive; oldest a1 gets demoted (keepAlive=false)
    const map = Object.fromEntries(list.map((e) => [e.app.id, e]));
    expect(map["tv-settings"].keepAlive).toBe(true);
    expect(map["ai-arcade"].keepAlive).toBe(true);
    expect(map["nas-cinema"].keepAlive).toBe(false);
  });

  it("removes app completely on force quit and preserves active app on quitAll", () => {
    const a1 = mockApp("nas-cinema");
    const a2 = mockApp("sample-channel", "web");
    let list: AppLifecycleEntry[] = [];
    list = recordAppLaunch(list, a1, {}, 100);
    list = recordAppLaunch(list, a2, {}, 200);

    expect(recordAppQuit(list, "nas-cinema").map((e) => e.app.id)).toEqual(["sample-channel"]);
    expect(recordQuitAll(list, "sample-channel").map((e) => e.app.id)).toEqual(["sample-channel"]);
    expect(recordQuitAll(list, null)).toEqual([]);
  });

  it("evicts oldest suspended keep-alive UI app under memory pressure without touching active app", () => {
    const a1 = mockApp("nas-cinema");
    const a2 = mockApp("ai-arcade");
    let list: AppLifecycleEntry[] = [];
    list = recordAppLaunch(list, a1, {}, 100);
    list = recordAppLaunch(list, a2, {}, 200);

    const { next, evictedId } = evictOldestKeepAlive(list, "ai-arcade");
    expect(evictedId).toBe("nas-cinema");
    expect(next.find((e) => e.app.id === "nas-cinema")?.keepAlive).toBe(false);
    expect(next.find((e) => e.app.id === "ai-arcade")?.keepAlive).toBe(true);
  });
});
