import type { ClipboardState } from '../../client/types.js';
import { useEngineState } from '../EngineContext.js';
import { joinHow } from './cardKind.js';
import { joinMessage } from './joinMessages.js';
import { NoticeCard } from './NoticeCard.js';
import { ClipboardCode, OwnerHeading, ownerName } from './OwnerHeading.js';
import { dismissButton } from './SessionActions.js';

/*
 * A code join or an invite that's over (docs/joining.md, "Errors the client
 * acts on"): a code whose clipboard has closed ("This clipboard has closed.
 * Ask for a new code.") or that found nothing, a refusal (full, the
 * clipboard limit, too many requests), or a join that ended (rejected,
 * cancelled). It never starts again by itself: the code joins again. Dismiss
 * takes the card away.
 */

export function ClosedCard({ state }: { state: ClipboardState }) {
  const user = useEngineState((s) => s.user);
  const limits = useEngineState((s) => s.limits);
  const c = state.clipboard;
  const message = joinMessage(state.join?.error, {
    owner: ownerName(c),
    how: joinHow(state),
    state: { user, limits },
  });
  return (
    <NoticeCard
      id={c.id}
      heading={
        c.owner === undefined ? (
          <div>
            <h2 className="sec">
              <ClipboardCode code={c.code} />
            </h2>
          </div>
        ) : (
          <OwnerHeading clipboard={c} />
        )
      }
      buttons={[dismissButton(c.id)]}
    >
      {message}
    </NoticeCard>
  );
}
