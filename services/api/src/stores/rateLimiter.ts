import {
  RATE_LIMIT_NAMES,
  type RateLimit,
  type RateLimitName,
} from '@clipboard/config/server';
import {
  type RateLimiterAbstract,
  RateLimiterMemory,
  RateLimiterRedis,
  RateLimiterRes,
} from 'rate-limiter-flexible';
import type { RedisClientType } from 'redis';

/*
 * The API's rate limits, behind an interface so another store can replace
 * Redis. Each limit is an amount per period in a fixed window that starts
 * with a subject's first call: `600/1m` is 600 calls, `10GB/1h` 10 GiB.
 */

export interface RateLimiter {
  /**
   * Takes `amount` (default 1) from `subject`'s window for `limit`. False when
   * that would go over; throws when the store fails.
   */
  consume(
    limit: RateLimitName,
    subject: string,
    amount?: number,
  ): Promise<boolean>;
}

/**
 * rate-limiter-flexible, on Redis (`rl:<limit>:<subject>` keys that expire
 * with their window) or in memory for unit tests. A refused amount of more
 * than one is given back, so one too-large upload doesn't use up the window;
 * a refused single call isn't, which saves a Redis call while flooded and
 * changes nothing (the window is full either way).
 */
export function flexibleRateLimiter(
  limits: Readonly<Record<RateLimitName, RateLimit>>,
  store: { redis: RedisClientType } | 'memory',
): RateLimiter {
  const limiters = new Map<RateLimitName, RateLimiterAbstract>();
  for (const name of RATE_LIMIT_NAMES) {
    const { amount, period } = limits[name];
    const options = {
      keyPrefix: `rl:${name}`,
      points: amount,
      duration: Math.ceil(period / 1000),
    };
    limiters.set(
      name,
      store === 'memory'
        ? new RateLimiterMemory(options)
        : new RateLimiterRedis({
            ...options,
            storeClient: store.redis,
            useRedisPackage: true,
          }),
    );
  }

  return {
    async consume(limit, subject, amount = 1) {
      const limiter = limiters.get(limit);
      if (limiter === undefined) {
        throw new Error(`Unknown rate limit ${limit}`);
      }
      try {
        await limiter.consume(subject, amount);
        return true;
      } catch (err) {
        if (!(err instanceof RateLimiterRes)) {
          throw err;
        }
        if (amount > 1) {
          await limiter.reward(subject, amount);
        }
        return false;
      }
    },
  };
}
