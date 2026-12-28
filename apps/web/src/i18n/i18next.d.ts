import 'i18next';
import type en from './locales/en.json';

/* Keys are checked against the English texts: `t('no.such.key')` is an error. */
declare module 'i18next' {
  interface CustomTypeOptions {
    defaultNS: 'translation';
    resources: { translation: typeof en };
  }
}
