import { bytesEqual } from '@clipboard/crypto';
import { type Member, Member_Status } from '@clipboard/proto-gen';
import { ownerMayAutoAnswer } from '@clipboard/protocol';
import type { MemberView } from '../types.js';
import { awaitsLetIn, isWaiting, type Tracking } from './answers.js';
import type { OwnerEntryRecord } from './records.js';

/*
 * A member row as the owner tab shows it: what only this tab knows, added to
 * the snapshot's entry. The check code comes from the tab's own check of the
 * key the row shows, never from the snapshot.
 */

export interface RowContext {
  /** The entries this tab answered in the clipboard. */
  answered: ReadonlyMap<string, OwnerEntryRecord>;
  tracking: Tracking | undefined;
}

export function ownerRow(m: Member, ctx: RowContext): MemberView {
  const row: MemberView = {
    member: m,
    needsClick: false,
    awaitingLetIn: false,
    newDevice: false,
  };
  const record = ctx.answered.get(m.id);
  const c = ctx.tracking?.checks.get(m.id);
  const result = c && bytesEqual(c.key, m.publicKey) ? c.result : undefined;
  if (m.status === Member_Status.JOINED) {
    // Approved or let in, or being approved now (AcceptJoin on its way), and
    // not removed or seen ended since.
    const approved = record?.revoked
      ? undefined
      : (record?.approvedKey ?? ctx.tracking?.approving.get(m.id));
    if (approved && bytesEqual(approved, m.publicKey)) return row;
    const refused = ctx.tracking?.refused.has(m.id) ?? false;
    if (result === 'mismatch') {
      row.warning = 'key-mismatch';
    } else if (result && record && awaitsLetIn(m, record) && !refused) {
      // "Kiwi accepted · check code K7Q2" with Let in: only once the tab's own
      // check of this key passed.
      row.awaitingLetIn = true;
      row.checkCode = result.code;
    } else {
      // Never approved or let in, or its key not checked (none, being
      // checked, or the check failed): not shown as in.
      row.warning = 'not-approved';
    }
  } else if (result === 'mismatch') {
    row.warning = 'key-mismatch';
  } else if (isWaiting(m) && record === undefined) {
    row.needsClick = !ownerMayAutoAnswer([...ctx.answered.values()]);
  } else if (m.status === Member_Status.PENDING && result) {
    row.checkCode = result.code;
  }
  return row;
}
