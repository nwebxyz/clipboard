import { create } from '@bufbuild/protobuf';
import { timestampFromMs } from '@bufbuild/protobuf/wkt';
import {
  type DeviceRecord,
  Tier,
  type User,
  UserSchema,
} from '@clipboard/proto-gen';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { RecordCache } from '../stores/recordCache';
import { deviceRecord } from './deviceStoreContract';

/*
 * What every RecordCache does, for each kind of record it holds, run against
 * each implementation: memory in the unit tests, Redis in the integration
 * tests. Copies expire on the real clock (Redis keeps the time), so the expiry
 * test uses a short TTL.
 */

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const MINUTE = 60_000;

/** Two versions of a record: what a cache holds, then what replaces it. */
export type RecordSample<T> = (id: string, version: 1 | 2) => T;

export function cachedUser(id: string, tier: Tier = Tier.FREE): User {
  return create(UserSchema, {
    id,
    tier,
    createdAt: timestampFromMs(1_700_000_000_000),
    updatedAt: timestampFromMs(1_700_000_100_000),
  });
}

export const userSample: RecordSample<User> = (id, version) =>
  cachedUser(id, version === 1 ? Tier.FREE : Tier.PAID);

export const deviceSample: RecordSample<DeviceRecord> = (id, version) => {
  const record = deviceRecord(version === 1 ? 'owner-a' : 'owner-b', {
    id,
    key: version,
  });
  record.info!.name = version === 1 ? 'Mango' : 'Kiwi';
  return record;
};

export function describeRecordCache<T extends { id: string }>(
  name: string,
  sample: RecordSample<T>,
  open: () => Promise<{ cache: RecordCache<T>; close(): Promise<void> }>,
): void {
  describe(`RecordCache: ${name}`, () => {
    let cache: RecordCache<T>;
    let close: () => Promise<void>;
    let n = 0;
    const fresh = () => `r${++n}-${Math.random().toString(36).slice(2, 8)}`;

    beforeAll(async () => {
      ({ cache, close } = await open());
    });
    afterAll(async () => {
      await close();
    });

    test('a record never kept: none', async () => {
      expect(await cache.get(fresh())).toBeUndefined();
    });

    test('a kept record comes back whole', async () => {
      const record = sample(fresh(), 1);
      await cache.set(record, MINUTE);
      expect(await cache.get(record.id)).toEqual(record);
    });

    test('a second copy replaces the first', async () => {
      const id = fresh();
      await cache.set(sample(id, 1), MINUTE);
      await cache.set(sample(id, 2), MINUTE);
      expect(await cache.get(id)).toEqual(sample(id, 2));
    });

    test('a copy is gone after its TTL', async () => {
      const record = sample(fresh(), 1);
      await cache.set(record, 100);
      expect(await cache.get(record.id)).toEqual(record);
      await sleep(250);
      expect(await cache.get(record.id)).toBeUndefined();
    });

    test('delete drops the copy, and a record never kept is no error', async () => {
      const record = sample(fresh(), 1);
      await cache.set(record, MINUTE);
      await cache.delete(record.id);
      expect(await cache.get(record.id)).toBeUndefined();
      await cache.delete(fresh());
    });

    test('each record has its own copy', async () => {
      const a = sample(fresh(), 1);
      const b = sample(fresh(), 2);
      await cache.set(a, MINUTE);
      await cache.set(b, MINUTE);
      await cache.delete(a.id);
      expect(await cache.get(a.id)).toBeUndefined();
      expect(await cache.get(b.id)).toEqual(b);
    });

    test('changing what was kept or came back changes no copy', async () => {
      const id = fresh();
      const record = sample(id, 1);
      await cache.set(record, MINUTE);
      Object.assign(record, sample(id, 2));
      const read = await cache.get(id);
      Object.assign(read!, sample(id, 2));
      expect(await cache.get(id)).toEqual(sample(id, 1));
    });
  });
}
