import { DEFAULT_LANGUAGE, isLanguage, type Language } from './languages';

/*
 * A page's address in each language: `/vi/contact` is Contact in Vietnamese,
 * and `/contact` is it in English, which has no address of its own
 * (`/en` is a page we don't have).
 */

/** A path's language (null for none), and the page's path without it. */
export function splitAddress(pathname: string): {
  language: Language | null;
  path: string;
} {
  const [, first = '', ...rest] = pathname.split('/');
  const code = first.toLowerCase();
  const translated = isLanguage(code) && code !== DEFAULT_LANGUAGE;
  const path = translated ? `/${rest.join('/')}` : pathname;
  return {
    language: translated ? code : null,
    path: path.replace(/\/+$/, '') || '/',
  };
}

/** Where the page at `path` is in `language`. */
export function addressOf(path: string, language: Language): string {
  if (language === DEFAULT_LANGUAGE) {
    return path;
  }
  return path === '/' ? `/${language}` : `/${language}${path}`;
}
