import { describe, expect, it } from "vitest";
import { devExternalApps, systemApps } from "../../appCatalog";
import { inferWallpaperKindFromUrl, normalizeSystemPrefs } from "../prefs/systemPrefs";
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

  it("allows mixing system and third-party apps across Row 0 and partial trailing rows", () => {
    const mixed = ["nas-cinema", "ai-arcade", "cora-board", "app-store", "tv-settings", "bilibili", "youtube"];
    // Moving rightmost Dock system app "tv-settings" down lands at end of partial Row 1
    expect(moveAppInOrder(mixed, "tv-settings", "down", 5)).toEqual([
      "nas-cinema",
      "ai-arcade",
      "cora-board",
      "app-store",
      "bilibili",
      "youtube",
      "tv-settings"
    ]);
    // Moving Row 1 external app "bilibili" (index 5) up lands at index 0 (Row 0, Col 0)
    expect(moveAppInOrder(mixed, "bilibili", "up", 5)).toEqual([
      "bilibili",
      "nas-cinema",
      "ai-arcade",
      "cora-board",
      "app-store",
      "tv-settings",
      "youtube"
    ]);
    // Moving last row item down returns null
    expect(moveAppInOrder(mixed, "bilibili", "down", 5)).toBeNull();
    // Drag-and-drop moves external app into slot 0 and system app down
    expect(reorderAppToTarget(mixed, "bilibili", "nas-cinema")).toEqual([
      "bilibili",
      "nas-cinema",
      "ai-arcade",
      "cora-board",
      "app-store",
      "tv-settings",
      "youtube"
    ]);
  });

  it("migrates legacy dock/external app orders to unified homeAppOrder and normalizes wallpaper prefs", () => {
    const migrated = normalizeSystemPrefs({
      dockAppOrder: ["tv-settings", "nas-cinema"],
      externalAppOrder: ["bilibili", "youtube"],
      wallpaperStyle: "custom",
      customWallpaperUrl: "https://cdn.example.com/loop.mp4?token=1",
      wallpaperTopShelfMode: "smart",
      wallpaperSound: true
    });
    expect(migrated.homeAppOrder).toEqual(["tv-settings", "nas-cinema", "bilibili", "youtube"]);
    expect(migrated.wallpaperStyle).toBe("custom");
    expect(migrated.customWallpaperKind).toBe("video");
    expect(migrated.wallpaperTopShelfMode).toBe("smart");
    expect(migrated.wallpaperSound).toBe(true);

    const invalidFallback = normalizeSystemPrefs({
      wallpaperStyle: "unknown-style",
      wallpaperTopShelfMode: "bad-mode",
      customWallpaperUrl: "/api/system/wallpaper/media?v=123",
      customWallpaperKind: "image"
    });
    expect(invalidFallback.wallpaperStyle).toBe("off");
    expect(invalidFallback.wallpaperTopShelfMode).toBe("smart");
    expect(invalidFallback.customWallpaperKind).toBe("image");
    expect(inferWallpaperKindFromUrl("https://example.com/bg.gif")).toBe("image");
    expect(inferWallpaperKindFromUrl("https://example.com/bg.webm?q=1")).toBe("video");
  });
});
