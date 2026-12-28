import { formatCode, parseCodeInput } from '@clipboard/protocol';
import {
  createContext,
  type ReactNode,
  type RefObject,
  useCallback,
  useContext,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import { JoinError, type JoinErrorReason } from '../../client/types';
import { clipboardsIn } from '../../client/clipboardsIn';
import { t } from '../../i18n';
import { type Message, messageOf } from '../../i18n/message';
import { useOneClipboard } from '../dialogs/OneClipboardProvider';
import { useEngine } from '../EngineContext';
import { failureMessage } from '../messages';
import { editCode } from './codeTyping';
import { BoxHead } from './StartActions';

/*
 * Receive: a code field and Join. A typed code and the code of a `/#CODE`
 * link (`joinWithCode`) join the same way: the field shows the code, the
 * one-clipboard pop-up asks first when it has to, then the engine joins.
 * What the join becomes (waiting, refused, closed) shows on its card. One
 * join at a time: a code asked for meanwhile joins after it, the latest if
 * several.
 *
 * While this tab is in a clipboard, Receive is a box that opens and closes
 * (StartArea.tsx). It's open while the person uses it: once they open it or
 * type a code, until they close it or the join goes out. A join that fails,
 * a link's too, opens it to say why.
 */

const INVALID = messageOf('receive.invalid');
const FAILED = messageOf('failed.askToJoin');

const JOIN_ERRORS: Record<JoinErrorReason, Message> = {
  'owner-not-listed': messageOf('receive.ownerNotListed'),
};

/** Why a join didn't go out, in words. */
function joinFailure(err: unknown): Message {
  // One of the account's clipboards, not ready yet.
  if (err instanceof JoinError) {
    return JOIN_ERRORS[err.reason];
  }
  return failureMessage(err, FAILED);
}

interface ReceiveState {
  value: string;
  error: Message | null;
  joining: boolean;
  /** Whether its box is open, where Receive is one. */
  open: boolean;
  setOpen(open: boolean): void;
  field: RefObject<HTMLInputElement | null>;
  type(value: string): void;
  join(input: string): Promise<void>;
  /**
   * Joins with `code` as if it were typed and Join pressed: for a `/#CODE`
   * link, on load and on `hashchange`. The field shows the code.
   */
  joinWithCode(code: string): void;
  /** The code of a link that just joined, until the page goes to its card. */
  arriving: string | null;
  arrived(): void;
}

const ReceiveContext = createContext<ReceiveState | null>(null);

export function useReceive(): ReceiveState {
  const state = useContext(ReceiveContext);
  if (state === null) {
    throw new Error('No ReceiveProvider above this component');
  }
  return state;
}

/** Holds Receive's field, so a link can fill it in from anywhere on the page. */
export function ReceiveProvider({ children }: { children?: ReactNode }) {
  const engine = useEngine();
  const withRoom = useOneClipboard();
  const [value, setValue] = useState('');
  const [error, setError] = useState<Message | null>(null);
  const [joining, setJoining] = useState(false);
  const [open, setOpen] = useState(false);
  const [arriving, setArriving] = useState<string | null>(null);
  /** The code of the latest link opened. */
  const linked = useRef<string | null>(null);
  /** The code of the join running, if one is. */
  const running = useRef<string | null>(null);
  /** The latest other code asked for while a join ran: it joins after. */
  const next = useRef<string | null>(null);
  const field = useRef<HTMLInputElement>(null);

  const join = useCallback(
    async function join(input: string): Promise<void> {
      if (running.current !== null) {
        // Its own code again (a link opened twice) asks nothing more.
        const same = parseCodeInput(input) === running.current;
        next.current = same ? null : input;
        return;
      }
      if (input.trim() === '') {
        field.current?.focus();
        return;
      }
      const code = parseCodeInput(input);
      if (code === null) {
        setError(INVALID);
        return;
      }
      setError(null);
      running.current = code;
      setJoining(true);
      try {
        // A clipboard this tab is in already needs no room to join.
        const inIt = clipboardsIn(engine.getState().clipboards).some(
          (c) => c.clipboard.code === code,
        );
        const ask = () => engine.joinByCode(input);
        if (inIt) {
          await ask();
        } else if (!(await withRoom(ask))) {
          return;
        }
        setValue((now) => (now === input ? '' : now));
        setOpen(false);
        if (linked.current === code) {
          linked.current = null;
          setArriving(code);
        }
      } catch (err) {
        setError(joinFailure(err));
        setOpen(true);
      } finally {
        running.current = null;
        setJoining(false);
        const later = next.current;
        next.current = null;
        if (later !== null) {
          void join(later);
        }
      }
    },
    [engine, withRoom],
  );

  const joinWithCode = useCallback(
    (code: string) => {
      const parsed = parseCodeInput(code);
      const shown = parsed === null ? code : formatCode(parsed);
      linked.current = parsed;
      setValue(shown);
      void join(shown);
    },
    [join],
  );

  const type = useCallback((next: string) => {
    setValue(next);
    setError(null);
    setOpen(true);
  }, []);

  const arrived = useCallback(() => setArriving(null), []);

  const state = useMemo(
    () => ({
      value,
      error,
      joining,
      open,
      setOpen,
      field,
      type,
      join,
      joinWithCode,
      arriving,
      arrived,
    }),
    [value, error, joining, open, type, join, joinWithCode, arriving, arrived],
  );
  return <ReceiveContext value={state}>{children}</ReceiveContext>;
}

/**
 * The Receive card of the start area. With `onClose` it's a box that opened
 * (StartArea.tsx): it has Close, and its field takes the focus.
 */
export function Receive({ onClose }: { onClose?: () => void }) {
  const { value, error, joining, field, type, join } = useReceive();
  const errorId = useId();
  return (
    <div className="paper receive">
      {onClose === undefined ? (
        <h2 className="sec">{t('receive.title')}</h2>
      ) : (
        <BoxHead title={t('receive.title')} onClose={onClose} />
      )}
      <p className="sub">{t('receive.text')}</p>
      <form
        className="link"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void join(value);
        }}
      >
        <div className="url">
          <input
            ref={field}
            autoFocus={onClose !== undefined}
            className="code-input"
            placeholder="ABC-123"
            aria-label={t('receive.codeLabel')}
            aria-invalid={error === INVALID}
            aria-describedby={error === null ? undefined : errorId}
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            value={value}
            onChange={(e) => {
              // Shows the code with its dash as it's typed (codeTyping.ts).
              const input = e.target;
              const event = e.nativeEvent;
              const edit = editCode(
                value,
                input.value,
                input.selectionStart ?? input.value.length,
                'inputType' in event ? String(event.inputType) : '',
              );
              // The field gets the new text before React renders it, so the
              // caret stays by the character it was next to.
              input.value = edit.value;
              input.setSelectionRange(edit.caret, edit.caret);
              type(edit.value);
            }}
          />
          <button
            type="submit"
            className="btn btn-primary btn-sm"
            disabled={joining}
          >
            {t('action.join')}
          </button>
        </div>
        {error === null ? (
          <small>{t('receive.hint')}</small>
        ) : (
          <small id={errorId} role="alert" style={{ color: 'var(--warn)' }}>
            {error.say()}
          </small>
        )}
      </form>
    </div>
  );
}
