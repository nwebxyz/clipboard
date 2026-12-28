import type { Language } from './languages';

/** Each language's texts, a file of its own that only a page in it downloads. */
export const LOADERS: Record<
  Exclude<Language, 'en'>,
  () => Promise<{ default: object }>
> = {
  vi: () => import('./locales/vi.json'),
  zh: () => import('./locales/zh.json'),
  es: () => import('./locales/es.json'),
  pt: () => import('./locales/pt.json'),
  id: () => import('./locales/id.json'),
  fr: () => import('./locales/fr.json'),
  ja: () => import('./locales/ja.json'),
  de: () => import('./locales/de.json'),
  it: () => import('./locales/it.json'),
};
