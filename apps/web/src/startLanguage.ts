import { currentLanguage, i18n, loadLanguage } from './i18n';
import { detectLanguage } from './i18n/detect';
import { DEFAULT_LANGUAGE, htmlLangOf } from './i18n/languages';
import { setTabLanguage } from './ui/tabLanguage';

/**
 * Settles the page's language before anything is drawn (main.tsx): the one
 * `detectLanguage` says, with its texts loaded and the address naming it,
 * with no page load and no history entry. When the texts don't load, the
 * page is in English. From here on, `<html lang>` follows the language.
 */
export async function startLanguage(win: Window): Promise<void> {
  const { location, navigator, document } = win;
  const { language, picked } = detectLanguage({
    pathname: location.pathname,
    search: location.search,
    browser: navigator.languages,
  });
  try {
    await loadLanguage(language);
    setTabLanguage(language, picked);
  } catch {
    setTabLanguage(DEFAULT_LANGUAGE);
  }
  const markLanguage = () => {
    document.documentElement.lang = htmlLangOf(currentLanguage());
  };
  i18n.on('languageChanged', markLanguage);
  markLanguage();
}
