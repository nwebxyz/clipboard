import type { ReactNode } from 'react';
import { t } from '../../i18n';
import { useAppInfo } from '../EngineContext';
import { Icon, type IconName } from '../icons';
import { useRefuseFileDrops } from '../paste';

interface ChannelProps {
  label: string;
  title: string;
  text: string;
  icon: IconName;
  /** The link to it. */
  children: ReactNode;
}

/** One way to reach us. */
function Channel({ label, title, text, icon, children }: ChannelProps) {
  return (
    <section className="paper channel">
      <div className="overline">{label}</div>
      <h2>{title}</h2>
      <p>{text}</p>
      <div className="reach">
        <span className="ic">
          <Icon name={icon} size={20} />
        </span>
        {children}
      </div>
    </section>
  );
}

/**
 * The Contact page: the contact email, and the source code's GitHub page
 * when it's configured. Shown only with a contact email (`usePage`).
 */
export function ContactPage() {
  const { githubUrl, contactEmail } = useAppInfo();
  useRefuseFileDrops();
  return (
    <main id="contact">
      <div className="contact-banner">
        <div className="wrap">
          <h1>{t('contact.title')}</h1>
          <p>{t('contact.text')}</p>
        </div>
      </div>
      <div className="wrap channels">
        {githubUrl !== undefined && (
          <Channel
            label="GitHub"
            title={t('contact.githubTitle')}
            text={t('contact.githubText')}
            icon="github"
          >
            <a href={githubUrl} target="_blank" rel="noopener noreferrer">
              {githubUrl.replace(/^https?:\/\//, '').replace(/\/+$/, '')}
            </a>
          </Channel>
        )}
        <Channel
          label={t('contact.emailLabel')}
          title={t('contact.emailTitle')}
          text={t('contact.emailText')}
          icon="mail"
        >
          <a href={`mailto:${contactEmail}`}>{contactEmail}</a>
        </Channel>
      </div>
    </main>
  );
}
