import { bytesEqual } from '@clipboard/crypto';
import { type Member, Member_Status, Member_Via } from '@clipboard/proto-gen';
import { ownerMayAutoAnswer } from '@clipboard/protocol';
import type { MemberView } from '../types.js';
import { awaitsLetIn, isWaiting, type Tracking } from './answers.js';
import type { OwnerEntryRecord } from './records.js';
import type { Standing } from './trust.js';

/*
 * A member row as the owner tab shows it: what only this tab knows, added to
 * the snapshot's entry. The check code comes from the tab's own check of the
 * key the row shows, never from the snapshot. A waiting own device that isn't
 * trusted is a new device; one whose key changed, or whose signature didn't
 * check out, has a warning. An own device's code shows whether it's trusted
 * or not, and stays once it's in, for as long as the clipboard is open
 * (docs/joining.md, "My devices"). Other joins show it only while they wait.
 */

export interface RowContext {
  /** The entries this tab answered in the clipboard. */
  answered: ReadonlyMap<string, OwnerEntryRecord>;
  tracking: Tracking | undefined;
  /** Where an own device stands with this one, before its key is checked. */
  standing(deviceId: string): Standing['state'];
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
  const own = (record?.via ?? m.via) === Member_Via.ACCOUNT;
  // Naming another device than the one it was answered for: never trusted,
  // and no code (ownerTrust.ts), whatever an earlier check found.
  const moved = record !== undefined && record.deviceId !== m.deviceId;
  const code = result !== 'mismatch' && !moved ? result?.code : undefined;
  if (m.status === Member_Status.JOINED) {
    // Approved or let in, or being approved now (AcceptJoin on its way), and
    // not removed or seen ended since.
    const approved = record?.revoked
      ? undefined
      : (record?.approvedKey ?? ctx.tracking?.approving.get(m.id));
    if (approved && bytesEqual(approved, m.publicKey)) {
      if (own && code !== undefined) row.checkCode = code;
      return row;
    }
    const refused = ctx.tracking?.refused.has(m.id) ?? false;
    if (result === 'mismatch') {
      row.warning = 'key-mismatch';
    } else if (result?.code && record && awaitsLetIn(m, record) && !refused) {
      // "Kiwi accepted · check code K7Q2" with Let in: only once the tab's own
      // check of this key passed.
      row.awaitingLetIn = true;
      row.checkCode = result.code;
    } else {
      // Never approved or let in, or its key not checked (none, being
      // checked, or the check failed): not shown as in.
      row.warning = 'not-approved';
    }
    return row;
  }
  if (result === 'mismatch') {
    row.warning = 'key-mismatch';
    return row;
  }
  const trust = !own
    ? undefined
    : moved
      ? 'key-changed'
      : (result?.trust ?? ctx.standing(record?.deviceId ?? m.deviceId));
  if (m.status === Member_Status.PENDING && trust !== undefined) {
    row.newDevice = trust !== 'trusted';
    if (trust === 'key-changed') row.warning = 'key-changed';
  }
  if (isWaiting(m) && record === undefined) {
    row.needsClick = !ownerMayAutoAnswer([...ctx.answered.values()]);
  } else if (m.status === Member_Status.PENDING && code !== undefined) {
    row.checkCode = code;
  }
  return row;
}
