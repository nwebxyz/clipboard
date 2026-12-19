import type { RedisClientType } from 'redis';
import type { BlobExpiryStore } from '../stores/blobExpiry';

/*
 * The blob expiry index on Redis (docs/items.md). Keys, under a prefix:
 *
 *   <p>:expiry    sorted set, storage key → when to delete it (ms); no TTL
 *   <p>:listing   taken by the instance doing the last pass by age, for its TTL
 */

/** KEYS: the index. ARGV: the latest time an entry may have, then the storage keys. */
const REMOVE = `
for i = 2, #ARGV do
  local at = redis.call('ZSCORE', KEYS[1], ARGV[i])
  if at and tonumber(at) <= tonumber(ARGV[1]) then
    redis.call('ZREM', KEYS[1], ARGV[i])
  end
end
return 1
`;

export function redisBlobExpiryStore(
  redis: RedisClientType,
  options: { prefix?: string } = {},
): BlobExpiryStore {
  const prefix = options.prefix ?? 'blob';
  const index = `${prefix}:expiry`;
  const entries = (keys: readonly string[], score: number) =>
    keys.map((value) => ({ score, value }));
  return {
    async set(keys, dueAt) {
      if (keys.length > 0) {
        await redis.zAdd(index, entries(keys, dueAt));
      }
    },
    async add(keys, dueAt) {
      if (keys.length > 0) {
        await redis.zAdd(index, entries(keys, dueAt), { condition: 'NX' });
      }
    },
    async due(now, limit) {
      return redis.zRangeByScore(index, '-inf', now, {
        LIMIT: { offset: 0, count: limit },
      });
    },
    async remove(keys, by) {
      if (keys.length > 0) {
        await redis.eval(REMOVE, {
          keys: [index],
          arguments: [String(by), ...keys],
        });
      }
    },
    async takeListing(ttl) {
      const taken = await redis.set(`${prefix}:listing`, '1', {
        condition: 'NX',
        expiration: { type: 'PX', value: ttl },
      });
      return taken !== null;
    },
  };
}
