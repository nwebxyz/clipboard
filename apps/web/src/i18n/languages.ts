/*
 * The app's languages, in the menu's order. This list is what a language
 * needs, with its texts in locales/<code>.json: everything else reads it.
 */

export interface LanguageInfo {
  code: string;
  /** Its name in itself, as the menu says it. */
  label: string;
  /** What `<html lang>` says: which script or country it's written for. */
  htmlLang: string;
  /** What `og:locale` says, which wants a country: link previews read it. */
  ogLocale: string;
}

export const LANGUAGES = [
  { code: 'en', label: 'English', htmlLang: 'en', ogLocale: 'en_US' },
  { code: 'vi', label: 'Tiếng Việt', htmlLang: 'vi', ogLocale: 'vi_VN' },
  { code: 'zh', label: '中文', htmlLang: 'zh-Hans', ogLocale: 'zh_CN' },
  { code: 'es', label: 'Español', htmlLang: 'es', ogLocale: 'es_ES' },
  { code: 'pt', label: 'Português', htmlLang: 'pt-BR', ogLocale: 'pt_BR' },
  { code: 'id', label: 'Bahasa Indonesia', htmlLang: 'id', ogLocale: 'id_ID' },
  { code: 'fr', label: 'Français', htmlLang: 'fr', ogLocale: 'fr_FR' },
  { code: 'ja', label: '日本語', htmlLang: 'ja', ogLocale: 'ja_JP' },
  { code: 'de', label: 'Deutsch', htmlLang: 'de', ogLocale: 'de_DE' },
  { code: 'it', label: 'Italiano', htmlLang: 'it', ogLocale: 'it_IT' },
] as const satisfies readonly LanguageInfo[];

export type Language = (typeof LANGUAGES)[number]['code'];

/** The source: every text exists in it, and any other language falls back to it. */
export const DEFAULT_LANGUAGE = 'en' satisfies Language;

export function isLanguage(value: unknown): value is Language {
  return LANGUAGES.some((l) => l.code === value);
}

export function htmlLangOf(language: Language): string {
  return LANGUAGES.find((l) => l.code === language)?.htmlLang ?? language;
}
