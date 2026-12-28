import type { T } from '.';
import { createTexts } from './create';
import type { Language } from './languages';
import de from './locales/de.json';
import en from './locales/en.json';
import es from './locales/es.json';
import fr from './locales/fr.json';
import id from './locales/id.json';
import it from './locales/it.json';
import ja from './locales/ja.json';
import pt from './locales/pt.json';
import vi from './locales/vi.json';
import zh from './locales/zh.json';

/*
 * Every language at once: for the build (site/, src/prerender.tsx) and tests.
 * The page never imports it: it loads only the language it shows.
 */

export const TEXTS: Record<Language, object> = {
  en,
  vi,
  zh,
  es,
  pt,
  id,
  fr,
  ja,
  de,
  it,
};

const all = createTexts(TEXTS);

/** `t` in one language, whatever the page's is. */
export function textsIn(language: Language): T {
  return all.getFixedT(language);
}
