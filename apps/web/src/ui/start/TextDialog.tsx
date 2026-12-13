import {
  errorProps,
  type FieldProps,
  fieldStyle,
  SendDialog,
  type SendDialogProps,
} from './SendDialog.js';

/*
 * Text: a pop-up with a text area. Spell checking is off: some browsers
 * send what's typed to a spelling service, and the text must leave this
 * device only encrypted.
 */

function TextField({ value, onChange, onSubmit, errorId }: FieldProps) {
  return (
    <textarea
      aria-label="Text"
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
      style={{ ...fieldStyle, resize: 'vertical' }}
    />
  );
}

export function TextDialog(props: SendDialogProps) {
  return <SendDialog {...props} title="Send text" Field={TextField} />;
}
