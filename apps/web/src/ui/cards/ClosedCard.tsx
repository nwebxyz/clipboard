import { Clipboard_State, MemberState } from '@clipboard/proto-gen';
import type { ClipboardState } from '../../client/types';
import { t } from '../../i18n';
import { useEngineState } from '../EngineContext';
import { joinHow } from './cardKind';
import { joinMessage } from './joinMessages';
import { NoticeCard } from './NoticeCard';
import { ClipboardCode, OwnerHeading, ownerName } from './OwnerHeading';
import { dismissButton } from './SessionActions';

/*
 * A code join or an invite that's over (docs/joining.md, "Errors the client
 * acts on"): a code whose clipboard has closed ("This clipboard has closed.
 * Ask for a new code.") or that found nothing, one that closed before the
 * owner let this device in, a refusal (full, the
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
    ownerGone: c.ownerState === MemberState.GONE,
    state: { user, limits },
  });
  return (
    <NoticeCard
      id={c.id}
      code={c.code}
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
      chip={
        c.state === Clipboard_State.CLOSED && (
          <span className="chip grey">{t('card.closed')}</span>
        )
      }
      buttons={[dismissButton(c.id)]}
    >
      {message}
    </NoticeCard>
  );
}
