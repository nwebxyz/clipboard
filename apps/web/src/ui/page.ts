import {
  createContext,
  type MouseEvent,
  useContext,
  useEffect,
  useSyncExternalStore,
} from 'react';
import { t, useLanguage } from '../i18n';
import { useAppInfo } from './EngineContext';
import { alternatesOf, type Page, pageMeta, pagesIn } from './pageMeta';
import { addressFor, hrefOf, pageAt, showLanguage } from './tabLanguage';

/*
 * The app's pages, by path, and going between them in this tab. A page load
 * would end the tab's clipboards, whose keys live only in its memory, so a
 * link to a page changes the address and what's shown, and loads nothing.
 */

export type { Page };

/** The page a build writes the HTML of (`src/prerender.tsx`): it has no address. */
export const PrerenderedPage = createContext<Page>('home');

/** The page at this tab's address. */
const currentPage = () => pageAt(window.location.pathname);

/** Told when `goTo` changes the address, which fires no event of its own. */
const listeners = new Set<() => void>();

function subscribe(onChange: () => void): () => void {
  // The browser's Back and Forward: the page may be from before a pick.
  const onPopState = () => {
    showLanguage();
    onChange();
  };
  listeners.add(onChange);
  window.addEventListener('popstate', onPopState);
  return () => {
    listeners.delete(onChange);
    window.removeEventListener('popstate', onPopState);
  };
}

/** The page to show: the home page in place of one this build doesn't have. */
export function usePage(): Page {
  const { contactEmail } = useAppInfo();
  const prerendered = useContext(PrerenderedPage);
  const page = useSyncExternalStore(subscribe, currentPage, () => prerendered);
  return pagesIn({ contactEmail }).includes(page) ? page : 'home';
}

/** Keeps `title` in the browser's tab. */
export function useTitle(title: string): void {
  useEffect(() => {
    document.title = title;
  }, [title]);
}

/**
 * Keeps the document's title, description and addresses those of `page`, in
 * the language shown. Each page's HTML has its own (site/plugin.ts); going to
 * another, or picking a language, loads nothing.
 * `title`, when there is one, takes the place of the page's own (title.ts).
 */
export function usePageMeta(page: Page, title?: string): void {
  const language = useLanguage();
  const { title: ownTitle, description } = pageMeta(t, page);
  useTitle(title ?? ownTitle);
  useEffect(() => {
    document
      .querySelector('meta[name="description"]')
      ?.setAttribute('content', description);
    const address = document.querySelector<HTMLLinkElement>(
      'link[rel="canonical"]',
    );
    // Only a build that knows its own address names any.
    if (address === null) {
      return;
    }
    const site = address.href;
    address.href = new URL(addressFor(page), site).href;
    document
      .querySelectorAll('link[rel="alternate"][hreflang]')
      .forEach((link) => link.remove());
    for (const { hreflang, path } of alternatesOf(page)) {
      const link = document.createElement('link');
      link.rel = 'alternate';
      link.hreflang = hreflang;
      link.href = new URL(path, site).href;
      document.head.append(link);
    }
  }, [page, description, language]);
}

/** Shows `page` from its top. The open page only goes back to its top. */
export function goTo(page: Page): void {
  if (currentPage() !== page) {
    window.history.pushState(null, '', hrefOf(page));
    showLanguage();
    for (const onChange of [...listeners]) {
      onChange();
    }
  }
  window.scrollTo({ top: 0 });
}

/**
 * Where a link to `page` leads: to it in the tab's language, or in English
 * when it doesn't exist in it.
 */
export function usePageHref(page: Page): string {
  useLanguage();
  return hrefOf(page);
}

/** Whether a click on a link opens a new tab or window: the browser's own. */
export function opensElsewhere(e: MouseEvent<HTMLElement>): boolean {
  return e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey;
}

/**
 * What a link to `page` does on a click: goes there in this tab. A click
 * that opens a new tab or window is left to the browser.
 */
export function followLink(page: Page): (e: MouseEvent<HTMLElement>) => void {
  return (e) => {
    if (opensElsewhere(e)) {
      return;
    }
    e.preventDefault();
    goTo(page);
  };
}
