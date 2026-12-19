import { timestampFromMs, timestampMs } from '@bufbuild/protobuf/wkt';
import { randomBytes, toBase32Lower } from '@clipboard/crypto';
import {
  Clipboard_CloseReason,
  Clipboard_State,
  Member_Status,
  Member_Via,
  type MemberRecord,
} from '@clipboard/proto-gen';
import { canMemberMove, nextIdleExpiryMs } from '@clipboard/protocol';
import type { StoredClipboard } from '../../stores/clipboards';
import { notInThisStep } from './errors';

/*
 * The clipboard and member rules every handler shares (docs/clipboards.md,
 * docs/joining.md), as plain functions of a stored clipboard: what counts
 * where, which entries are live, and the changes that keep a clipboard alive
 * or close it. Nothing here does I/O.
 */

/** 16 random bytes: clipboard and member IDs, like stream IDs. */
const ID_BYTES = 16;

/** A new clipboard or member ID: 26 characters of lowercase base32. */
export function newId(): string {
  return toBase32Lower(randomBytes(ID_BYTES));
}

/** Whether `id` could be a clipboard or member ID at all: anything else isn't looked up. */
export function isId(id: string): boolean {
  return /^[a-z2-7]{26}$/.test(id);
}

const ENDED: ReadonlySet<Member_Status> = new Set([
  Member_Status.DECLINED,
  Member_Status.REJECTED,
  Member_Status.CANCELLED,
  Member_Status.LEFT,
  Member_Status.REMOVED,
]);

export const isOpen = (c: StoredClipboard): boolean =>
  c.record.state === Clipboard_State.OPEN;

/** Invited, waiting or joined: still in the clipboard. */
export function isLive(m: MemberRecord): boolean {
  return (
    m.status === Member_Status.INVITED ||
    m.status === Member_Status.PENDING ||
    m.status === Member_Status.JOINED
  );
}

export function isEnded(m: MemberRecord): boolean {
  return ENDED.has(m.status);
}

/**
 * Whether an entry counts toward its tab's clipboard limit: joined, or a
 * waiting code or own-device request. An invite counts only once its tab
 * accepts it.
 */
export function countsTowardLimit(m: MemberRecord): boolean {
  return (
    m.status === Member_Status.JOINED ||
    (m.status === Member_Status.PENDING && m.via !== Member_Via.INVITE)
  );
}

/** An ended entry is shown, and holds a waiting place, for PRESENCE_TTL after it ended. */
export function isExpired(m: MemberRecord, now: number, ttl: number): boolean {
  return (
    isEnded(m) && m.endedAt !== undefined && timestampMs(m.endedAt) + ttl <= now
  );
}

/** The entries anyone may still see: every one but those ended PRESENCE_TTL ago. */
export function shownMembers(
  c: StoredClipboard,
  now: number,
  ttl: number,
): MemberRecord[] {
  return c.members.filter((m) => !isExpired(m, now, ttl));
}

/** Deletes the entries ended PRESENCE_TTL ago, which nobody sees any more. */
export function pruneEnded(c: StoredClipboard, now: number, ttl: number): void {
  c.members = c.members.filter((m) => !isExpired(m, now, ttl));
}

export function joinedCount(c: StoredClipboard): number {
  return c.members.filter((m) => m.status === Member_Status.JOINED).length;
}

/**
 * Whether the user is in the clipboard, for the account index and its
 * clipboard limit: it owns it on the account, or holds an entry that counts.
 */
export function inAccount(c: StoredClipboard, userId: string): boolean {
  if (!isOpen(c)) {
    return false;
  }
  if (c.record.ownerUserId === userId) {
    return true;
  }
  return c.members.some((m) => m.userId === userId && countsTowardLimit(m));
}

/** Whether the device has a live entry, for the device index. */
export function inDevice(c: StoredClipboard, deviceId: string): boolean {
  return (
    isOpen(c) && c.members.some((m) => m.deviceId === deviceId && isLive(m))
  );
}

/**
 * Whether the stream owns the clipboard or holds an entry that counts, for
 * the anonymous clipboard limit (PresenceRecord.clipboard_ids).
 */
export function inStream(c: StoredClipboard, streamId: string): boolean {
  if (!isOpen(c) || streamId === '') {
    return false;
  }
  const r = c.record;
  if (r.ownerStreamId === streamId && r.ownerLeftAt === undefined) {
    return true;
  }
  return c.members.some((m) => m.streamId === streamId && countsTowardLimit(m));
}

