import { formatCode } from '@clipboard/protocol';
import type { ReactNode } from 'react';
import { Icon } from '../icons';

/*
 * The folding card every clipboard gets on the band (the mockup's
 * `details.paper.clip`): a summary with its heading and a chip, and the body
 * under it. Live ones open on their own; waiting ones are folded. A card
 * that takes items is a drop target (`data-drop-clipboard`): pastes and
 * drops over it go to its clipboard (paste.ts). Any other card refuses them
 * (`data-no-drop`): they start no new clipboard either.
 *
 * Its element ID is the clipboard's code as in its link (`/#7Q4-KX9`), so a
 * link that joins can go to it (start/CodeLink.tsx).
 */

export interface ClipboardCardProps {
  id: string;
  /** The clipboard's code, or '' while it has none. */
  code: string;
  /**
   * The summary's left side: the title and the line under it, in one `div`.
   * On phones home.css lays them out in a grid with the chip.
   */
  heading: ReactNode;
  /** The chip at the summary's end ("Open", "Closing soon", …). */
  chip?: ReactNode;
  /** Starts folded. */
  folded?: boolean;
  /** Pastes and drops over it add to this clipboard; else they're refused. */
  takesItems?: boolean;
  children?: ReactNode;
}

export function ClipboardCard({
  id,
  code,
  heading,
  chip,
  folded = false,
  takesItems = false,
  children,
}: ClipboardCardProps) {
  return (
    <details
      id={code === '' ? undefined : formatCode(code)}
      className="paper clip"
      open={!folded}
      data-clipboard={id}
      data-drop-clipboard={takesItems ? id : undefined}
      data-no-drop={takesItems ? undefined : ''}
    >
      <summary className="sec-head">
        {heading}
        <span className="sum-end">
          {chip}
          <Icon name="chev" size={16} strokeWidth={2.2} className="chev" />
        </span>
      </summary>
      {children}
    </details>
  );
}
