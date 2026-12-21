import { clone, type Message } from '@bufbuild/protobuf';
import type { GenMessage } from '@bufbuild/protobuf/codegenv2';
import {
  type DeviceRecord,
  DeviceRecordSchema,
  type User,
  UserSchema,
} from '@clipboard/proto-gen';
import type { Clock } from './presence';

/*
 * Copies of one kind of database record, by its ID, on the cache Redis
 * (CACHE_REDIS_URL), so a signed-in call needn't read the database each time.
 * Only the cached stores in src/cache reach one, each through the cache of its
 * own kind.
 */
export interface RecordCache<T> {
  /** The record's copy; undefined when there's none or it expired. */
  get(id: string): Promise<T | undefined>;
  /** Keeps a copy of `record` for `ttlMs`, replacing any copy before it. */
  set(record: T, ttlMs: number): Promise<void>;
  /** Drops the record's copy, if there's one. */
  delete(id: string): Promise<void>;
}

/** Signed-in users (account.v1.User), for cachedUserStore. */
export type UserCache = RecordCache<User>;
/** Registered devices (device.v1.DeviceRecord), for cachedDeviceStore. */
export type DeviceCache = RecordCache<DeviceRecord>;

/** A record kind a cache holds: a proto message with a string `id`. */
export type CachedRecord = Message & { id: string };

/** An in-memory RecordCache for unit tests. Never used by a running API. */
export function memoryRecordCache<T extends CachedRecord>(
  schema: GenMessage<T>,
  clock: Clock = Date.now,
): RecordCache<T> {
  const copies = new Map<string, { record: T; expiresAt: number }>();
  return {
    async get(id) {
      const copy = copies.get(id);
      if (copy === undefined || copy.expiresAt <= clock()) {
        copies.delete(id);
        return undefined;
      }
      return clone(schema, copy.record);
    },
    async set(record, ttlMs) {
      copies.set(record.id, {
        record: clone(schema, record),
        expiresAt: clock() + ttlMs,
      });
    },
    async delete(id) {
      copies.delete(id);
    },
  };
}

export const memoryUserCache = (clock?: Clock): UserCache =>
  memoryRecordCache(UserSchema, clock);

export const memoryDeviceCache = (clock?: Clock): DeviceCache =>
  memoryRecordCache(DeviceRecordSchema, clock);
