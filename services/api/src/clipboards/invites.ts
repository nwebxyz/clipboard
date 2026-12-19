import type { RedisClientType } from 'redis';
import {
  inviteFromKey,
  inviteKey,
  type OpenInviteStore,
} from '../stores/openInvites';

/*
 * The open-invite index on Redis (docs/joining.md). One key, under a prefix:
 *
 *   <p>:invites   sorted set, "<clipboard>/<member>/<device>" → last confirmed online (ms)
 *
 * It has no TTL: every entry comes due within PRESENCE_TTL / 2, and the
 * close sweep then confirms it again or removes it, so none stays behind its
 * invite.
 */

export function redisOpenInviteStore(
  redis: RedisClientType,
  options: { prefix?: string } = {},
): OpenInviteStore {
  const key = `${options.prefix ?? 'clipboard'}:invites`;
  return {
    async add(invite, seenAt) {
      await redis.zAdd(key, { score: seenAt, value: inviteKey(invite) });
    },
    async due(before, limit) {
      const keys = await redis.zRangeByScore(key, '-inf', before, {
        LIMIT: { offset: 0, count: limit },
      });
      return keys.flatMap((k) => inviteFromKey(k) ?? []);
    },
    async seen(invite, seenAt) {
      await redis.zAdd(
        key,
        { score: seenAt, value: inviteKey(invite) },
        { condition: 'XX' },
      );
    },
    async remove(invite) {
      await redis.zRem(key, inviteKey(invite));
    },
  };
}
