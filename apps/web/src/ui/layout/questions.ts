import type { T } from '../../i18n';

/*
 * What someone new asks first: security, then cost and anonymity, then the
 * rest, with open source last. Every answer is one or two lines on desktop.
 *
 * The answers name no limit or duration: those are the server's settings, and
 * the app shows them where they apply. The privacy answers say what
 * docs/security.md says. Its one exception, for logged-in users, is too long
 * for here: the first answer links to it.
 *
 * With login off, nothing here is about logging in, accounts or paid plans.
 *
 * The build puts them in llms.txt too (site/files.ts).
 */

export interface Question {
  q: string;
  a: string;
  link?: { text: string; href: string };
}

/** The security model (docs/security.md), on the repository's main branch. */
export function securityModelUrl(githubUrl: string): string {
  return `${githubUrl.replace(/\/+$/, '')}/blob/HEAD/docs/security.md`;
}

export function questions(
  t: T,
  login: boolean,
  githubUrl: string | undefined,
): Question[] {
  return [
    {
      q: t('faq.read.q'),
      a: t('faq.read.a'),
      ...(githubUrl !== undefined && {
        link: { text: t('faq.read.link'), href: securityModelUrl(githubUrl) },
      }),
    },
    { q: t('faq.code.q'), a: t('faq.code.a') },
    { q: t('faq.kept.q'), a: t('faq.kept.a') },
    { q: t('faq.free.q'), a: t(login ? 'faq.free.aWithLogin' : 'faq.free.a') },
    {
      q: t('faq.anonymous.q'),
      a: t(login ? 'faq.anonymous.aWithLogin' : 'faq.anonymous.a'),
    },
    {
      q: t(login ? 'faq.install.qWithLogin' : 'faq.install.q'),
      a: t(login ? 'faq.install.aWithLogin' : 'faq.install.a'),
    },
    { q: t('faq.send.q'), a: t(login ? 'faq.send.aWithLogin' : 'faq.send.a') },
    { q: t('faq.nearby.q'), a: t('faq.nearby.a') },
    { q: t('faq.openSource.q'), a: t('faq.openSource.a') },
  ];
}
