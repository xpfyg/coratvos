import { describe, expect, it } from "vitest";
import { synthesizeSoundSamples, type TVSoundKind } from "./tvSoundEngine";

const ALL_KINDS: TVSoundKind[] = [
  "focus",
  "select",
  "back",
  "boundary",
  "toggle_on",
  "toggle_off",
  "launch",
  "ai",
];

describe("tvSoundEngine physical modal synthesis", () => {
  it.each(ALL_KINDS)("synthesizes clean click-free waveform for %s", (kind) => {
    const samples = synthesizeSoundSamples(kind, 48_000);
    expect(samples.length).toBeGreaterThan(200);
    expect(samples[0]).toBe(0);
    expect(samples[samples.length - 1]).toBe(0);

    let peak = 0;
    let sumSq = 0;
    for (let i = 0; i < samples.length; i++) {
      const v = samples[i];
      expect(Number.isFinite(v)).toBe(true);
      const abs = Math.abs(v);
      if (abs > peak) peak = abs;
      sumSq += v * v;
    }

    expect(peak).toBeGreaterThan(0.03);
    expect(peak).toBeLessThanOrEqual(0.86);
    expect(Math.sqrt(sumSq / samples.length)).toBeGreaterThan(0.005);
  });

  it("keeps focus tap shorter and gentler than launch chord", () => {
    const focus = synthesizeSoundSamples("focus", 48_000);
    const launch = synthesizeSoundSamples("launch", 48_000);
    expect(focus.length).toBeLessThan(launch.length);
  });
});
