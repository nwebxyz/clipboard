import { createInstance, type i18n as I18n } from 'i18next';
import { DEFAULT_LANGUAGE } from './languages';

/*
 * i18next as the app sets it up, with `texts` in place from the start: the
 * page's own instance (index.ts), and one for all languages in the build
 * (all.ts).
 */
export function createTexts(texts: Record<string, object>): I18n {
  const i18n = createInstance();
  void i18n.init({
    lng: DEFAULT_LANGUAGE,
    fallbackLng: DEFAULT_LANGUAGE,
    resources: Object.fromEntries(
      Object.entries(texts).map(([code, translation]) => [
        code,
        { translation },
      ]),
    ),
    initAsync: false,
    // React escapes what it shows, and the build its HTML (site/files.ts).
    interpolation: { escapeValue: false },
  });
  return i18n;
}
