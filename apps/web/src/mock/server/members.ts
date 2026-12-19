import { Code, ConnectError } from '@connectrpc/connect';
import { CLIPBOARD_MAX_PENDING } from '@clipboard/config';
import { bytesEqual } from '@clipboard/crypto';
import {
  Clipboard_CloseReason,
  Clipboard_State,
  ClipboardError_Reason,
  Member_Status,
  type MemberRecord,
  MemberState,
} from '@clipboard/proto-gen';
import { canMemberMove } from '@clipboard/protocol';
import {
  assertOpen,
  clipboardError,
  closeEntry,
  publishClipboard,
} from './lifecycle';
import { memberGone } from './itemLife';
import {
  type ClipboardEntry,
  now,
  type OpenStream,
  type ServerState,
} from './state';
import { isLive, ownerStateOf } from './views';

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
  if (m === undefined) {
    throw new ConnectError('Unknown member.', Code.NotFound);
  }
  return m;
}

export function joinedCount(entry: ClipboardEntry): number {
  return entry.members.filter((m) => m.status === Member_Status.JOINED).length;
}

/** Full of joined members, not counting those in `leaving`, which are about to end. */
export function isFull(
  entry: ClipboardEntry,
  leaving: readonly MemberRecord[] = [],
): boolean {
  const max = entry.record.maxDevices;
  const left = leaving.filter((m) => m.status === Member_Status.JOINED).length;
  return max !== undefined && joinedCount(entry) - left >= max;
}

/** Waiting or recently ended: what CLIPBOARD_MAX_PENDING bounds. */
export function holdsPendingSlot(m: MemberRecord): boolean {
  return m.status !== Member_Status.JOINED;
}

/**
 * A device may join or be invited only while the owner is active
 * (REASON_OWNER_INACTIVE, also when gone) and the clipboard isn't full
 * (REASON_FULL), not counting the joined entries in `leaving`.
 */
export function assertRoomToJoin(
  state: ServerState,
  entry: ClipboardEntry,
  leaving: readonly MemberRecord[] = [],
): void {
  if (ownerStateOf(state, entry) !== MemberState.ACTIVE) {
    throw clipboardError(
      Code.FailedPrecondition,
      ClipboardError_Reason.OWNER_INACTIVE,
      'The owner is not here now.',
    );
  }
  if (isFull(entry, leaving)) {
    throw clipboardError(
      Code.ResourceExhausted,
      ClipboardError_Reason.FULL,
      'This clipboard is full.',
    );
  }
}

/**
 * A new waiting entry needs a free place under CLIPBOARD_MAX_PENDING
 * (REASON_TOO_MANY_REQUESTS). Joined entries in `leaving` are about to end,
 * and an ended entry holds a place until it goes.
 */
export function assertPendingSlot(
  entry: ClipboardEntry,
  leaving: readonly MemberRecord[] = [],
): void {
  const ending = leaving.filter((m) => m.status === Member_Status.JOINED);
  const slots = entry.members.filter(holdsPendingSlot).length + ending.length;
  if (slots >= CLIPBOARD_MAX_PENDING) {
    throw clipboardError(
      Code.ResourceExhausted,
      ClipboardError_Reason.TOO_MANY_REQUESTS,
      'Too many requests to join.',
    );
  }
}

/** Deletes an ended entry PRESENCE_TTL after it ended. */
function scheduleExpiry(
  state: ServerState,
  entry: ClipboardEntry,
  m: MemberRecord,
): void {
  state.opts.clock.setTimeout(() => {
    // Every entry goes with a closed clipboard; nobody sees them any more.
    if (entry.record.state !== Clipboard_State.OPEN) {
      return;
    }
    const i = entry.members.indexOf(m);
    if (i < 0) {
      return;
    }
    entry.members.splice(i, 1);
    publishClipboard(state, entry);
  }, state.opts.presenceTtlMs);
}

/**
 * Adds a new entry, which may start only where the diagram starts (INVITED or
 * PENDING), or refuses with bare failed_precondition. The caller publishes.
 */
export function addMember(entry: ClipboardEntry, m: MemberRecord): void {
  if (!canMemberMove(null, m.status)) {
    throw new ConnectError('Not in this step.', Code.FailedPrecondition);
  }
  entry.members.push(m);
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
  const wasJoined = m.status === Member_Status.JOINED;
  m.status = to;
  m.updatedAt = now(state);
  if (to === Member_Status.JOINED) {
    m.joinedAt = m.updatedAt;
  }
  if (!ENDED.has(to)) {
    return;
  }
  m.endedAt = m.updatedAt;
  // Its uploads fail and its keys go (docs/items.md, "Cancelling and deleting").
  if (wasJoined) {
    memberGone(state, entry, m);
  }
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
  if (held.length === 0) {
    return;
  }
  for (const m of held) {
    if (m.status === Member_Status.JOINED) {
      moveMember(state, entry, m, Member_Status.LEFT);
    } else if (m.status === Member_Status.PENDING) {
      moveMember(state, entry, m, Member_Status.CANCELLED);
    }
  }
  if (closeIfAbandoned(state, entry)) {
    return;
  }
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

/** What RequestJoin's checks 1 to 3 found. */
export interface RequesterCheck {
  /** The caller's own entry, when this is a repeat (a lost response). */
  repeat?: MemberRecord;
  /** Entries of the device's dead tabs, which end if the request goes on. */
  dead: MemberRecord[];
}

/**
 * RequestJoin's checks 1 to 3: the clipboard, a repeat, and another tab of the
 * device. Changes nothing, so a request a later check refuses leaves every
 * entry as it was; `endDeadEntries` ends what it found once the request goes on.
 */
export function checkRequester(
  state: ServerState,
  entry: ClipboardEntry,
  stream: OpenStream,
  commitment: Uint8Array,
): RequesterCheck {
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
    if (bytesEqual(held.keyCommitment, commitment)) {
      return { repeat: held, dead: [] };
    }
    throw new ConnectError(
      'This tab has asked to join already.',
      Code.FailedPrecondition,
    );
  }
  const dead: MemberRecord[] = [];
  for (const m of live) {
    // An invite nobody holds yet.
    if (m.streamId === '') {
      continue;
    }
    if (state.streams.has(m.streamId)) {
      throw clipboardError(
        Code.AlreadyExists,
        ClipboardError_Reason.JOINED_ON_ANOTHER_TAB,
        'Open in another tab.',
      );
    }
    dead.push(m);
  }
  return { dead };
}

/**
 * Ends the entries of tabs that died without leaving (JOINED becomes LEFT,
 * the rest CANCELLED). The caller publishes.
 */
export function endDeadEntries(
  state: ServerState,
  entry: ClipboardEntry,
  dead: readonly MemberRecord[],
): void {
  for (const m of dead) {
    const to =
      m.status === Member_Status.JOINED
        ? Member_Status.LEFT
        : Member_Status.CANCELLED;
    moveMember(state, entry, m, to);
  }
}
