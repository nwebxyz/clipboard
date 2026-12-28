import { MemberState } from '@clipboard/proto-gen';
import { awaitsOwner } from '../../../client/joining/notices';
import type { ClipboardState } from '../../../client/types';
import { t, type TextKey } from '../../../i18n';
import { messageOf } from '../../../i18n/message';
import { useEngineState } from '../../EngineContext';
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
 * An invite this device accepted says it waits for the owner's Let in, in
 * place of the items, until the first one opens here. It can send already: a
 * device let into a clipboard with nothing in it can't tell that it's in.
 *
 * The check code stays where the docs keep it: an invite's, highlighted,
 * once this device accepted, until an item of the owner's opens here (the
 * owner has let it in); an own device's, in normal weight, for as long as
 * the clipboard is open. A code join's went once it joined.
 */

const JOINED = {
  code: 'joined.withCode',
  account: 'joined.onItsOwn',
  invite: 'joined.withInvite',
} as const satisfies Record<JoinHow, TextKey>;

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
  // Nothing of the owner's has opened here since this device accepted.
  const nothingYet = awaitsOwner(state) && received.length === 0;
  const waiting = nothingYet && !gone;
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
    failed: messageOf('failed.leave'),
  });
  const buttons = ownersAccount
    ? [leave(t('action.leave')), closeButton(id)]
    : [leave(t('action.leaveClipboard'))];

  const checkCode = how === 'invite' && code !== undefined && (
    <CheckCode big code={code} tip={t('joined.compareAndLeave', { owner })} />
  );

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
              {waiting ? t('joined.invitedYou') : t(JOINED[how])}
              {how === 'account' && code !== undefined && (
                <>
                  {' · '}
                  <CheckCode
                    code={code}
                    tip={t('joined.compareOwnAndLeave', { owner })}
                  />
                </>
              )}
            </>
          }
        />
      }
      chip={
        waiting ? (
          <span className="chip warn">{t('card.waiting')}</span>
        ) : (
          <CountdownChip clipboard={c} />
        )
      }
    >
      <div className="cbody">
        <div>
          {waiting ? (
            <div className="wait">
              <div className="spinner" aria-hidden="true" />
              <h3 className="sec" style={{ fontSize: '1.35rem', margin: 0 }}>
                {t('joined.acceptedTitle', { owner })}
              </h3>
              <p className="sub" style={{ fontSize: 14.5, marginTop: 6 }}>
                {t('joined.acceptedText')}
              </p>
              {checkCode}
            </div>
          ) : (
            <>
              <div className="sec-head">
                <div>
                  <h3 className="sec" style={{ fontSize: 15 }}>
                    {t('card.from', { name: owner })}
                  </h3>
                  <p className="sub">
                    {nothingYet
                      ? t('joined.leftBeforeSharing')
                      : t('joined.decryptedHere')}
                  </p>
                </div>
                {received.length > 0 && (
                  <span className="chip">
                    {t('format.items', { count: received.length })}
                  </span>
                )}
              </div>
              {!nothingYet && checkCode}
            </>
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
            suffix={
              gone
                ? undefined
                : ` · ${t('countdown.ownerCanExtend', { owner })}`
            }
          />
        </div>
        <div>
          <div className="sec-head">
            <div>
              <h3 className="sec" style={{ fontSize: 15 }}>
                {t('card.sentTo', { name: owner })}
              </h3>
              <p className="sub">{t('joined.onlyOwnerSees', { owner })}</p>
            </div>
          </div>
          {gone ? (
            <p className="sub">
              {nothingYet
                ? t('joined.ownerLeft', { owner })
                : t('joined.ownerLeftDownload', { owner })}
            </p>
          ) : createDisabled ? (
            <CreationDisabled compact />
          ) : (
            <AddItems
              clipboardId={id}
              title={t('joined.sendBack')}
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
