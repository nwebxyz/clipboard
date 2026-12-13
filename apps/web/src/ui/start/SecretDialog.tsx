import { useState } from 'react';
import {
  type FieldProps,
  fieldStyle,
  SendDialog,
  type SendDialogProps,
} from './SendDialog.js';

/*
 * Secret: a pop-up with a hidden field and Show. Nothing typed is
 * remembered, corrected or spell checked by the browser.
 */

function SecretField({ value, onChange }: FieldProps) {
  const [shown, setShown] = useState(false);
  return (
    <>
      <input
        type={shown ? 'text' : 'password'}
        aria-label="Secret"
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
        onClick={() => setShown((s) => !s)}
      >
        {shown ? 'Hide' : 'Show'}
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
