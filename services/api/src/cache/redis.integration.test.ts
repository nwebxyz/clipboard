import { fromBinary } from '@bufbuild/protobuf';
import { Tier, UserSchema } from '@clipboard/proto-gen';
import { RESP_TYPES, type RedisClientType } from 'redis';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { memoryDatabase } from '../db/memory';
import { log } from '../log';
import { connectRedis, connectRedisInBackground } from '../redis';
import { TEST_REDIS_URL, uniqueName } from '../testing/integration';
import { cachedUser, describeUserCache } from '../testing/userCacheContract';
import { redisUserCache } from './redis';
import { cachedUserStore } from './users';

const TTL = 5 * 60_000;

let redis: RedisClientType;
beforeAll(async () => {
  redis = await connectRedis(TEST_REDIS_URL);
});
afterAll(async () => {
  await redis.close();
});

describeUserCache('Redis', async () => ({
  cache: redisUserCache(redis, { prefix: uniqueName('cache') }),
  close: async () => {},
}));

test('a copy is a binary User under <prefix>:user:<id>, expiring with its TTL', async () => {
  const prefix = uniqueName('cache');
  const cache = redisUserCache(redis, { prefix });
  const user = cachedUser('u1', Tier.PAID);
  await cache.set(user, TTL);
  const key = `${prefix}:user:u1`;
  const bytes = (await redis
    .withTypeMapping({ [RESP_TYPES.BLOB_STRING]: Buffer })
    .get(key)) as Buffer | null;
  expect(fromBinary(UserSchema, bytes!)).toEqual(user);
  const ttl = await redis.pTTL(key);
  expect(ttl).toBeGreaterThan(TTL - 5_000);
  expect(ttl).toBeLessThanOrEqual(TTL);
});

test('a copy that is not a User fails to read (the wrapper reads the database)', async () => {
  const prefix = uniqueName('cache');
  const cache = redisUserCache(redis, { prefix });
  await redis.set(`${prefix}:user:u1`, Buffer.from([0xff, 0xff, 0xff]));
  await expect(cache.get('u1')).rejects.toThrow();
});

test('a cache Redis that cannot be reached: the database answers at once', async () => {
  vi.spyOn(log, 'error').mockImplementation(() => {});
  // Nothing listens on port 1: the client keeps trying in the background.
  const down = connectRedisInBackground('redis://127.0.0.1:1');
  try {
    const users = cachedUserStore(
      memoryDatabase().users,
      redisUserCache(down),
      { ttl: TTL },
    );
    const started = Date.now();
    expect((await users.getOrCreate('u1', Tier.FREE)).id).toBe('u1');
    expect((await users.getOrCreate('u1', Tier.FREE)).id).toBe('u1');
    expect(Date.now() - started).toBeLessThan(1_000);
  } finally {
    down.destroy();
    vi.restoreAllMocks();
  }
});

test('a cache Redis connected in the background serves once it is up', async () => {
  const later = connectRedisInBackground(TEST_REDIS_URL);
  try {
    await vi.waitFor(() => expect(later.isReady).toBe(true));
    const cache = redisUserCache(later, { prefix: uniqueName('cache') });
    const user = cachedUser('u1');
    await cache.set(user, TTL);
    expect(await cache.get('u1')).toEqual(user);
  } finally {
    await later.close();
  }
});
