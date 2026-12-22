import { ThemeProvider } from '@mui/material/styles';
import {
  type FormEvent,
  type ReactNode,
  useEffect,
  useId,
  useState,
} from 'react';
import type { EmailLinkFinish } from '../../client/login';
import { Icon, type IconName, Logo } from '../icons';
import {
  INVALID_EMAIL_MESSAGE,
  linkLoginFailureMessage,
  START_FAILED_MESSAGE,
} from '../messages';
import { PAGE_PATHS } from '../page';
import { theme } from '../theme';
import { EmailField, isEmailAddress } from './EmailField';
import '../styles/home.css';

/*
 * The page an email's sign-in link opens (/login/email, startPage.tsx). It
 * finishes the login in its own tab and starts no clipboard: the tab that
 * asked for the link stays as it was and follows the login by itself, as a
 * login in another tab. So this page says to go back there, or offers a new
 * clipboard here, from the home page.
 */

type Shown =
  | { kind: 'finishing' }
  /** `here`: logged in with the email asked for, in a browser that didn't ask. */
  | { kind: 'done'; here?: boolean }
  | { kind: 'expired' }
  | { kind: 'needs-email'; confirm: EmailLinkFinish['confirm'] }
  | { kind: 'failed' };

interface EmailLinkPageProps {
  /** The login the link is for, finishing (`finishEmailLink`). */
  finishing: Promise<EmailLinkFinish>;
}

export function EmailLinkPage({ finishing }: EmailLinkPageProps) {
  const [shown, setShown] = useState<Shown>({ kind: 'finishing' });

  useEffect(() => {
    let live = true;
    finishing.then(
      (finish) => {
        if (live) {
          setShown(
            finish.state === 'needs-email'
              ? { kind: 'needs-email', confirm: (e) => finish.confirm(e) }
              : { kind: finish.state },
          );
        }
      },
      () => {
        if (live) {
          setShown({ kind: 'failed' });
        }
      },
    );
    return () => {
      live = false;
    };
  }, [finishing]);

  // A link that logged in, or can't, leaves the address: a reload then
  // doesn't try it again. One still asking for the email stays, so a reload
  // can still use it.
  const settled = shown.kind === 'done' || shown.kind === 'expired';
  useEffect(() => {
    if (settled) {
      window.history.replaceState(
        window.history.state,
        '',
        window.location.pathname,
      );
    }
  }, [settled]);

  return (
    <ThemeProvider theme={theme}>
      <div className="viewport">
        <header>
          <div className="wrap">
            <div className="logo">
              <Logo />
              <span className="wordmark">
                clipboard<span>.now</span>
              </span>
            </div>
          </div>
        </header>
        <main className="link-page">
          <div className="link-card">{card(shown, setShown)}</div>
        </main>
      </div>
    </ThemeProvider>
  );
}

function card(shown: Shown, setShown: (next: Shown) => void): ReactNode {
  switch (shown.kind) {
    case 'finishing':
      return (
        <>
          <Badge icon="mail" />
          <p className="link-text" role="status">
            Logging you in…
          </p>
        </>
      );
    case 'done':
      return (
        <>
          <Badge icon="check" />
          <h1>You&apos;re logged in</h1>
          {shown.here === true ? (
            // The browser that asked shares no login with this one.
            <p className="link-text">
              This browser is logged in. To log in on the other device too,
              choose Log in there and open the new link on that device.
            </p>
          ) : (
            <p className="link-text">
              Your other clipboard.now tab is logged in too. Go back to it to
              carry on with your clipboards.
            </p>
          )}
          <StartNew />
        </>
      );
    case 'expired':
      return (
        <>
          <Badge icon="clock" />
          <h1>This link has expired</h1>
          <p className="link-text">
            A sign-in link works once, and only for a while. Choose Log in on
            clipboard.now to get a new one.
          </p>
          <StartNew />
        </>
      );
    case 'needs-email':
      return (
        <>
          <Badge icon="mail" />
          <h1>Finish logging in</h1>
          <p className="link-text">
            This link was opened in a different browser from the one that asked
            for it. Enter your email to log in here.
          </p>
          <ConfirmEmail
            confirm={shown.confirm}
            onSettled={(state) =>
              setShown(
                state === 'done'
                  ? { kind: 'done', here: true }
                  : { kind: state },
              )
            }
          />
          <p className="link-note">
            To log in on the other device instead, open the link there.
          </p>
        </>
      );
    case 'failed':
      return (
        <p className="link-text" role="alert">
          {START_FAILED_MESSAGE}
        </p>
      );
  }
}

function Badge({ icon }: { icon: IconName }) {
  return (
    <div className="link-badge">
      <Icon name={icon} size={26} stroke="var(--deep)" />
    </div>
  );
}

/**
 * A new clipboard: the home page, loaded in this tab (a page load, unlike
 * the app's own links: this page has no clipboards to keep).
 */
function StartNew() {
  return (
    <>
      <a className="btn btn-primary link-action" href={PAGE_PATHS.home}>
        Start a new clipboard
      </a>
      <p className="link-note">Opens clipboard.now in this tab.</p>
    </>
  );
}

/**
 * The email, asked for when the link was opened in a browser that didn't
 * ask for it: Log in tries the link with it.
 */
function ConfirmEmail({
  confirm,
  onSettled,
}: {
  confirm: EmailLinkFinish['confirm'];
  onSettled(state: 'done' | 'expired'): void;
}) {
  const errorId = useId();
  const [email, setEmail] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (busy) {
      return;
    }
    const to = email.trim();
    if (!isEmailAddress(to)) {
      setError(INVALID_EMAIL_MESSAGE);
      return;
    }
    setBusy(true);
    setError(null);
    confirm(to).then(onSettled, (err: unknown) => {
      setError(linkLoginFailureMessage(err));
      setBusy(false);
    });
  };

  return (
    <form className="login-email link-form" noValidate onSubmit={submit}>
      <EmailField
        value={email}
        onChange={setEmail}
        errorId={error === null ? undefined : errorId}
      />
      {error !== null && (
        <p className="login-error" id={errorId} role="alert">
          {error}
        </p>
      )}
      <button type="submit" className="btn btn-primary" disabled={busy}>
        Log in
      </button>
    </form>
  );
}
