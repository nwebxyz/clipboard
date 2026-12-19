import Dialog from '@mui/material/Dialog';
import {
  type ComponentType,
  type CSSProperties,
  type RefObject,
  useId,
  useRef,
  useState,
} from 'react';

/*
 * The pop-up Text and Secret share: a title, a field, Send and Cancel. The
 * caller sends; the pop-up closes once it went, and otherwise stays open
 * with what was typed, and the error if there is one.
 */

/** What became of a send. `sent` closes the pop-up. */
export type SendOutcome = { sent: true } | { sent: false; error?: string };

export interface SendDialogProps {
  open: boolean;
  onClose(): void;
  /** Sends the text. Never rejects: a failure is an outcome. */
  onSend(text: string): Promise<SendOutcome>;
}

/** What a field gets from the pop-up. */
export interface FieldProps {
  value: string;
  onChange(value: string): void;
  /** Sends, as Send does. */
  onSubmit(): void;
  /** The error shown under the field, if any: its element's ID. */
  errorId?: string;
}

/** What a field puts on its input for the error under it. */
export function errorProps(errorId: string | undefined) {
  return errorId === undefined
    ? {}
    : { 'aria-invalid': true, 'aria-describedby': errorId };
}

/**
 * A field inside the mockup's `.link .url` box, reset like its code field
 * (`.code-input`): no border, background or outline of its own.
 */
export const fieldStyle: CSSProperties = {
  flex: 1,
  minWidth: 0,
  border: 0,
  background: 'transparent',
  outline: 0,
  font: 'inherit',
  fontSize: 14.5,
  color: 'var(--ink)',
};

interface Props extends SendDialogProps {
  title: string;
  sub?: string;
  Field: ComponentType<FieldProps>;
}

export function SendDialog({
  open,
  onClose,
  onSend,
  title,
  sub,
  Field,
}: Props) {
  const titleId = useId();
  // Not closed by Escape or a click outside while it sends.
  const sending = useRef(false);
  return (
    <Dialog
      open={open}
      onClose={() => {
        if (!sending.current) {
          onClose();
        }
      }}
      aria-labelledby={titleId}
    >
      <SendForm
        titleId={titleId}
        title={title}
        sub={sub}
        Field={Field}
        onSend={onSend}
        onClose={onClose}
        sending={sending}
      />
    </Dialog>
  );
}

interface FormProps {
  titleId: string;
  title: string;
  sub?: string;
  Field: ComponentType<FieldProps>;
  onSend(text: string): Promise<SendOutcome>;
  onClose(): void;
  sending: RefObject<boolean>;
}

/** The pop-up's content: it goes when the pop-up closes, and what was typed with it. */
function SendForm({
  titleId,
  title,
  sub,
  Field,
  onSend,
  onClose,
  sending,
}: FormProps) {
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const errorId = useId();
  const empty = value.trim() === '';

  async function send() {
    if (empty || sending.current) {
      return;
    }
    sending.current = true;
    setBusy(true);
    setError(null);
    let outcome: SendOutcome = { sent: false };
    try {
      outcome = await onSend(value);
    } finally {
      sending.current = false;
      setBusy(false);
    }
    if (outcome.sent) {
      onClose();
    } else if (outcome.error !== undefined) {
      setError(outcome.error);
    }
  }

  return (
    <form
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        void send();
      }}
    >
      <h2 className="sec" id={titleId}>
        {title}
      </h2>
      {sub !== undefined && (
        <p className="sub" style={{ marginTop: 8 }}>
          {sub}
        </p>
      )}
      <div className="link" style={{ marginTop: 14 }}>
        <div className="url">
          <Field
            value={value}
            onChange={setValue}
            onSubmit={() => void send()}
            errorId={error === null ? undefined : errorId}
          />
        </div>
      </div>
      {error !== null && (
        <p
          id={errorId}
          className="sub"
          role="alert"
          style={{ marginTop: 8, color: 'var(--warn)' }}
        >
          {error}
        </p>
      )}
      <div className="overlay-actions">
        <button
          type="submit"
          className="btn btn-primary"
          disabled={busy || empty}
        >
          Send
        </button>
        <button
          type="button"
          className="btn btn-text"
          disabled={busy}
          onClick={onClose}
        >
          Cancel
        </button>
      </div>
    </form>
  );
}
