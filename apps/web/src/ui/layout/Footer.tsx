import type { ReactNode } from 'react';
import { t } from '../../i18n';
import { useAppInfo } from '../EngineContext';
import { followLink, usePageHref } from '../page';

/** The repository's security policy (SECURITY.md), as GitHub shows it. */
function securityUrl(githubUrl: string): string {
  return `${githubUrl.replace(/\/+$/, '')}/security/policy`;
}

/** Contact, GitHub and Security, each shown only when it's configured. */
export function Footer() {
  const { githubUrl, contactEmail } = useAppInfo();
  const contactHref = usePageHref('contact');
  const links: ReactNode[] = [];
  if (contactEmail !== undefined) {
    links.push(
      <a key="contact" href={contactHref} onClick={followLink('contact')}>
        {t('header.contact')}
      </a>,
    );
  }
  if (githubUrl !== undefined) {
    links.push(
      <a
        key="github"
        href={githubUrl}
        target="_blank"
        rel="noopener noreferrer"
      >
        GitHub
      </a>,
      <a
        key="security"
        href={securityUrl(githubUrl)}
        target="_blank"
        rel="noopener noreferrer"
      >
        {t('footer.security')}
      </a>,
    );
  }
  return (
    <footer>
      <div className="wrap">
        <span>© 2026 clipboard.now</span>
        <span>
          {links.flatMap((link, i) => (i === 0 ? [link] : [' · ', link]))}
        </span>
      </div>
    </footer>
  );
}
