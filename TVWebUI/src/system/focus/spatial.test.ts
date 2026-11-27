import { describe, expect, it } from "vitest";
import { findNext, topLeftMost, type Candidate } from "./spatial";

// 3×2 网格，每格 100×60，间距 20
const grid: Candidate[] = [];
for (let r = 0; r < 2; r++) {
  for (let c = 0; c < 3; c++) {
    grid.push({ id: `${r}-${c}`, rect: { left: c * 120, top: r * 80, width: 100, height: 60 } });
  }
}
const rectOf = (id: string) => grid.find((g) => g.id === id)!.rect;
const others = (id: string) => grid.filter((g) => g.id !== id);

describe("spatial navigation", () => {
  it("moves within a row", () => {
    expect(findNext(rectOf("0-0"), others("0-0"), "right")).toBe("0-1");
    expect(findNext(rectOf("0-2"), others("0-2"), "left")).toBe("0-1");
  });

  it("moves across rows keeping column", () => {
    expect(findNext(rectOf("0-1"), others("0-1"), "down")).toBe("1-1");
    expect(findNext(rectOf("1-2"), others("1-2"), "up")).toBe("0-2");
  });

  it("returns null at the boundary", () => {
    expect(findNext(rectOf("0-2"), others("0-2"), "right")).toBeNull();
    expect(findNext(rectOf("0-0"), others("0-0"), "up")).toBeNull();
  });

  it("prefers aligned candidates over closer diagonal ones", () => {
    const from = { left: 0, top: 0, width: 100, height: 60 };
    const cands: Candidate[] = [
      { id: "diag", rect: { left: 110, top: 70, width: 100, height: 60 } },
      { id: "far-aligned", rect: { left: 400, top: 0, width: 100, height: 60 } }
    ];
    expect(findNext(from, cands, "right")).toBe("far-aligned");
  });

  it("jumps from a wide hero down to the first row, nearest to its center", () => {
    const hero = { left: 0, top: -400, width: 600, height: 300 };
    expect(findNext(hero, grid, "down")).toBe("0-2");
  });

  it("finds top-left-most candidate", () => {
    expect(topLeftMost(grid)).toBe("0-0");
  });
});
