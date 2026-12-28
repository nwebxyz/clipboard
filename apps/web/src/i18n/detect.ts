import { readLanguageCookie } from '../platform/languageCookie';
import { splitAddress } from './address';
import { DEFAULT_LANGUAGE, isLanguage, type Language } from './languages';

/** What says which language a visitor gets. */
export interface Visit {
  pathname: string;
  search: string;
  /** Every cookie of the page (`document.cookie`). */
  cookie: string;
  /** The browser's languages, the person's favourite first (`navigator.languages`). */
  browser: readonly string[];
}

/** A supported language for a browser's: `pt-PT` gives `pt`. */
function supported(tag: string): Language | undefined {
  const code = tag.split('-')[0]?.toLowerCase();
  return isLanguage(code) ? code : undefined;
}

/**
 * The language a page opens in: its address's, else the one picked before (the
 * cookie), else the first of the browser's that we have, else English.
 *
 * `picked`: the address asks for English (`?lang=en`), as the menu's link to
 * it does. English has no address of its own, so a new tab at its plain
 * address would get the browser's language.
 *
 * site/arrivalScript.ts decides the same in the page's head: change both.
 */
export function detectLanguage(visit: Visit): {
  language: Language;
  picked: boolean;
} {
  const { language } = splitAddress(visit.pathname);
  if (language !== null) {
    return { language, picked: false };
  }
  if (new URLSearchParams(visit.search).get('lang') === DEFAULT_LANGUAGE) {
    return { language: DEFAULT_LANGUAGE, picked: true };
  }
  return {
    language:
      readLanguageCookie(visit.cookie) ??
      visit.browser.map(supported).find((code) => code !== undefined) ??
      DEFAULT_LANGUAGE,
    picked: false,
  };
}
