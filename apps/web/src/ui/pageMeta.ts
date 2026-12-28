import type { T } from '../i18n';
import { addressOf } from '../i18n/address';
import { DEFAULT_LANGUAGE, type Language, LANGUAGES } from '../i18n/languages';

/*
 * The app's pages: where each is, the languages it's in, and what a browser
 * tab, a search engine or a link preview says of it. The app and the build
 * (site/) both read these.
 */

export type Page = 'home' | 'contact';

export interface PageInfo {
  /** Its path in English. In another language, that comes first (`/vi/contact`). */
  path: string;
  /** English, which every page has, and each other it's written in. */
  languages: readonly Language[];
}

const EVERY_LANGUAGE = LANGUAGES.map((l) => l.code);

export const PAGES: Record<Page, PageInfo> = {
  home: { path: '/', languages: EVERY_LANGUAGE },
  contact: { path: '/contact', languages: EVERY_LANGUAGE },
};

/** The pages a build has: Contact only with a contact email. */
export function pagesIn({ contactEmail }: { contactEmail?: string }): Page[] {
  return (Object.keys(PAGES) as Page[]).filter(
    (page) => page !== 'contact' || contactEmail !== undefined,
  );
}

/**
 * The same page in each of its languages, as every one of them lists it for
 * search engines (`hreflang`), itself included. `x-default` is for anyone
 * else: English's address, where a visitor's language is found.
 */
export function alternatesOf(page: Page): { hreflang: string; path: string }[] {
  const { path, languages } = PAGES[page];
  return [
    ...languages.map((l) => ({ hreflang: l, path: addressOf(path, l) })),
    { hreflang: 'x-default', path: addressOf(path, DEFAULT_LANGUAGE) },
  ];
}

export interface PageMeta {
  title: string;
  description: string;
}

/** Home leads with "Online clipboard": the search term it's built around. */
export function pageMeta(t: T, page: Page): PageMeta {
  switch (page) {
    case 'home':
      return {
        title: t('meta.homeTitle'),
        description: t('meta.homeDescription'),
      };
    case 'contact':
      return {
        title: t('meta.contactTitle'),
        description: t('meta.contactDescription'),
      };
  }
}
