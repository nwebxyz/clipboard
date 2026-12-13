import {
  type Clipboard,
  type Member,
  Member_Status,
  Member_Via,
} from '@clipboard/proto-gen';
import type { ClipboardState, JoinView } from '../../client/types.js';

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
 *   open, it was refused, or it ended.
 * - `other-tab`: another tab of this browser is in it.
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
 * How this tab joins it: its entry's `Via`, or, before there is one, an
 * account clipboard (the stream shows it `on_account`) or a code.
 */
export function joinHow(s: ClipboardState): JoinHow {
  const via = ownEntry(s.clipboard)?.via;
  if (via === Member_Via.INVITE) return 'invite';
  if (via === Member_Via.ACCOUNT) return 'account';
  if (via === Member_Via.CODE) return 'code';
  return s.clipboard.onAccount ? 'account' : 'code';
}

export function cardKind(s: ClipboardState): CardKind {
  if (s.role === 'owner') return 'owner';
  const join = s.join;
  if (s.role === 'other-tab' || join?.error === 'other-tab') {
    return 'other-tab';
  }
  const how = joinHow(s);
  const joined = join === undefined || join.phase === 'joined';
  if (s.role === 'member') {
    if (how === 'invite') return join?.phase === 'joined' ? 'member' : 'invite';
    const entry = ownEntry(s.clipboard);
    return entry?.status === Member_Status.JOINED && joined
      ? 'member'
      : 'waiting';
  }
  // Not in it (yet): its join runs, hasn't started, or ended.
  if (join !== undefined && RUNNING.has(join.phase)) return 'waiting';
  // A lookup's card, or an account clipboard nothing started in yet.
  if (join === undefined && s.clipboard.members.length === 0) return 'waiting';
  return how === 'account' ? 'own-device' : 'ended';
}
