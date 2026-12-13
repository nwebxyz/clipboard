import type { ReactNode } from 'react';
import { Icon, type IconName } from '../icons.js';
import { ClipboardCard } from './ClipboardCard.js';
import { type CardButton, SessionActions } from './SessionActions.js';

/*
 * A card that only says where a clipboard stands for this device, in the
 * mockup's warning box (`.timer.warn`, as the waiting card "Open
 * clipboard.now on Work MacBook…" has it), with the button that fits under
 * it: Close clipboard or Dismiss.
 */

export interface NoticeCardProps {
  id: string;
  heading: ReactNode;
  chip?: ReactNode;
  folded?: boolean;
  /** The box's icon, if any. */
  icon?: IconName;
  /** What it says. */
  children: ReactNode;
  buttons: CardButton[];
}

export function NoticeCard({
  id,
  heading,
  chip,
  folded = false,
  icon,
  children,
  buttons,
}: NoticeCardProps) {
  return (
    <ClipboardCard id={id} heading={heading} chip={chip} folded={folded}>
      <div className="timer warn">
        {icon !== undefined && (
          <Icon name={icon} size={18} stroke="var(--warn)" />
        )}
        <div className="t">{children}</div>
      </div>
      <SessionActions buttons={buttons} />
    </ClipboardCard>
  );
}
