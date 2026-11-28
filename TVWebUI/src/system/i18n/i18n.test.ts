import { describe, expect, it } from "vitest";
import { en } from "./locales/en";
import { ja } from "./locales/ja";
import { zhCN, type TranslationKey } from "./locales/zh-CN";
import { zhTW } from "./locales/zh-TW";
import {
  LOCALE_DESCRIPTORS,
  localizeAppManifest,
  localizeProfileName,
  registerAppI18n,
  resolveSystemLocale,
  translate
} from "./index";
import type { AppManifest, AppProps } from "../apps/types";

describe("tvOS i18n engine", () => {
  it("resolves system locales properly from auto and explicit settings", () => {
    expect(resolveSystemLocale("auto", "zh-CN")).toBe("zh-CN");
    expect(resolveSystemLocale("auto", "zh-HK")).toBe("zh-TW");
    expect(resolveSystemLocale("auto", "zh-Hant-TW")).toBe("zh-TW");
    expect(resolveSystemLocale("auto", "ja-JP")).toBe("ja");
    expect(resolveSystemLocale("auto", "en-US")).toBe("en");
    expect(resolveSystemLocale("auto", "fr-FR")).toBe("en");
    expect(resolveSystemLocale("ja", "zh-CN")).toBe("ja");
    expect(resolveSystemLocale("en", "ja-JP")).toBe("en");
  });

  it("enforces complete non-empty translation key parity across zh-CN, zh-TW, en, ja", () => {
    const masterKeys = Object.keys(zhCN) as TranslationKey[];
    expect(masterKeys.length).toBeGreaterThan(80);
    for (const [loc, dict] of Object.entries({ "zh-TW": zhTW, en, ja })) {
      const keys = Object.keys(dict);
      expect(keys.length, `${loc} key count mismatch`).toBe(masterKeys.length);
      for (const k of masterKeys) {
        expect(typeof dict[k], `${loc}.${k} missing`).toBe("string");
        expect(dict[k].trim().length, `${loc}.${k} empty`).toBeGreaterThan(0);
      }
    }
  });

  it("supports template variable interpolation and localized built-in app metadata", () => {
    expect(translate("en", "store.externalMeta", { count: 6 })).toBe("6 apps available");
    expect(translate("ja", "clock.dateFormat", { month: 11, day: 28, weekday: "土" })).toBe("11月28日（土）");

    const sampleApp: AppManifest = {
      id: "nas-cinema",
      tier: "system",
      kind: "react",
      name: "NAS 影院",
      description: "default",
      tint: "#1A7BFF",
      icon: { layers: [] },
      entry: async () => ({ default: (() => null) as unknown as React.ComponentType<AppProps> })
    };
    const jaManifest = localizeAppManifest(sampleApp, "ja");
    expect(jaManifest.name).toBe("NAS シネマ");
    expect(jaManifest.category).toBe("メディア");
  });

  it("localizes built-in profile names without overwriting user-renamed profiles", () => {
    expect(localizeProfileName({ id: "default", name: "主账号", color: "#0A84FF", isKids: false }, "en")).toBe(
      "Primary"
    );
    expect(localizeProfileName({ id: "kids", name: "儿童模式", color: "#30D158", isKids: true }, "ja")).toBe("キッズ");
    expect(localizeProfileName({ id: "custom-1", name: "Alice", color: "#FF9F0A", isKids: false }, "zh-CN")).toBe(
      "Alice"
    );
  });

  it("provides valid TMDB descriptors for every supported locale and app bundle registration", () => {
    expect(LOCALE_DESCRIPTORS["en"].tmdbLanguage).toBe("en-US");
    expect(LOCALE_DESCRIPTORS["ja"].tmdbLanguage).toBe("ja-JP");
    registerAppI18n("demo-plugin", { en: { hello: "Hello TV" }, ja: { hello: "こんにちは" } });
  });
});
