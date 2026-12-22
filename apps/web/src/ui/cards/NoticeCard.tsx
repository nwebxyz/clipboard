import type { ReactNode } from 'react';
import { Icon, type IconName } from '../icons';
import { ClipboardCard } from './ClipboardCard';
import { type CardButton, SessionActions } from './SessionActions';

/*
 * A card that only says where a clipboard stands for this device, in the
 * mockup's warning box (`.timer.warn`, as the waiting card "Open
 * clipboard.now on Work MacBook…" has it), with the button that fits under
 * it: Close clipboard or Dismiss.
 */

export interface NoticeCardProps {
  id: string;
  code: string;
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
  code,
  heading,
  chip,
  folded = false,
  icon,
  children,
  buttons,
}: NoticeCardProps) {
  return (
    <ClipboardCard
      id={id}
      code={code}
      heading={heading}
      chip={chip}
      folded={folded}
    >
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
