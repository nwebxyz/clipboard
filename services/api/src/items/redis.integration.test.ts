import { Item_State } from '@clipboard/proto-gen';
import type { RedisClientType } from 'redis';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { connectRedis } from '../redis';
import { describeBlobExpiryStore } from '../testing/blobExpiryStoreContract';
import { TEST_REDIS_URL, uniqueName } from '../testing/integration';
import { itemRecord } from '../testing/itemFixtures';
import { describeItemStore, ENDED_MS } from '../testing/itemStoreContract';
import { describeSeenIndex } from '../testing/seenIndexContract';
import { redisBlobExpiryStore } from './expiry';
import { redisItemStore } from './redis';
import { redisOpenUploadStore } from './uploads';

let redis: RedisClientType;
beforeAll(async () => {
  redis = await connectRedis(TEST_REDIS_URL);
});
afterAll(async () => {
  await redis.close();
});

const done = async () => {};

describeItemStore('Redis', async (clock) => ({
  items: redisItemStore(redis, {
    endedMs: ENDED_MS,
    prefix: uniqueName('item'),
    clock,
  }),
  close: done,
}));

describeSeenIndex(
  'OpenUploadStore: Redis',
  (n) => ({ clipboardId: `c${n}`, itemId: `i${n}` }),
  async () => ({
    index: redisOpenUploadStore(redis, { prefix: uniqueName('item') }),
    close: done,
  }),
);

describeBlobExpiryStore('Redis', async () => ({
  blobs: redisBlobExpiryStore(redis, { prefix: uniqueName('blob') }),
  close: done,
}));

test('what Redis holds for items expires by itself; the blob index never does', async () => {
  const prefix = uniqueName('item');
  const items = redisItemStore(redis, { endedMs: 60_000, prefix });
  const blobs = redisBlobExpiryStore(redis, { prefix });
  const now = Date.now();
  const limits = { live: 10, ever: 10 };
  for (const id of ['a', 'b']) {
    const record = itemRecord({ id, clipboardId: 'c1', now });
    await items.create(record, limits, now + 5000);
    await blobs.set([record.storageKey], now + 1000);
  }
  await items.end('c1', 'b', Item_State.UPLOADING, Item_State.CANCELLED);
  const ttl = (key: string) => redis.pTTL(`${prefix}:${key}`);
  for (const key of ['in:c1', 'counts:c1', 'clipboard:a', 'clipboard:b']) {
    expect(await ttl(key), key).toBeGreaterThan(3000);
    expect(await ttl(key), key).toBeLessThanOrEqual(5000);
  }
  expect(await ttl('ended:c1:b')).toBeGreaterThan(50_000);
  expect(await ttl('ended:c1:b')).toBeLessThanOrEqual(60_000);
  expect(await ttl('expiry')).toBe(-1);
});
