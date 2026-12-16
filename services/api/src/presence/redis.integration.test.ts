import type { RedisClientType } from 'redis';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { connectRedis } from '../redis';
import { TEST_REDIS_URL, uniqueName } from '../testing/integration';
import {
  describePresenceStore,
  presenceRecord,
  TTL,
} from '../testing/presenceStoreContract';
import { redisPresenceStore } from './redis';

let redis: RedisClientType;
beforeAll(async () => {
  redis = await connectRedis(TEST_REDIS_URL);
});
afterAll(async () => {
  await redis.close();
});

describePresenceStore('Redis', async (clock) => ({
  presence: redisPresenceStore(redis, {
    prefix: uniqueName('presence'),
    clock,
  }),
  close: async () => {},
}));

test('a rename racing refreshes loses neither', async () => {
  const presence = redisPresenceStore(redis, {
    prefix: uniqueName('presence'),
  });
  const record = presenceRecord({
    streamId: 's1',
    deviceId: 'd1',
    ipGroup: '203.0.113.7',
    createdAt: Date.now(),
  });
  await presence.open(record, 10);
  const later = Date.now() + 5;
  await new Promise((resolve) => setTimeout(resolve, 10));
  await Promise.all([
    ...Array.from({ length: 10 }, () => presence.refresh('s1', TTL)),
    presence.update('s1', (r) => {
      r.info!.name = 'Kiwi';
    }),
  ]);
  const final = await presence.get('s1');
  expect(final?.info?.name).toBe('Kiwi');
  expect(Number(final!.expiresAt!.seconds) * 1000).toBeGreaterThanOrEqual(
    Math.floor((later + TTL) / 1000) * 1000,
  );
});

test('the record and its indexes expire in Redis too', async () => {
  const prefix = uniqueName('presence');
  const presence = redisPresenceStore(redis, { prefix });
  const record = presenceRecord({
    streamId: 's1',
    deviceId: 'd1',
    ipGroup: 'ip1',
    createdAt: Date.now(),
  });
  await presence.open(record, 10);
  for (const key of [
    `${prefix}:stream:s1`,
    `${prefix}:ip:ip1`,
    `${prefix}:ip-opened:ip1`,
    `${prefix}:device:d1`,
  ]) {
    const ttl = await redis.pTTL(key);
    expect(ttl).toBeGreaterThan(TTL - 5_000);
    expect(ttl).toBeLessThanOrEqual(TTL);
  }
});
