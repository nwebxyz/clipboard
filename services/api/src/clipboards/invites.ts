import type { RedisClientType } from 'redis';
import { inviteKeys, type OpenInviteStore } from '../stores/openInvites';
import { redisSeenIndex } from './seenIndex';

/** The open-invite index on Redis (docs/joining.md), in `<p>:invites`. */
export const redisOpenInviteStore = (
  redis: RedisClientType,
  options: { prefix?: string } = {},
): OpenInviteStore =>
  redisSeenIndex(redis, `${options.prefix ?? 'clipboard'}:invites`, inviteKeys);
