import { currentLanguage } from '../i18n';
import type { Language } from '../i18n/languages';
import type { Message } from '../i18n/message';

/** Here and not in the languages' files: no real build has the text. */
const LABELS: Record<Language, string> = {
  en: 'Demo · nothing leaves this tab',
  vi: 'Demo · mọi thứ chỉ ở trong thẻ này',
  zh: '演示 · 所有内容都只留在此标签页',
  es: 'Demo · nada sale de esta pestaña',
  pt: 'Demonstração · nada sai desta aba',
  id: 'Demo · semuanya tetap di tab ini',
  fr: 'Démo · rien ne quitte cet onglet',
  ja: 'デモ · データはこのタブの外に出ません',
  de: 'Demo · nichts verlässt diesen Tab',
  it: 'Demo · nulla esce da questa scheda',
};

/** The header's chip in the demo. */
export const DEMO_LABEL: Message = { say: () => LABELS[currentLanguage()] };
