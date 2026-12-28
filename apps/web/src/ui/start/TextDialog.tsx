import { t } from '../../i18n';
import {
  errorProps,
  type FieldProps,
  SendDialog,
  type SendDialogProps,
} from './SendDialog';

/*
 * Text: a pop-up with a text area. Spell checking is off: some browsers
 * send what's typed to a spelling service, and the text must leave this
 * device only encrypted.
 */

function TextField({ value, onChange, onSubmit, errorId }: FieldProps) {
  return (
    <textarea
      aria-label={t('start.text')}
      {...errorProps(errorId)}
      rows={6}
      autoFocus
      spellCheck={false}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      onKeyDown={(e) => {
        // Enter is a new line; ⌘ or Ctrl+Enter sends.
        if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
          e.preventDefault();
          onSubmit();
        }
      }}
      className="field-input"
      style={{ resize: 'vertical' }}
    />
  );
}

export function TextDialog(props: SendDialogProps) {
  return (
    <SendDialog {...props} title={t('start.sendText')} Field={TextField} />
  );
}
