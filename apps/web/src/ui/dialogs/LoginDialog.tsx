import Dialog from '@mui/material/Dialog';
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import { LoginError, type LoginProvider } from '../../client/login';
import { useEngine, useEngineState } from '../EngineContext';
import { loginFailureMessage } from '../messages';

/*
 * Logging in (docs/devices.md, "Logging in and out"). With several ways to
 * log in (`VITE_LOGIN_PROVIDERS`), Log in opens a pop-up that lists them,
 * "Continue with Google" and so on; with one, or the demo's simulated login,
 * the provider's own pop-up opens at once. Either way the provider's window
 * opens inside the click that asked for it, or the browser would block it.
 *
 * A login that fails says why in the pop-up (opened for it, with one way),
 * whose buttons try again. One the person cancelled (closed the provider's
 * window) says nothing: with a list, it stays open for another choice.
 */

/**
 * Logs in as the person asked. Resolves once logged in; rejects when they
 * gave up (closed the list, or the provider's window with no list).
 */
export type LogIn = () => Promise<void>;

const LoginContext = createContext<LogIn | null>(null);

export function useLogIn(): LogIn {
  const logIn = useContext(LoginContext);
  if (logIn === null)
    throw new Error('No LoginDialogProvider above this component');
  return logIn;
}

interface Shown {
  open: boolean;
  busy: boolean;
  error: string | null;
}

const CLOSED: Shown = { open: false, busy: false, error: null };

/** The person gave up: what `LogIn` rejects with when they close the list. */
const cancelled = () => new LoginError('cancelled');

/** Gives `useLogIn` to the page, and shows its pop-up. */
export function LoginDialogProvider({ children }: { children?: ReactNode }) {
  const engine = useEngine();
  const [shown, setShown] = useState<Shown>(CLOSED);
  const pending = useRef<{
    resolve(): void;
    reject(err: unknown): void;
  } | null>(null);

  const settle = useCallback((err?: unknown) => {
    const p = pending.current;
    pending.current = null;
    setShown(CLOSED);
    if (err === undefined) p?.resolve();
    else p?.reject(err);
  }, []);

  /** Logs in with `provider`: its window opens in this turn. */
  const choose = useCallback(
    (provider: LoginProvider | undefined) => {
      setShown((s) => ({ ...s, busy: true, error: null }));
      engine.login(provider).then(
        () => settle(),
        (err: unknown) => {
          const error = loginFailureMessage(err);
          const listed = engine.getState().loginProviders.length > 1;
          // Closed by the person, with nothing else to choose: given up.
          if (error === null && !listed) {
            settle(err);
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
        if (engine.getState().loginProviders.length > 1) {
          setShown({ open: true, busy: false, error: null });
          return;
        }
        // One way to log in, or the demo's: its window opens in this click.
        choose(engine.getState().loginProviders[0]);
      }),
    [engine, choose],
  );

  const cancel = () => {
    if (!shown.busy) settle(cancelled());
  };

  return (
    <LoginContext value={logIn}>
      {children}
      <LoginDialog
        open={shown.open}
        busy={shown.busy}
        error={shown.error}
        onChoose={choose}
        onCancel={cancel}
      />
    </LoginContext>
  );
}

/** The label for each way to log in. */
export const PROVIDER_LABELS: Record<LoginProvider, string> = {
  google: 'Google',
  github: 'GitHub',
  microsoft: 'Microsoft',
  apple: 'Apple',
  facebook: 'Facebook',
  twitter: 'X',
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
  // The demo's simulated login has no ways to name: one plain button.
  const choices: (LoginProvider | undefined)[] =
    providers.length > 0 ? [...providers] : [undefined];
  return (
    <Dialog
      open={open}
      onClose={onCancel}
      aria-labelledby={titleId}
      aria-describedby={textId}
    >
      <h2 className="sec" id={titleId}>
        Log in
      </h2>
      <p className="sub" id={textId} style={{ marginTop: 8 }}>
        Your clipboards stay open here while you log in.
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
      <div className="overlay-actions">
        {choices.map((provider) => (
          <button
            key={provider ?? 'login'}
            type="button"
            className="btn btn-outline"
            disabled={busy}
            onClick={() => onChoose(provider)}
          >
            {provider === undefined
              ? 'Log in'
              : `Continue with ${PROVIDER_LABELS[provider]}`}
          </button>
        ))}
        <button
          type="button"
          className="btn btn-text"
          disabled={busy}
          onClick={onCancel}
        >
          Cancel
        </button>
      </div>
    </Dialog>
  );
}
