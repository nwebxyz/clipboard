import { timestampDate } from '@bufbuild/protobuf/wkt';
import { DeviceInfo_Os } from '@clipboard/proto-gen';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { memoryDatabase, memoryDeviceStore } from '../db/memory';
import { log } from '../log';
import type { DeviceStore } from '../stores/devices';
import { type DeviceCache, memoryDeviceCache } from '../stores/recordCache';
import {
  describeDeviceStore,
  deviceRecord,
} from '../testing/deviceStoreContract';
import { cachedDeviceStore } from './devices';

/*
 * The device cache wraps any DeviceStore for the per-call device check: a
 * registered device's copy answers `get` while it lasts, and every change to a
 * device through the store drops its copy. Unregistered devices aren't kept.
 * The cache is best effort: when it fails, the database answers as if there
 * were none.
 */

const TTL = 5 * 60_000;
const AT = new Date(Date.UTC(2026, 11, 21));

afterEach(() => {
  vi.restoreAllMocks();
});

// Caching changes nothing a DeviceStore does.
describeDeviceStore('memory, behind the device cache', async () => ({
  devices: cachedDeviceStore(memoryDeviceStore(), memoryDeviceCache(), {
    ttl: TTL,
  }),
  users: memoryDatabase().users,
  close: async () => {},
}));

/** A DeviceStore that counts its reads, over the memory one. */
function countingDevices() {
  const inner = memoryDeviceStore();
  const reads: string[] = [];
  const devices: DeviceStore = {
    ...inner,
    get(id) {
      reads.push(`get:${id}`);
      return inner.get(id);
    },
    listByUser(userId) {
      reads.push(`list:${userId}`);
      return inner.listByUser(userId);
    },
    countByUser(userId) {
      reads.push(`count:${userId}`);
      return inner.countByUser(userId);
    },
  };
  return { devices, inner, reads };
}

/** The cached store over a counting one, with `d1` of `u1` registered. */
async function registered(cache: DeviceCache = memoryDeviceCache()) {
  const db = countingDevices();
  await db.inner.create(deviceRecord('u1', { id: 'd1' }));
  const devices = cachedDeviceStore(db.devices, cache, { ttl: TTL });
  return { ...db, devices, cache };
}

const failing = (): Promise<never> => Promise.reject(new Error('cache down'));

describe('cachedDeviceStore: reads', () => {
  test('get: the first call reads the database; the next ones the cache', async () => {
    const { devices, reads } = await registered();
    const first = await devices.get('d1');
    expect(await devices.get('d1')).toEqual(first);
    expect(await devices.get('d1')).toEqual(first);
    expect(first?.userId).toBe('u1');
    expect(reads).toEqual(['get:d1']);
  });

  test('an unregistered device is read from the database every time', async () => {
    const { devices, reads } = await registered();
    expect(await devices.get('d2')).toBeUndefined();
    expect(await devices.get('d2')).toBeUndefined();
    expect(reads).toEqual(['get:d2', 'get:d2']);
  });

  test('a device is kept for the TTL given', async () => {
    let now = 1_000_000;
    const { devices, reads } = await registered(memoryDeviceCache(() => now));
    await devices.get('d1');
    now += TTL - 1;
    await devices.get('d1');
    expect(reads).toEqual(['get:d1']);
    now += 1;
    await devices.get('d1');
    expect(reads).toEqual(['get:d1', 'get:d1']);
  });

  test('listing and counting an account’s devices read the database', async () => {
    const { devices, reads } = await registered();
    expect(await devices.listByUser('u1')).toHaveLength(1);
    expect(await devices.listByUser('u1')).toHaveLength(1);
    expect(await devices.countByUser('u1')).toBe(1);
    expect(await devices.countByUser('u1')).toBe(1);
    expect(reads).toEqual(['list:u1', 'list:u1', 'count:u1', 'count:u1']);
  });
});

