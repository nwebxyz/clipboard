import { Code, ConnectError } from '@connectrpc/connect';
import { bytesEqual } from '@clipboard/crypto';
import {
  Clipboard_CloseReason,
  Clipboard_State,
  ClipboardError_Reason,
  Member_Status,
  type MemberRecord,
} from '@clipboard/proto-gen';
import { canMemberMove } from '@clipboard/protocol';
import {
  assertOpen,
  clipboardError,
  closeEntry,
  publishClipboard,
} from './lifecycle.js';
import {
  type ClipboardEntry,
  now,
  type OpenStream,
  type ServerState,
} from './state.js';
import { PRESENCE_TTL_MS } from './stream.js';
import { isLive } from './views.js';

/*
 * A member entry's life on the server (docs/joining.md, "A member entry"):
 * every status change goes through `moveMember`, which refuses a move the
 * diagram doesn't have. An entry that ends stops counting toward its tab's
 * clipboard limit, stays for PRESENCE_TTL so every tab can log it, then goes.
 */

const ENDED = new Set([
  Member_Status.DECLINED,
  Member_Status.REJECTED,
  Member_Status.CANCELLED,
  Member_Status.LEFT,
  Member_Status.REMOVED,
]);

export function memberIn(entry: ClipboardEntry, id: string): MemberRecord {
  const m = entry.members.find((x) => x.id === id);
  if (m === undefined) throw new ConnectError('Unknown member.', Code.NotFound);
  return m;
}

export function joinedCount(entry: ClipboardEntry): number {
  return entry.members.filter((m) => m.status === Member_Status.JOINED).length;
}

export function isFull(entry: ClipboardEntry): boolean {
  const max = entry.record.maxDevices;
  return max !== undefined && joinedCount(entry) >= max;
}

/** Waiting or recently ended: what CLIPBOARD_MAX_PENDING bounds. */
export function holdsPendingSlot(m: MemberRecord): boolean {
  return m.status !== Member_Status.JOINED;
}

/** Deletes an ended entry PRESENCE_TTL after it ended. */
function scheduleExpiry(
  state: ServerState,
  entry: ClipboardEntry,
  m: MemberRecord,
): void {
  state.opts.clock.setTimeout(() => {
    // Every entry goes with a closed clipboard; nobody sees them any more.
    if (entry.record.state !== Clipboard_State.OPEN) return;
    const i = entry.members.indexOf(m);
    if (i < 0) return;
    entry.members.splice(i, 1);
    publishClipboard(state, entry);
  }, PRESENCE_TTL_MS);
}

/**
 * Moves an entry to `to`, or refuses with bare failed_precondition (a step out
 * of order). The caller publishes.
 */
export function moveMember(
  state: ServerState,
  entry: ClipboardEntry,
  m: MemberRecord,
  to: Member_Status,
): void {
  if (!canMemberMove(m.status, to)) {
    throw new ConnectError('Not in this step.', Code.FailedPrecondition);
  }
  m.status = to;
  m.updatedAt = now(state);
  if (to === Member_Status.JOINED) m.joinedAt = m.updatedAt;
  if (!ENDED.has(to)) return;
  m.endedAt = m.updatedAt;
  // It no longer counts toward its tab's clipboard limit.
  state.streams.get(m.streamId)?.clipboardIds.delete(entry.record.id);
  scheduleExpiry(state, entry, m);
}

/**
 * A tab's entries end as it leaves (LeaveClipboards): JOINED becomes LEFT,
 * PENDING becomes CANCELLED. With the owner gone, the last member leaving
 * closes the clipboard. Publishes when anything changed.
 */
export function memberLeaves(
  state: ServerState,
  entry: ClipboardEntry,
  streamId: string,
  deviceId: string,
): void {
  const held = entry.members.filter(
    (m) => m.streamId === streamId && m.deviceId === deviceId && isLive(m),
  );
  if (held.length === 0) return;
  for (const m of held) {
    if (m.status === Member_Status.JOINED) {
      moveMember(state, entry, m, Member_Status.LEFT);
    } else if (m.status === Member_Status.PENDING) {
      moveMember(state, entry, m, Member_Status.CANCELLED);
    }
  }
  if (closeIfAbandoned(state, entry)) return;
  publishClipboard(state, entry);
}

/** With the owner gone and no member left, it closes (OWNER_LEFT). */
export function closeIfAbandoned(
  state: ServerState,
  entry: ClipboardEntry,
): boolean {
  if (entry.record.ownerLeftAt === undefined || joinedCount(entry) > 0) {
    return false;
  }
  closeEntry(state, entry, Clipboard_CloseReason.OWNER_LEFT);
  return true;
}

/**
 * RequestJoin's checks 1 to 3: the clipboard, a repeat, and another tab of the
 * device. Returns the caller's entry when this is a repeat.
 */
export function checkRequester(
  state: ServerState,
  entry: ClipboardEntry,
  stream: OpenStream,
  commitment: Uint8Array,
): MemberRecord | undefined {
  assertOpen(entry);
  if (entry.record.owner?.deviceId === stream.deviceId) {
    throw new ConnectError('This is the owner device.', Code.PermissionDenied);
  }
  const live = entry.members.filter(
    (m) => m.deviceId === stream.deviceId && isLive(m),
  );
  const held = live.find((m) => m.streamId === stream.id);
  if (held !== undefined) {
    // A lost response: the same commitment gets the same entry.
    if (bytesEqual(held.keyCommitment, commitment)) return held;
    throw new ConnectError(
      'This tab has asked to join already.',
      Code.FailedPrecondition,
    );
  }
  let ended = false;
  for (const m of live) {
    if (m.streamId === '') continue; // An invite nobody holds: Task 6.
    if (state.streams.has(m.streamId)) {
      throw clipboardError(
        Code.AlreadyExists,
        ClipboardError_Reason.JOINED_ON_ANOTHER_TAB,
        'Open in another tab.',
      );
    }
    // That tab died without leaving: its entry ends, and this one goes on.
    const to =
      m.status === Member_Status.JOINED
        ? Member_Status.LEFT
        : Member_Status.CANCELLED;
    moveMember(state, entry, m, to);
    ended = true;
  }
  if (ended) publishClipboard(state, entry);
  return undefined;
}
