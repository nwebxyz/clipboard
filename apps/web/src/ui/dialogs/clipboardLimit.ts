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

/** Whether this tab has room for one more clipboard. */
export type RoomCheck =
  | { kind: 'room' }
  // A start or join on its way may take the last place: ask once it's in.
  | { kind: 'wait' }
  // At the limit: it leaves one of `list` first.
  | { kind: 'full'; list: ClipboardState[] };

/**
 * Whether this tab has room for another clipboard. Signed in, or with no
 * limit from the stream, it always has. Anonymous, the clipboards it's in
 * count, but not those in `left` (left or closed, the state doesn't show
 * it yet), and so do `onTheirWay` starts and joins it began: the state
 * shows them only once their call returns.
 */
export function checkRoom(
  s: EngineState,
  onTheirWay: number,
  left: ReadonlySet<string>,
): RoomCheck {
  const max = s.limits?.maxClipboards;
  if (s.user !== null || max === undefined) return { kind: 'room' };
  const list = clipboardsIn(s.clipboards).filter(
    (c) => !left.has(c.clipboard.id),
  );
  if (list.length >= max) return { kind: 'full', list };
  if (list.length + onTheirWay >= max) return { kind: 'wait' };
  return { kind: 'room' };
}
