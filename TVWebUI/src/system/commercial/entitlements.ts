import { useCallback, useMemo } from "react";
import type { CommercialEdition, TVSystemPrefs } from "../bridge/types";
import { updateSystemPrefs, useSystemPrefs } from "../prefs/systemPrefs";

export type { CommercialEdition };

export type LicensePlan = "community" | "trial" | "lifetime" | "annual" | "oem" | "dev";

export type ProFeatureId =
  | "gamepad_gyro"
  | "custom_shooter_hud"
  | "screensaver_cosmos"
  | "cloud_ai_slot"
  | "store_pro_perks";

export const TRIAL_DAYS = 14;
const MS_PER_DAY = 24 * 60 * 60 * 1000;
const DEV_TEST_KEY = "CORA-PRO-DEV0-2026-OPEN";

export interface LicenseValidationResult {
  valid: boolean;
  plan: LicensePlan;
  normalizedKey: string;
  maskedKey: string;
}

const PLAN_BY_CODE: Record<string, LicensePlan> = {
  LIFE: "lifetime",
  YEAR: "annual",
  OEM0: "oem",
  DEV0: "dev"
};

export function computeLicenseChecksum(prefixAndBody: string): string {
  const input = `CORAOS-COMMERCIAL-SALT:${prefixAndBody.toUpperCase()}`;
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  const alphabet = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";
  let out = "";
  let v = hash;
  for (let i = 0; i < 4; i += 1) {
    out = alphabet[v % 36] + out;
    v = Math.floor(v / 36);
  }
  return out;
}

export function generateProLicenseKey(planCode: "LIFE" | "YEAR" | "OEM0", seed4: string): string {
  const cleanSeed = seed4.toUpperCase().replace(/[^A-Z0-9]/g, "").padEnd(4, "X").slice(0, 4);
  const body = `CORA-PRO-${planCode}-${cleanSeed}`;
  const chk = computeLicenseChecksum(body);
  return `${body}-${chk}`;
}

export function maskLicenseKey(rawKey: string): string {
  const parts = rawKey.toUpperCase().trim().split("-");
  if (parts.length !== 5) return "****";
  return `${parts[0]}-${parts[1]}-${parts[2]}-****-${parts[4]}`;
}

export function validateProLicenseKey(rawKey?: string): LicenseValidationResult {
  const normalized = String(rawKey || "")
    .trim()
    .toUpperCase()
    .replace(/\s+/g, "");
  if (!normalized) {
    return { valid: false, plan: "community", normalizedKey: "", maskedKey: "" };
  }
  if (normalized === DEV_TEST_KEY) {
    return {
      valid: true,
      plan: "dev",
      normalizedKey: DEV_TEST_KEY,
      maskedKey: maskLicenseKey(DEV_TEST_KEY)
    };
  }
  const m = normalized.match(/^CORA-PRO-([A-Z0-9]{4})-([A-Z0-9]{4})-([A-Z0-9]{4})$/);
  if (!m) {
    return { valid: false, plan: "community", normalizedKey: normalized, maskedKey: "" };
  }
  const [, planCode, seed4, checksum] = m;
  const plan = PLAN_BY_CODE[planCode];
  if (!plan) {
    return { valid: false, plan: "community", normalizedKey: normalized, maskedKey: "" };
  }
  const expected = computeLicenseChecksum(`CORA-PRO-${planCode}-${seed4}`);
  if (checksum !== expected) {
    return { valid: false, plan: "community", normalizedKey: normalized, maskedKey: "" };
  }
  return {
    valid: true,
    plan,
    normalizedKey: normalized,
    maskedKey: maskLicenseKey(normalized)
  };
}

export interface EntitlementSnapshot {
  edition: CommercialEdition;
  isPro: boolean;
  plan: LicensePlan;
  isTrial: boolean;
  trialUsed: boolean;
  trialDaysLeft: number;
  maskedKey: string;
  devPreview: boolean;
}

export function getEntitlementSnapshot(prefs: TVSystemPrefs, now = Date.now()): EntitlementSnapshot {
  const keyCheck = validateProLicenseKey(prefs.licenseKey);
  if (keyCheck.valid) {
    return {
      edition: "pro",
      isPro: true,
      plan: keyCheck.plan,
      isTrial: false,
      trialUsed: Boolean(prefs.proTrialStartedAt),
      trialDaysLeft: 0,
      maskedKey: keyCheck.maskedKey,
      devPreview: Boolean(prefs.devProPreview)
    };
  }

  const trialStart = typeof prefs.proTrialStartedAt === "number" && prefs.proTrialStartedAt > 0
    ? prefs.proTrialStartedAt
    : 0;
  const elapsedMs = trialStart > 0 ? Math.max(0, now - trialStart) : 0;
  const totalTrialMs = TRIAL_DAYS * MS_PER_DAY;
  const trialActive = trialStart > 0 && elapsedMs < totalTrialMs;
  const trialDaysLeft = trialActive ? Math.max(1, Math.ceil((totalTrialMs - elapsedMs) / MS_PER_DAY)) : 0;

  if (trialActive) {
    return {
      edition: "pro",
      isPro: true,
      plan: "trial",
      isTrial: true,
      trialUsed: true,
      trialDaysLeft,
      maskedKey: "",
      devPreview: Boolean(prefs.devProPreview)
    };
  }

  if (prefs.devProPreview) {
    return {
      edition: "pro",
      isPro: true,
      plan: "dev",
      isTrial: false,
      trialUsed: trialStart > 0,
      trialDaysLeft: 0,
      maskedKey: DEV_TEST_KEY,
      devPreview: true
    };
  }

  return {
    edition: "community",
    isPro: false,
    plan: "community",
    isTrial: false,
    trialUsed: trialStart > 0,
    trialDaysLeft: 0,
    maskedKey: "",
    devPreview: false
  };
}

export function hasProFeature(prefs: TVSystemPrefs, _feature: ProFeatureId, now = Date.now()): boolean {
  return getEntitlementSnapshot(prefs, now).isPro;
}

export function useCommercialEntitlement() {
  const [prefs] = useSystemPrefs();
  const snap = useMemo(() => getEntitlementSnapshot(prefs), [prefs]);

  const activateLicenseKey = useCallback((rawKey: string): LicenseValidationResult => {
    const res = validateProLicenseKey(rawKey);
    if (res.valid) {
      updateSystemPrefs({ licenseKey: res.normalizedKey });
    }
    return res;
  }, []);

  const deactivateLicense = useCallback(() => {
    updateSystemPrefs({ licenseKey: "", devProPreview: false });
  }, []);

  const startFreeTrial = useCallback((): { ok: boolean; alreadyUsed: boolean } => {
    if (prefs.proTrialStartedAt && prefs.proTrialStartedAt > 0) {
      return { ok: false, alreadyUsed: true };
    }
    updateSystemPrefs({ proTrialStartedAt: Date.now() });
    return { ok: true, alreadyUsed: false };
  }, [prefs.proTrialStartedAt]);

  const toggleDevPreview = useCallback(() => {
    updateSystemPrefs({ devProPreview: !prefs.devProPreview });
  }, [prefs.devProPreview]);

  const hasFeature = useCallback((_feature: ProFeatureId) => snap.isPro, [snap.isPro]);

  return {
    ...snap,
    devTestKey: DEV_TEST_KEY,
    activateLicenseKey,
    deactivateLicense,
    startFreeTrial,
    toggleDevPreview,
    hasFeature
  };
}
