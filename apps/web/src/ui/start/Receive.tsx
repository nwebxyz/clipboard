import { CODE_LENGTH, formatCode, parseCodeInput } from '@clipboard/protocol';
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
import { clipboardsIn } from '../dialogs/clipboardLimit.js';
import { useOneClipboard } from '../dialogs/OneClipboardDialog.js';
import { useEngine } from '../EngineContext.js';
import { failureMessage } from '../messages.js';

/*
 * Receive: a code field and Join. A typed code and the code of a `/#CODE`
 * link (`joinWithCode`) join the same way: the field shows the code, the
 * one-clipboard pop-up asks first when it has to, then the engine joins.
 * What the join becomes (waiting, refused, closed) shows on its card.
 */

const INVALID = "This isn't a clipboard code.";
const FAILED = "Couldn't ask to join. Try again.";
/** The longest code as shown (`ABC-DEF`): the field takes no more. */
const SHOWN_LENGTH = formatCode('0'.repeat(CODE_LENGTH)).length;

interface ReceiveState {
  value: string;
  error: string | null;
  joining: boolean;
  field: RefObject<HTMLInputElement | null>;
  type(value: string): void;
  join(input: string): Promise<void>;
  joinWithCode(code: string): void;
}

const ReceiveContext = createContext<ReceiveState | null>(null);

function useReceive(): ReceiveState {
  const state = useContext(ReceiveContext);
  if (state === null)
    throw new Error('No ReceiveProvider above this component');
  return state;
}

/**
 * Joins with `code` as if it were typed in Receive and Join pressed: for a
 * `/#CODE` link, on load and on `hashchange`. The field shows the code.
 */
export function useJoinWithCode(): (code: string) => void {
  return useReceive().joinWithCode;
}

/** Holds Receive's field, so a link can fill it in from anywhere on the page. */
export function ReceiveProvider({ children }: { children?: ReactNode }) {
  const engine = useEngine();
  const ensureRoom = useOneClipboard();
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [joining, setJoining] = useState(false);
  const running = useRef(false);
  const field = useRef<HTMLInputElement>(null);

  const join = useCallback(
    async (input: string) => {
      if (running.current) return;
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
      running.current = true;
      setJoining(true);
      try {
        // A clipboard this tab is in already needs no room to join.
        const inIt = clipboardsIn(engine.getState().clipboards).some(
          (c) => c.clipboard.code === code,
        );
        if (!inIt && !(await ensureRoom())) return;
        await engine.joinByCode(input);
        setValue((now) => (now === input ? '' : now));
      } catch (err) {
        setError(failureMessage(err, FAILED));
      } finally {
        running.current = false;
        setJoining(false);
      }
    },
    [engine, ensureRoom],
  );

  const joinWithCode = useCallback(
    (code: string) => {
      const parsed = parseCodeInput(code);
      const shown = parsed === null ? code : formatCode(parsed);
      setValue(shown);
      void join(shown);
    },
    [join],
  );

  const type = useCallback((next: string) => {
    setValue(next);
    setError(null);
  }, []);

  const state = useMemo(
    () => ({ value, error, joining, field, type, join, joinWithCode }),
    [value, error, joining, type, join, joinWithCode],
  );
  return <ReceiveContext value={state}>{children}</ReceiveContext>;
}

/** The Receive card of the start area. */
export function Receive() {
  const { value, error, joining, field, type, join } = useReceive();
  const errorId = useId();
  return (
    <div className="paper receive">
      <h2 className="sec">Receive</h2>
      <p className="sub">
        Enter the code shown on the other device. Its owner lets you in.
      </p>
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
            className="code-input"
            maxLength={SHOWN_LENGTH}
            placeholder="ABC-123"
            aria-label="Clipboard code"
            aria-invalid={error === INVALID}
            aria-describedby={error === null ? undefined : errorId}
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            value={value}
            onChange={(e) => type(e.target.value)}
          />
          <button
            type="submit"
            className="btn btn-primary btn-sm"
            disabled={joining}
          >
            Join
          </button>
        </div>
        {error === null ? (
          <small>Or open the link or scan the QR code they share.</small>
        ) : (
          <small id={errorId} role="alert" style={{ color: 'var(--warn)' }}>
            {error}
          </small>
        )}
      </form>
    </div>
  );
}
