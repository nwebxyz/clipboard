import { isLanguage, type Language } from '../i18n/languages';

/*
 * The language picked in the menu, remembered for the next visit in a cookie
 * that holds its code and nothing else. Only a pick writes it: a language
 * found from the browser doesn't. Safari deletes a cookie a script wrote
 * after 7 days without a visit; only a server could write one that lasts.
 */

const NAME = 'lang';
const YEAR_SECONDS = 365 * 24 * 60 * 60;

/** The kept language. A value that isn't one of ours is as good as none. */
export function readLanguageCookie(cookie: string): Language | undefined {
  return cookie
    .split(';')
    .map((pair) => pair.trim().split('='))
    .filter(([name]) => name === NAME)
    .map(([, value]) => value)
    .find(isLanguage);
}

export function languageCookie(language: Language, secure: boolean): string {
  const cookie = `${NAME}=${language}; Path=/; Max-Age=${YEAR_SECONDS}; SameSite=Lax`;
  return secure ? `${cookie}; Secure` : cookie;
}

/** The page's cookies: none where they're blocked. */
export function cookiesOf(win: Window): string {
  try {
    return win.document.cookie;
  } catch {
    return '';
  }
}

/** Keeps `language` for a year from now. Blocked, this tab still has it. */
export function keepLanguage(win: Window, language: Language): void {
  try {
    win.document.cookie = languageCookie(
      language,
      win.location.protocol === 'https:',
    );
  } catch {
    // The next visit gets the browser's language.
  }
}
