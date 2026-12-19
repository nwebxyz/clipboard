import { clone, create } from '@bufbuild/protobuf';
import { timestampFromDate, timestampNow } from '@bufbuild/protobuf/wkt';
import {
  type DeviceRecord,
  DeviceRecordSchema,
  type User,
  UserSchema,
} from '@clipboard/proto-gen';
import type { DeviceStore } from '../stores/devices';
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
    devices: memoryDeviceStore(),
    async close() {},
  };
}

/** An in-memory DeviceStore for unit tests. */
export function memoryDeviceStore(): DeviceStore {
  const devices = new Map<string, DeviceRecord>();
  const copy = (record: DeviceRecord) => clone(DeviceRecordSchema, record);
  const createdMs = (record: DeviceRecord) =>
    Number(record.createdAt?.seconds ?? 0n) * 1000 +
    (record.createdAt?.nanos ?? 0) / 1e6;

  return {
    async get(id) {
      const record = devices.get(id);
      return record && copy(record);
    },
    async listByUser(userId) {
      return [...devices.values()]
        .filter((d) => d.userId === userId)
        .sort((a, b) => createdMs(a) - createdMs(b))
        .map(copy);
    },
    async countByUser(userId) {
      let count = 0;
      for (const d of devices.values()) {
        if (d.userId === userId) {
          count++;
        }
      }
      return count;
    },
    async create(record) {
      const stored = devices.get(record.id);
      if (stored !== undefined) {
        return { created: false, record: copy(stored) };
      }
      devices.set(record.id, copy(record));
      return { created: true, record: copy(record) };
    },
    async refreshInfo(id, info, at) {
      const stored = devices.get(id);
      if (stored === undefined) {
        return undefined;
      }
      const current = stored.info;
      if (
        current !== undefined &&
        current.type === info.type &&
        current.os === info.os &&
        current.client === info.client
      ) {
        return copy(stored);
      }
      const name = current?.name ?? '';
      stored.info = { ...info, name };
      stored.updatedAt = timestampFromDate(at);
      return copy(stored);
    },
    async rename(userId, id, name, at) {
      const stored = devices.get(id);
      if (stored === undefined || stored.userId !== userId) {
        return undefined;
      }
      if (stored.info !== undefined) {
        stored.info.name = name;
      }
      stored.updatedAt = timestampFromDate(at);
      return copy(stored);
    },
    async remove(userId, id) {
      const stored = devices.get(id);
      if (stored === undefined || stored.userId !== userId) {
        return false;
      }
      return devices.delete(id);
    },
    async touchLastSeen(id, at) {
      const stored = devices.get(id);
      if (stored !== undefined) {
        stored.lastSeenAt = timestampFromDate(at);
      }
    },
  };
}
