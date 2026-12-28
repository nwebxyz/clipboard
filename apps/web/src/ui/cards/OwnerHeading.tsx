import type { Clipboard } from '@clipboard/proto-gen';
import { formatCode } from '@clipboard/protocol';
import type { ReactNode } from 'react';
import { t } from '../../i18n';
import { Rich } from '../../i18n/Rich';
import { deviceIcon, deviceLabel } from '../deviceInfo';
import { Icon } from '../icons';

/*
 * The heading of a card for a clipboard another device started (the
 * mockup's `.connected` summary): the owner device's icon, "Clipboard
 * R8F-2ZD · joined on its own" and "From Sam's iPhone · iOS · app".
 */

/** The owner device's name, as a card says it. */
export function ownerName(c: Clipboard): string {
  return c.owner?.info?.name || t('card.theOwner');
}

/** "Clipboard R8F-2ZD", or just "Clipboard" without a code. */
export function ClipboardCode({ code }: { code: string }) {
  return code === '' ? (
    t('card.clipboard')
  ) : (
    <Rich
      text="card.clipboardCode"
      names={{ code: <span className="sid">{formatCode(code)}</span> }}
    />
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
        <h2 className="sec">
          {t('card.from', { name: deviceLabel(info) || ownerName(c) })}
        </h2>
      </div>
    </div>
  );
}
