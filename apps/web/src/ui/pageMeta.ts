/*
 * The app's pages: where each is, and what a browser tab, a search engine or a
 * link preview says of it. The app and the build (site/) both read these.
 */

export type Page = 'home' | 'contact';

export const PAGE_PATHS = {
  home: '/',
  contact: '/contact',
} as const satisfies Record<Page, string>;

/** Both lead with "Online clipboard": the search term the page is built around. */
export const PAGE_META: Record<Page, { title: string; description: string }> = {
  home: {
    title: 'Online clipboard: send anything to any device · clipboard.now',
    description:
      'Online clipboard: send text, files and passwords from phone to computer, or between any devices. End-to-end encrypted, with no account needed.',
  },
  contact: {
    title: 'Contact · clipboard.now',
    description: 'Get in touch with the clipboard.now team.',
  },
};
