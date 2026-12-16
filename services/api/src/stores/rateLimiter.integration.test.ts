import { GiB } from '@clipboard/config';
import { loadServerConfig } from '@clipboard/config/server';
import type { RedisClientType } from 'redis';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { connectRedis } from '../redis';
import { TEST_REDIS_URL, uniqueName } from '../testing/integration';
import { flexibleRateLimiter } from './rateLimiter';

let redis: RedisClientType;
beforeAll(async () => {
  redis = await connectRedis(TEST_REDIS_URL);
});
afterAll(async () => {
  await redis.close();
});

const { config } = loadServerConfig({
  RATE_LIMIT_PUBLIC_PER_IP: '3/1m',
  RATE_LIMIT_UPLOAD_BYTES_PER_IP: '10GB/1h',
});

test('counts in Redis, under rl:<limit>:<subject> with the window as TTL', async () => {
  const limiter = flexibleRateLimiter(config.rateLimits, { redis });
  const subject = uniqueName('ip');
  const results = [];
  for (let i = 0; i < 4; i++) {
    results.push(await limiter.consume('publicPerIp', subject));
  }
  expect(results).toEqual([true, true, true, false]);
  const key = `rl:publicPerIp:${subject}`;
  expect(await redis.get(key)).toBe('4');
  const ttl = await redis.pTTL(key);
  expect(ttl).toBeGreaterThan(0);
  expect(ttl).toBeLessThanOrEqual(60_000);
});

test('two limiters (two API instances) share the count', async () => {
  const subject = uniqueName('ip');
  const a = flexibleRateLimiter(config.rateLimits, { redis });
  const b = flexibleRateLimiter(config.rateLimits, { redis });
  expect(await a.consume('publicPerIp', subject)).toBe(true);
  expect(await b.consume('publicPerIp', subject)).toBe(true);
  expect(await a.consume('publicPerIp', subject)).toBe(true);
  expect(await b.consume('publicPerIp', subject)).toBe(false);
});

test('byte amounts; a refused amount takes nothing', async () => {
  const limiter = flexibleRateLimiter(config.rateLimits, { redis });
  const subject = uniqueName('ip');
  expect(await limiter.consume('uploadBytesPerIp', subject, 6 * GiB)).toBe(
    true,
  );
  expect(await limiter.consume('uploadBytesPerIp', subject, 6 * GiB)).toBe(
    false,
  );
  expect(await limiter.consume('uploadBytesPerIp', subject, 4 * GiB)).toBe(
    true,
  );
});
