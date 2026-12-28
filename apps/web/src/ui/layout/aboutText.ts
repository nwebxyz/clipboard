import type { T } from '../../i18n';
import type { IconName } from '../icons';

/*
 * What About says (About.tsx). The build puts it in llms.txt too
 * (site/files.ts).
 */

export const lead = (t: T): string => t('about.lead');

export const steps = (t: T) => [
  { title: t('about.drop.title'), text: t('about.drop.text') },
  { title: t('about.choose.title'), text: t('about.choose.text') },
  { title: t('about.open.title'), text: t('about.open.text') },
];

export interface Feature {
  icon: IconName;
  title: string;
  text: string;
}

/** `login`: login is available, so they may speak of it. */
export function features(t: T, login: boolean): Feature[] {
  const noAccount = t('about.noAccount.text');
  return [
    {
      icon: 'lock',
      title: t('about.encrypted.title'),
      text: t('about.encrypted.text'),
    },
    {
      icon: 'user',
      title: t('about.noAccount.title'),
      text: login
        ? t('sentences', {
            first: noAccount,
            second: t('about.noAccount.loginText'),
          })
        : noAccount,
    },
    {
      icon: 'code',
      title: t('about.openSource.title'),
      text: t('about.openSource.text'),
    },
  ];
}
