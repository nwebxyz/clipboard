import type { ClipboardState } from '../../client/types.js';
import { useOneClipboard } from '../dialogs/OneClipboardProvider.js';
import { useEngineState } from '../EngineContext.js';
import { CheckCode } from './CheckCode.js';
import { ClipboardCard } from './ClipboardCard.js';
import { joinMessage } from './joinMessages.js';
import { OwnerHeading, ownerName } from './OwnerHeading.js';
import { useAction } from './useAction.js';

/*
 * An invite from "On this network" (docs/joining.md, "Inviting a device on
 * this network"): who invites, the check code highlighted as soon as the
 * exchange that runs by itself has it, and Accept and Decline. Before
 * joining, an invited device sees nothing of the items.
 *
 * Accept goes through the one-clipboard pop-up like any join. A refused
 * Accept (full, owner inactive, the clipboard limit) shows here with the
 * code still shown, and Accept may be pressed again; so does a start that
 * didn't get through, which doesn't start again by itself.
 */

const BIG = { fontSize: '1.35rem' };

export function InviteCard({ state }: { state: ClipboardState }) {
  const withRoom = useOneClipboard();
  const user = useEngineState((s) => s.user);
  const limits = useEngineState((s) => s.limits);
  const action = useAction();
  const c = state.clipboard;
  const id = c.id;
  const owner = ownerName(c);
  const join = state.join;
  const refused =
    join?.error === undefined
      ? null
      : joinMessage(join.error, {
          owner,
          how: 'invite',
          state: { user, limits },
        });
  const error = action.error ?? refused;

  const accept = () =>
    action.run(
      (engine) => withRoom(() => engine.acceptInvite(id)),
      "Couldn't accept the invite. Try again.",
    );
  const decline = () =>
    action.run(
      (engine) => engine.declineInvite(id),
      "Couldn't decline the invite. Try again.",
    );

  return (
    <ClipboardCard id={id} heading={<OwnerHeading clipboard={c} />}>
      <div className="wait">
        <h2 className="sec" style={BIG}>
          {owner} invites you to a clipboard
        </h2>
        <p className="sub" style={{ fontSize: 14.5, marginTop: 6 }}>
          You&apos;ll see what they&apos;ve shared once you accept and they let
          you in.
        </p>
        {join?.checkCode !== undefined && (
          <CheckCode
            big
            code={join.checkCode}
            tip={`${owner} sees the same code next to the invite. If it's different, decline: someone may be in between.`}
          />
        )}
        {error !== null && (
          <div className="note" role="alert" style={{ color: 'var(--warn)' }}>
            {error}
          </div>
        )}
        <div style={{ marginTop: 18 }}>
          <button
            type="button"
            className="btn btn-text btn-sm"
            disabled={action.busy}
            onClick={decline}
          >
            Decline
          </button>{' '}
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={action.busy || join?.phase !== 'revealed'}
            onClick={accept}
          >
            Accept
          </button>
        </div>
      </div>
    </ClipboardCard>
  );
}
