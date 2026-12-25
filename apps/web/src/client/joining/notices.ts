import type { ClipboardState, JoinView } from '../types';

/*
 * Cards that only say how a join went, for a clipboard this tab has nothing
 * else of: a code that found nothing open, and a clipboard that closed before
 * its owner let this tab in. The server sends nothing about them, so each
 * stays, through reconnects too, until Dismiss or until its code is typed
 * again.
 */

const PREFIX = 'code:';

/** The ID of the card about `code`: no clipboard has one like it. */
export const noticeId = (code: string) => `${PREFIX}${code}`;

export const isNotice = (id: string) => id.startsWith(PREFIX);

/** A join waiting for the owner, as far as this tab has got. */
const ASKING = new Set<JoinView['phase']>([
  'committing',
  'waiting-answer',
  'revealed',
]);

/**
 * Whether this tab's user asked to join, or accepted an invite, and waits for
 * the owner. An accepted invite waits until the first of the owner's items
 * opens, when its check code goes: the API isn't told of Let in
 * (docs/joining.md, "Inviting a device on this network"), so a device let into
 * a clipboard with nothing in it can't tell yet.
 */
export function awaitsOwner({ role, join }: ClipboardState): boolean {
  if (role === 'owner' || join === undefined) {
    return false;
  }
  if (join.how === 'code') {
    return ASKING.has(join.phase);
  }
  return (
    join.how === 'invite' &&
    join.phase === 'joined' &&
    join.checkCode !== undefined
  );
}
