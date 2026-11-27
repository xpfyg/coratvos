import { describe, expect, it } from "vitest";
import { normalizeSystemPrefs } from "../../system/prefs/systemPrefs";
import { encodeQRMatrix } from "./qrCode";

function expectFinderAt(mat: boolean[][], r0: number, c0: number) {
  for (let r = 0; r < 7; r++) {
    for (let c = 0; c < 7; c++) {
      const shouldBeDark = r === 0 || r === 6 || c === 0 || c === 6 || (r >= 2 && r <= 4 && c >= 2 && c <= 4);
      expect(mat[r0 + r][c0 + c]).toBe(shouldBeDark);
    }
  }
}

describe("tv-settings QR encoder", () => {
  it("encodes typical LAN URL into valid 25x25 QR matrix with finders, timing, and dark module", () => {
    const mat = encodeQRMatrix("http://192.168.2.15:8765");
    expect(mat).toHaveLength(25);
    expect(mat[0]).toHaveLength(25);

    expectFinderAt(mat, 0, 0);
    expectFinderAt(mat, 0, 25 - 7);
    expectFinderAt(mat, 25 - 7, 0);

    // Timing patterns
    for (let i = 8; i < 25 - 8; i++) {
      expect(mat[6][i]).toBe(i % 2 === 0);
      expect(mat[i][6]).toBe(i % 2 === 0);
    }

    // Dark module at (4*version + 9, 8) = (17, 8)
    expect(mat[17][8]).toBe(true);
  });

  it("scales up cleanly for longer URLs", () => {
    const mat = encodeQRMatrix("http://mac-studio-living-room.local:8765/?pair=tvos-control-room");
    expect(mat.length).toBeGreaterThanOrEqual(33);
    expectFinderAt(mat, 0, 0);
    expectFinderAt(mat, 0, mat.length - 7);
    expectFinderAt(mat, mat.length - 7, 0);
  });
});

describe("normalizeSystemPrefs", () => {
  it("clamps overscan, subtitle scale, audio delay, and trims proxyURL", () => {
    const prefs = normalizeSystemPrefs({
      overscanScale: 0.5,
      subtitleScale: 3.0,
      audioDelayMs: 999,
      screensaverMinutes: 10,
      autoSleepMinutes: 60,
      uiSoundEnabled: false,
      reduceMotion: true,
      clock24h: false,
      preferredAudioLang: "orig",
      preferredSubLang: "off",
      proxyURL: "  http://127.0.0.1:7890  ",
      matchFrameRate: true,
      matchDynamicRange: true,
      cecEnabled: false,
      cecPowerOnTv: false,
      cecStandbyTv: true,
      openAtLogin: true,
      startupAppId: "nas-cinema",
      pinCode: "1234",
      pinLockSettings: true
    });

    expect(prefs.overscanScale).toBe(0.9);
    expect(prefs.subtitleScale).toBe(1.5);
    expect(prefs.audioDelayMs).toBe(300);
    expect(prefs.screensaverMinutes).toBe(10);
    expect(prefs.autoSleepMinutes).toBe(60);
    expect(prefs.uiSoundEnabled).toBe(false);
    expect(prefs.reduceMotion).toBe(true);
    expect(prefs.clock24h).toBe(false);
    expect(prefs.preferredAudioLang).toBe("orig");
    expect(prefs.preferredSubLang).toBe("off");
    expect(prefs.proxyURL).toBe("http://127.0.0.1:7890");
    expect(prefs.matchFrameRate).toBe(true);
    expect(prefs.matchDynamicRange).toBe(true);
    expect(prefs.cecEnabled).toBe(false);
    expect(prefs.cecPowerOnTv).toBe(false);
    expect(prefs.cecStandbyTv).toBe(true);
    expect(prefs.openAtLogin).toBe(true);
    expect(prefs.startupAppId).toBe("nas-cinema");
    expect(prefs.pinCode).toBe("1234");
    expect(prefs.pinLockSettings).toBe(true);

    // Invalid PINs are sanitized to ""
    expect(normalizeSystemPrefs({ pinCode: "ab12" }).pinCode).toBe("");
  });
});
