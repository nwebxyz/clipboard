import Dialog from '@mui/material/Dialog';
import { type ReactNode, useId, useRef, useState } from 'react';
import { t } from '../../i18n';
import { type Message, messageOf } from '../../i18n/message';
import { useEngine, useEngineState } from '../EngineContext';
import { failureMessage } from '../messages';
import { clipboardsIn } from '../../client/clipboardsIn';

/*
 * Logging out (docs/devices.md, "Logging in and out"): the engine leaves
 * every clipboard this tab is in, takes this device off the account and
 * makes a new one. In a clipboard, a pop-up asks first and says so; in
 * none, it logs out at once. A logout that fails says so in the pop-up,
 * whose Log out tries again.
 */

export interface Logout {
  /** Log out, as the person asked: asks first when in a clipboard. */
  start(): void;
  /** The pop-up, to render next to what starts it. */
  dialog: ReactNode;
}

export function useLogout(): Logout {
  const engine = useEngine();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Message | null>(null);
  const running = useRef(false);

  function logOut() {
    if (running.current) {
      return;
    }
    running.current = true;
    setBusy(true);
    setError(null);
    engine
      .logout()
      .then(
        () => setOpen(false),
        (err: unknown) => {
          setError(failureMessage(err, messageOf('failed.logOut')));
          setOpen(true);
        },
      )
      .finally(() => {
        running.current = false;
        setBusy(false);
      });
  }

  function start() {
    if (running.current) {
      return;
    }
    if (clipboardsIn(engine.getState().clipboards).length === 0) {
      logOut();
      return;
    }
    setError(null);
    setOpen(true);
  }

  const cancel = () => {
    if (!running.current) {
      setOpen(false);
    }
  };

  return {
    start,
    dialog: (
      <LogoutDialog
        open={open}
        busy={busy}
        error={error?.say() ?? null}
        onLogOut={logOut}
        onCancel={cancel}
      />
    ),
  };
}

interface LogoutDialogProps {
  open: boolean;
  busy: boolean;
  error: string | null;
  onLogOut(): void;
  onCancel(): void;
}

function LogoutDialog({
  open,
  busy,
  error,
  onLogOut,
  onCancel,
}: LogoutDialogProps) {
  const titleId = useId();
  const textId = useId();
  const inAny = useEngineState((s) => clipboardsIn(s.clipboards).length > 0);
  return (
    <Dialog
      open={open}
      onClose={onCancel}
      aria-labelledby={titleId}
      aria-describedby={inAny ? textId : undefined}
    >
      <h2 className="sec" id={titleId}>
        {t('logout.title')}
      </h2>
      {inAny && (
        <p className="sub" id={textId} style={{ marginTop: 8 }}>
          {t('logout.text')}
        </p>
      )}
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
        <button
          type="button"
          className="btn btn-primary"
          disabled={busy}
          onClick={onLogOut}
        >
          {t('action.logOut')}
        </button>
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
