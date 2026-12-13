import type { ClipboardState } from '../../client/types.js';
import { useEngineState } from '../EngineContext.js';
import { ClipboardCard } from './ClipboardCard.js';
import { ClipboardCode, OwnerHeading } from './OwnerHeading.js';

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
      chip={<span className="chip grey">Open in another tab</span>}
    />
  );
}
