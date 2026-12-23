import { timestampFromMs } from '@bufbuild/protobuf/wkt';
import { Code, ConnectError } from '@connectrpc/connect';
import {
  ITEM_HEADER_MAX_SIZE,
  ITEM_UPLOAD_URL_TTL,
  UPLOAD_URLS_PER_CALL_MAX,
  WRAPPED_KEY_MAX_SIZE,
} from '@clipboard/config';
import {
  AccessError_Reason,
  AccessErrorSchema,
  type CreateItemRequest,
  type CreateItemRequest_Key,
  type Item,
  Item_Kind,
  Item_State,
  ItemError_Reason,
  ItemErrorSchema,
  type ItemRecord,
  type ItemRecord_Reader,
  Member_Status,
  type MemberRecord,
  WrapAlgorithm,
} from '@clipboard/proto-gen';
import type { Caller } from './callers';
import { isOwnerTab, itemsIn, joinedEntryOf } from './itemLife';
import { assertOpen, callerStream, entryOf } from './lifecycle';
import {
  type ClipboardEntry,
  nowMs,
  type OpenStream,
  type ServerState,
  uploaderKey,
} from './state';

/*
 * The item service's rules (docs/items.md): who may act on an item, what a
 * CreateItem may carry, the item limits, and the signed part URLs.
 */

export const invalid = (message: string) =>
  new ConnectError(message, Code.InvalidArgument);
export const denied = (message: string) =>
  new ConnectError(message, Code.PermissionDenied);
export const outOfTurn = (message: string) =>
  new ConnectError(message, Code.FailedPrecondition);

export function itemError(
  code: Code,
  reason: ItemError_Reason,
  message: string,
  missingParts: number[] = [],
) {
  return new ConnectError(message, code, undefined, [
    { desc: ItemErrorSchema, value: { reason, missingParts } },
  ]);
}

/** A live item: unknown, or one that ended, is not_found. */
export function itemOf(state: ServerState, id: string): ItemRecord {
  const rec = state.items.get(id);
  if (rec === undefined) {
    throw new ConnectError('Unknown item.', Code.NotFound);
  }
  return rec;
}

interface At {
  entry: ClipboardEntry;
  stream: OpenStream;
  rec: ItemRecord;
}

/**
 * The item, its open clipboard and the calling stream. An item of a closed
 * clipboard is REASON_CLOSED, though it went with the clipboard.
 */
export function itemAt(
  state: ServerState,
  caller: Caller,
  itemId: string,
  streamId: string,
): At {
  const stream = callerStream(state, caller, streamId);
  const clipboardId = state.itemClipboards.get(itemId);
  if (clipboardId !== undefined) {
    assertOpen(entryOf(state, clipboardId));
  }
  const rec = itemOf(state, itemId);
  const entry = entryOf(state, rec.clipboardId);
  assertOpen(entry);
  return { entry, stream, rec };
}

/** The same, for the uploader's tab only. */
export function uploaderAt(
  state: ServerState,
  caller: Caller,
  itemId: string,
  streamId: string,
): At {
  const at = itemAt(state, caller, itemId, streamId);
  if (at.rec.streamId !== at.stream.id) {
    throw denied('Not the uploader.');
  }
  return at;
}

/** The caller's view as it was, in the state the item ended in. */
export function ended(view: Item | undefined, rec: ItemRecord): Item {
  if (view === undefined) {
    throw denied('Not a side of this item.');
  }
  view.state = rec.state;
  view.endedAt = rec.endedAt;
  view.wrappedKey = undefined;
  return view;
}

export function assertUploading(rec: ItemRecord): void {
  if (rec.state !== Item_State.UPLOADING) {
    throw outOfTurn('Not uploading.');
  }
}

/** Part `part`'s size: every part is part_size bytes except the last. */
export function partBytes(rec: ItemRecord, part: number): number {
  const size = Number(rec.size);
  const partSize = Number(rec.partSize);
  return Math.min(partSize, size - (part - 1) * partSize);
}

export function uploadUrls(
  state: ServerState,
  rec: ItemRecord,
  first: number,
  count: number,
) {
  const expiresAtMs = nowMs(state) + ITEM_UPLOAD_URL_TTL;
  const last = Math.min(
    rec.partCount,
    first + Math.min(count, UPLOAD_URLS_PER_CALL_MAX) - 1,
  );
  const urls = [];
  for (let part = first; part <= last; part++) {
    urls.push({
      part,
      url: state.storage.signPart(
        rec.id,
        part,
        partBytes(rec, part),
        expiresAtMs,
      ),
      expiresAt: timestampFromMs(expiresAtMs),
    });
  }
  return urls;
}

