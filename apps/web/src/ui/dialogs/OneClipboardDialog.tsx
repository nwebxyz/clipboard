import { formatCode } from '@clipboard/protocol';
import Dialog from '@mui/material/Dialog';
import { useId, useState } from 'react';
import type { ClipboardState, Engine } from '../../client/types';
import { t, type TextKey } from '../../i18n';
import { Rich } from '../../i18n/Rich';
import { type Message, messageOf } from '../../i18n/message';
import { useEngine, useEngineState } from '../EngineContext';
import { useLogIn } from './LoginDialog';
import { failureMessage } from '../messages';
import { clipboardsIn } from '../../client/clipboardsIn';

/*
 * The one-clipboard pop-up (OneClipboardProvider.tsx opens it): the
 * clipboards this tab is in, and what it can do to be in another. It leaves
 * the one the person picks; the provider checks for room again after.
 */

/** What the person chose: the clipboard they left, logging in, or neither. */
export type Choice = { left: string } | 'login' | 'cancel';

const idOf = (c: ClipboardState) => c.clipboard.id;
const verbOf = (c: ClipboardState) => (c.role === 'owner' ? 'close' : 'leave');
const codeOf = (c: ClipboardState) =>
  c.clipboard.code === ''
    ? t('oneClipboard.thisClipboard')
    : formatCode(c.clipboard.code);

/** What to do with one of several, by what the person may do with them. */
const LEAVE_ONE = {
  leave: 'oneClipboard.leaveOne',
  close: 'oneClipboard.closeOne',
  leaveOrClose: 'oneClipboard.leaveOrCloseOne',
} as const satisfies Record<string, TextKey>;
const LOG_IN_OR_LEAVE_ONE = {
  leave: 'oneClipboard.logInOrLeaveOne',
  close: 'oneClipboard.logInOrCloseOne',
  leaveOrClose: 'oneClipboard.logInOrLeaveOrCloseOne',
} as const satisfies Record<string, TextKey>;

/** Leaves `c` the way its role allows: an owner closes it. */
function leave(engine: Engine, c: ClipboardState): Promise<void> {
  const id = c.clipboard.id;
  if (c.role === 'owner') {
    return engine.close(id);
  }
  if (c.role === 'member') {
    return engine.leave(id);
  }
  return engine.cancelJoin(id);
}

interface DialogProps {
  open: boolean;
  /** The clipboards the tab is in, any of which it may leave. */
  list: ClipboardState[];
  onDone(choice: Choice): void;
}

/** "You're already in a clipboard", as the mockup has it. */
export function OneClipboardDialog({ open, list, onDone }: DialogProps) {
  const engine = useEngine();
  const logInAsAsked = useLogIn();
  const loginAvailable = useEngineState((s) => s.loginAvailable);
  const max = useEngineState((s) => s.limits?.maxClipboards) ?? list.length;
  const titleId = useId();
  const textId = useId();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Message | null>(null);

  async function leaveAndContinue(c: ClipboardState) {
    setBusy(true);
    setError(null);
    // It may have gone by itself while the pop-up was open: nothing to leave.
    const now = clipboardsIn(engine.getState().clipboards).find(
      (x) => idOf(x) === idOf(c),
    );
    try {
      if (now !== undefined) {
        await leave(engine, now);
      }
    } catch (err) {
      setBusy(false);
      setError(failureMessage(err, messageOf(`failed.${verbOf(c)}`)));
      return;
    }
    setBusy(false);
    onDone({ left: idOf(c) });
  }

  async function logIn() {
    setBusy(true);
    setError(null);
    try {
      await logInAsAsked();
    } catch {
      // A login the person gave up on leaves the choice.
      setBusy(false);
      return;
    }
    setBusy(false);
    onDone('login');
  }

  const [one] = list;
  const several = one === undefined || list.length > 1;
  const roles = new Set(list.map(verbOf));
  const verb = roles.size > 1 ? 'leaveOrClose' : ([...roles][0] ?? 'leave');
  let way: TextKey;
  if (loginAvailable) {
    way = several
      ? LOG_IN_OR_LEAVE_ONE[verb]
      : `oneClipboard.logInOr${verbOf(one) === 'close' ? 'Close' : 'Leave'}It`;
  } else {
    way = several ? LEAVE_ONE[verb] : `oneClipboard.${verbOf(one)}It`;
  }

  return (
    <Dialog
      open={open}
      onClose={() => {
        if (!busy) {
          onDone('cancel');
        }
      }}
      aria-labelledby={titleId}
      aria-describedby={textId}
    >
      <h2 className="sec" id={titleId}>
        {t('oneClipboard.title', { count: list.length })}
      </h2>
      <p className="sub" id={textId} style={{ marginTop: 8 }}>
        <Rich
          text="sentencesWithParts"
          names={{
            first: t(
              loginAvailable
                ? 'oneClipboard.limitWithoutAccount'
                : 'oneClipboard.limit',
              { count: max },
            ),
            second: (
              <Rich
                text={way}
                names={{
                  clipboard: one && <span className="sid">{codeOf(one)}</span>,
                }}
              />
            ),
          }}
        />
      </p>
      {error !== null && (
        <p
          className="sub"
          role="alert"
          style={{ marginTop: 8, color: 'var(--warn)' }}
        >
          {error.say()}
        </p>
      )}
      <div className="overlay-actions">
        {loginAvailable && (
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy}
            onClick={() => void logIn()}
          >
            {t('action.logIn')}
          </button>
        )}
        {list.map((c) => (
          <button
            key={idOf(c)}
            type="button"
            className="btn btn-outline"
            disabled={busy}
            onClick={() => void leaveAndContinue(c)}
          >
            {t(`oneClipboard.${verbOf(c)}AndContinue`, {
              clipboard: codeOf(c),
            })}
          </button>
        ))}
        <button
          type="button"
          className="btn btn-text"
          disabled={busy}
          onClick={() => onDone('cancel')}
        >
          {t('action.cancel')}
        </button>
      </div>
    </Dialog>
  );
}
