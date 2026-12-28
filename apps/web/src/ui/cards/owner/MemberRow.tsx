import { Member_Status, Member_Via } from '@clipboard/proto-gen';
import { useState } from 'react';
import type { ItemState, MemberView } from '../../../client/types';
import { t } from '../../../i18n';
import { Rich } from '../../../i18n/Rich';
import { type Message, messageOf } from '../../../i18n/message';
import { deviceIcon, deviceKind } from '../../deviceInfo';
import { TrustDialog } from '../../dialogs/TrustDialog';
import { Icon } from '../../icons';
import { CheckCode } from '../CheckCode';
import { ItemRow } from '../ItemRow';
import { type Action, approveFailure, useAction } from '../useAction';
import {
  Button,
  line,
  Notes,
  PlainRow,
  type RowProps,
  sentChip,
  timeOf,
  viaOf,
} from './rowParts';

/*
 * A row in the owner card's "In this clipboard" (the mockup's `.mlist`):
 * one per member, with what it sent; a waiting join with Approve / Reject,
 * Let in or Trust & accept; an invite not answered yet with Cancel. Every
 * join waiting shows its confirmation code, and an own device's stays once
 * it's in (docs/transfer-protocol.md, "The confirmation code").
 */

export interface MemberRowProps {
  clipboardId: string;
  view: MemberView;
  /** What it sent, still listed. */
  items: ItemState[];
}

export function MemberRow({ clipboardId, view, items }: MemberRowProps) {
  const action = useAction();
  const [trusting, setTrusting] = useState(false);
  const m = view.member;
  const id = m.id;
  const name = m.info?.name ?? '';
  const kind = deviceKind(m.info);
  const code = view.checkCode;
  const busy = action.busy;
  /** Its check code. `tip`: whose screen shows it too, and what to do. */
  const withCode = (tip: string) =>
    code !== undefined && (
      <>
        {' · '}
        <CheckCode code={code} tip={tip} />
      </>
    );

  const run =
    (failed: Message, work: Parameters<Action['run']>[0], approve = false) =>
    () =>
      action.run(work, approve ? approveFailure(failed) : failed);
  const reject = (
    <Button
      disabled={busy}
      onClick={run(
        messageOf('failed.reject'),
        (e) => e.reject(clipboardId, id),
        true,
      )}
    >
      {t('action.reject')}
    </Button>
  );
  const remove = (
    <Button
      disabled={busy}
      onClick={(e) => {
        // In a row's summary: Remove doesn't fold the row.
        e.preventDefault();
        run(messageOf('failed.remove'), (en) =>
          en.removeMember(clipboardId, id),
        )();
      }}
    >
      {t('action.remove')}
    </Button>
  );
  const plain = (props: Omit<RowProps, 'view' | 'action'>) => (
    <PlainRow view={view} action={action} {...props} />
  );

  if (m.status === Member_Status.JOINED) {
    if (view.awaitingLetIn) {
      return plain({
        asking: true,
        name: (
          <>
            <Rich text="member.accepted" names={{ name }} />
            {withCode(t('member.compareAndRemove'))}
          </>
        ),
        device: line(kind, viaOf(m.via)),
        buttons: (
          <>
            {remove}
            <Button
              primary
              disabled={busy}
              onClick={run(
                messageOf('failed.letIn'),
                (e) => e.letIn(clipboardId, id),
                true,
              )}
            >
              {t('action.letIn')}
            </Button>
          </>
        ),
      });
    }
    if (view.warning !== undefined) {
      return plain({ name, device: line(kind, viaOf(m.via)), buttons: remove });
    }
    const own = m.via === Member_Via.ACCOUNT;
    const joined = timeOf(m.joinedAt);
    return (
      <details className="member" open={items.length > 0}>
        <summary className="mrow">
          <span className="dic">
            <Icon name={deviceIcon(m.info)} size={20} />
          </span>
          <div className="mmeta">
            <div className="dn">
              {name}
              {own && withCode(t('member.compareOwnAndRemove'))}
            </div>
            <div className="dm">
              {line(
                kind,
                viaOf(m.via),
                joined &&
                  t(own ? 'member.joinedOnItsOwnAt' : 'member.joinedAt', {
                    time: joined,
                  }),
              )}
            </div>
            <Notes error={action.error} />
          </div>
          {sentChip(items)}
          <Icon name="chev" size={16} strokeWidth={2.2} className="chev" />
          {remove}
        </summary>
        <ul className="ritems">
          {items.map((i) => (
            <ItemRow key={i.item.id} item={i} compact canDelete />
          ))}
        </ul>
      </details>
    );
  }

  const waiting =
    m.status === Member_Status.PENDING || m.status === Member_Status.INVITED;
  if (!waiting) {
    return null;
  }

  if (m.via === Member_Via.INVITE) {
    return plain({
      name: (
        <>
          <Rich text="member.invited" names={{ name }} />
          {withCode(t('member.compareAndCancel'))}
        </>
      ),
      device: line(kind, viaOf(m.via)),
      buttons: (
        <Button
          disabled={busy}
          onClick={run(messageOf('failed.cancelInvite'), (e) =>
            e.cancelInvite(clipboardId, id),
          )}
        >
          {t('action.cancel')}
        </Button>
      ),
    });
  }

  if (m.via === Member_Via.ACCOUNT && view.newDevice) {
    return (
      <>
        {plain({
          asking: true,
          name: (
            <>
              <Rich text="member.newDevice" names={{ name }} />
              {withCode(t('member.compareNewAndReject'))}
            </>
          ),
          device: line(kind, t('member.myNewDevice')),
          buttons: (
            <>
              {reject}
              <Button
                primary
                disabled={busy || code === undefined}
                onClick={() => setTrusting(true)}
              >
                {t('action.trustAndAccept')}
              </Button>
            </>
          ),
        })}
        <TrustDialog
          open={trusting}
          clipboardId={clipboardId}
          view={view}
          onClose={() => setTrusting(false)}
        />
      </>
    );
  }

  if (m.via === Member_Via.ACCOUNT) {
    return plain({
      name: (
        <>
          {name}
          {withCode(t('member.compareOwnAndReject'))}
        </>
      ),
      device: line(kind, t('member.myDevice'), t('member.joiningOnItsOwn')),
      buttons: reject,
    });
  }

  return plain({
    asking: true,
    name: (
      <>
        <Rich text="member.asksToJoin" names={{ name }} />
        {withCode(t('member.compareAndReject'))}
      </>
    ),
    device: line(kind, viaOf(m.via), timeOf(m.createdAt)),
    buttons: (
      <>
        {reject}
        {view.warning !== 'key-mismatch' && (
          <Button
            primary
            disabled={busy || code === undefined}
            onClick={run(
              messageOf('failed.approve'),
              (e) => e.approve(clipboardId, id),
              true,
            )}
          >
            {t('action.approve')}
          </Button>
        )}
      </>
    ),
  });
}
