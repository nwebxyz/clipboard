import { clipboardsIn } from '../../client/clipboardsIn';
import type { ClipboardState, EngineState } from '../../client/types';

/*
 * Whether an anonymous tab must leave a clipboard before it's in another:
 * the clipboards it's in (`clipboardsIn`) against its limit, the stream's
 * Limits.max_clipboards, never a number of the app's own.
 */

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
  if (s.user !== null || max === undefined) {
    return { kind: 'room' };
  }
  const list = clipboardsIn(s.clipboards).filter(
    (c) => !left.has(c.clipboard.id),
  );
  if (list.length >= max) {
    return { kind: 'full', list };
  }
  if (list.length + onTheirWay >= max) {
    return { kind: 'wait' };
  }
  return { kind: 'room' };
}
