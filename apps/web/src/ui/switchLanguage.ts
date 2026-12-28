import { type Language, loadLanguage } from '../i18n';
import { keepLanguage } from '../platform/languageCookie';
import { goTo } from './page';
import { languageFor, pageAt, setTabLanguage } from './tabLanguage';

/** Counts the picks: only the last one's texts are shown. */
let picks = 0;

/**
 * Puts the tab in the language picked in the menu, and keeps it for the next
 * visits. Nothing loads but its texts: the page changes in place, address
 * included, and its clipboards carry on. On a page that doesn't exist in it,
 * the tab goes to its home page.
 *
 * False when the texts couldn't be loaded: then nothing changed. A pick that
 * another one overtook changes nothing either, and there's nothing to say.
 */
export async function switchLanguage(language: Language): Promise<boolean> {
  const pick = ++picks;
  try {
    await loadLanguage(language);
  } catch {
    return pick !== picks;
  }
  if (pick === picks) {
    keepLanguage(window, language);
    setTabLanguage(language);
    if (languageFor(pageAt(window.location.pathname)) !== language) {
      goTo('home');
    }
  }
  return true;
}
