import { MemberState } from '@clipboard/proto-gen';
import type { ClipboardState } from '../../../client/types';
import { useEngineState } from '../../EngineContext';
import { plural } from '../../format';
import { CreationDisabled } from '../../start/CreationDisabled';
import { ActivityLog } from '../ActivityLog';
import { AddItems } from '../AddItems';
import { type JoinHow, joinHow } from '../cardKind';
import { CheckCode } from '../CheckCode';
import { ClipboardCard } from '../ClipboardCard';
import { Countdown, CountdownChip } from '../Countdown';
import { downloadsOf } from '../downloads';
import { isListed, ItemRow } from '../ItemRow';
import { OwnerHeading, ownerName } from '../OwnerHeading';
import {
  type CardButton,
  closeButton,
  SessionActions,
} from '../SessionActions';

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
 * once this device accepted, until an item of the owner's opens here (the
 * owner has let it in); an own device's, in normal weight, for as long as
 * the clipboard is open. A code join's went once it joined.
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
  const myDevices = useEngineState((s) => s.myDevices);
  const c = state.clipboard;
  const id = c.id;
  const owner = ownerName(c);
  const how = joinHow(state);
  const gone = c.ownerState === MemberState.GONE;
  const code = state.join?.checkCode;
  const received = state.items.filter((i) => !i.mine && isListed(i));
  const sent = state.items.filter((i) => i.mine && isListed(i));

  // The owner is one of the account's devices, so this device may close it
  // too: on the account (`on_account`), and the API took this device's join
  // as the owner user's (via ACCOUNT) or its owner is in My devices (an
  // invite). `on_account` alone isn't enough: anyone who joins a logged-in
  // owner's clipboard with the code sees it.
  const ownersAccount =
    c.onAccount &&
    (how === 'account' || myDevices.some((d) => d.id === c.owner?.deviceId));
  const leave = (label: string): CardButton => ({
    label,
    danger: !ownersAccount,
    work: (engine) => engine.leave(id),
    failed: "Couldn't leave this clipboard. Try again.",
  });
  const buttons = ownersAccount
    ? [leave('Leave'), closeButton(id)]
    : [leave('Leave clipboard')];

  return (
    <ClipboardCard
      id={id}
      code={c.code}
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
              icon="upload"
            />
          )}
          {sent.length > 0 && (
            <ul className="items">
              {sent.map((i) => (
                <ItemRow
                  key={i.item.id}
                  item={i}
                  showTime
                  downloads={downloadsOf(state, i)}
                />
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
