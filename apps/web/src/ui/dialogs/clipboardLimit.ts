import {
  Clipboard_State,
  type Member,
  Member_Status,
  Member_Via,
} from '@clipboard/proto-gen';
import type {
  ClipboardState,
  EngineState,
  JoinView,
} from '../../client/types.js';

/*
 * How many clipboards this tab is in, as its clipboard limit counts them
 * (docs/transfer-protocol.md, "How many clipboards"; docs/joining.md,
 * "Keeping anonymous tabs from flooding the API"), and whether an anonymous
 * tab must leave one before it's in another. The limit is the stream's
 * Limits.max_clipboards, never a number of the app's own.
 */

/** A join this tab runs that the stream doesn't show as an entry yet. */
const ASKING = new Set<JoinView['phase']>([
  'committing',
  'waiting-answer',
  'revealed',
]);

/**
 * Whether this tab's entry counts toward its clipboard limit: joined, or a
 * request waiting for the owner. An invite counts only once accepted.
 */
function counts(m: Member): boolean {
  return (
    m.status === Member_Status.JOINED ||
    (m.status === Member_Status.PENDING && m.via !== Member_Via.INVITE)
  );
}

/**
 * The clipboards this tab is in: owned, joined or waiting to join; not an
 * invite it hasn't accepted, nor a code that found nothing.
 */
export function clipboardsIn(
  clipboards: readonly ClipboardState[],
): ClipboardState[] {
  return clipboards.filter((c) => {
    if (c.clipboard.state !== Clipboard_State.OPEN) return false;
    if (c.role === 'owner') return true;
    if (c.role === 'member') return c.members.some((v) => counts(v.member));
    const join = c.join;
    return (
      c.role === 'none' &&
      join !== undefined &&
      join.error === undefined &&
      ASKING.has(join.phase)
    );
  });
}

/**
 * What this tab must leave before it can be in another clipboard: every
 * clipboard it's in when it's anonymous and at the stream's limit; none
 * otherwise (signed in, no limit, or room left).
 */
export function clipboardsToLeave(s: EngineState): ClipboardState[] {
  const max = s.limits?.maxClipboards;
  if (s.user !== null || max === undefined) return [];
  const list = clipboardsIn(s.clipboards);
  return list.length >= max ? list : [];
}
