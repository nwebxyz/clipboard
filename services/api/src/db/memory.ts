import { clone, create } from '@bufbuild/protobuf';
import { timestampNow } from '@bufbuild/protobuf/wkt';
import { type User, UserSchema } from '@clipboard/proto-gen';
import type { Database } from './database';

/** An in-memory Database for unit tests. Never used by a running API. */
export function memoryDatabase(): Database {
  const users = new Map<string, User>();
  return {
    users: {
      async getOrCreate(userId, defaultTier) {
        let user = users.get(userId);
        if (user === undefined) {
          const now = timestampNow();
          user = create(UserSchema, {
            id: userId,
            tier: defaultTier,
            createdAt: now,
            updatedAt: now,
          });
          users.set(userId, user);
        }
        return clone(UserSchema, user);
      },
    },
    async close() {},
  };
}
