import { fromBinary } from '@bufbuild/protobuf';
import { DeviceRecordSchema, Tier, UserSchema } from '@clipboard/proto-gen';
import { RESP_TYPES, type RedisClientType } from 'redis';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { memoryDatabase } from '../db/memory';
import { log } from '../log';
import { openDatabase } from '../db/open';
import { connectRedis, connectRedisInBackground } from '../redis';
import { describeDeviceStore } from '../testing/deviceStoreContract';
import {
  freshPostgres,
  TEST_REDIS_URL,
  uniqueName,
} from '../testing/integration';
import {
  cachedUser,
  describeRecordCache,
  deviceSample,
  userSample,
} from '../testing/recordCacheContract';
import { cachedDeviceStore } from './devices';
import { redisDeviceCache, redisUserCache } from './redis';
import { cachedUserStore } from './users';

const TTL = 5 * 60_000;

let redis: RedisClientType;
beforeAll(async () => {
  redis = await connectRedis(TEST_REDIS_URL);
});
afterAll(async () => {
  await redis.close();
});

describeRecordCache('users on Redis', userSample, async () => ({
  cache: redisUserCache(redis, { prefix: uniqueName('cache') }),
  close: async () => {},
}));

describeRecordCache('devices on Redis', deviceSample, async () => ({
  cache: redisDeviceCache(redis, { prefix: uniqueName('cache') }),
  close: async () => {},
}));

// Caching changes nothing a DeviceStore does, on a real database either.
describeDeviceStore(
  'PostgreSQL, behind the device cache on Redis',
  async () => {
    const fresh = await freshPostgres();
    const db = await openDatabase({ driver: 'postgres', url: fresh.url });
    return {
      devices: cachedDeviceStore(
        db.devices,
        redisDeviceCache(redis, { prefix: uniqueName('cache') }),
        { ttl: TTL },
      ),
      users: db.users,
      close: async () => {
        await db.close();
        await fresh.drop();
      },
    };
  },
);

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

test('a device copy is a binary DeviceRecord under <prefix>:device:<id>', async () => {
  const prefix = uniqueName('cache');
  const cache = redisDeviceCache(redis, { prefix });
  const record = deviceSample('d1', 1);
  await cache.set(record, TTL);
  const key = `${prefix}:device:d1`;
  const bytes = (await redis
    .withTypeMapping({ [RESP_TYPES.BLOB_STRING]: Buffer })
    .get(key)) as Buffer | null;
  expect(fromBinary(DeviceRecordSchema, new Uint8Array(bytes!))).toEqual(
    record,
  );
  expect(await redis.pTTL(key)).toBeGreaterThan(TTL - 5_000);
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
