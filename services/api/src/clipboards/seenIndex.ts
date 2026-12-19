import type { RedisClientType } from 'redis';
import type { EntryKeys, SeenIndex } from '../stores/seenIndex';

/**
 * A SeenIndex on Redis: one sorted set, entry → last confirmed online (ms).
 * It has no TTL: every entry comes due within PRESENCE_TTL / 2, and the close
 * sweep then confirms it again or removes it, so none stays behind.
 */
export function redisSeenIndex<T>(
  redis: RedisClientType,
  key: string,
  keys: EntryKeys<T>,
): SeenIndex<T> {
  return {
    async add(entry, seenAt) {
      await redis.zAdd(key, { score: seenAt, value: keys.toKey(entry) });
    },
    async due(before, limit, skip = 0) {
      const found = await redis.zRangeByScore(key, '-inf', before, {
        LIMIT: { offset: skip, count: limit },
      });
      return found.flatMap((k) => keys.fromKey(k) ?? []);
    },
    async seen(entry, seenAt) {
      await redis.zAdd(
        key,
        { score: seenAt, value: keys.toKey(entry) },
        { condition: 'XX' },
      );
    },
    async remove(entry) {
      await redis.zRem(key, keys.toKey(entry));
    },
  };
}
