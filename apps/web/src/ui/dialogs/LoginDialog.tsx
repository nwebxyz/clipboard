import Dialog from '@mui/material/Dialog';
import {
  createContext,
  type FormEvent,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import { LoginError, type LoginProvider } from '../../client/login';
import { t } from '../../i18n';
import { Rich } from '../../i18n/Rich';
import type { Message } from '../../i18n/message';
import { useEngine, useEngineState } from '../EngineContext';
import { Logo } from '../icons';
import { EmailField, isEmailAddress } from '../emailLink/EmailField';
import {
  INVALID_EMAIL_MESSAGE,
  linkFailureMessage,
  loginFailureMessage,
} from '../messages';
import { ProviderLogo } from '../providerLogos';

/*
 * Logging in (docs/devices.md, "Logging in and out"). With several ways to
 * log in (`VITE_LOGIN_PROVIDERS`), Log in opens a pop-up that lists them,
 * "Sign in with Google" and so on, each with the provider's logo, two to a
 * row when there's room; with one, or the demo's simulated login,
 * the provider's own pop-up opens at once. Either way the provider's window
 * opens inside the click that asked for it, or the browser would block it.
 *
 * A login that fails says why in the pop-up (opened for it, with one way),
 * whose buttons try again. One the person cancelled (closed the provider's
 * window) says nothing: with a list, it stays open for another choice.
 *
 * With the email login (`email` in `VITE_LOGIN_PROVIDERS`) the pop-up always
 * opens, and under the providers, after a line "or sign in with", has an
 * email field: Sign in emails a sign-in link. The login then happens on the
 * link page, in another tab; this one hears of it as a login in another tab,
 * and the pop-up closes. This tab never leaves its page.
 */

/** Whether Log in opens the pop-up: several ways to log in, or the email field. */
function listsWays(s: {
  loginProviders: readonly unknown[];
  loginEmail: boolean;
}) {
  return s.loginProviders.length > 1 || s.loginEmail;
}

/**
 * Logs in as the person asked. Resolves once logged in; rejects when they
 * gave up (closed the list, or the provider's window with no list).
 */
export type LogIn = () => Promise<void>;

const LoginContext = createContext<LogIn | null>(null);

export function useLogIn(): LogIn {
  const logIn = useContext(LoginContext);
  if (logIn === null) {
    throw new Error('No LoginDialogProvider above this component');
  }
  return logIn;
}

interface Shown {
  open: boolean;
  busy: boolean;
  error: Message | null;
}

const CLOSED: Shown = { open: false, busy: false, error: null };

/** One `LogIn` waiting for its outcome. */
interface Request {
  resolve(): void;
  reject(err: unknown): void;
}

/** The person gave up: what `LogIn` rejects with when they close the list. */
const cancelled = () => new LoginError('cancelled');

/** Gives `useLogIn` to the page, and shows its pop-up. */
export function LoginDialogProvider({ children }: { children?: ReactNode }) {
  const engine = useEngine();
  const [shown, setShown] = useState<Shown>(CLOSED);
  const pending = useRef<Request | null>(null);
  // A login from outside this tab counts once the engine has followed it.
  const loggedIn = useEngineState((s) => s.user !== null && !s.followingLogin);

  /** Ends `request` with `err`, or logged in: nothing if a newer one took over. */
  const settle = useCallback((request: Request | null, err?: unknown) => {
    if (request === null || pending.current !== request) {
      return;
    }
    pending.current = null;
    setShown(CLOSED);
    if (err === undefined) {
      request.resolve();
    } else {
      request.reject(err);
    }
  }, []);

  /** Logs in with `provider`: its window opens in this turn. */
  const choose = useCallback(
    (provider: LoginProvider | undefined) => {
      // The outcome is this request's: a newer one isn't settled by it.
      const request = pending.current;
      setShown((s) => ({ ...s, busy: true, error: null }));
      engine.login(provider).then(
        () => settle(request),
        (err: unknown) => {
          if (pending.current !== request) {
            return;
          }
          const error = loginFailureMessage(err);
          const listed = listsWays(engine.getState());
          // Closed by the person, with nothing else to choose: given up.
          if (error === null && !listed) {
            settle(request, err);
            return;
          }
          setShown({ open: true, busy: false, error });
        },
      );
    },
    [engine, settle],
  );

  const logIn = useMemo(
    (): LogIn => () =>
      new Promise<void>((resolve, reject) => {
        // Asked again meanwhile: the newer request takes over.
        pending.current?.reject(cancelled());
        pending.current = { resolve, reject };
        if (listsWays(engine.getState())) {
          setShown({ open: true, busy: false, error: null });
          return;
        }
        // One way to log in, or the demo's: its window opens in this click.
        choose(engine.getState().loginProviders[0]);
      }),
    [engine, choose],
  );

  const cancel = () => {
    if (!shown.busy) {
      settle(pending.current, cancelled());
    }
  };

  // Logged in meanwhile (in another tab, or the email link page), with no
  // login of this tab's on its way: the list has nothing left to do, once
  // the engine has followed it (`followingLogin`). A login of this tab's
  // settles when the engine is done with it (registered), not before.
  useEffect(() => {
    if (loggedIn && !shown.busy) {
      settle(pending.current);
    }
  }, [loggedIn, shown.busy, settle]);

  return (
    <LoginContext value={logIn}>
      {children}
      <LoginDialog
        open={shown.open}
        busy={shown.busy}
        error={shown.error?.say() ?? null}
        onChoose={choose}
        onCancel={cancel}
      />
    </LoginContext>
  );
}

/** The name each way to log in goes by on its button: "Sign in with …". */
export const PROVIDER_LABELS: Record<LoginProvider, string> = {
  google: 'Google',
  github: 'GitHub',
  microsoft: 'Microsoft',
  apple: 'Apple',
  facebook: 'Meta',
  twitter: 'Twitter',
};

interface LoginDialogProps {
  open: boolean;
  busy: boolean;
  error: string | null;
  onChoose(provider: LoginProvider | undefined): void;
  onCancel(): void;
}

function LoginDialog({
  open,
  busy,
  error,
  onChoose,
  onCancel,
}: LoginDialogProps) {
  const titleId = useId();
  const textId = useId();
  const providers = useEngineState((s) => s.loginProviders);
  const email = useEngineState((s) => s.loginEmail);
  // The demo's simulated login has no ways to name: one plain button. The
  // email field alone needs none.
  const choices: (LoginProvider | undefined)[] =
    providers.length > 0 ? [...providers] : email ? [] : [undefined];
  return (
    <Dialog
      open={open}
      onClose={onCancel}
      aria-labelledby={titleId}
      aria-describedby={textId}
      // Wide enough for two buttons to a row.
      slotProps={{ paper: { className: 'login-paper' } }}
    >
      <div className="logo login-logo" aria-hidden="true">
        <Logo />
        <span className="wordmark">
          clipboard<span>.now</span>
        </span>
      </div>
      <h2 className="sec" id={titleId}>
        {t('action.logIn')}
      </h2>
      <p className="sub" id={textId} style={{ marginTop: 8 }}>
        {t('login.text')}
      </p>
      {error !== null && (
        <p
          className="sub"
          role="alert"
          style={{ marginTop: 8, color: 'var(--warn)' }}
        >
          {error}
        </p>
      )}
      {choices.length > 0 && (
        <div className="login-choices">
          {choices.map((provider) => (
            <button
              key={provider ?? 'login'}
              type="button"
              className="btn btn-outline btn-provider"
              disabled={busy}
              onClick={() => onChoose(provider)}
            >
              {provider === undefined ? (
                t('action.logIn')
              ) : (
                <>
                  <ProviderLogo provider={provider} size={18} />
                  {t('login.signInWith', {
                    provider: PROVIDER_LABELS[provider],
                  })}
                </>
              )}
            </button>
          ))}
        </div>
      )}
      {email && choices.length > 0 && (
        <div className="login-or">{t('login.orSignInWith')}</div>
      )}
      {email && <EmailLogin first={choices.length === 0} />}
      <div className="overlay-actions" style={{ marginTop: 8 }}>
        <button
          type="button"
          className="btn btn-text"
          disabled={busy}
          onClick={onCancel}
        >
          {t('action.cancel')}
        </button>
      </div>
    </Dialog>
  );
}

/**
 * The pop-up's email field: Sign in emails a sign-in link to the address,
 * then says where it went; the button sends it again. The login comes from
 * the link page. Made afresh each time the pop-up opens.
 */
function EmailLogin({ first }: { first: boolean }) {
  const engine = useEngine();
  const errorId = useId();
  const [email, setEmail] = useState('');
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [error, setError] = useState<Message | null>(null);
  const [sending, setSending] = useState(false);

  const send = (e: FormEvent) => {
    e.preventDefault();
    if (sending) {
      return;
    }
    const to = email.trim();
    if (!isEmailAddress(to)) {
      setSentTo(null);
      setError(INVALID_EMAIL_MESSAGE);
      return;
    }
    setSending(true);
    setError(null);
    engine.sendLoginLink(to).then(
      () => {
        setSentTo(to);
        setSending(false);
      },
      (err: unknown) => {
        setSentTo(null);
        setError(linkFailureMessage(err));
        setSending(false);
      },
    );
  };

  return (
    <form
      className={first ? 'login-email first' : 'login-email'}
      noValidate
      onSubmit={send}
    >
      {sentTo !== null && (
        <p className="login-sent" role="status">
          <Rich
            text="login.sent"
            names={{ email: sentTo }}
            tags={{ check: <b /> }}
          />
        </p>
      )}
      <EmailField
        value={email}
        onChange={setEmail}
        errorId={error === null ? undefined : errorId}
      />
      {error !== null && (
        <p className="login-error" id={errorId} role="alert">
          {error.say()}
        </p>
      )}
      <button type="submit" className="btn btn-primary" disabled={sending}>
        {sentTo === null ? t('login.signIn') : t('login.sendAgain')}
      </button>
    </form>
  );
}
