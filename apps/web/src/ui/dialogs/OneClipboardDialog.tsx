import { formatCode } from '@clipboard/protocol';
import Dialog from '@mui/material/Dialog';
import { useId, useState } from 'react';
import type { ClipboardState, Engine } from '../../client/types';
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
  c.clipboard.code === '' ? 'this clipboard' : formatCode(c.clipboard.code);
const capitalized = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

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
  const [error, setError] = useState<string | null>(null);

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
      setError(
        failureMessage(err, `Couldn't ${verbOf(c)} this clipboard. Try again.`),
      );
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
  const howMany = max === 1 ? 'one clipboard' : `${max} clipboards`;
  const roles = new Set(list.map(verbOf));
  const verbs = roles.size > 1 ? 'leave or close' : ([...roles][0] ?? 'leave');
  const keep =
    one === undefined || list.length > 1 ? (
      'them'
    ) : (
      <span className="sid">{codeOf(one)}</span>
    );
  const which = several ? 'one' : 'it';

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
        {several
          ? `You're already in ${list.length} clipboards`
          : "You're already in a clipboard"}
      </h2>
      <p className="sub" id={textId} style={{ marginTop: 8 }}>
        {loginAvailable ? (
          <>
            Without an account you can be in {howMany} at a time. Log in to keep{' '}
            {keep} and start another, or {verbs} {which} to continue.
          </>
        ) : (
          <>
            You can be in {howMany} at a time. {capitalized(verbs)}{' '}
            {several ? 'one' : keep} to continue.
          </>
        )}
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
        {loginAvailable && (
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy}
            onClick={() => void logIn()}
          >
            Log in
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
            {capitalized(verbOf(c))} {codeOf(c)} and continue
          </button>
        ))}
        <button
          type="button"
          className="btn btn-text"
          disabled={busy}
          onClick={() => onDone('cancel')}
        >
          Cancel
        </button>
      </div>
    </Dialog>
  );
}
