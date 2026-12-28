import {
  createContext,
  type MouseEvent,
  useContext,
  useEffect,
  useSyncExternalStore,
} from 'react';
import { t } from '../i18n';
import { useAppInfo } from './EngineContext';
import { type Page, PAGE_PATHS, pageMeta } from './pageMeta';

/*
 * The app's pages, by path, and going between them in this tab. A page load
 * would end the tab's clipboards, whose keys live only in its memory, so a
 * link to a page changes the address and what's shown, and loads nothing.
 */

export { type Page, PAGE_PATHS };

/** The page a build writes the HTML of (`src/prerender.tsx`): it has no address. */
export const PrerenderedPage = createContext<Page>('home');

/** The page at this tab's address: any other path is the home page. */
function currentPage(): Page {
  const path = window.location.pathname.replace(/\/+$/, '');
  return path === PAGE_PATHS.contact ? 'contact' : 'home';
}

/** Told when `goTo` changes the address, which fires no event of its own. */
const listeners = new Set<() => void>();

function subscribe(onChange: () => void): () => void {
  listeners.add(onChange);
  // The browser's Back and Forward.
  window.addEventListener('popstate', onChange);
  return () => {
    listeners.delete(onChange);
    window.removeEventListener('popstate', onChange);
  };
}

/** The page to show. Without a contact email there is no Contact page. */
export function usePage(): Page {
  const { contactEmail } = useAppInfo();
  const prerendered = useContext(PrerenderedPage);
  const page = useSyncExternalStore(subscribe, currentPage, () => prerendered);
  return contactEmail === undefined ? 'home' : page;
}

/**
 * Keeps the document's title, description and address those of `page`. Each
 * page's HTML has its own (site/plugin.ts); going to another loads nothing.
 * `title`, when there is one, takes the place of the page's own (title.ts).
 */
export function usePageMeta(page: Page, title?: string): void {
  const { title: ownTitle, description } = pageMeta(t, page);
  useEffect(() => {
    document.title = title ?? ownTitle;
  }, [ownTitle, title]);
  useEffect(() => {
    document
      .querySelector('meta[name="description"]')
      ?.setAttribute('content', description);
    const address = document.querySelector<HTMLLinkElement>(
      'link[rel="canonical"]',
    );
    if (address !== null) {
      address.href = new URL(PAGE_PATHS[page], address.href).href;
    }
  }, [page, description]);
}

/** Shows `page` from its top. The open page only goes back to its top. */
function goTo(page: Page): void {
  if (currentPage() !== page) {
    window.history.pushState(null, '', PAGE_PATHS[page]);
    for (const onChange of [...listeners]) {
      onChange();
    }
  }
  window.scrollTo({ top: 0 });
}

/**
 * What a link to `page` does on a click: goes there in this tab. A click
 * that opens a new tab or window is left to the browser.
 */
export function followLink(page: Page): (e: MouseEvent<HTMLElement>) => void {
  return (e) => {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) {
      return;
    }
    e.preventDefault();
    goTo(page);
  };
}
