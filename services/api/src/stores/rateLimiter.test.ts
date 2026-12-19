import { GiB, MINUTE } from '@clipboard/config';
import {
  loadServerConfig,
  type RateLimit,
  type RateLimitName,
} from '@clipboard/config/server';
import { describe, expect, test } from 'vitest';
import { flexibleRateLimiter } from './rateLimiter';

/*
 * RateLimiter on rate-limiter-flexible: fixed windows, one limiter per
 * limit name, an amount per period (600/1m, 10GB/1h).
 */

const limit = (amount: number, period = MINUTE): RateLimit => ({
  amount,
  period,
});
const limits = {
  publicPerIp: limit(3),
  authPerUser: limit(600),
  codesPerIp: limit(100),
  codesPerUser: limit(30),
  lookupsPerIp: limit(30),
  joinsPerIp: limit(60),
  uploadBytesPerIp: limit(10 * GiB),
  uploadBytesPerUser: limit(100 * GiB),
  downloadsPerIp: limit(6000),
  downloadBytesPerIp: limit(100 * GiB),
} satisfies Record<RateLimitName, RateLimit>;

describe('flexibleRateLimiter (memory)', () => {
  test('allows the amount per window, then refuses', async () => {
    const limiter = flexibleRateLimiter(limits, 'memory');
    const results = [];
    for (let i = 0; i < 4; i++) {
      results.push(await limiter.consume('publicPerIp', '203.0.113.7'));
    }
    expect(results).toEqual([true, true, true, false]);
  });

  test('subjects and limits count apart', async () => {
    const limiter = flexibleRateLimiter(limits, 'memory');
    for (let i = 0; i < 3; i++) {
      await limiter.consume('publicPerIp', 'a');
    }
    expect(await limiter.consume('publicPerIp', 'a')).toBe(false);
    expect(await limiter.consume('publicPerIp', 'b')).toBe(true);
    expect(await limiter.consume('authPerUser', 'a')).toBe(true);
  });

  test('byte amounts; a refused amount takes nothing', async () => {
    const limiter = flexibleRateLimiter(limits, 'memory');
    expect(await limiter.consume('uploadBytesPerIp', 'a', 6 * GiB)).toBe(true);
    expect(await limiter.consume('uploadBytesPerIp', 'a', 6 * GiB)).toBe(false);
    expect(await limiter.consume('uploadBytesPerIp', 'a', 4 * GiB)).toBe(true);
    expect(await limiter.consume('uploadBytesPerIp', 'a', 1)).toBe(false);
  });

  test('takes the config rate limits as they are', async () => {
    const { config } = loadServerConfig({ RATE_LIMIT_PUBLIC_PER_IP: '1/1m' });
    const limiter = flexibleRateLimiter(config.rateLimits, 'memory');
    expect(await limiter.consume('publicPerIp', 'a')).toBe(true);
    expect(await limiter.consume('publicPerIp', 'a')).toBe(false);
  });

  test('a new window starts after the period', async () => {
    const limiter = flexibleRateLimiter(
      { ...limits, publicPerIp: limit(1, 1000) },
      'memory',
    );
    expect(await limiter.consume('publicPerIp', 'a')).toBe(true);
    expect(await limiter.consume('publicPerIp', 'a')).toBe(false);
    await new Promise((r) => setTimeout(r, 1100));
    expect(await limiter.consume('publicPerIp', 'a')).toBe(true);
  });
});
