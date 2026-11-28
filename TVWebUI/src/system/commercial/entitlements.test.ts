import { describe, expect, it } from "vitest";
import { DEFAULT_SYSTEM_PREFS } from "../prefs/systemPrefs";
import {
  generateProLicenseKey,
  getEntitlementSnapshot,
  hasProFeature,
  TRIAL_DAYS,
  validateProLicenseKey
} from "./entitlements";

describe("Commercial Open-Core Entitlement Engine", () => {
  it("generates and validates deterministic CORA-PRO keys and rejects tampered keys", () => {
    const lifeKey = generateProLicenseKey("LIFE", "9001");
    const oemKey = generateProLicenseKey("OEM0", "MK88");

    expect(lifeKey).toMatch(/^CORA-PRO-LIFE-9001-[A-Z0-9]{4}$/);
    const okLife = validateProLicenseKey(lifeKey);
    expect(okLife.valid).toBe(true);
    expect(okLife.plan).toBe("lifetime");

    const okOem = validateProLicenseKey(oemKey);
    expect(okOem.valid).toBe(true);
    expect(okOem.plan).toBe("oem");

    const okDev = validateProLicenseKey("CORA-PRO-DEV0-2026-OPEN");
    expect(okDev.valid).toBe(true);
    expect(okDev.plan).toBe("dev");

    const tampered = `${lifeKey.slice(0, -1)}${lifeKey.endsWith("A") ? "B" : "A"}`;
    expect(validateProLicenseKey(tampered).valid).toBe(false);
    expect(validateProLicenseKey("INVALID-KEY").valid).toBe(false);
  });

  it("computes community default, active 14-day trial, and expired trial correctly", () => {
    const now = 1_700_000_000_000;
    const freeSnap = getEntitlementSnapshot(DEFAULT_SYSTEM_PREFS, now);
    expect(freeSnap.edition).toBe("community");
    expect(freeSnap.isPro).toBe(false);
    expect(hasProFeature(DEFAULT_SYSTEM_PREFS, "gamepad_gyro", now)).toBe(false);

    const activeTrialPrefs = { ...DEFAULT_SYSTEM_PREFS, proTrialStartedAt: now - 2 * 86_400_000 };
    const trialSnap = getEntitlementSnapshot(activeTrialPrefs, now);
    expect(trialSnap.edition).toBe("pro");
    expect(trialSnap.isTrial).toBe(true);
    expect(trialSnap.trialDaysLeft).toBe(TRIAL_DAYS - 2);
    expect(hasProFeature(activeTrialPrefs, "screensaver_cosmos", now)).toBe(true);

    const expiredPrefs = { ...DEFAULT_SYSTEM_PREFS, proTrialStartedAt: now - (TRIAL_DAYS + 1) * 86_400_000 };
    const expiredSnap = getEntitlementSnapshot(expiredPrefs, now);
    expect(expiredSnap.edition).toBe("community");
    expect(expiredSnap.trialUsed).toBe(true);
    expect(expiredSnap.isPro).toBe(false);
  });
});
