import type { ReactNode } from 'react';
import type { ClipboardState } from '../../client/types';
import { t } from '../../i18n';
import { Rich } from '../../i18n/Rich';
import { useEngineState } from '../EngineContext';
import { formatClock } from '../format';
import type { IconName } from '../icons';
import { joinHow } from './cardKind';
import { useTiming } from './Countdown';
import { joinMessage } from './joinMessages';
import { NoticeCard } from './NoticeCard';
import { OwnerHeading, ownerName } from './OwnerHeading';
import { closeButton } from './SessionActions';

/*
 * One of the account's clipboards that this device isn't in, with no join
 * running (docs/joining.md, "My devices"), with Close clipboard:
 *
 * - Its owner inactive: the waiting card, folded, "Open clipboard.now on
 *   Work MacBook so this device can join". It joins once the owner is back.
 * - The owner device's key changed: the warning, and no join by itself; its
 *   user can still join with the code.
 * - A request that ended ("Couldn't ask to join. Try again.", rejected, …):
 *   it doesn't start again by itself. With a changed key too, both show.
 */

export function OwnDeviceCard({ state }: { state: ClipboardState }) {
  const user = useEngineState((s) => s.user);
  const limits = useEngineState((s) => s.limits);
  const c = state.clipboard;
  const timing = useTiming(c);
  const owner = ownerName(c);
  const join = state.join;

  const inactive = join?.error === 'owner-inactive';
  const changed = join?.warning === 'key-changed';
  const icon: IconName | undefined = inactive
    ? 'clock'
    : changed
      ? 'lock'
      : undefined;
  // What went wrong, unless a changed key is all there is to say.
  let error: ReactNode = null;
  if (inactive) {
    error = (
      <>
        <Rich text="ownDevice.openThere" names={{ owner: <b>{owner}</b> }} />
        {timing !== undefined && timing.remaining > 0 && (
          <>
            {' '}
            <Rich
              text="countdown.closesInIfNothing"
              names={{ time: <b>{formatClock(timing.remaining)}</b> }}
            />
          </>
        )}
      </>
    );
  } else if (join?.error !== undefined || !changed) {
    error = joinMessage(join?.error, {
      owner,
      how: joinHow(state),
      state: { user, limits },
    });
  }

  return (
    <NoticeCard
      id={c.id}
      code={c.code}
      folded={inactive}
      heading={<OwnerHeading clipboard={c} />}
      chip={
        inactive ? (
          <span className="chip warn">{t('card.waiting')}</span>
        ) : undefined
      }
      icon={icon}
      buttons={[closeButton(c.id)]}
    >
      {error !== null && <div>{error}</div>}
      {changed && <div>{t('ownDevice.keyChanged', { owner })}</div>}
    </NoticeCard>
  );
}
