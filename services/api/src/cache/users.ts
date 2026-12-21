import { errorName, log } from '../log';
import type { UserCache } from '../stores/userCache';
import type { UserStore } from '../stores/users';

/*
 * The user cache (CACHE_USERS_ENABLED): a UserStore that wraps another, so
 * PostgreSQL, MongoDB and any store after them share one cache and none of
 * them changes. A copy answers for `ttl` after the user was read or created;
 * after that, or once invalidated, the store reads the database again. So a
 * tier the payments system writes applies up to CACHE_USERS_TTL later, at
 * once when invalidated.
 *
 * The cache is best effort: when it fails, the database answers as it would
 * without one, and the failure is logged.
 */

export interface CachedUserStore extends UserStore {
  /**
   * Drops the user's copy, so its next call reads the database. Throws when
   * the cache fails, so the caller knows the copy may still be there. A read
   * already on its way may keep the old record again, for at most `ttl`.
   */
  invalidate(userId: string): Promise<void>;
}

export function cachedUserStore(
  inner: UserStore,
  cache: UserCache,
  options: { readonly ttl: number },
): CachedUserStore {
  return {
    async getOrCreate(userId, defaultTier) {
      const cached = await attempt('read', () => cache.get(userId));
      if (cached !== undefined) {
        return cached;
      }
      const user = await inner.getOrCreate(userId, defaultTier);
      await attempt('write', () => cache.set(user, options.ttl));
      return user;
    },
    invalidate: (userId) => cache.delete(userId),
  };
}

/** Runs a cache call; a failure is logged and reads as no answer. */
async function attempt<T>(
  what: 'read' | 'write',
  run: () => Promise<T>,
): Promise<T | undefined> {
  try {
    return await run();
  } catch (err) {
    log.error(`user cache: ${what} failed`, { error: errorName(err) });
    return undefined;
  }
}
