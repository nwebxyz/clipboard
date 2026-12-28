import { type Language, loadLanguage } from '../i18n';
import { browserLanguage } from '../i18n/detect';
import { DEFAULT_LANGUAGE } from '../i18n/languages';
import { goTo } from './page';
import { languageFor, pageAt, setTabLanguage } from './tabLanguage';

/** Counts the picks: only the last one's texts are shown. */
let picks = 0;

/**
 * Puts the tab in the language picked in the menu. Nothing loads but its
 * texts: the page changes in place, address included, and its clipboards carry
 * on. On a page that doesn't exist in it, the tab goes to its home page.
 * It's kept nowhere: the next visit gets the browser's language again.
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
    setTabLanguage(
      language,
      language === DEFAULT_LANGUAGE &&
        browserLanguage(navigator.languages) !== DEFAULT_LANGUAGE,
    );
    if (languageFor(pageAt(window.location.pathname)) !== language) {
      goTo('home');
    }
  }
  return true;
}
