import type { ResolvedLocale, SystemLocaleSetting } from "../bridge/types";

export type { ResolvedLocale, SystemLocaleSetting };

export interface LocaleDescriptor {
  code: ResolvedLocale;
  nativeName: string;
  englishName: string;
  tmdbLanguage: string;
  dateLocale: string;
}

export interface AppLocalizedStrings {
  name?: string;
  description?: string;
  category?: string;
}

export type AppLocalizedMeta = Partial<Record<ResolvedLocale, AppLocalizedStrings>>;
