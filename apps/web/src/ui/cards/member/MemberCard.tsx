import { MemberState } from '@clipboard/proto-gen';
import type { ClipboardState } from '../../../client/types.js';
import { useEngineState } from '../../EngineContext.js';
import { plural } from '../../format.js';
import { CreationDisabled } from '../../start/CreationDisabled.js';
import { ActivityLog } from '../ActivityLog.js';
import { AddItems } from '../AddItems.js';
import { type JoinHow, joinHow } from '../cardKind.js';
import { CheckCode } from '../CheckCode.js';
import { ClipboardCard } from '../ClipboardCard.js';
import { Countdown, CountdownChip } from '../Countdown.js';
import { isListed, ItemRow } from '../ItemRow.js';
import { OwnerHeading, ownerName } from '../OwnerHeading.js';
import {
  type CardButton,
  closeButton,
  SessionActions,
} from '../SessionActions.js';

/*
 * The card of a clipboard this device joined (apps/web/CLAUDE.md, "Member
 * card"). Left: "From <owner>", the owner's items with Download, or Reveal
 * and Copy for a secret, then the countdown. Right: "Sent to <owner>", Send
 * something back (to the owner only) and what this device sent, Activity,
 * Leave clipboard, and Close clipboard when the owner is one of the
 * account's devices. Once the owner has left, nothing more can be sent:
 * Send something back gives way to a line saying so.
 *
 * The check code stays where the docs keep it: an invite's, highlighted,
 * once this device accepted (the owner still lets it in); an own device's,
 * in normal weight, for as long as the clipboard is open. A code join's
 * went once it joined.
 */

const JOINED: Record<JoinHow, string> = {
  code: 'joined with the code',
  account: 'joined on its own',
  invite: 'joined with an invite',
};

const tip = (owner: string, where: string) =>
  `${owner} ${where}. If it's different, leave: someone may be in between.`;

export function MemberCard({ state }: { state: ClipboardState }) {
  const createDisabled = useEngineState((s) => s.createDisabled);
  const c = state.clipboard;
  const id = c.id;
  const owner = ownerName(c);
  const how = joinHow(state);
  const gone = c.ownerState === MemberState.GONE;
  const code = state.join?.checkCode;
  const received = state.items.filter((i) => !i.mine && isListed(i));
  const sent = state.items.filter((i) => i.mine && isListed(i));

  const leave = (label: string): CardButton => ({
    label,
    danger: how !== 'account',
    work: (engine) => engine.leave(id),
    failed: "Couldn't leave this clipboard. Try again.",
  });
  // The owner is one of the account's devices: this device may close it too.
  const buttons =
    how === 'account'
      ? [leave('Leave'), closeButton(id)]
      : [leave('Leave clipboard')];

  return (
    <ClipboardCard
      id={id}
      takesItems={!gone && !createDisabled}
      heading={
        <OwnerHeading
          clipboard={c}
          after={
            <>
              {' · '}
              {JOINED[how]}
              {how === 'account' && code !== undefined && (
                <>
                  {' · '}
                  <CheckCode
                    code={code}
                    tip={tip(owner, 'shows the same code for this device')}
                  />
                </>
              )}
            </>
          }
        />
      }
      chip={<CountdownChip clipboard={c} />}
    >
      <div className="cbody">
        <div>
          <div className="sec-head">
            <div>
              <h3 className="sec" style={{ fontSize: 15 }}>
                From {owner}
              </h3>
              <p className="sub">
                Decrypted on this device. Nothing opens automatically.
              </p>
            </div>
            {received.length > 0 && (
              <span className="chip">{plural(received.length, 'item')}</span>
            )}
          </div>
          {how === 'invite' && code !== undefined && (
            <CheckCode
              big
              code={code}
              tip={tip(owner, 'sees the same code next to your name')}
            />
          )}
          {received.length > 0 && (
            <ul className="items">
              {received.map((i) => (
                <ItemRow key={i.item.id} item={i} uploader={owner} />
              ))}
            </ul>
          )}
          <Countdown
            clipboard={c}
            suffix={gone ? undefined : <> · {owner} can extend it</>}
          />
        </div>
        <div>
          <div className="sec-head">
            <div>
              <h3 className="sec" style={{ fontSize: 15 }}>
                Sent to {owner}
              </h3>
              <p className="sub">
                Only {owner} sees what you send. Nobody else in this clipboard
                does.
              </p>
            </div>
          </div>
          {gone ? (
            <p className="sub">
              {owner} has left. You can still download what they shared until it
              closes.
            </p>
          ) : createDisabled ? (
            <CreationDisabled compact />
          ) : (
            <AddItems
              clipboardId={id}
              title="Send something back"
              hint="Drop here, paste or choose"
              icon="upload"
            />
          )}
          {sent.length > 0 && (
            <ul className="items">
              {sent.map((i) => (
                <ItemRow key={i.item.id} item={i} showTime />
              ))}
            </ul>
          )}
          <ActivityLog state={state} />
          <SessionActions buttons={buttons} />
        </div>
      </div>
    </ClipboardCard>
  );
}
