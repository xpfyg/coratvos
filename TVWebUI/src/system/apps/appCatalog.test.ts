import { describe, expect, it } from "vitest";
import { devExternalApps, systemApps } from "../../appCatalog";
import { applyCustomAppOrder, moveAppInOrder, reorderAppToTarget } from "./appLayout";

describe("CoraOS system-apps / external-apps architectural split", () => {
  it("registers the 5 immutable system apps on tier=system", () => {
    expect(systemApps.map((a) => a.id)).toEqual([
      "nas-cinema",
      "ai-arcade",
      "cora-board",
      "app-store",
      "tv-settings"
    ]);
    for (const app of systemApps) {
      expect(app.tier).toBe("system");
    }
  });

  it("registers external development apps on tier=external with no ID overlap", () => {
    const sysIds = new Set(systemApps.map((a) => a.id));
    expect(devExternalApps.map((a) => a.id)).toEqual([
      "bilibili",
      "douban",
      "qishui-music",
      "youtube-tv",
      "iqiyi",
      "qqvideo"
    ]);
    for (const app of devExternalApps) {
      expect(app.tier).toBe("external");
      expect(sysIds.has(app.id)).toBe(false);
    }
  });

  it("applies custom saved order while preserving newly added apps at the end", () => {
    const ordered = applyCustomAppOrder(
      [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }],
      ["c", "a", "missing-id"]
    );
    expect(ordered.map((x) => x.id)).toEqual(["c", "a", "b", "d"]);
  });

  it("moves apps cleanly along grid directions and drag drop targets", () => {
    const base = ["a", "b", "c", "d", "e", "f"];
    expect(moveAppInOrder(base, "a", "right", 5)).toEqual(["b", "a", "c", "d", "e", "f"]);
    expect(moveAppInOrder(base, "a", "left", 5)).toBeNull();
    expect(moveAppInOrder(base, "a", "down", 5)).toEqual(["b", "c", "d", "e", "f", "a"]);
    expect(moveAppInOrder(base, "f", "up", 5)).toEqual(["f", "a", "b", "c", "d", "e"]);
    expect(reorderAppToTarget(base, "e", "b")).toEqual(["a", "e", "b", "c", "d", "f"]);
  });
});
