import { fromBinary, toBinary } from '@bufbuild/protobuf';
import { type ItemRecord, ItemRecordSchema } from '@clipboard/proto-gen';
import { RESP_TYPES, type RedisClientType } from 'redis';
import {
  applyItemChange,
  byAge,
  endedRecord,
  type ItemStore,
  newJoinToken,
  uploaderKey,
} from '../stores/items';
import type { Clock } from '../stores/presence';

/*
 * Items on Redis (docs/items.md). Keys, under a prefix:
 *
 *   <p>:in:<clipboard>            hash, item ID → ItemRecord, live items only
 *   <p>:counts:<clipboard>        hash, "live:<uploader>" and "ever:<uploader>"
 *   <p>:clipboard:<item>          the clipboard ID
 *   <p>:ended:<clipboard>:<item>  ItemRecord of an item that ended, for PRESENCE_TTL
 *   <p>:join:<item>               the token of the call joining its parts
 *
 * The first three last until the time `create` is given (the clipboard's
 * latest close + PRESENCE_TTL); the first two go sooner when it closes. Writes
 * are compare-and-sets on the record's bytes, each in one script with the
 * counts it changes.
 */

/** KEYS: items, counts, clipboard. ARGV: item ID, bytes, uploader, live max, ever max, px, clipboard ID. */
const CREATE = `
local live = tonumber(redis.call('HGET', KEYS[2], 'live:' .. ARGV[3]) or '0')
local ever = tonumber(redis.call('HGET', KEYS[2], 'ever:' .. ARGV[3]) or '0')
if live >= tonumber(ARGV[4]) or ever >= tonumber(ARGV[5]) then return 0 end
redis.call('HSET', KEYS[1], ARGV[1], ARGV[2])
redis.call('HINCRBY', KEYS[2], 'live:' .. ARGV[3], 1)
redis.call('HINCRBY', KEYS[2], 'ever:' .. ARGV[3], 1)
redis.call('PEXPIRE', KEYS[1], ARGV[6])
redis.call('PEXPIRE', KEYS[2], ARGV[6])
redis.call('SET', KEYS[3], ARGV[7], 'PX', ARGV[6])
return 1
`;

/** KEYS: items. ARGV: item ID, old bytes, new bytes. 1 written, 0 changed meanwhile, -1 gone. */
const UPDATE = `
local current = redis.call('HGET', KEYS[1], ARGV[1])
if not current then return -1 end
if current ~= ARGV[2] then return 0 end
redis.call('HSET', KEYS[1], ARGV[1], ARGV[3])
return 1
`;

/** KEYS: items, counts, ended. ARGV: item ID, old bytes, ended bytes, uploader, px. The same answers. */
const END = `
local current = redis.call('HGET', KEYS[1], ARGV[1])
if not current then return -1 end
if current ~= ARGV[2] then return 0 end
redis.call('HDEL', KEYS[1], ARGV[1])
redis.call('HINCRBY', KEYS[2], 'live:' .. ARGV[4], -1)
redis.call('SET', KEYS[3], ARGV[3], 'PX', ARGV[5])
return 1
`;

/** KEYS: join. ARGV: token, px (empty: give it up). 1 when the token still has it. */
const JOIN = `
if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end
if ARGV[2] == '' then
  redis.call('DEL', KEYS[1])
else
  redis.call('PEXPIRE', KEYS[1], ARGV[2])
end
return 1
`;

/** How often a compare-and-set is tried before giving up. */
const UPDATE_TRIES = 16;

/** A copy of a Redis reply as a plain Uint8Array, so the record's bytes fields aren't Buffers. */
const decode = (bytes: Buffer): ItemRecord =>
  fromBinary(ItemRecordSchema, new Uint8Array(bytes));
const encode = (record: ItemRecord): Buffer =>
  Buffer.from(toBinary(ItemRecordSchema, record));

