import { clone, equals, fromBinary, toBinary } from '@bufbuild/protobuf';
import { timestampFromMs, timestampMs } from '@bufbuild/protobuf/wkt';
import { randomBytes, toBase32Lower } from '@clipboard/crypto';
import {
  type Item_State,
  type ItemRecord,
  ItemRecordSchema,
} from '@clipboard/proto-gen';
import type { Clock } from './presence';

/*
 * Items (docs/items.md): each clipboard's ItemRecords, how many items each
 * uploader has and ever had in it, which clipboard an item is in, and the
 * short-lived record of an item that ended. The store keeps them in step:
 *
 * - A live item (uploading or ready) holds one place under
 *   CLIPBOARD_MAX_ITEMS. Ending it frees that place, once, and never the one
 *   under CLIPBOARD_MAX_UPLOADED_ITEMS.
 * - An ended item leaves at once. Its record, without its header, wrapped
 *   keys and upload ID, stays `endedMs` for the streams that still have to
 *   tell their tab.
 * - Every write moves updated_at forward, at least by a millisecond: the
 *   record's bytes are the version a compare-and-set checks.
 */

export interface ItemCounts {
  /** Items the uploader has in the clipboard now. */
  readonly live: number;
  /** Items it ever created there. */
  readonly ever: number;
}

export interface ItemStore {
  /**
   * Adds an item, unless its uploader is at either limit (false). Everything
   * the store holds for the clipboard is kept until `expiresAt`.
   */
  create(
    record: ItemRecord,
    max: ItemCounts,
    expiresAt: number,
  ): Promise<boolean>;
  /** The clipboard an item is or was in, known even after both are gone. */
  clipboardOf(itemId: string): Promise<string | undefined>;
  /** A live item. */
  get(clipboardId: string, itemId: string): Promise<ItemRecord | undefined>;
  /** The live ones of `itemIds`, by ID. */
  getMany(
    clipboardId: string,
    itemIds: readonly string[],
  ): Promise<Map<string, ItemRecord>>;
  /** Every live item in the clipboard, oldest first. */
  list(clipboardId: string): Promise<ItemRecord[]>;
  /** An uploader's counts; `memberId` undefined is the owner. */
  counts(
    clipboardId: string,
    memberId: string | undefined,
  ): Promise<ItemCounts>;
  /**
   * Changes a live item in a compare-and-set: when another write got in first,
   * `change` runs again on the new state, so it must have no side effects.
   * When it changes nothing, nothing is written. Undefined when the item ended.
   */
  update<T>(
    clipboardId: string,
    itemId: string,
    change: (record: ItemRecord, now: number) => T,
  ): Promise<{ record: ItemRecord; result: T } | undefined>;
  /**
   * Ends a live item that's in state `from`: its record as it was, and as it's
   * kept. Undefined, and nothing changed, when it's in another state or gone.
   */
  end(
    clipboardId: string,
    itemId: string,
    from: Item_State,
    to: Item_State,
  ): Promise<{ before: ItemRecord; ended: ItemRecord } | undefined>;
  /** The ones of `itemIds` that ended less than `endedMs` ago, by ID. */
  ended(
    clipboardId: string,
    itemIds: readonly string[],
  ): Promise<Map<string, ItemRecord>>;
  /** Forgets the clipboard's items and counts. `clipboardOf` still knows them. */
  drop(clipboardId: string): Promise<void>;
  /** Takes the right to join an item's parts for `ttl` ms: a token, or undefined while another call has it. */
  takeJoin(itemId: string, ttl: number): Promise<string | undefined>;
  /** Keeps it for another `ttl`. False when it was lost meanwhile. */
  keepJoin(itemId: string, token: string, ttl: number): Promise<boolean>;
  endJoin(itemId: string, token: string): Promise<void>;
}

/** Who an item counts for: the owner, or a member entry. */
export const uploaderKey = (memberId: string | undefined): string =>
  memberId ?? 'owner';

export const newJoinToken = (): string => toBase32Lower(randomBytes(16));

/** Runs `change` on a copy of `before`, with updated_at moved forward. Undefined `after`: nothing changed. */
export function applyItemChange<T>(
  before: ItemRecord,
  change: (record: ItemRecord, now: number) => T,
  now: number,
): { after: ItemRecord | undefined; result: T } {
  const after = clone(ItemRecordSchema, before);
  const result = change(after, now);
  if (equals(ItemRecordSchema, before, after)) {
    return { after: undefined, result };
  }
  moveForward(before, after, now);
  return { after, result };
}

/** What's kept of an item that ended. */
export function endedRecord(
  before: ItemRecord,
  to: Item_State,
  now: number,
): ItemRecord {
  const ended = clone(ItemRecordSchema, before);
  ended.state = to;
  ended.endedAt = timestampFromMs(now);
  ended.encryptedHeader = new Uint8Array();
  ended.readers = [];
  ended.uploadId = '';
  moveForward(before, ended, now);
  return ended;
}

function moveForward(before: ItemRecord, after: ItemRecord, now: number): void {
  const previous = before.updatedAt ? timestampMs(before.updatedAt) : 0;
  after.updatedAt = timestampFromMs(Math.max(now, previous + 1));
}

