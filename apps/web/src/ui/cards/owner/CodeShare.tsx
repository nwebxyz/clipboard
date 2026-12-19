import { codeLink, formatCode } from '@clipboard/protocol';
import { create as createQr } from 'qrcode';
import { useMemo, useState } from 'react';
import { writeSystemClipboard } from '../../../platform/systemClipboard';
import { useAction } from '../useAction';

/*
 * The owner card's invite (the mockup's `.share`): the clipboard link as a
 * QR code, the link with Copy, New code, and the code itself. The link is
 * the home page with the code in the fragment (`/#7Q4-KX9`): opening it is
 * typing the code. The QR is drawn on this device, from the link alone.
 */

/** The QR code's dark modules as one SVG path, a rectangle per run in a row. */
function qrPath(text: string): { size: number; d: string } {
  const { modules } = createQr(text, { errorCorrectionLevel: 'M' });
  const { size } = modules;
  let d = '';
  for (let y = 0; y < size; y++) {
    let x = 0;
    while (x < size) {
      if (!modules.get(y, x)) {
        x++;
        continue;
      }
      const start = x;
      while (x < size && modules.get(y, x)) {
        x++;
      }
      const run = x - start;
      d += `M${start} ${y}h${run}v1h-${run}z`;
    }
  }
  return { size, d };
}

function Qr({ text }: { text: string }) {
  const { size, d } = useMemo(() => qrPath(text), [text]);
  return (
    <svg
      className="qr"
      viewBox={`0 0 ${size} ${size}`}
      shapeRendering="crispEdges"
      role="img"
      aria-label="QR code"
    >
      <path style={{ fill: 'var(--ink)' }} d={d} />
    </svg>
  );
}

export function CodeShare({ id, code }: { id: string; code: string }) {
  const link = codeLink(location.origin, code);
  const shown = formatCode(code);
  const [copyError, setCopyError] = useState<string | null>(null);
  const newCode = useAction();

  const copy = () => {
    setCopyError(null);
    writeSystemClipboard(link).catch(() =>
      setCopyError("Couldn't copy the link. Select it and copy it."),
    );
  };

  const error = copyError ?? newCode.error;
  return (
    <div className="share">
      <Qr text={link} />
      <div className="link">
        <div className="label">Invite with the code, link or QR</div>
        <div className="url">
          <code>{link.replace(/^[a-z]+:\/\//, '')}</code>
          <button
            type="button"
            className="btn btn-outline btn-sm"
            onClick={copy}
          >
            Copy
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
        </div>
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