/** Every user, device and stream the clipboard may count under. */
export function partiesOf(c: StoredClipboard): {
  users: Set<string>;
  devices: Set<string>;
  streams: Set<string>;
} {
  const users = new Set<string>();
  const devices = new Set<string>();
  const streams = new Set<string>([c.record.ownerStreamId]);
  if (c.record.ownerUserId !== undefined) {
    users.add(c.record.ownerUserId);
  }
  for (const m of c.members) {
    if (m.userId !== undefined) {
      users.add(m.userId);
    }
    devices.add(m.deviceId);
    if (m.streamId !== '') {
      streams.add(m.streamId);
    }
  }
  return { users, devices, streams };
}

/**
 * Moves an entry to `to`, or refuses with bare failed_precondition (a step
 * the diagram doesn't have).
 */
export function moveMember(
  m: MemberRecord,
  to: Member_Status,
  now: number,
): void {
  if (!canMemberMove(m.status, to)) {
    throw notInThisStep();
  }
  m.status = to;
  m.updatedAt = timestampFromMs(now);
  if (to === Member_Status.JOINED) {
    m.joinedAt = m.updatedAt;
  }
  if (ENDED.has(to)) {
    m.endedAt = m.updatedAt;
  }
}

/** A tab's live entries end as it leaves: JOINED becomes LEFT, the rest CANCELLED. */
export function endEntry(m: MemberRecord, now: number): void {
  moveMember(
    m,
    m.status === Member_Status.JOINED
      ? Member_Status.LEFT
      : Member_Status.CANCELLED,
    now,
  );
}

/**
 * Activity (a device joining, an item, Extend): the idle close moves to a
 * full CLIPBOARD_IDLE_TTL from now, never past the maximum lifetime.
 */
export function touch(c: StoredClipboard, now: number, idleTtl: number): void {
  const r = c.record;
  if (r.maxExpiresAt === undefined) {
    return;
  }
  r.idleExpiresAt = timestampFromMs(
    nextIdleExpiryMs(now, idleTtl, timestampMs(r.maxExpiresAt)),
  );
}

/** Marks it closed, once (docs/clipboards.md, "When a clipboard closes"). False when it was already. */
export function close(
  c: StoredClipboard,
  reason: Clipboard_CloseReason,
  now: number,
): boolean {
  if (!isOpen(c)) {
    return false;
  }
  c.record.state = Clipboard_State.CLOSED;
  c.record.closeReason = reason;
  c.record.closedAt = timestampFromMs(now);
  return true;
}

/** Why a clipboard that's due closes: its maximum lifetime, or idle. */
export function dueReason(
  c: StoredClipboard,
  now: number,
): Clipboard_CloseReason {
  const max = c.record.maxExpiresAt;
  return max !== undefined && timestampMs(max) <= now
    ? Clipboard_CloseReason.MAX_LIFETIME
    : Clipboard_CloseReason.IDLE;
}

/**
 * The owner tab leaves (LeaveClipboards): with nobody joined it closes
 * (OWNER_LEFT); with members its owner is gone and waiting entries end, since
 * nobody can let them in any more.
 */
export function ownerLeaves(c: StoredClipboard, now: number): void {
  if (joinedCount(c) === 0) {
    close(c, Clipboard_CloseReason.OWNER_LEFT, now);
    return;
  }
  c.record.ownerLeftAt = timestampFromMs(now);
  for (const m of c.members) {
    if (
      m.status === Member_Status.INVITED ||
      m.status === Member_Status.PENDING
    ) {
      moveMember(m, Member_Status.CANCELLED, now);
    }
  }
}

/**
 * The entries a tab holds end as it leaves. With the owner gone, the last
 * member leaving closes the clipboard (OWNER_LEFT). False when the tab held
 * none.
 */
export function memberLeaves(
  c: StoredClipboard,
  streamId: string,
  deviceId: string,
  now: number,
): boolean {
  const held = c.members.filter(
    (m) => m.streamId === streamId && m.deviceId === deviceId && isLive(m),
  );
  for (const m of held) {
    endEntry(m, now);
  }
  if (held.length > 0) {
    closeIfAbandoned(c, now);
  }
  return held.length > 0;
}

/** With the owner gone and no member left, it closes (OWNER_LEFT). */
export function closeIfAbandoned(c: StoredClipboard, now: number): void {
  if (c.record.ownerLeftAt !== undefined && joinedCount(c) === 0) {
    close(c, Clipboard_CloseReason.OWNER_LEFT, now);
  }
}
