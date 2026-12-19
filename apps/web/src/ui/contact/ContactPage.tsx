import { type ReactNode, useEffect } from 'react';
import { useAppInfo } from '../EngineContext';
import { Icon, type IconName } from '../icons';
import { useRefuseFileDrops } from '../paste';

const TITLE = 'Contact · clipboard.now';
const DESCRIPTION = 'Get in touch with the clipboard.now team.';

/** The page's title and description, while it's open. */
function useContactMeta(): void {
  useEffect(() => {
    const meta = document.querySelector<HTMLMetaElement>(
      'meta[name="description"]',
    );
    const before = { title: document.title, description: meta?.content ?? '' };
    document.title = TITLE;
    if (meta !== null) {
      meta.content = DESCRIPTION;
    }
    return () => {
      document.title = before.title;
      if (meta !== null) {
        meta.content = before.description;
      }
    };
  }, []);
}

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
  useContactMeta();
  useRefuseFileDrops();
  return (
    <main id="contact">
      <div className="contact-banner">
        <div className="wrap">
          <h1>Get in touch</h1>
          <p>
            Reach out on your favorite channel. We respond within one business
            day.
          </p>
        </div>
      </div>
      <div className="wrap channels">
        {githubUrl !== undefined && (
          <Channel
            label="GitHub"
            title="Find us on GitHub"
            text="Read the code, report a bug or suggest an improvement."
            icon="github"
          >
            <a href={githubUrl} target="_blank" rel="noopener noreferrer">
              {githubUrl.replace(/^https?:\/\//, '').replace(/\/+$/, '')}
            </a>
          </Channel>
        )}
        <Channel
          label="Email"
          title="Send us an email"
          text="Feedback, feature ideas, or just a hi: every message reaches a human, and we reply."
          icon="mail"
        >
          <a href={`mailto:${contactEmail}`}>{contactEmail}</a>
        </Channel>
      </div>
    </main>
  );
}
