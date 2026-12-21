import { WRAPPED_KEY_MAX_SIZE } from '@clipboard/config';
import {
  type CreateItemRequest,
  Item_Kind,
  type ItemRecord,
  type ItemRecord_Reader,
  Member_Status,
  type PresenceRecord,
  WrapAlgorithm,
} from '@clipboard/proto-gen';
import { invalidArgument } from '../../errors';
import type { StoredClipboard } from '../../stores/clipboards';
import { partSizeOf, type StoredPart, type Upload } from '../../stores/storage';
import { ownerGone, tooLarge } from './errors';

/*
 * The item rules every handler shares (docs/items.md), as plain functions of
 * a stored clipboard and item. Nothing here does I/O.
 */

/**
 * Who a tab is in a clipboard: its owner tab, or the tab of a joined member.
 * As in ItemRecord.member_id, no ID means the owner. A tab's place stays the
 * same when it reconnects, though its stream changes.
 */
export interface Role {
  readonly memberId: string | undefined;
}

/** The stream's role, or undefined when its tab has none (any more). */
export function roleOf(
  c: StoredClipboard,
  stream: Pick<PresenceRecord, 'streamId' | 'deviceId'>,
): Role | undefined {
  const r = c.record;
  if (
    r.ownerStreamId === stream.streamId &&
    r.owner?.deviceId === stream.deviceId &&
    r.ownerLeftAt === undefined
  ) {
    return { memberId: undefined };
  }
  const member = c.members.find(
    (m) =>
      m.streamId === stream.streamId &&
      m.deviceId === stream.deviceId &&
      m.status === Member_Status.JOINED,
  );
  return member && { memberId: member.id };
}

/** The IDs of the members that are in the clipboard now. */
export const joinedIds = (c: StoredClipboard): Set<string> =>
  new Set(
    c.members.filter((m) => m.status === Member_Status.JOINED).map((m) => m.id),
  );

/** Whether someone who had a role still does, whatever stream they're on now. */
export const stillIn = (c: StoredClipboard, role: Role): boolean =>
  role.memberId === undefined
    ? c.record.ownerLeftAt === undefined
    : joinedIds(c).has(role.memberId);

/** The stream of the tab that uploads the item, or undefined when that tab isn't in the clipboard any more. */
export function uploaderStream(
  c: StoredClipboard,
  record: ItemRecord,
): string | undefined {
  if (record.memberId === undefined) {
    return c.record.ownerLeftAt === undefined
      ? c.record.ownerStreamId
      : undefined;
  }
  return c.members.find(
    (m) => m.id === record.memberId && m.status === Member_Status.JOINED,
  )?.streamId;
}

export const isUploader = (record: ItemRecord, role: Role): boolean =>
  record.memberId === role.memberId;

/**
 * The key the role holds for the item: the owner a member's item, a member
 * the owner's. The uploader holds none: it has the content key itself.
 */
export function readerOf(
  record: ItemRecord,
  role: Role,
): ItemRecord_Reader | undefined {
  const ownersItem = record.memberId === undefined;
  if (ownersItem === (role.memberId === undefined)) {
    return undefined;
  }
  return record.readers.find((r) => r.memberId === role.memberId);
}

/** Refuses a wrapped key no algorithm makes: empty, or over the contract's bound. */
export function checkWrappedKey(key: Uint8Array): void {
  if (key.length === 0 || key.length > WRAPPED_KEY_MAX_SIZE) {
    throw invalidArgument(
      `A wrapped key must be 1 to ${WRAPPED_KEY_MAX_SIZE} bytes.`,
    );
  }
}

/**
 * What CreateItem checks without a store, in this order: the request's shape,
 * its keys, the owner still there for a member, the uploader's size limit.
 */
export function checkCreate(
  c: StoredClipboard,
  role: Role,
  request: CreateItemRequest,
  limits: { headerMaxSize: number; maxItemSize: number },
): void {
  if (request.size <= 0n) {
    throw invalidArgument('An item has at least one byte.');
  }
  if (
    request.kind === Item_Kind.UNKNOWN ||
    Item_Kind[request.kind] === undefined
  ) {
    throw invalidArgument('Unknown kind of item.');
  }
  if (request.wrapAlgorithm !== WrapAlgorithm.X25519_AES_256_GCM) {
    throw invalidArgument('Unknown wrap algorithm.');
  }
  const header = request.encryptedHeader.length;
  if (header === 0 || header > limits.headerMaxSize) {
    throw invalidArgument(
      `The encrypted header must be 1 to ${limits.headerMaxSize} bytes.`,
    );
  }
  checkKeys(c, role, request);
  if (role.memberId !== undefined && c.record.ownerLeftAt !== undefined) {
    throw ownerGone();
  }
  // Compared as it came: above 2^53 a number would be rounded.
  if (request.size > BigInt(limits.maxItemSize)) {
    throw tooLarge();
  }
}

/** The owner: at most one key per joined member. A member: exactly one, for the owner. */
function checkKeys(
  c: StoredClipboard,
  role: Role,
  { keys }: CreateItemRequest,
): void {
  keys.forEach((k) => checkWrappedKey(k.wrappedKey));
  if (role.memberId !== undefined) {
    if (keys.length !== 1 || keys[0]!.memberId !== undefined) {
      throw invalidArgument('A member wraps exactly one key, for the owner.');
    }
    return;
  }
  const waiting = joinedIds(c);
  for (const { memberId } of keys) {
    if (memberId === undefined || !waiting.delete(memberId)) {
      throw invalidArgument('The owner wraps one key for each joined member.');
    }
  }
}

/** The item's upload, as storage knows it. */
export const uploadOf = (record: ItemRecord): Upload => ({
  key: record.storageKey,
  uploadId: record.uploadId,
  size: Number(record.size),
  partSize: Number(record.partSize),
});

/** The parts storage doesn't have, or has in another size. */
export function missingParts(
  record: ItemRecord,
  stored: readonly StoredPart[],
): number[] {
  const upload = uploadOf(record);
  const sizes = new Map(stored.map((p) => [p.part, p.size]));
  const missing: number[] = [];
  for (let part = 1; part <= record.partCount; part++) {
    if (sizes.get(part) !== partSizeOf(upload, part)) {
      missing.push(part);
    }
  }
  return missing;
}