describe('cachedDeviceStore: every change drops the copy', () => {
  test('refreshInfo: the next get has the new info', async () => {
    const { devices } = await registered();
    await devices.get('d1');
    const info = { ...(await devices.get('d1'))!.info! };
    info.os = DeviceInfo_Os.WINDOWS;
    await devices.refreshInfo('d1', info, AT);
    expect((await devices.get('d1'))?.info?.os).toBe(DeviceInfo_Os.WINDOWS);
  });

  test('rename: the next get has the new name', async () => {
    const { devices } = await registered();
    await devices.get('d1');
    await devices.rename('u1', 'd1', 'Kiwi', AT);
    expect((await devices.get('d1'))?.info?.name).toBe('Kiwi');
  });

  test('remove: the next get finds no device', async () => {
    const { devices } = await registered();
    await devices.get('d1');
    expect(await devices.remove('u1', 'd1')).toBe(true);
    expect(await devices.get('d1')).toBeUndefined();
  });

  test('touchLastSeen: the next get has the new time', async () => {
    const { devices } = await registered();
    await devices.get('d1');
    await devices.touchLastSeen('d1', AT);
    expect(timestampDate((await devices.get('d1'))!.lastSeenAt!)).toEqual(AT);
  });

  test('create: a copy left from before is dropped', async () => {
    const { devices, inner } = await registered();
    await devices.get('d1');
    // Removed with the cache down: its copy stayed.
    await inner.remove('u1', 'd1');
    await devices.create(deviceRecord('u2', { id: 'd1' }));
    expect((await devices.get('d1'))?.userId).toBe('u2');
  });

  test('a change the database fails still drops the copy, and fails', async () => {
    const { devices, cache } = await registered();
    await devices.get('d1');
    const broken = cachedDeviceStore(
      {
        ...memoryDeviceStore(),
        rename: () => Promise.reject(new Error('db down')),
      },
      cache,
      { ttl: TTL },
    );
    await expect(broken.rename('u1', 'd1', 'Kiwi', AT)).rejects.toThrow(
      'db down',
    );
    expect(await cache.get('d1')).toBeUndefined();
  });

  test('invalidate drops only that device', async () => {
    const { devices, inner, reads } = await registered();
    await inner.create(deviceRecord('u1', { id: 'd2' }));
    await devices.get('d1');
    await devices.get('d2');
    await devices.invalidate('d1');
    await devices.get('d1');
    await devices.get('d2');
    expect(reads).toEqual(['get:d1', 'get:d2', 'get:d1']);
  });
});

describe('cachedDeviceStore: a failing cache', () => {
  test('a read that fails: the database answers, and it is logged', async () => {
    const logged = vi.spyOn(log, 'error').mockImplementation(() => {});
    const { devices, reads } = await registered({
      ...memoryDeviceCache(),
      get: failing,
    });
    expect((await devices.get('d1'))?.userId).toBe('u1');
    expect((await devices.get('d1'))?.userId).toBe('u1');
    expect(reads).toEqual(['get:d1', 'get:d1']);
    expect(logged).toHaveBeenCalledWith('device cache: read failed', {
      error: 'Error: cache down',
    });
  });

  test('a write that fails: the device still comes back, and it is logged', async () => {
    const logged = vi.spyOn(log, 'error').mockImplementation(() => {});
    const { devices } = await registered({
      ...memoryDeviceCache(),
      set: failing,
    });
    expect((await devices.get('d1'))?.userId).toBe('u1');
    expect(logged).toHaveBeenCalledWith('device cache: write failed', {
      error: 'Error: cache down',
    });
  });

  test('a drop that fails: the change is made all the same, and it is logged', async () => {
    const logged = vi.spyOn(log, 'error').mockImplementation(() => {});
    const { devices, inner } = await registered({
      ...memoryDeviceCache(),
      delete: failing,
    });
    expect(await devices.rename('u1', 'd1', 'Kiwi', AT)).toBeDefined();
    expect((await inner.get('d1'))?.info?.name).toBe('Kiwi');
    expect(logged).toHaveBeenCalledWith('device cache: delete failed', {
      error: 'Error: cache down',
    });
  });

  test('invalidate tells its caller when the cache fails', async () => {
    const { devices } = await registered({
      ...memoryDeviceCache(),
      delete: failing,
    });
    await expect(devices.invalidate('d1')).rejects.toThrow('cache down');
  });
});