/**
 * CreateItem's keys: the owner one per JOINED member at most, a member exactly
 * one, for the owner. Every wrapped key at most WRAPPED_KEY_MAX_SIZE bytes.
 */
function checkKeys(
  entry: ClipboardEntry,
  owner: boolean,
  keys: readonly CreateItemRequest_Key[],
): void {
  if (keys.some((k) => k.wrappedKey.length > WRAPPED_KEY_MAX_SIZE)) {
    throw invalid('A wrapped key is too long.');
  }
  if (!owner) {
    if (keys.length !== 1 || keys[0]?.memberId !== undefined) {
      throw invalid('A member wraps one key, for the owner.');
    }
    return;
  }
  const seen = new Set<string>();
  for (const k of keys) {
    const m = entry.members.find((x) => x.id === k.memberId);
    if (m?.status !== Member_Status.JOINED || seen.has(m.id)) {
      throw invalid('A key for an entry that is not a joined member.');
    }
    seen.add(m.id);
  }
}

function assertUnderItemLimits(
  state: ServerState,
  caller: Caller,
  entry: ClipboardEntry,
  memberId: string | undefined,
): void {
  const limits = state.opts.limits[caller.tier];
  const live = itemsIn(state, entry.record.id).filter(
    (r) => r.memberId === memberId,
  ).length;
  const ever = state.uploaded.get(uploaderKey(entry.record.id, memberId)) ?? 0;
  if (
    live >= (limits.clipboardMaxItems ?? Infinity) ||
    ever >= (limits.clipboardMaxUploadedItems ?? Infinity)
  ) {
    throw itemError(
      Code.ResourceExhausted,
      ItemError_Reason.ITEM_LIMIT,
      "You've added as many items as this clipboard allows.",
    );
  }
}

/**
 * Everything CreateItem checks once the caller is the owner tab or `member`:
 * login, shape, keys, the owner still there for a member, the size and item
 * limits.
 */
export function checkCreate(
  state: ServerState,
  caller: Caller,
  entry: ClipboardEntry,
  member: MemberRecord | undefined,
  req: CreateItemRequest,
): void {
  if (caller.user === null && state.opts.createDisabled) {
    throw new ConnectError(
      'Anonymous sharing is temporarily unavailable.',
      Code.PermissionDenied,
      undefined,
      [
        {
          desc: AccessErrorSchema,
          value: { reason: AccessError_Reason.LOGIN_REQUIRED },
        },
      ],
    );
  }
  const size = Number(req.size);
  if (
    !Number.isSafeInteger(size) ||
    size <= 0 ||
    typeof Item_Kind[req.kind] !== 'string' ||
    req.kind === Item_Kind.UNKNOWN ||
    req.wrapAlgorithm !== WrapAlgorithm.X25519_AES_256_GCM ||
    req.encryptedHeader.length === 0 ||
    req.encryptedHeader.length > ITEM_HEADER_MAX_SIZE
  ) {
    throw invalid('Malformed item.');
  }
  checkKeys(entry, member === undefined, req.keys);
  if (member && entry.record.ownerLeftAt !== undefined) {
    throw itemError(
      Code.FailedPrecondition,
      ItemError_Reason.OWNER_GONE,
      'The owner has left.',
    );
  }
  const max = state.opts.limits[caller.tier].maxItemSize;
  if (max !== undefined && req.size > max) {
    throw itemError(
      Code.ResourceExhausted,
      ItemError_Reason.TOO_LARGE,
      'This item is over your size limit.',
    );
  }
  assertUnderItemLimits(state, caller, entry, member?.id);
}

/** The key the calling tab holds for the item: the owner a member's, a member the owner's. */
export function readerOf(
  entry: ClipboardEntry,
  stream: OpenStream,
  rec: ItemRecord,
): ItemRecord_Reader | undefined {
  if (isOwnerTab(entry, stream)) {
    return rec.memberId === undefined
      ? undefined
      : rec.readers.find((r) => r.memberId === undefined);
  }
  const m = joinedEntryOf(entry, stream);
  if (m === undefined || rec.memberId !== undefined) {
    return undefined;
  }
  return rec.readers.find((r) => r.memberId === m.id);
}

/** The same, for a tab that may read the item now: it holds a key, and the item is ready. */
export function readerOfReady(
  entry: ClipboardEntry,
  stream: OpenStream,
  rec: ItemRecord,
): ItemRecord_Reader {
  const reader = readerOf(entry, stream, rec);
  if (reader === undefined) {
    throw denied('No key for this item.');
  }
  if (rec.state !== Item_State.READY) {
    throw outOfTurn('Not ready yet.');
  }
  return reader;
}
