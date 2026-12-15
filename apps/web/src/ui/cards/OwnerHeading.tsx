import type { Clipboard } from '@clipboard/proto-gen';
import { formatCode } from '@clipboard/protocol';
import type { ReactNode } from 'react';
import { deviceIcon, deviceLabel } from '../deviceInfo.js';
import { Icon } from '../icons.js';

/*
 * The heading of a card for a clipboard another device started (the
 * mockup's `.connected` summary): the owner device's icon, "Clipboard
 * R8F-2ZD · joined on its own" and "From Sam's iPhone · iOS · app".
 */

/** The owner device's name, as a card says it. */
export function ownerName(c: Clipboard): string {
  return c.owner?.info?.name || 'The owner';
}

/** "Clipboard R8F-2ZD", or just "Clipboard" without a code. */
export function ClipboardCode({ code }: { code: string }) {
  return (
    <>
      Clipboard
      {code !== '' && (
        <>
          {' '}
          <span className="sid">{formatCode(code)}</span>
        </>
      )}
    </>
  );
}

export interface OwnerHeadingProps {
  clipboard: Clipboard;
  /** What follows the code on the line above: " · joined with the code". */
  after?: ReactNode;
}

export function OwnerHeading({ clipboard: c, after }: OwnerHeadingProps) {
  const info = c.owner?.info;
  return (
    <div className="connected">
      <span className="dic">
        <Icon name={deviceIcon(info)} size={24} />
      </span>
      <div>
        <p className="sub" style={{ margin: 0 }}>
          <ClipboardCode code={c.code} />
          {after}
        </p>
        <h2 className="sec">From {deviceLabel(info) || ownerName(c)}</h2>
      </div>
    </div>
  );
}
