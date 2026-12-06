import assert from "node:assert/strict";

/**
 * Safely fetches an HTTP endpoint and parses JSON ONLY when Content-Type indicates JSON.
 * Prevents CrossHost RemoteWeb HTML fallback (200 text/html) from throwing raw SyntaxError.
 */
export async function jsonFetch(url, init = {}) {
  const res = await fetch(url, init);
  const rawText = await res.text();
  const contentType = res.headers.get("content-type") || "";
  let data = null;
  if (contentType.toLowerCase().includes("application/json")) {
    try {
      data = rawText ? JSON.parse(rawText) : null;
    } catch {
      data = null;
    }
  }
  return {
    status: res.status,
    headers: res.headers,
    data,
    rawText
  };
}

/**
 * Asserts a v3.1.6 feature requirement with standardized [Fxx] prefix.
 */
export function assertRequirement(condition, featureId, message) {
  if (!condition) {
    assert.fail(`[${featureId}] ${message}`);
  }
}

export function isNonLoopbackLanIp(ip) {
  const clean = String(ip || "").trim();
  if (!clean) return false;
  if (clean === "127.0.0.1" || clean === "::1" || clean.startsWith("127.")) return false;
  return /^\d{1,3}(?:\.\d{1,3}){3}$/.test(clean);
}

export function stripAnsi(str) {
  return String(str || "").replace(/\x1B\[[0-9;]*[a-zA-Z]/g, "");
}
