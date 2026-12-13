import { Member_Status, Member_Via } from '@clipboard/proto-gen';
import { useState } from 'react';
import type { ItemState, MemberView } from '../../../client/types.js';
import { deviceIcon, deviceKind } from '../../deviceInfo.js';
import { TrustDialog } from '../../dialogs/TrustDialog.js';
import { Icon } from '../../icons.js';
import { CheckCode } from '../CheckCode.js';
import { ItemRow } from '../ItemRow.js';
import { type Action, approveFailure, useAction } from '../useAction.js';
import {
  Button,
  line,
  Notes,
  PlainRow,
  type RowProps,
  sentChip,
  timeOf,
  VIA,
} from './rowParts.js';

/*
 * A row in the owner card's "In this clipboard" (the mockup's `.mlist`):
 * one per member, with what it sent; a waiting join with Approve / Reject,
 * Let in or Trust & accept; an invite not answered yet with Cancel. Every
 * join waiting shows its confirmation code, and an own device's stays once
 * it's in (docs/transfer-protocol.md, "The confirmation code").
 */

const tip = (screen: string, otherwise: string) =>
  `${screen} shows the same code. If it's different, ${otherwise}: someone may be in between.`;
const MEMBER = "The member's screen";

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
  const withCode = (otherwise: string, screen = MEMBER) =>
    code !== undefined && (
      <>
        {' · '}
        <CheckCode code={code} tip={tip(screen, otherwise)} />
      </>
    );

  const run =
    (verb: string, work: Parameters<Action['run']>[0], approve = false) =>
    () => {
      const otherwise = `Couldn't ${verb}. Try again.`;
      action.run(work, approve ? approveFailure(otherwise) : otherwise);
    };
  const reject = (
    <Button
      disabled={busy}
      onClick={run('reject', (e) => e.reject(clipboardId, id), true)}
    >
      Reject
    </Button>
  );
  const remove = (
    <Button
      disabled={busy}
      onClick={(e) => {
        // In a row's summary: Remove doesn't fold the row.
        e.preventDefault();
        run('remove it', (en) => en.removeMember(clipboardId, id))();
      }}
    >
      Remove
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
            {name} accepted{withCode('remove it')}
          </>
        ),
        device: line(kind, VIA[m.via]),
        buttons: (
          <>
            {remove}
            <Button
              primary
              disabled={busy}
              onClick={run('let it in', (e) => e.letIn(clipboardId, id), true)}
            >
              Let in
            </Button>
          </>
        ),
      });
    }
    if (view.warning !== undefined) {
      return plain({ name, device: line(kind, VIA[m.via]), buttons: remove });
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
              {own && withCode('remove it', 'Your device')}
            </div>
            <div className="dm">
              {line(
                kind,
                VIA[m.via],
                joined && `${own ? 'joined on its own' : 'joined'} ${joined}`,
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
  if (!waiting) return null;

  if (m.via === Member_Via.INVITE) {
    return plain({
      name: (
        <>
          Invited: {name}
          {withCode('cancel')}
        </>
      ),
      device: line(kind, VIA[m.via]),
      buttons: (
        <Button
          disabled={busy}
          onClick={run('cancel the invite', (e) =>
            e.cancelInvite(clipboardId, id),
          )}
        >
          Cancel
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
              New device: {name}
              {withCode('reject', 'Your new device')}
            </>
          ),
          device: line(kind, 'my device, not trusted yet'),
          buttons: (
            <>
              {reject}
              <Button
                primary
                disabled={busy || code === undefined}
                onClick={() => setTrusting(true)}
              >
                Trust &amp; accept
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
          {withCode('reject', 'Your device')}
        </>
      ),
      device: line(kind, 'my device', 'joining on its own'),
      buttons: reject,
    });
  }

  return plain({
    asking: true,
    name: (
      <>
        {name} asks to join{withCode('reject')}
      </>
    ),
    device: line(kind, VIA[m.via], timeOf(m.createdAt)),
    buttons: (
      <>
        {reject}
        {view.warning !== 'key-mismatch' && (
          <Button
            primary
            disabled={busy || code === undefined}
            onClick={run('approve', (e) => e.approve(clipboardId, id), true)}
          >
            Approve
          </Button>
        )}
      </>
    ),
  });
}
