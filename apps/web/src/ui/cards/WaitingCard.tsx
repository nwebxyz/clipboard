import { formatCode } from '@clipboard/protocol';
import type { ClipboardState } from '../../client/types';
import { deviceIcon, deviceLabel } from '../deviceInfo';
import { useEngineState } from '../EngineContext';
import { Icon } from '../icons';
import { joinHow } from './cardKind';
import { CheckCode } from './CheckCode';
import { ClipboardCard } from './ClipboardCard';
import { joinMessage } from './joinMessages';
import { OwnerHeading, ownerName } from './OwnerHeading';
import { useAction } from './useAction';

/*
 * A join waiting for the owner (the mockup's waiting card, `.wait`):
 *
 * - A code, link or QR join: "Waiting for Papaya to let you in", who it
 *   asks, how this device appears to them, the check code highlighted (once
 *   it's in), and Cancel.
 * - One of the account's devices joining by itself: "Waiting for Mango to
 *   trust this device", with its check code in normal weight next to the
 *   clipboard's code, where it stays once joined, and no button: it never
 *   trusts the owner device. A changed-key warning stays shown.
 *
 * A join that ended, refused or not, goes to the card with a way out
 * instead (cardKind.ts): Dismiss for a code, Close clipboard for one of the
 * account's clipboards.
 */

const BIG = { fontSize: '1.35rem' };
const WAITING = <span className="chip warn">Waiting</span>;

function CodeJoinWaiting({ state }: { state: ClipboardState }) {
  const self = useEngineState((s) => s.self);
  const user = useEngineState((s) => s.user);
  const limits = useEngineState((s) => s.limits);
  const cancel = useAction();
  const c = state.clipboard;
  const owner = ownerName(c);
  const join = state.join;
  const refused =
    join?.error === undefined
      ? null
      : joinMessage(join.error, {
          owner,
          how: 'code',
          state: { user, limits },
        });
  const error = cancel.error ?? refused;
  return (
    <ClipboardCard
      id={c.id}
      code={c.code}
      heading={<OwnerHeading clipboard={c} />}
      chip={WAITING}
    >
      <div className="wait">
        <div className="spinner" aria-hidden="true" />
        <h2 className="sec" style={BIG}>
          Waiting for {owner} to let you in
        </h2>
        <p className="sub" style={{ fontSize: 14.5, marginTop: 6 }}>
          You&apos;re asking to join clipboard{' '}
          <span className="sid">{formatCode(c.code)}</span> from{' '}
          <b>{deviceLabel(c.owner?.info) || owner}</b>.<br />
          You&apos;ll see what they&apos;ve shared once they approve.
        </p>
        {join?.checkCode !== undefined && (
          <CheckCode
            big
            code={join.checkCode}
            tip={`${owner} sees the same code next to your request. If it's different, cancel: someone may be in between.`}
          />
        )}
        <div className="appear">
          You appear to them as{' '}
          <span className="pill">
            <span className="dot">
              <Icon name={deviceIcon(self.info)} size={12} />
            </span>
            {deviceLabel(self.info)}
          </span>
        </div>
        {error !== null && (
          <div className="note" role="alert" style={{ color: 'var(--warn)' }}>
            {error}
          </div>
        )}
        <div style={{ marginTop: 18 }}>
          <button
            type="button"
            className="btn btn-text btn-sm"
            disabled={cancel.busy}
            onClick={() =>
              cancel.run(
                (engine) => engine.cancelJoin(c.id),
                "Couldn't cancel. Try again.",
              )
            }
          >
            Cancel
          </button>
        </div>
      </div>
    </ClipboardCard>
  );
}

function OwnDeviceWaiting({ state }: { state: ClipboardState }) {
  const c = state.clipboard;
  const owner = ownerName(c);
  const join = state.join;
  const code = join?.checkCode;
  return (
    <ClipboardCard
      id={c.id}
      code={c.code}
      heading={
        <OwnerHeading
          clipboard={c}
          after={
            code !== undefined && (
              <>
                {' · '}
                <CheckCode
                  code={code}
                  tip={`${owner} shows the same code for this device. If it's different, reject this device there: someone may be in between.`}
                />
              </>
            )
          }
        />
      }
      chip={WAITING}
    >
      <div className="wait">
        <div className="spinner" aria-hidden="true" />
        <h2 className="sec" style={BIG}>
          Waiting for {owner} to trust this device
        </h2>
        {join?.warning === 'key-changed' && (
          <p className="sub" style={{ color: 'var(--warn)', marginTop: 6 }}>
            {owner}&apos;s key has changed
          </p>
        )}
      </div>
    </ClipboardCard>
  );
}

export function WaitingCard({ state }: { state: ClipboardState }) {
  return joinHow(state) === 'account' ? (
    <OwnDeviceWaiting state={state} />
  ) : (
    <CodeJoinWaiting state={state} />
  );
}
