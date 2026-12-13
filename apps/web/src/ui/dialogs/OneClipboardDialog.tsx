import { formatCode } from '@clipboard/protocol';
import Dialog from '@mui/material/Dialog';
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useId,
  useRef,
  useState,
} from 'react';
import type { ClipboardState, Engine } from '../../client/types.js';
import { useEngine, useEngineState } from '../EngineContext.js';
import { failureMessage } from '../messages.js';
import { clipboardsIn, clipboardsToLeave } from './clipboardLimit.js';

/*
 * Anonymous users are in one clipboard at a time (apps/web/CLAUDE.md): as
 * many as the stream's Limits.max_clipboards, one by default
 * (clipboardLimit.ts). Dropping, pasting, Text or Secret, a code (typed or
 * from a link) or accepting an invite while at that limit opens a pop-up
 * first: Log in, Leave (or Close) and continue, or Cancel. Nothing is asked
 * of the engine until the person chooses.
 */

/**
 * Resolves `true` once this tab has room for another clipboard: at once,
 * or after the person left or closed one, or logged in. `false` when they
 * cancelled. Call it before starting a clipboard, joining with a code or
 * accepting an invite; adding to a clipboard needs no room.
 */
export type EnsureRoom = () => Promise<boolean>;

const OneClipboardContext = createContext<EnsureRoom | null>(null);

export function useOneClipboard(): EnsureRoom {
  const ensureRoom = useContext(OneClipboardContext);
  if (ensureRoom === null) {
    throw new Error('No OneClipboardProvider above this component');
  }
  return ensureRoom;
}

interface Request {
  id: number;
  list: ClipboardState[];
  open: boolean;
}

/** Gives `useOneClipboard` to the page, and shows its pop-up. */
export function OneClipboardProvider({ children }: { children?: ReactNode }) {
  const engine = useEngine();
  const pending = useRef<((ok: boolean) => void) | null>(null);
  const lastId = useRef(0);
  const [request, setRequest] = useState<Request | null>(null);

  const ensureRoom = useCallback((): Promise<boolean> => {
    const list = clipboardsToLeave(engine.getState());
    if (list.length === 0) return Promise.resolve(true);
    // Asked again while the pop-up is open: the newer request takes it.
    pending.current?.(false);
    return new Promise<boolean>((resolve) => {
      pending.current = resolve;
      setRequest({ id: ++lastId.current, list, open: true });
    });
  }, [engine]);

  const done = useCallback((ok: boolean) => {
    const resolve = pending.current;
    pending.current = null;
    setRequest((r) => r && { ...r, open: false });
    resolve?.(ok);
  }, []);

  return (
    <OneClipboardContext value={ensureRoom}>
      {children}
      {request && (
        <OneClipboardDialog
          key={request.id}
          open={request.open}
          list={request.list}
          onDone={done}
        />
      )}
    </OneClipboardContext>
  );
}

const verbOf = (c: ClipboardState) => (c.role === 'owner' ? 'close' : 'leave');
const codeOf = (c: ClipboardState) =>
  c.clipboard.code === '' ? 'this clipboard' : formatCode(c.clipboard.code);
const capitalized = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** Leaves `c` the way its role allows: an owner closes it. */
function leave(engine: Engine, c: ClipboardState): Promise<void> {
  const id = c.clipboard.id;
  if (c.role === 'owner') return engine.close(id);
  if (c.role === 'member') return engine.leave(id);
  return engine.cancelJoin(id);
}

interface DialogProps {
  open: boolean;
  /** The clipboards the tab is in, any of which it may leave. */
  list: ClipboardState[];
  onDone(ok: boolean): void;
}

/** "You're already in a clipboard", as the mockup has it. */
export function OneClipboardDialog({ open, list, onDone }: DialogProps) {
  const engine = useEngine();
  const loginAvailable = useEngineState((s) => s.loginAvailable);
  const max = useEngineState((s) => s.limits?.maxClipboards) ?? list.length;
  const titleId = useId();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function leaveAndContinue(c: ClipboardState) {
    setBusy(true);
    setError(null);
    // It may have gone by itself while the pop-up was open: nothing to leave.
    const now = clipboardsIn(engine.getState().clipboards).find(
      (x) => x.clipboard.id === c.clipboard.id,
    );
    try {
      if (now !== undefined) await leave(engine, now);
    } catch (err) {
      setBusy(false);
      setError(
        failureMessage(err, `Couldn't ${verbOf(c)} this clipboard. Try again.`),
      );
      return;
    }
    setBusy(false);
    onDone(true);
  }

  async function logIn() {
    setBusy(true);
    setError(null);
    try {
      await engine.login();
    } catch {
      // A login that didn't finish (its pop-up closed) leaves the choice.
      setBusy(false);
      return;
    }
    setBusy(false);
    onDone(true);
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
        if (!busy) onDone(false);
      }}
      aria-labelledby={titleId}
    >
      <h2 className="sec" id={titleId}>
        {several
          ? `You're already in ${list.length} clipboards`
          : "You're already in a clipboard"}
      </h2>
      <p className="sub" style={{ marginTop: 8 }}>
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
            key={c.clipboard.id}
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
          onClick={() => onDone(false)}
        >
          Cancel
        </button>
      </div>
    </Dialog>
  );
}
