import { useCallback, useEffect, useMemo } from "react";
import type { AppManifest } from "../apps/types";
import type { TVUserProfile } from "../bridge/types";
import { getSystemPrefs, updateSystemPrefs, useSystemPrefs } from "../prefs/systemPrefs";
import { en } from "./locales/en";
import { ja } from "./locales/ja";
import { zhCN, type TranslationDict, type TranslationKey } from "./locales/zh-CN";
import { zhTW } from "./locales/zh-TW";
import type { LocaleDescriptor, ResolvedLocale, SystemLocaleSetting } from "./types";

export type { AppLocalizedMeta, AppLocalizedStrings, LocaleDescriptor, ResolvedLocale, SystemLocaleSetting } from "./types";
export type { TranslationDict, TranslationKey } from "./locales/zh-CN";

export const LOCALE_DESCRIPTORS: Record<ResolvedLocale, LocaleDescriptor> = {
  "zh-CN": {
    code: "zh-CN",
    nativeName: "简体中文",
    englishName: "Simplified Chinese",
    tmdbLanguage: "zh-CN",
    dateLocale: "zh-CN"
  },
  "zh-TW": {
    code: "zh-TW",
    nativeName: "繁體中文",
    englishName: "Traditional Chinese",
    tmdbLanguage: "zh-TW",
    dateLocale: "zh-TW"
  },
  en: {
    code: "en",
    nativeName: "English",
    englishName: "English",
    tmdbLanguage: "en-US",
    dateLocale: "en-US"
  },
  ja: {
    code: "ja",
    nativeName: "日本語",
    englishName: "Japanese",
    tmdbLanguage: "ja-JP",
    dateLocale: "ja-JP"
  }
};

export const LANGUAGE_CYCLE_ORDER: SystemLocaleSetting[] = ["auto", "zh-CN", "zh-TW", "en", "ja"];

const DICTIONARIES: Record<ResolvedLocale, TranslationDict> = {
  "zh-CN": zhCN,
  "zh-TW": zhTW,
  en,
  ja
};

export function resolveSystemLocale(
  setting?: SystemLocaleSetting,
  browserLang?: string
): ResolvedLocale {
  if (setting && setting !== "auto") {
    return setting;
  }
  const raw = String(
    browserLang ||
      (typeof navigator !== "undefined" ? navigator.language || navigator.languages?.[0] : "") ||
      "zh-CN"
  ).toLowerCase();

  if (
    raw.startsWith("zh-tw") ||
    raw.startsWith("zh-hk") ||
    raw.startsWith("zh-mo") ||
    raw.includes("hant")
  ) {
    return "zh-TW";
  }
  if (raw.startsWith("zh")) return "zh-CN";
  if (raw.startsWith("ja")) return "ja";
  return "en";
}

export function getActiveLocale(): ResolvedLocale {
  return resolveSystemLocale(getSystemPrefs().language);
}

export function translate(
  locale: ResolvedLocale,
  key: TranslationKey,
  vars?: Record<string, string | number>
): string {
  const dict = DICTIONARIES[locale] || DICTIONARIES["zh-CN"];
  let text = dict[key] ?? DICTIONARIES["zh-CN"][key] ?? String(key);
  if (vars) {
    for (const [k, v] of Object.entries(vars)) {
      text = text.replaceAll(`{${k}}`, String(v));
    }
  }
  return text;
}

export function t(key: TranslationKey, vars?: Record<string, string | number>): string {
  return translate(getActiveLocale(), key, vars);
}

const APP_STRINGS_KEYS: Record<
  string,
  { name: TranslationKey; desc: TranslationKey; category: TranslationKey }
