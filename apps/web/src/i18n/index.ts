import type { ParseKeys, TFunction } from 'i18next';
import { initReactI18next, useTranslation } from 'react-i18next';
import { createTexts } from './create';
import { DEFAULT_LANGUAGE, isLanguage, type Language } from './languages';
import { LOADERS } from './load';
import en from './locales/en.json';

/*
 * The page's texts (apps/web/CLAUDE.md, "Languages"). English is in the
 * bundle, and shows for what another language lacks. Any other language is a
 * file of its own, loaded when it's asked for.
 *
 * `t` says a text in the page's language now. App draws the page again when
 * the language changes (`useLanguage`), so call `t` where the text is shown,
 * never when a module loads: a constant would keep the first language.
 */

export const i18n = createTexts({ en });
initReactI18next.init(i18n);

export type T = TFunction;
export const t: T = i18n.t;
/** The key of a text, for what takes one as a prop. */
export type TextKey = ParseKeys;

export { type Language, LANGUAGES } from './languages';

export function currentLanguage(): Language {
  return isLanguage(i18n.language) ? i18n.language : DEFAULT_LANGUAGE;
}

/**
 * Has `language`'s texts ready to show. Rejects when they can't be downloaded:
 * offline, or a new release has replaced the page's files.
 */
export async function loadLanguage(language: Language): Promise<void> {
  if (language !== 'en' && !i18n.hasResourceBundle(language, 'translation')) {
    const { default: texts } = await LOADERS[language]();
    i18n.addResourceBundle(language, 'translation', texts);
  }
}

/** The page's language: what calls it renders again when it changes. */
export function useLanguage(): Language {
  useTranslation();
  return currentLanguage();
}
