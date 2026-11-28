import type { MarketAppEntry, ResolvedLocale, StoredMarketSource } from "../../sdk";

export const OFFICIAL_MARKET_SOURCE_URL =
  "https://raw.githubusercontent.com/xpfyg/coratvos-market/main/registry.json";

export function compareVersions(a?: string, b?: string): number {
  const pa = String(a || "0.0.0")
    .replace(/^v/i, "")
    .split(".")
    .map((n) => parseInt(n, 10) || 0);
  const pb = String(b || "0.0.0")
    .replace(/^v/i, "")
    .split(".")
    .map((n) => parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length, 3);
  for (let i = 0; i < len; i++) {
    const va = pa[i] || 0;
    const vb = pb[i] || 0;
    if (va !== vb) return va - vb;
  }
  return 0;
}

export function localizeMarketSource(source: StoredMarketSource, locale: ResolvedLocale): StoredMarketSource {
  const over = source.i18n?.[locale];
  if (!over) return source;
  return {
    ...source,
    name: over.name || source.name,
    description: over.description || source.description
  };
}

export function localizeMarketApp(app: MarketAppEntry, locale: ResolvedLocale): MarketAppEntry {
  const over = app.i18n?.[locale];
  if (!over) return app;
  return {
    ...app,
    name: over.name || app.name,
    description: over.description || app.description,
    category: over.category || app.category
  };
}
