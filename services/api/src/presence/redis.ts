import { fromBinary, toBinary } from '@bufbuild/protobuf';
import { timestampFromMs, timestampMs } from '@bufbuild/protobuf/wkt';
import {
  type PresenceRecord,
  PresenceRecordSchema,
} from '@clipboard/proto-gen';
import { RESP_TYPES, type RedisClientType } from 'redis';
import type { Clock, PresenceStore } from '../stores/presence';

/*
 * Presence on Redis (docs/devices.md). Keys, under a prefix:
 *
 *   <p>:stream:<stream>      PresenceRecord, binary proto, PX until expires_at
 *   <p>:ip:<ipGroup>         sorted set, stream ID → expires_at (ms): the cap
 *   <p>:ip-opened:<ipGroup>  sorted set, stream ID → created_at (ms): nearby order
 *   <p>:device:<device>      sorted set, stream ID → expires_at (ms): lookups
 *
 * Index entries leave with their records: each script that writes drops the
 * entries that expired, and each index key itself expires with its latest
 * entry. "Now" is the instance's clock, the one the records' times use.
 */

/** Drops expired entries, then keeps each index key as long as its latest entry. */
const TIDY = `
local function tidy(ip, opened, device, now)
  local expired = redis.call('ZRANGEBYSCORE', ip, '-inf', now)
  for i = 1, #expired, 500 do
    local chunk = { unpack(expired, i, math.min(i + 499, #expired)) }
    redis.call('ZREM', ip, unpack(chunk))
    redis.call('ZREM', opened, unpack(chunk))
  end
  redis.call('ZREMRANGEBYSCORE', device, '-inf', now)
  local top = redis.call('ZREVRANGE', ip, 0, 0, 'WITHSCORES')[2]
  if top and tonumber(top) > tonumber(now) then
    local ms = math.ceil(tonumber(top) - tonumber(now))
    redis.call('PEXPIRE', ip, ms)
    redis.call('PEXPIRE', opened, ms)
  end
  top = redis.call('ZREVRANGE', device, 0, 0, 'WITHSCORES')[2]
  if top and tonumber(top) > tonumber(now) then
    redis.call('PEXPIRE', device, math.ceil(tonumber(top) - tonumber(now)))
  end
end
`;

/** KEYS: record, ip, opened, device. ARGV: now, bytes, px, expires, created, max, id. */
const OPEN = `${TIDY}
tidy(KEYS[2], KEYS[3], KEYS[4], ARGV[1])
if redis.call('ZCARD', KEYS[2]) >= tonumber(ARGV[6]) then return 0 end
redis.call('SET', KEYS[1], ARGV[2], 'PX', ARGV[3])
redis.call('ZADD', KEYS[2], ARGV[4], ARGV[7])
redis.call('ZADD', KEYS[3], ARGV[5], ARGV[7])
redis.call('ZADD', KEYS[4], ARGV[4], ARGV[7])
tidy(KEYS[2], KEYS[3], KEYS[4], ARGV[1])
return 1
`;

/**
 * Compare-and-set. KEYS: record, ip, opened, device. ARGV: old bytes, new
 * bytes, now, id, then px and expires to refresh, or nothing to keep the TTL.
 * Returns 1 when written, 0 when the record changed meanwhile, -1 when gone.
 */
const SWAP = `${TIDY}
local current = redis.call('GET', KEYS[1])
if not current then return -1 end
if current ~= ARGV[1] then return 0 end
if ARGV[5] then
  redis.call('SET', KEYS[1], ARGV[2], 'PX', ARGV[5])
  redis.call('ZADD', KEYS[2], 'XX', ARGV[6], ARGV[4])
  redis.call('ZADD', KEYS[4], 'XX', ARGV[6], ARGV[4])
  tidy(KEYS[2], KEYS[3], KEYS[4], ARGV[3])
else
  redis.call('SET', KEYS[1], ARGV[2], 'KEEPTTL')
end
return 1
`;

/** KEYS: record, ip, opened, device. ARGV: id. */
const REMOVE = `
redis.call('DEL', KEYS[1])
redis.call('ZREM', KEYS[2], ARGV[1])
redis.call('ZREM', KEYS[3], ARGV[1])
redis.call('ZREM', KEYS[4], ARGV[1])
return 1
`;

/** How often a compare-and-set is tried before giving up. */
const SWAP_TRIES = 16;

