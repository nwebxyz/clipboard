import type { ReactNode } from 'react';
import type { ClipboardState } from '../../client/types.js';
import { useEngineState } from '../EngineContext.js';
import { formatClock } from '../format.js';
import type { IconName } from '../icons.js';
import { joinHow } from './cardKind.js';
import { useTiming } from './Countdown.js';
import { joinMessage } from './joinMessages.js';
import { NoticeCard } from './NoticeCard.js';
import { OwnerHeading, ownerName } from './OwnerHeading.js';
import { closeButton } from './SessionActions.js';

/*
 * One of the account's clipboards that this device isn't in, with no join
 * running (docs/joining.md, "My devices"), with Close clipboard:
 *
 * - Its owner inactive: the waiting card, folded, "Open clipboard.now on
 *   Work MacBook so this device can join". It joins once the owner is back.
 * - The owner device's key changed: the warning, and no join by itself; its
 *   user can still join with the code.
 * - A request that ended ("Couldn't ask to join. Try again.", rejected, …):
 *   it doesn't start again by itself.
 */

export function OwnDeviceCard({ state }: { state: ClipboardState }) {
  const user = useEngineState((s) => s.user);
  const limits = useEngineState((s) => s.limits);
  const c = state.clipboard;
  const timing = useTiming(c);
  const owner = ownerName(c);
  const join = state.join;

  let icon: IconName | undefined;
  let text: ReactNode;
  const inactive = join?.error === 'owner-inactive';
  if (join?.warning === 'key-changed') {
    icon = 'lock';
    text = `${owner}'s key has changed. This device doesn't join it by itself. You can still join with the code.`;
  } else if (inactive) {
    icon = 'clock';
    text = (
      <>
        Open clipboard.now on <b>{owner}</b> so this device can join.
        {timing !== undefined && timing.remaining > 0 && (
          <>
            {' '}
            Closes in <b>{formatClock(timing.remaining)}</b> if nothing happens.
          </>
        )}
      </>
    );
  } else {
    text = joinMessage(join?.error, {
      owner,
      how: joinHow(state),
      state: { user, limits },
    });
  }

  return (
    <NoticeCard
      id={c.id}
      folded={inactive}
      heading={<OwnerHeading clipboard={c} />}
      chip={inactive ? <span className="chip warn">Waiting</span> : undefined}
      icon={icon}
      buttons={[closeButton(c.id)]}
    >
      {text}
    </NoticeCard>
  );
}
