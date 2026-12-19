import type { RedisClientType } from 'redis';
import type { ClipboardIndexStore } from '../stores/clipboardIndexes';
import type { Clock } from '../stores/presence';

/*
 * The account and device indexes on Redis (docs/clipboards.md,
 * docs/joining.md). Keys, under a prefix:
 *
 *   <p>:account:<user>    sorted set, clipboard ID → kept until (ms)
 *   <p>:device:<device>   sorted set, clipboard ID → kept until (ms)
 *
 * Each write drops the entries past their time, and keeps the key itself as
 * long as its latest entry. "Now" is the instance's clock.
 */

/**
 * KEYS: index. ARGV: now, id, until, max (empty: no limit). Returns 1 when
 * the ID is in the index afterwards, 0 when the index was full.
 */
const ADD = `
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', ARGV[1])
if not redis.call('ZSCORE', KEYS[1], ARGV[2]) and ARGV[4] ~= '' and
    redis.call('ZCARD', KEYS[1]) >= tonumber(ARGV[4]) then
  return 0
end
redis.call('ZADD', KEYS[1], 'GT', ARGV[3], ARGV[2])
local top = redis.call('ZREVRANGE', KEYS[1], 0, 0, 'WITHSCORES')[2]
redis.call('PEXPIRE', KEYS[1], math.max(1, math.ceil(tonumber(top) - tonumber(ARGV[1]))))
return 1
`;

export function redisClipboardIndexStore(
  redis: RedisClientType,
  options: { prefix?: string; clock?: Clock } = {},
): ClipboardIndexStore {
  const prefix = options.prefix ?? 'clipboard';
  const clock = options.clock ?? Date.now;
  const accountKey = (userId: string) => `${prefix}:account:${userId}`;
  const deviceKey = (deviceId: string) => `${prefix}:device:${deviceId}`;

  async function add(
    key: string,
    id: string,
    until: number,
    max: number | null,
  ): Promise<boolean> {
    const result = await redis.eval(ADD, {
      keys: [key],
      arguments: [
        String(clock()),
        id,
        String(until),
        max === null ? '' : String(max),
      ],
    });
    return result === 1;
  }

  const list = (key: string) => redis.zRangeByScore(key, `(${clock()}`, '+inf');

  return {
    addToAccount: (userId, clipboardId, until, max) =>
      add(accountKey(userId), clipboardId, until, max),
    async removeFromAccount(userId, clipboardId) {
      await redis.zRem(accountKey(userId), clipboardId);
    },
    account: (userId) => list(accountKey(userId)),
    async addToDevice(deviceId, clipboardId, until) {
      await add(deviceKey(deviceId), clipboardId, until, null);
    },
    async removeFromDevice(deviceId, clipboardId) {
      await redis.zRem(deviceKey(deviceId), clipboardId);
    },
    device: (deviceId) => list(deviceKey(deviceId)),
  };
}
