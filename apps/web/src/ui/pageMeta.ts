import type { T } from '../i18n';

/*
 * The app's pages: where each is, and what a browser tab, a search engine or a
 * link preview says of it. The app and the build (site/) both read these.
 */

export type Page = 'home' | 'contact';

export const PAGE_PATHS = {
  home: '/',
  contact: '/contact',
} as const satisfies Record<Page, string>;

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
