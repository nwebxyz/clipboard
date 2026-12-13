import { useId, useState } from 'react';
import {
  errorProps,
  type FieldProps,
  fieldStyle,
  SendDialog,
  type SendDialogProps,
} from './SendDialog.js';

/*
 * Secret: a pop-up with a hidden field and Show, a toggle (pressed while the
 * secret shows; its name stays). Nothing typed is remembered, corrected or
 * spell checked by the browser.
 */

function SecretField({ value, onChange, errorId }: FieldProps) {
  const [shown, setShown] = useState(false);
  const fieldId = useId();
  return (
    <>
      <input
        id={fieldId}
        type={shown ? 'text' : 'password'}
        aria-label="Secret"
        {...errorProps(errorId)}
        autoFocus
        autoComplete="off"
        autoCapitalize="off"
        autoCorrect="off"
        spellCheck={false}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        style={fieldStyle}
      />
      <button
        type="button"
        className="btn btn-text btn-sm"
        aria-pressed={shown}
        aria-controls={fieldId}
        onClick={() => setShown((s) => !s)}
      >
        Show
      </button>
    </>
  );
}

export function SecretDialog(props: SendDialogProps) {
  return (
    <SendDialog
      {...props}
      title="Send a secret"
      sub="A password or token. It's never shown in previews."
      Field={SecretField}
    />
  );
}