> = {
  "nas-cinema": { name: "apps.nas-cinema.name", desc: "apps.nas-cinema.desc", category: "apps.nas-cinema.category" },
  "ai-arcade": { name: "apps.ai-arcade.name", desc: "apps.ai-arcade.desc", category: "apps.ai-arcade.category" },
  "cora-board": { name: "apps.cora-board.name", desc: "apps.cora-board.desc", category: "apps.cora-board.category" },
  "app-store": { name: "apps.app-store.name", desc: "apps.app-store.desc", category: "apps.app-store.category" },
  "tv-settings": { name: "apps.tv-settings.name", desc: "apps.tv-settings.desc", category: "apps.tv-settings.category" },
  bilibili: { name: "apps.bilibili.name", desc: "apps.bilibili.desc", category: "apps.bilibili.category" },
  douban: { name: "apps.douban.name", desc: "apps.douban.desc", category: "apps.douban.category" },
  "qishui-music": { name: "apps.qishui-music.name", desc: "apps.qishui-music.desc", category: "apps.qishui-music.category" },
  "youtube-tv": { name: "apps.youtube-tv.name", desc: "apps.youtube-tv.desc", category: "apps.youtube-tv.category" },
  iqiyi: { name: "apps.iqiyi.name", desc: "apps.iqiyi.desc", category: "apps.iqiyi.category" },
  qqvideo: { name: "apps.qqvideo.name", desc: "apps.qqvideo.desc", category: "apps.qqvideo.category" }
};

export function localizeAppManifest<T extends AppManifest>(app: T, locale: ResolvedLocale): T {
  const manifestOverride = app.i18n?.[locale];
  const mapped = APP_STRINGS_KEYS[app.id];
  if (!manifestOverride && !mapped) return app;
  const name = manifestOverride?.name || (mapped ? translate(locale, mapped.name) : app.name);
  const description =
    manifestOverride?.description || (mapped ? translate(locale, mapped.desc) : app.description);
  const category =
    manifestOverride?.category || (mapped ? translate(locale, mapped.category) : app.category);
  return {
    ...app,
    name,
    description,
    category
  };
}

export function localizeProfileName(profile: TVUserProfile, locale: ResolvedLocale): string {
  if (profile.id === "default" && (profile.name === "主账号" || profile.name === "主帳號" || profile.name === "Primary" || profile.name === "メイン")) {
    return translate(locale, "profile.defaultName");
  }
  if (profile.id === "kids" && (profile.name === "儿童模式" || profile.name === "兒童模式" || profile.name === "Kids Mode" || profile.name === "キッズ")) {
    return translate(locale, "profile.kidsName");
  }
  return profile.name;
}

const appI18nRegistry = new Map<string, Partial<Record<ResolvedLocale, Record<string, string>>>>();

export function registerAppI18n(
  appId: string,
  bundles: Partial<Record<ResolvedLocale, Record<string, string>>>
): void {
  const existing = appI18nRegistry.get(appId) || {};
  appI18nRegistry.set(appId, { ...existing, ...bundles });
}

export function useAppI18n(appId: string) {
  const { locale } = useI18n();
  const ta = useCallback(
    (key: string, fallback = key, vars?: Record<string, string | number>): string => {
      const bundles = appI18nRegistry.get(appId);
      let text =
        bundles?.[locale]?.[key] ??
        bundles?.["zh-CN"]?.[key] ??
        bundles?.en?.[key] ??
        fallback;
      if (vars) {
        for (const [k, v] of Object.entries(vars)) {
          text = text.replaceAll(`{${k}}`, String(v));
        }
      }
      return text;
    },
    [appId, locale]
  );
  return { locale, ta };
}

export function useI18n() {
  const [prefs] = useSystemPrefs();
  const languageSetting: SystemLocaleSetting = prefs.language || "auto";
  const locale = useMemo(() => resolveSystemLocale(languageSetting), [languageSetting]);
  const localeInfo = LOCALE_DESCRIPTORS[locale];

  useEffect(() => {
    if (typeof document !== "undefined") {
      document.documentElement.lang = locale;
    }
  }, [locale]);

  const setLanguage = useCallback((next: SystemLocaleSetting) => {
    updateSystemPrefs({ language: next });
  }, []);

  const tr = useCallback(
    (key: TranslationKey, vars?: Record<string, string | number>) => translate(locale, key, vars),
    [locale]
  );

  const localizeApp = useCallback(
    <T extends AppManifest>(app: T): T => localizeAppManifest(app, locale),
    [locale]
  );

  const localizeProfile = useCallback(
    (profile: TVUserProfile) => localizeProfileName(profile, locale),
    [locale]
  );

  return {
    locale,
    languageSetting,
    localeInfo,
    setLanguage,
    t: tr,
    localizeApp,
    localizeProfile
  };
}