export function redisItemStore(
  redis: RedisClientType,
  options: { endedMs: number; prefix?: string; clock?: Clock },
): ItemStore {
  const prefix = options.prefix ?? 'item';
  const clock = options.clock ?? Date.now;
  const binary = redis.withTypeMapping({ [RESP_TYPES.BLOB_STRING]: Buffer });
  const itemsKey = (clipboardId: string) => `${prefix}:in:${clipboardId}`;
  const countsKey = (clipboardId: string) => `${prefix}:counts:${clipboardId}`;
  const clipboardKey = (itemId: string) => `${prefix}:clipboard:${itemId}`;
  const endedKey = (clipboardId: string, itemId: string) =>
    `${prefix}:ended:${clipboardId}:${itemId}`;
  const joinKey = (itemId: string) => `${prefix}:join:${itemId}`;

  const read = async (clipboardId: string, itemId: string) =>
    (await binary.hGet(
      itemsKey(clipboardId),
      itemId,
    )) as unknown as Buffer | null;

  /** `write` the change to the item until no other write gets in between. */
  async function retrying<T>(
    clipboardId: string,
    itemId: string,
    write: (bytes: Buffer) => Promise<{ answer: unknown; done: T }>,
  ): Promise<T | undefined> {
    for (let i = 0; i < UPDATE_TRIES; i++) {
      const bytes = await read(clipboardId, itemId);
      if (bytes === null) {
        return undefined;
      }
      const { answer, done } = await write(bytes);
      if (answer === 1) {
        return done;
      }
      if (answer === -1) {
        return undefined;
      }
    }
    throw new Error('Item kept changing');
  }

  const decodeAll = (
    ids: readonly string[],
    replies: readonly (Buffer | null)[],
  ) =>
    new Map(
      ids.flatMap((id, i) => {
        const bytes = replies[i];
        return bytes ? [[id, decode(bytes)]] : [];
      }),
    );

  return {
    async create(record, max, expiresAt) {
      const { id, clipboardId } = record;
      const created = await redis.eval(CREATE, {
        keys: [itemsKey(clipboardId), countsKey(clipboardId), clipboardKey(id)],
        arguments: [
          id,
          encode(record),
          uploaderKey(record.memberId),
          String(max.live),
          String(max.ever),
          String(Math.max(1, Math.ceil(expiresAt - clock()))),
          clipboardId,
        ],
      });
      return created === 1;
    },

    async clipboardOf(itemId) {
      return (await redis.get(clipboardKey(itemId))) ?? undefined;
    },

    async get(clipboardId, itemId) {
      const bytes = await read(clipboardId, itemId);
      return bytes === null ? undefined : decode(bytes);
    },

    async getMany(clipboardId, itemIds) {
      const ids = [...new Set(itemIds)];
      if (ids.length === 0) {
        return new Map();
      }
      return decodeAll(
        ids,
        (await binary.hmGet(
          itemsKey(clipboardId),
          ids,
        )) as unknown as (Buffer | null)[],
      );
    },

    async list(clipboardId) {
      const all = (await binary.hVals(
        itemsKey(clipboardId),
      )) as unknown as Buffer[];
      return all.map(decode).sort(byAge);
    },

    async counts(clipboardId, memberId) {
      const who = uploaderKey(memberId);
      const [live, ever] = await redis.hmGet(countsKey(clipboardId), [
        `live:${who}`,
        `ever:${who}`,
      ]);
      return { live: Number(live ?? 0), ever: Number(ever ?? 0) };
    },

    async update(clipboardId, itemId, change) {
      return retrying(clipboardId, itemId, async (bytes) => {
        const before = decode(bytes);
        const { after, result } = applyItemChange(before, change, clock());
        if (after === undefined) {
          return { answer: 1, done: { record: before, result } };
        }
        const answer = await redis.eval(UPDATE, {
          keys: [itemsKey(clipboardId)],
          arguments: [itemId, bytes, encode(after)],
        });
        return { answer, done: { record: after, result } };
      });
    },

    async end(clipboardId, itemId, from, to) {
      return retrying(clipboardId, itemId, async (bytes) => {
        const before = decode(bytes);
        if (before.state !== from) {
          return { answer: 1, done: undefined };
        }
        const ended = endedRecord(before, to, clock());
        const answer = await redis.eval(END, {
          keys: [
            itemsKey(clipboardId),
            countsKey(clipboardId),
            endedKey(clipboardId, itemId),
          ],
          arguments: [
            itemId,
            bytes,
            encode(ended),
            uploaderKey(before.memberId),
            String(options.endedMs),
          ],
        });
        return { answer, done: { before, ended } };
      });
    },

    async ended(clipboardId, itemIds) {
      const ids = [...new Set(itemIds)];
      if (ids.length === 0) {
        return new Map();
      }
      return decodeAll(
        ids,
        (await binary.mGet(
          ids.map((id) => endedKey(clipboardId, id)),
        )) as unknown as (Buffer | null)[],
      );
    },

    async drop(clipboardId) {
      await redis.del([itemsKey(clipboardId), countsKey(clipboardId)]);
    },

    async takeJoin(itemId, ttl) {
      const token = newJoinToken();
      const taken = await redis.set(joinKey(itemId), token, {
        condition: 'NX',
        expiration: { type: 'PX', value: ttl },
      });
      return taken === null ? undefined : token;
    },

    async keepJoin(itemId, token, ttl) {
      const kept = await redis.eval(JOIN, {
        keys: [joinKey(itemId)],
        arguments: [token, String(ttl)],
      });
      return kept === 1;
    },

    async endJoin(itemId, token) {
      await redis.eval(JOIN, {
        keys: [joinKey(itemId)],
        arguments: [token, ''],
      });
    },
  };
}
