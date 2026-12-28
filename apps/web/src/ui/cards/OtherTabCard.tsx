import type { ClipboardState } from '../../client/types';
import { t } from '../../i18n';
import { useEngineState } from '../EngineContext';
import { ClipboardCard } from './ClipboardCard';
import { ClipboardCode, OwnerHeading } from './OwnerHeading';

/*
 * A clipboard another tab of this browser is in, as owner or member
 * (docs/joining.md, "One membership per device"): "Open in another tab",
 * folded. This tab has nothing of it: no members, keys or items.
 */

export function OtherTabCard({ state }: { state: ClipboardState }) {
  const selfId = useEngineState((s) => s.self.deviceId);
  const c = state.clipboard;
  // Started in another tab of this browser: there's no one else to name.
  const ownedHere = c.owner === undefined || c.owner.deviceId === selfId;
  return (
    <ClipboardCard
      id={c.id}
      code={c.code}
      folded
      heading={
        ownedHere ? (
          <div>
            <h2 className="sec">
              <ClipboardCode code={c.code} />
            </h2>
          </div>
        ) : (
          <OwnerHeading clipboard={c} />
        )
      }
      chip={<span className="chip grey">{t('card.openInAnotherTab')}</span>}
    />
  );
}
