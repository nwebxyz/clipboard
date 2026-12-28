import { EMAIL_LINK_PATH } from '../client/login';
import { currentLanguage, i18n } from '../i18n';
import { addressOf, splitAddress } from '../i18n/address';
import { DEFAULT_LANGUAGE, type Language } from '../i18n/languages';
import { type Page, PAGES } from './pageMeta';

const EVERY_PAGE = Object.keys(PAGES) as Page[];

/*
 * The language this tab is in: settled as the page loads (startLanguage.ts),
 * then changed by the menu alone (switchLanguage.ts). Links lead to pages in
 * it, and Back and Forward show theirs in it.
 *
 * A page that doesn't exist in it is shown in English, at its English address:
 * the tab's language stays, and the next link leads back to it.
 */

let tabLanguage: Language = DEFAULT_LANGUAGE;

/** The page at `pathname`, in any language: any other path is the home page. */
export function pageAt(pathname: string): Page {
  const { path } = splitAddress(pathname);
  return EVERY_PAGE.find((page) => PAGES[page].path === path) ?? 'home';
}

/** The language `page` is shown in. */
export function languageFor(page: Page): Language {
  return PAGES[page].languages.includes(tabLanguage)
    ? tabLanguage
    : DEFAULT_LANGUAGE;
}

/** Where a link to `page` leads. */
export function hrefOf(page: Page): string {
  return addressOf(PAGES[page].path, languageFor(page));
}

/** Puts the tab in `language`, whose texts are loaded, and what it shows. */
export function setTabLanguage(language: Language): void {
  tabLanguage = language;
  showLanguage();
}

/** For the build, where there's no address: what's drawn next is in `language`. */
export function prerenderIn(language: Language): void {
  tabLanguage = language;
  void i18n.changeLanguage(language);
}

/**
 * Shows the page at the tab's address in its language, and corrects the
 * address when it names another. The query and the fragment stay.
 */
export function showLanguage(): void {
  const { location, history } = window;
  const language = languageFor(pageAt(location.pathname));
  const { language: named, path } = splitAddress(location.pathname);
  // The sign-in link's page has the one address Firebase was given.
  if ((named ?? DEFAULT_LANGUAGE) !== language && path !== EMAIL_LINK_PATH) {
    const url = new URL(location.href);
    url.pathname = addressOf(path, language);
    history.replaceState(history.state, '', url);
  }
  if (currentLanguage() !== language) {
    // The texts are loaded, so this is done when it returns.
    void i18n.changeLanguage(language);
  }
}