/** Oldest first; the ID decides between two of the same millisecond. */
export function byAge(a: ItemRecord, b: ItemRecord): number {
  const at = (r: ItemRecord) => (r.createdAt ? timestampMs(r.createdAt) : 0);
  return at(a) - at(b) || (a.id < b.id ? -1 : 1);
}

/** An in-memory ItemStore for unit tests. Never used by a running API. */
export function memoryItemStore(options: {
  /** PRESENCE_TTL: how long an ended item's record stays. */
  endedMs: number;
  clock?: Clock;
}): ItemStore {
  const clock = options.clock ?? Date.now;
  interface Kept {
    items: Map<string, Uint8Array>;
    counts: Map<string, { live: number; ever: number }>;
    expiresAt: number;
  }
  const clipboards = new Map<string, Kept>();
  const index = new Map<string, { clipboardId: string; expiresAt: number }>();
  const ended = new Map<string, { bytes: Uint8Array; expiresAt: number }>();
  const joins = new Map<string, { token: string; expiresAt: number }>();

  const decode = (bytes: Uint8Array) => fromBinary(ItemRecordSchema, bytes);
  const encode = (record: ItemRecord) => toBinary(ItemRecordSchema, record);
  function live<V extends { expiresAt: number }>(
    map: Map<string, V>,
    key: string,
  ): V | undefined {
    const entry = map.get(key);
    if (entry !== undefined && entry.expiresAt <= clock()) {
      map.delete(key);
      return undefined;
    }
    return entry;
  }
  const read = (clipboardId: string, itemId: string) => {
    const bytes = live(clipboards, clipboardId)?.items.get(itemId);
    return bytes && decode(bytes);
  };

  return {
    async create(record, max, expiresAt) {
      const kept = live(clipboards, record.clipboardId) ?? {
        items: new Map(),
        counts: new Map(),
        expiresAt,
      };
      const who = uploaderKey(record.memberId);
      const count = kept.counts.get(who) ?? { live: 0, ever: 0 };
      if (count.live >= max.live || count.ever >= max.ever) {
        return false;
      }
      kept.counts.set(who, { live: count.live + 1, ever: count.ever + 1 });
      kept.items.set(record.id, encode(record));
      kept.expiresAt = expiresAt;
      clipboards.set(record.clipboardId, kept);
      index.set(record.id, { clipboardId: record.clipboardId, expiresAt });
      return true;
    },
    async clipboardOf(itemId) {
      return live(index, itemId)?.clipboardId;
    },
    async get(clipboardId, itemId) {
      return read(clipboardId, itemId);
    },
    async getMany(clipboardId, itemIds) {
      return new Map(
        itemIds.flatMap((id) => {
          const record = read(clipboardId, id);
          return record === undefined ? [] : [[id, record]];
        }),
      );
    },
    async list(clipboardId) {
      const kept = live(clipboards, clipboardId);
      return [...(kept?.items.values() ?? [])].map(decode).sort(byAge);
    },
    async counts(clipboardId, memberId) {
      return (
        live(clipboards, clipboardId)?.counts.get(uploaderKey(memberId)) ?? {
          live: 0,
          ever: 0,
        }
      );
    },
    async update(clipboardId, itemId, change) {
      const before = read(clipboardId, itemId);
      if (before === undefined) {
        return undefined;
      }
      const { after, result } = applyItemChange(before, change, clock());
      if (after !== undefined) {
        clipboards.get(clipboardId)!.items.set(itemId, encode(after));
      }
      return { record: after ?? before, result };
    },
    async end(clipboardId, itemId, from, to) {
      const before = read(clipboardId, itemId);
      if (before === undefined || before.state !== from) {
        return undefined;
      }
      const now = clock();
      const record = endedRecord(before, to, now);
      const kept = clipboards.get(clipboardId)!;
      kept.items.delete(itemId);
      kept.counts.get(uploaderKey(before.memberId))!.live--;
      ended.set(`${clipboardId}/${itemId}`, {
        bytes: encode(record),
        expiresAt: now + options.endedMs,
      });
      return { before, ended: record };
    },
    async ended(clipboardId, itemIds) {
      return new Map(
        itemIds.flatMap((id) => {
          const entry = live(ended, `${clipboardId}/${id}`);
          return entry === undefined ? [] : [[id, decode(entry.bytes)]];
        }),
      );
    },
    async drop(clipboardId) {
      clipboards.delete(clipboardId);
    },
    async takeJoin(itemId, ttl) {
      if (live(joins, itemId) !== undefined) {
        return undefined;
      }
      const token = newJoinToken();
      joins.set(itemId, { token, expiresAt: clock() + ttl });
      return token;
    },
    async keepJoin(itemId, token, ttl) {
      const join = live(joins, itemId);
      if (join?.token !== token) {
        return false;
      }
      join.expiresAt = clock() + ttl;
      return true;
    },
    async endJoin(itemId, token) {
      if (joins.get(itemId)?.token === token) {
        joins.delete(itemId);
      }
    },
  };
}
