import { codeLink, formatCode } from '@clipboard/protocol';
import { useState } from 'react';
import { writeSystemClipboard } from '../../../platform/systemClipboard';
import { useNarrow } from '../../narrow';
import { useAction } from '../useAction';
import { QrCode } from './QrCode';

/*
 * The owner card's invite (the mockup's `.share`): the clipboard link as a
 * QR code (QrCode.tsx), the link with Copy, New code, and the code itself.
 * The link is the home page with the code in the fragment (`/#7Q4-KX9`):
 * opening it is typing the code. On a phone the link has a line of its own,
 * whole, with the buttons under it.
 */

export function CodeShare({ id, code }: { id: string; code: string }) {
  const link = codeLink(location.origin, code);
  const shown = formatCode(code);
  const [copyError, setCopyError] = useState<string | null>(null);
  const newCode = useAction();
  const narrow = useNarrow();

  const copy = () => {
    setCopyError(null);
    writeSystemClipboard(link).catch(() =>
      setCopyError("Couldn't copy the link. Select it and copy it."),
    );
  };

  const error = copyError ?? newCode.error;
  const buttons = (
    <>
      <button type="button" className="btn btn-outline btn-sm" onClick={copy}>
        {narrow ? 'Copy link' : 'Copy'}
      </button>
      <button
        type="button"
        className="btn btn-text btn-sm"
        disabled={newCode.busy}
        onClick={() =>
          newCode.run(
            (engine) => engine.newCode(id),
            "Couldn't make a new code. Try again.",
          )
        }
      >
        New code
      </button>
    </>
  );
  return (
    <div className="share">
      <QrCode text={link} />
      <div className="link">
        <div className="label">Invite with the code, link or QR</div>
        <div className="url">
          <code>{link.replace(/^[a-z]+:\/\//, '')}</code>
          {!narrow && buttons}
        </div>
        {narrow && <div className="url-actions">{buttons}</div>}
        <small>
          Code <span className="sid">{shown}</span>. You approve each person
          before they get anything.
        </small>
        {error !== null && (
          <small
            role="alert"
            style={{ display: 'block', color: 'var(--warn)' }}
          >
            {error}
          </small>
        )}
      </div>
    </div>
  );
}
