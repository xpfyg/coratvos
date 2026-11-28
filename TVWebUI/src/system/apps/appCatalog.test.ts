import { describe, expect, it } from "vitest";
import { devExternalApps, systemApps } from "../../appCatalog";
import { applyCustomAppOrder, moveAppInOrder, reorderAppToTarget } from "./appLayout";

describe("CoraOS pure core OS + decentralized market architecture", () => {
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

  it("keeps bundled third-party apps empty in core repository", () => {
    expect(devExternalApps).toEqual([]);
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
