import { fromBinary, toBinary } from '@bufbuild/protobuf';
import {
  ClipboardRecordSchema,
  MemberRecordSchema,
} from '@clipboard/proto-gen';
import { RESP_TYPES, type RedisClientType } from 'redis';
import {
  applyChange,
  type ClipboardStore,
  lifetimeOf,
  type StoredClipboard,
} from '../stores/clipboards';
import type { Clock } from '../stores/presence';

/*
 * Clipboards on Redis (docs/clipboards.md). Keys, under a prefix:
 *
 *   <p>:rec:<id>   ClipboardRecord, binary proto, PX until its lifetime ends
 *   <p>:mem:<id>   hash, member ID → MemberRecord, the same lifetime
 *   <p>:closing    sorted set, clipboard ID → close time (ms), open ones only
 *
 * A write is a compare-and-set on the record's bytes, which change on every
 * write (updated_at moves forward), and writes the record, the members that
 * changed and the index in one script. Reads take the record and its members
 * in one transaction, so they always match, and treat a record past its
 * lifetime as gone, on the instance's clock, as Redis soon will.
 */

/** KEYS: record, closing. ARGV: bytes, px, close time (empty: closed), id. */
const CREATE = `
if not redis.call('SET', KEYS[1], ARGV[1], 'NX', 'PX', ARGV[2]) then return 0 end
if ARGV[3] ~= '' then redis.call('ZADD', KEYS[2], ARGV[3], ARGV[4]) end
return 1
`;

/**
 * KEYS: record, members, closing. ARGV: old bytes, new bytes, px, close time
 * (empty: closed, leave the index), id, the number of members to write, then
 * each one's ID and bytes, then the IDs of the members to delete. Returns 1
 * when written, 0 when the record changed meanwhile, -1 when it's gone.
 */
const UPDATE = `
local current = redis.call('GET', KEYS[1])
if not current then return -1 end
if current ~= ARGV[1] then return 0 end
redis.call('SET', KEYS[1], ARGV[2], 'PX', ARGV[3])
local put = tonumber(ARGV[6])
local i = 7
for _ = 1, put do
  redis.call('HSET', KEYS[2], ARGV[i], ARGV[i + 1])
  i = i + 2
end
while i <= #ARGV do
  redis.call('HDEL', KEYS[2], ARGV[i])
  i = i + 1
end
redis.call('PEXPIRE', KEYS[2], ARGV[3])
if ARGV[4] == '' then
  redis.call('ZREM', KEYS[3], ARGV[5])
else
  redis.call('ZADD', KEYS[3], ARGV[4], ARGV[5])
end
return 1
`;

/** How often a compare-and-set is tried before giving up. */
const UPDATE_TRIES = 16;

/**
 * A copy of a Redis reply as a plain Uint8Array: decoding a Buffer would give
 * the record's bytes fields as Buffers too.
 */
const plain = (bytes: Buffer) => new Uint8Array(bytes);

export function redisClipboardStore(
  redis: RedisClientType,
  options: { graceMs: number; prefix?: string; clock?: Clock },
): ClipboardStore {
  const prefix = options.prefix ?? 'clipboard';
  const clock = options.clock ?? Date.now;
  // Reads that return the records' bytes as Buffers, not strings.
  const binary = redis.withTypeMapping({ [RESP_TYPES.BLOB_STRING]: Buffer });
  const recordKey = (id: string) => `${prefix}:rec:${id}`;
  const membersKey = (id: string) => `${prefix}:mem:${id}`;
  const closingKey = `${prefix}:closing`;

  function decode(
    bytes: Buffer | null,
    members: Record<string, Buffer> | null,
  ): StoredClipboard | undefined {
    if (bytes === null) {
      return undefined;
    }
    const record = fromBinary(ClipboardRecordSchema, plain(bytes));
    const now = clock();
    if (lifetimeOf(record, options.graceMs, now).expiresAt <= now) {
      return undefined;
    }
    return {
      record,
      members: Object.values(members ?? {}).map((m) =>
        fromBinary(MemberRecordSchema, plain(m)),
      ),
    };
  }

  /** The stored bytes and the clipboard, read together. */
  async function read(
    id: string,
  ): Promise<{ bytes: Buffer; clipboard: StoredClipboard } | undefined> {
    const [record, members] = (await binary
      .multi()
      .get(recordKey(id))
      .hGetAll(membersKey(id))
      .exec()) as unknown as [Buffer | null, Record<string, Buffer>];
    const clipboard = decode(record, members);
    return clipboard && { bytes: record!, clipboard };
  }

  const ttl = (expiresAt: number, now: number) =>
    String(Math.max(1, Math.ceil(expiresAt - now)));

  return {
    async create(record) {
      const now = clock();
      const { expiresAt, closeAt } = lifetimeOf(record, options.graceMs, now);
      const result = await redis.eval(CREATE, {
        keys: [recordKey(record.id), closingKey],
        arguments: [
          Buffer.from(toBinary(ClipboardRecordSchema, record)),
          ttl(expiresAt, now),
          closeAt === undefined ? '' : String(closeAt),
          record.id,
        ],
      });
      return result === 1;
    },

    async get(id) {
      return (await read(id))?.clipboard;
    },

    async getMany(ids) {
      const unique = [...new Set(ids)];
      const found = new Map<string, StoredClipboard>();
      if (unique.length === 0) {
        return found;
      }
      const multi = binary.multi();
      for (const id of unique) {
        multi.get(recordKey(id)).hGetAll(membersKey(id));
      }
      const replies = (await multi.exec()) as unknown as (
        Buffer | Record<string, Buffer> | null
      )[];
      unique.forEach((id, i) => {
        const clipboard = decode(
          replies[2 * i] as Buffer | null,
          replies[2 * i + 1] as Record<string, Buffer>,
        );
        if (clipboard !== undefined) {
          found.set(id, clipboard);
        }
      });
      return found;
    },

    async update(id, change) {
      for (let i = 0; i < UPDATE_TRIES; i++) {
        const current = await read(id);
        if (current === undefined) {
          return undefined;
        }
        const now = clock();
        const { after, diff, result } = applyChange(
          current.clipboard,
          change,
          now,
        );
        if (diff === undefined) {
          return { clipboard: after, result };
        }
        const { expiresAt, closeAt } = lifetimeOf(
          diff.record,
          options.graceMs,
          now,
        );
        const args: (string | Buffer)[] = [
          current.bytes,
          Buffer.from(toBinary(ClipboardRecordSchema, diff.record)),
          ttl(expiresAt, now),
          closeAt === undefined ? '' : String(closeAt),
          id,
          String(diff.put.length),
        ];
        for (const m of diff.put) {
          args.push(m.id, Buffer.from(toBinary(MemberRecordSchema, m)));
        }
        args.push(...diff.removed);
        const written = await redis.eval(UPDATE, {
          keys: [recordKey(id), membersKey(id), closingKey],
          arguments: args,
        });
        if (written === 1) {
          return { clipboard: after, result };
        }
        if (written === -1) {
          return undefined;
        }
      }
      throw new Error('Clipboard kept changing');
    },

    async due(now, limit) {
      return redis.zRangeByScore(closingKey, '-inf', now, {
        LIMIT: { offset: 0, count: limit },
      });
    },

    async unindex(id) {
      await redis.zRem(closingKey, id);
    },
  };
}
