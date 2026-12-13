import { type Timestamp, timestampMs } from '@bufbuild/protobuf/wkt';
import { Item_State, Member_Via } from '@clipboard/proto-gen';
import type { MouseEvent, ReactNode } from 'react';
import type { ItemState, MemberView } from '../../../client/types.js';
import { deviceIcon } from '../../deviceInfo.js';
import { formatTime } from '../../format.js';
import { Icon } from '../../icons.js';
import { ItemRow } from '../ItemRow.js';
import type { Action } from '../useAction.js';

/*
 * The pieces of the owner card's member rows (MemberRow.tsx): the row
 * without items (a waiting join, an invite, a warning), its notes, its
 * buttons, and the row of a member that has gone but still has items here.
 */

const WARNINGS: Record<
  NonNullable<MemberView['warning']>,
  (n: string) => string
> = {
  'key-mismatch': () =>
    "Its key doesn't match the one it committed to: someone may be in between.",
  'not-approved': () =>
    "Shown as joined, but you didn't let it in: it gets nothing.",
  'key-changed': (name) => `${name}'s key has changed`,
};

export const VIA: Record<Member_Via, string> = {
  [Member_Via.UNKNOWN]: '',
  [Member_Via.CODE]: 'with the code',
  [Member_Via.INVITE]: 'this network',
  [Member_Via.ACCOUNT]: 'my device',
};

export const line = (...parts: (string | undefined)[]) =>
  parts.filter((p) => p !== undefined && p !== '').join(' · ');

export const timeOf = (t: Timestamp | undefined) =>
  t === undefined ? undefined : formatTime(timestampMs(t));

export function Button(props: {
  children: ReactNode;
  primary?: boolean;
  disabled?: boolean;
  onClick(e: MouseEvent): void;
}) {
  return (
    <button
      type="button"
      className={
        props.primary ? 'btn btn-primary btn-sm' : 'btn btn-text btn-sm'
      }
      disabled={props.disabled}
      onClick={props.onClick}
    >
      {props.children}
    </button>
  );
}

/** The row's warning and what went wrong, under its device line. */
export function Notes({
  warning,
  error,
}: {
  warning?: string;
  error: string | null;
}) {
  return (
    <>
      {warning !== undefined && (
        <div className="dm" style={{ color: 'var(--warn)' }}>
          {warning}
        </div>
      )}
      {error !== null && (
        <div className="dm" role="alert" style={{ color: 'var(--warn)' }}>
          {error}
        </div>
      )}
    </>
  );
}

export interface RowProps {
  view: MemberView;
  asking?: boolean;
  name: ReactNode;
  device: string;
  action: Action;
  buttons: ReactNode;
}

/** A row with no items: a waiting join, an invite, a warning. */
export function PlainRow({
  view,
  asking,
  name,
  device,
  action,
  buttons,
}: RowProps) {
  const info = view.member.info;
  const warning = view.warning && WARNINGS[view.warning](info?.name ?? '');
  return (
    <div className={asking ? 'member asking' : 'member'}>
      <div className="mrow">
        <span
          className="dic"
          style={
            asking ? { background: '#fef3c7', color: '#92400e' } : undefined
          }
        >
          <Icon name={deviceIcon(info)} size={20} />
        </span>
        <div className="mmeta">
          <div className="dn">{name}</div>
          <div className="dm">{device}</div>
          <Notes warning={warning} error={action.error} />
        </div>
        {buttons}
      </div>
    </div>
  );
}

/** What a member sent, and its chip: "Sending N" while any uploads. */
export function sentChip(items: ItemState[]): ReactNode {
  const sending = items.filter((i) => i.item.state === Item_State.UPLOADING);
  if (sending.length > 0) {
    return <span className="chip">Sending {sending.length}</span>;
  }
  return (
    items.length > 0 && <span className="chip">Sent you {items.length}</span>
  );
}

/** A member no longer in the clipboard that still has items here. */
export function GoneRow({ name, items }: { name: string; items: ItemState[] }) {
  return (
    <details className="member" open>
      <summary className="mrow">
        <span className="dic">
          <Icon name="desktop" size={20} />
        </span>
        <div className="mmeta">
          <div className="dn">{name}</div>
          <div className="dm">Not in this clipboard any more</div>
        </div>
        <span className="chip">Sent you {items.length}</span>
        <Icon name="chev" size={16} strokeWidth={2.2} className="chev" />
      </summary>
      <ul className="ritems">
        {items.map((i) => (
          <ItemRow key={i.item.id} item={i} compact canDelete />
        ))}
      </ul>
    </details>
  );
}
