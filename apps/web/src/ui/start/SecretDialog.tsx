import { useId, useState } from 'react';
import { t } from '../../i18n';
import {
  errorProps,
  type FieldProps,
  SendDialog,
  type SendDialogProps,
} from './SendDialog';

/*
 * Secret: a pop-up with a hidden field and Show (Hide while it shows).
 * Nothing typed is remembered, corrected or spell checked by the browser.
 */

function SecretField({ value, onChange, errorId }: FieldProps) {
  const [shown, setShown] = useState(false);
  const fieldId = useId();
  return (
    <>
      <input
        id={fieldId}
        type={shown ? 'text' : 'password'}
        aria-label={t('start.secret')}
        {...errorProps(errorId)}
        autoFocus
        autoComplete="off"
        autoCapitalize="off"
        autoCorrect="off"
        spellCheck={false}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="field-input"
      />
      <button
        type="button"
        className="btn btn-text btn-sm"
        aria-controls={fieldId}
        onClick={() => setShown((s) => !s)}
      >
        {shown ? t('action.hide') : t('action.show')}
      </button>
    </>
  );
}

export function SecretDialog(props: SendDialogProps) {
  return (
    <SendDialog
      {...props}
      title={t('start.sendSecret')}
      sub={t('start.secretNote')}
      Field={SecretField}
    />
  );
}
