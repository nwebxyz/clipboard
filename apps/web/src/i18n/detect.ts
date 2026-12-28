import { splitAddress } from './address';
import { DEFAULT_LANGUAGE, isLanguage, type Language } from './languages';

/** What says which language a visitor gets. */
export interface Visit {
  pathname: string;
  search: string;
  /** The browser's languages, the person's favourite first (`navigator.languages`). */
  browser: readonly string[];
}

/** The first of the browser's languages that we have, else English: `pt-PT` gives `pt`. */
export function browserLanguage(browser: readonly string[]): Language {
  return (
    browser
      .map((tag) => tag.split('-')[0]?.toLowerCase())
      .find((code) => isLanguage(code)) ?? DEFAULT_LANGUAGE
  );
}

/**
 * The language a page opens in: its address's, else the browser's. A pick in
 * the menu is kept nowhere: the address says it.
 *
 * `picked`: the address asks for English (`?lang=en`). English has no address
 * of its own, so its plain one gets the browser's language; the menu's link
 * to it, and a tab where it was picked, need another.
 *
 * site/arrivalScript.ts decides the same in the page's head: change both.
 */
export function detectLanguage({ pathname, search, browser }: Visit): {
  language: Language;
  picked: boolean;
} {
  const { language } = splitAddress(pathname);
  if (language !== null) {
    return { language, picked: false };
  }
  if (new URLSearchParams(search).get('lang') === DEFAULT_LANGUAGE) {
    return { language: DEFAULT_LANGUAGE, picked: true };
  }
  return { language: browserLanguage(browser), picked: false };
}
