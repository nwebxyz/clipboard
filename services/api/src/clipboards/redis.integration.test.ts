import type { RedisClientType } from 'redis';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { connectRedis } from '../redis';
import { describeClipboardIndexStore } from '../testing/clipboardIndexStoreContract';
import { clipboardRecord, memberRecord } from '../testing/clipboardFixtures';
import {
  describeClipboardStore,
  GRACE,
} from '../testing/clipboardStoreContract';
import { describeCodeStore } from '../testing/codeStoreContract';
import { TEST_REDIS_URL, uniqueName } from '../testing/integration';
import { describeSeenIndex } from '../testing/seenIndexContract';
import { redisCodeStore } from './codes';
import { redisClipboardIndexStore } from './indexes';
import { redisOpenInviteStore } from './invites';
import { redisClipboardStore } from './redis';

let redis: RedisClientType;
beforeAll(async () => {
  redis = await connectRedis(TEST_REDIS_URL);
});
afterAll(async () => {
  await redis.close();
});

const done = async () => {};

describeClipboardStore('Redis', async (clock) => ({
  store: redisClipboardStore(redis, {
    graceMs: GRACE,
    prefix: uniqueName('clip'),
    clock,
  }),
  close: done,
}));

describeCodeStore('Redis', async () => ({
  codes: redisCodeStore(redis, { prefix: uniqueName('clip') }),
  close: done,
}));

describeClipboardIndexStore('Redis', async (clock) => ({
  indexes: redisClipboardIndexStore(redis, {
    prefix: uniqueName('clip'),
    clock,
  }),
  close: done,
}));

describeSeenIndex(
  'OpenInviteStore: Redis',
  (n) => ({ clipboardId: `c${n}`, memberId: `m${n}`, deviceId: `d${n}` }),
  async () => ({
    index: redisOpenInviteStore(redis, { prefix: uniqueName('clip') }),
    close: done,
  }),
);

test('a clipboard record and its members expire together, on Redis’ own clock', async () => {
  const prefix = uniqueName('clip');
  const store = redisClipboardStore(redis, { graceMs: GRACE, prefix });
  const now = Date.now();
  const record = clipboardRecord({ id: 'c1', now, idleMs: 1000 });
  await store.create(record);
  await store.update('c1', (c) => {
    c.members.push(memberRecord({ id: 'm1', clipboardId: 'c1', now }));
  });
  const ttls = await Promise.all([
    redis.pTTL(`${prefix}:rec:c1`),
    redis.pTTL(`${prefix}:mem:c1`),
  ]);
  for (const ttl of ttls) {
    expect(ttl).toBeGreaterThan(GRACE);
    expect(ttl).toBeLessThanOrEqual(GRACE + 1000);
  }
  expect(await redis.zScore(`${prefix}:closing`, 'c1')).toBe(now + 1000);
});

test('index keys expire with their latest entry', async () => {
  const prefix = uniqueName('clip');
  const indexes = redisClipboardIndexStore(redis, { prefix });
  const now = Date.now();
  await indexes.addToAccount('u1', 'a', now + 5000, null);
  await indexes.addToDevice('d1', 'a', now + 3000);
  const account = await redis.pTTL(`${prefix}:account:u1`);
  const device = await redis.pTTL(`${prefix}:device:d1`);
  expect(account).toBeGreaterThan(4000);
  expect(account).toBeLessThanOrEqual(5000);
  expect(device).toBeGreaterThan(2000);
  expect(device).toBeLessThanOrEqual(3000);
});
