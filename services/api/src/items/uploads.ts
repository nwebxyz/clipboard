import type { RedisClientType } from 'redis';
import { redisSeenIndex } from '../clipboards/seenIndex';
import { type OpenUploadStore, uploadKeys } from '../stores/openUploads';

/** The open-upload index on Redis (docs/items.md), in `<p>:uploads`. */
export const redisOpenUploadStore = (
  redis: RedisClientType,
  options: { prefix?: string } = {},
): OpenUploadStore =>
  redisSeenIndex(redis, `${options.prefix ?? 'item'}:uploads`, uploadKeys);
