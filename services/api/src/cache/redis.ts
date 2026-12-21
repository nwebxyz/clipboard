import { fromBinary, toBinary } from '@bufbuild/protobuf';
import type { GenMessage } from '@bufbuild/protobuf/codegenv2';
import { DeviceRecordSchema, UserSchema } from '@clipboard/proto-gen';
import { RESP_TYPES, type RedisClientType } from 'redis';
import type {
  CachedRecord,
  DeviceCache,
  RecordCache,
  UserCache,
} from '../stores/recordCache';

/*
 * The cache on its own Redis (CACHE_REDIS_URL). Keys, under a prefix:
 *
 *   <p>:user:<id>     User, binary proto, PX CACHE_USERS_TTL
 *   <p>:device:<id>   DeviceRecord, binary proto, PX CACHE_DEVICES_TTL
 *
 * Every key expires, so the cache may share a server with others, and a
 * server that evicts keys under memory pressure only costs database reads.
 */

interface Options {
  prefix?: string;
}

export const redisUserCache = (
  redis: RedisClientType,
  options: Options = {},
): UserCache => redisRecordCache(redis, UserSchema, 'user', options);

export const redisDeviceCache = (
  redis: RedisClientType,
  options: Options = {},
): DeviceCache =>
  redisRecordCache(redis, DeviceRecordSchema, 'device', options);

function redisRecordCache<T extends CachedRecord>(
  redis: RedisClientType,
  schema: GenMessage<T>,
  kind: string,
  options: Options,
): RecordCache<T> {
  const prefix = options.prefix ?? 'cache';
  // Reads that return the copies' bytes as Buffers, not strings.
  const binary = redis.withTypeMapping({ [RESP_TYPES.BLOB_STRING]: Buffer });
  const key = (id: string) => `${prefix}:${kind}:${id}`;

  return {
    async get(id) {
      const bytes = (await binary.get(key(id))) as Buffer | null;
      // Decoded from a plain copy: from the Buffer, the record's bytes fields
      // (a device's signing key) would be Buffers too.
      return bytes === null
        ? undefined
        : fromBinary(schema, new Uint8Array(bytes));
    },
    async set(record, ttlMs) {
      await redis.set(key(record.id), Buffer.from(toBinary(schema, record)), {
        expiration: { type: 'PX', value: ttlMs },
      });
    },
    async delete(id) {
      await redis.del(key(id));
    },
  };
}
