import {
  type Clipboard,
  type Member,
  Member_Status,
  Member_Via,
} from '@clipboard/proto-gen';
import type { ClipboardState, JoinView } from '../../client/types';

/*
 * Which card a clipboard gets on the band, from how this tab is in it
 * (apps/web/CLAUDE.md, "Clipboards"; docs/joining.md, "Who sees what"):
 *
 * - `owner`: this tab started it (folded "This device only" before login).
 * - `member`: joined; an invite once this device accepted it.
 * - `invite`: an invite from "On this network", not accepted yet.
 * - `waiting`: a code join, or one of the account's devices, waiting.
 * - `own-device`: one of the account's clipboards this device isn't in, and
 *   no join runs: its owner inactive, a changed key, or a request that ended.
 * - `ended`: a code join or an invite that's over: the code found nothing
 *   open, it was refused (another tab holding it too), or it ended. An
 *   invite whose start failed while it's still open keeps its card.
 * - `other-tab`: another tab of this browser is in it.
 *
 * A join that ended goes to a card with a way out (Dismiss, Close
 * clipboard), even while the stream still shows its entry.
 */

export type CardKind =
  | 'owner'
  | 'member'
  | 'invite'
  | 'waiting'
  | 'own-device'
  | 'ended'
  | 'other-tab';

/** How this tab joins: the API's `Via` for its entry. */
export type JoinHow = 'code' | 'invite' | 'account';

const LIVE = new Set([
  Member_Status.INVITED,
  Member_Status.PENDING,
  Member_Status.JOINED,
]);

const RUNNING = new Set<JoinView['phase']>([
  'committing',
  'waiting-answer',
  'revealed',
]);

/**
 * This device's entry in a member's view (it sees its own device's only):
 * the live one, else the last.
 */
export function ownEntry(c: Clipboard): Member | undefined {
  return c.members.find((m) => LIVE.has(m.status)) ?? c.members.at(-1);
}

/**
 * How this tab joins it: its entry's `Via`, or, before there is one, how
 * this tab started its join (the engine says), never `on_account`: a
 * stranger's code join of a logged-in owner's clipboard may see it too.
 * With no join at all, it's one of the account's clipboards the stream
 * shows (`on_account`, nothing started in it yet), else a code lookup.
 */
export function joinHow(s: ClipboardState): JoinHow {
  const via = ownEntry(s.clipboard)?.via;
  if (via === Member_Via.INVITE) {
    return 'invite';
  }
  if (via === Member_Via.ACCOUNT) {
    return 'account';
  }
  if (via === Member_Via.CODE) {
    return 'code';
  }
  if (s.join !== undefined) {
    return s.join.how;
  }
  return s.clipboard.onAccount ? 'account' : 'code';
}

/**
 * An invite that is over, whatever the snapshot still shows: ended by
 * someone, or its clipboard closed. Nothing on its card works any more (the
 * API refuses Decline too).
 */
const ENDINGS = new Set<JoinView['error']>([
  'rejected',
  'declined',
  'cancelled',
  'closed',
]);

/**
 * An invite whose join ended: over once it was ended (declined, cancelled,
 * rejected), its clipboard closed, or its entry is no longer open; a start
 * that failed or was refused while the invite is still open keeps the
 * invite card, where Decline still works.
 */
function inviteOver(entry: Member | undefined, join: JoinView): boolean {
  const open =
    entry?.status === Member_Status.INVITED ||
    entry?.status === Member_Status.PENDING;
  return !open || ENDINGS.has(join.error);
}

export function cardKind(s: ClipboardState): CardKind {
  if (s.role === 'owner') {
    return 'owner';
  }
  if (s.role === 'other-tab') {
    return 'other-tab';
  }
  const join = s.join;
  const how = joinHow(s);
  const over = how === 'account' ? 'own-device' : 'ended';
  if (s.role === 'member') {
    const entry = ownEntry(s.clipboard);
    if (how === 'invite') {
      if (join?.phase === 'joined') {
        return 'member';
      }
      return join?.phase === 'ended' && inviteOver(entry, join)
        ? 'ended'
        : 'invite';
    }
    if (join?.phase === 'ended') {
      return over;
    }
    const joined = join === undefined || join.phase === 'joined';
    return entry?.status === Member_Status.JOINED && joined
      ? 'member'
      : 'waiting';
  }
  // Not in it (yet): its join runs, hasn't started, or ended.
  if (join !== undefined && RUNNING.has(join.phase)) {
    return 'waiting';
  }
  // A lookup's card, or an account clipboard nothing started in yet.
  if (join === undefined && s.clipboard.members.length === 0) {
    return 'waiting';
  }
  return over;
}
