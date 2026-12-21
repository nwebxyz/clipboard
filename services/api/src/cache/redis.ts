import { fromBinary, toBinary } from '@bufbuild/protobuf';
import { UserSchema } from '@clipboard/proto-gen';
import { RESP_TYPES, type RedisClientType } from 'redis';
import type { UserCache } from '../stores/userCache';

/*
 * The cache on its own Redis (CACHE_REDIS_URL). Keys, under a prefix:
 *
 *   <p>:user:<id>   User, binary proto, PX CACHE_USERS_TTL
 *
 * Every key expires, so the cache may share a server with others, and a
 * server that evicts keys under memory pressure only costs database reads.
 */

export function redisUserCache(
  redis: RedisClientType,
  options: { prefix?: string } = {},
): UserCache {
  const prefix = options.prefix ?? 'cache';
  // Reads that return the copies' bytes as Buffers, not strings.
  const binary = redis.withTypeMapping({ [RESP_TYPES.BLOB_STRING]: Buffer });
  const key = (userId: string) => `${prefix}:user:${userId}`;

  return {
    async get(userId) {
      const bytes = (await binary.get(key(userId))) as Buffer | null;
      return bytes === null ? undefined : fromBinary(UserSchema, bytes);
    },
    async set(user, ttlMs) {
      await redis.set(key(user.id), Buffer.from(toBinary(UserSchema, user)), {
        expiration: { type: 'PX', value: ttlMs },
      });
    },
    async delete(userId) {
      await redis.del(key(userId));
    },
  };
}