export function redisPresenceStore(
  redis: RedisClientType,
  options: { prefix?: string; clock?: Clock } = {},
): PresenceStore {
  const prefix = options.prefix ?? 'presence';
  const clock = options.clock ?? Date.now;
  // Reads that return the records' bytes as Buffers, not strings.
  const binary = redis.withTypeMapping({ [RESP_TYPES.BLOB_STRING]: Buffer });

  const streamKey = (id: string) => `${prefix}:stream:${id}`;
  const keysOf = (record: PresenceRecord) => [
    streamKey(record.streamId),
    `${prefix}:ip:${record.publicIp}`,
    `${prefix}:ip-opened:${record.publicIp}`,
    `${prefix}:device:${record.deviceId}`,
  ];
  const encode = (record: PresenceRecord) =>
    Buffer.from(toBinary(PresenceRecordSchema, record));
  const decode = (bytes: Buffer) => fromBinary(PresenceRecordSchema, bytes);
  const live = (record: PresenceRecord, now = clock()) =>
    record.expiresAt !== undefined && timestampMs(record.expiresAt) > now;

  /** The stored bytes and record, if it's live. */
  async function read(
    streamId: string,
  ): Promise<{ bytes: Buffer; record: PresenceRecord } | undefined> {
    const bytes = (await binary.get(streamKey(streamId))) as Buffer | null;
    if (bytes === null) {
      return undefined;
    }
    const record = decode(bytes);
    return live(record) ? { bytes, record } : undefined;
  }

  async function readMany(ids: readonly string[]): Promise<PresenceRecord[]> {
    if (ids.length === 0) {
      return [];
    }
    const values = (await binary.mGet(ids.map(streamKey))) as (Buffer | null)[];
    const now = clock();
    return values
      .filter((v): v is Buffer => v !== null)
      .map(decode)
      .filter((r) => live(r, now));
  }

  async function swap(
    streamId: string,
    change: (record: PresenceRecord, now: number) => void,
    refreshTtl?: number,
  ): Promise<PresenceRecord | undefined> {
    for (let i = 0; i < SWAP_TRIES; i++) {
      const current = await read(streamId);
      if (current === undefined) {
        return undefined;
      }
      const now = clock();
      const next = decode(current.bytes);
      change(next, now);
      const args = [current.bytes, encode(next), String(now), streamId];
      if (refreshTtl !== undefined) {
        args.push(String(refreshTtl), String(timestampMs(next.expiresAt!)));
      }
      const result = await redis.eval(SWAP, {
        keys: keysOf(current.record),
        arguments: args,
      });
      if (result === 1) {
        return next;
      }
      if (result === -1) {
        return undefined;
      }
    }
    throw new Error('Presence record kept changing');
  }

  return {
    async open(record, maxPerIp) {
      const now = clock();
      const expires = timestampMs(record.expiresAt!);
      const result = await redis.eval(OPEN, {
        keys: keysOf(record),
        arguments: [
          String(now),
          encode(record),
          String(Math.max(1, expires - now)),
          String(expires),
          String(timestampMs(record.createdAt!)),
          String(maxPerIp),
          record.streamId,
        ],
      });
      return result === 1 ? 'opened' : 'limit';
    },

    refresh(streamId, ttlMs) {
      return swap(
        streamId,
        (record, now) => {
          record.expiresAt = timestampFromMs(now + ttlMs);
          record.updatedAt = timestampFromMs(now);
        },
        ttlMs,
      );
    },

    update(streamId, change) {
      return swap(streamId, (record) => change(record));
    },

    async remove(streamId) {
      const bytes = (await binary.get(streamKey(streamId))) as Buffer | null;
      if (bytes === null) {
        return undefined;
      }
      const record = decode(bytes);
      await redis.eval(REMOVE, {
        keys: keysOf(record),
        arguments: [streamId],
      });
      return live(record) ? record : undefined;
    },

    async get(streamId) {
      return (await read(streamId))?.record;
    },

    async listIp(ipGroup, cursor, count) {
      const ids = await redis.zRange(
        `${prefix}:ip-opened:${ipGroup}`,
        '+inf',
        '-inf',
        { BY: 'SCORE', REV: true, LIMIT: { offset: cursor, count } },
      );
      const byId = new Map(
        (await readMany(ids)).map((r) => [r.streamId, r] as const),
      );
      return {
        records: ids.flatMap((id) => byId.get(id) ?? []),
        ...(ids.length === count ? { next: cursor + count } : {}),
      };
    },

    async listDevice(deviceId) {
      const ids = await redis.zRangeByScore(
        `${prefix}:device:${deviceId}`,
        `(${clock()}`,
        '+inf',
      );
      return readMany(ids);
    },

    async onlineDevices(deviceIds) {
      if (deviceIds.length === 0) {
        return new Set();
      }
      const min = `(${clock()}`;
      const pipeline = redis.multi();
      for (const id of deviceIds) {
        pipeline.zCount(`${prefix}:device:${id}`, min, '+inf');
      }
      const counts = (await pipeline.execAsPipeline()) as unknown as number[];
      return new Set(deviceIds.filter((_, i) => (counts[i] ?? 0) > 0));
    },

    async liveStreams(streamIds) {
      const ids = [...new Set(streamIds)].filter((id) => id !== '');
      return new Set((await readMany(ids)).map((r) => r.streamId));
    },
  };
}
