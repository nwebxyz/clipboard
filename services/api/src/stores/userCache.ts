import { clone } from '@bufbuild/protobuf';
import { type User, UserSchema } from '@clipboard/proto-gen';
import type { Clock } from './presence';

/*
 * Copies of signed-in users (account.v1.User) on the cache Redis
 * (CACHE_REDIS_URL), so a signed-in call needn't read the database each time.
 * Only cachedUserStore (src/cache/users.ts) reaches it.
 */
export interface UserCache {
  /** The user's copy; undefined when there's none or it expired. */
  get(userId: string): Promise<User | undefined>;
  /** Keeps a copy of `user` for `ttlMs`, replacing any copy before it. */
  set(user: User, ttlMs: number): Promise<void>;
  /** Drops the user's copy, if there's one. */
  delete(userId: string): Promise<void>;
}

/** An in-memory UserCache for unit tests. Never used by a running API. */
export function memoryUserCache(clock: Clock = Date.now): UserCache {
  const copies = new Map<string, { user: User; expiresAt: number }>();
  return {
    async get(userId) {
      const copy = copies.get(userId);
      if (copy === undefined || copy.expiresAt <= clock()) {
        copies.delete(userId);
        return undefined;
      }
      return clone(UserSchema, copy.user);
    },
    async set(user, ttlMs) {
      copies.set(user.id, {
        user: clone(UserSchema, user),
        expiresAt: clock() + ttlMs,
      });
    },
    async delete(userId) {
      copies.delete(userId);
    },
  };
}
