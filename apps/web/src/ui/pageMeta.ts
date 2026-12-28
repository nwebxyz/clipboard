import type { T } from '../i18n';
import { type Language, LANGUAGES } from '../i18n/languages';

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

export interface PageMeta {
  title: string;
  description: string;
}

/** Home leads with "Online clipboard": the search term it's built around. */
export function pageMeta(t: T, page: Page): PageMeta {
  return page === 'home'
    ? { title: t('meta.homeTitle'), description: t('meta.homeDescription') }
    : {
        title: t('meta.contactTitle'),
        description: t('meta.contactDescription'),
      };
}
