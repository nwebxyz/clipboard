import { type MouseEvent, useSyncExternalStore } from 'react';
import { useAppInfo } from './EngineContext';

/*
 * The app's pages, by path, and going between them in this tab. A page load
 * would end the tab's clipboards, whose keys live only in its memory, so a
 * link to a page changes the address and what's shown, and loads nothing.
 */

export type Page = 'home' | 'contact';

export const PAGE_PATHS = {
  home: '/',
  contact: '/contact',
} as const satisfies Record<Page, string>;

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
  const page = useSyncExternalStore(subscribe, currentPage);
  return contactEmail === undefined ? 'home' : page;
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
