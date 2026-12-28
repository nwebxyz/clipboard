import type { Language } from './languages';

/** Each language's texts, a file of its own that only a page in it downloads. */
export const LOADERS: Record<
  Exclude<Language, 'en'>,
  () => Promise<{ default: object }>
> = {
  vi: () => import('./locales/vi.json'),
};
