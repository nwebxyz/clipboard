import { Tier } from '@clipboard/proto-gen';
import { afterEach, describe, expect, test, vi } from 'vitest';
import type { Database } from '../db/database';
import { memoryDatabase } from '../db/memory';
import { log } from '../log';
import { deviceRecord } from '../testing/deviceStoreContract';
import { TEST_REDIS_URL, uniqueName } from '../testing/integration';
import { withCaches } from './open';

/*
 * Which of the database's stores get a cache in front, from CACHE_*: none
 * without a cache Redis, and each one only while it's switched on.
 */

const MINUTE = 60_000;
const on = { enabled: true, ttl: MINUTE };
const off = { enabled: false, ttl: MINUTE };

afterEach(() => {
  vi.restoreAllMocks();
});

/** A memory database with user u1 and device d1, counting the reads the caches spare. */
async function countingDatabase() {
  const db = memoryDatabase();
  await db.devices.create(deviceRecord('u1', { id: 'd1' }));
  const reads: string[] = [];
  const database: Database = {
    users: {
      getOrCreate(userId, tier) {
        reads.push('user');
        return db.users.getOrCreate(userId, tier);
      },
    },
    devices: {
      ...db.devices,
      get(id) {
        reads.push('device');
        return db.devices.get(id);
      },
    },
    close: () => db.close(),
  };
  /** Reads u1 and d1 through `stores`: which went to the database. */
  async function readBoth(stores: Pick<Database, 'users' | 'devices'>) {
    reads.length = 0;
    await stores.users.getOrCreate('u1', Tier.FREE);
    await stores.devices.get('d1');
    return [...reads];
  }
  return { database, readBoth };
}

describe('withCaches', () => {
  test('without a cache Redis: the database’s own stores', async () => {
    const { database } = await countingDatabase();
    const stores = withCaches(database, { users: on, devices: on });
    expect(stores.users).toBe(database.users);
    expect(stores.devices).toBe(database.devices);
    expect(stores.caching).toEqual({ users: false, devices: false });
    await stores.close();
  });

  test('both switched off: the database’s own stores', async () => {
    const { database } = await countingDatabase();
    const stores = withCaches(database, {
      redisUrl: TEST_REDIS_URL,
      users: off,
      devices: off,
    });
    expect(stores.users).toBe(database.users);
    expect(stores.devices).toBe(database.devices);
    expect(stores.caching).toEqual({ users: false, devices: false });
    await stores.close();
  });

  test.each([
    ['both on', on, on, []],
    ['users off', off, on, ['user']],
    ['devices off', on, off, ['device']],
  ])(
    '%s: a second read reaches the database only for a cache switched off',
    async (_, users, devices, again) => {
      // The cache Redis connects in the background: until then reads fail
      // over to the database, and say so.
      vi.spyOn(log, 'error').mockImplementation(() => {});
      const { database, readBoth } = await countingDatabase();
      const stores = withCaches(
        database,
        { redisUrl: TEST_REDIS_URL, users, devices },
        { prefix: uniqueName('cache') },
      );
      try {
        expect(stores.caching).toEqual({
          users: users.enabled,
          devices: devices.enabled,
        });
        await vi.waitFor(async () => {
          await readBoth(stores);
          expect(await readBoth(stores)).toEqual(again);
        });
      } finally {
        await stores.close();
      }
    },
  );
});
