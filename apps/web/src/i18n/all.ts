import type { T } from '.';
import { createTexts } from './create';
import type { Language } from './languages';
import en from './locales/en.json';
import vi from './locales/vi.json';

/*
 * Every language at once: for the build (site/, src/prerender.tsx) and tests.
 * The page never imports it: it loads only the language it shows.
 */

export const TEXTS: Record<Language, object> = { en, vi };

const all = createTexts(TEXTS);

/** `t` in one language, whatever the page's is. */
export function textsIn(language: Language): T {
  return all.getFixedT(language);
}
