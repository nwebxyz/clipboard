import type { DeviceStore } from '../stores/devices';
import type { DeviceCache } from '../stores/recordCache';
import { bestEffort, readThrough } from './readThrough';

/*
 * The device cache (CACHE_DEVICES_ENABLED): a DeviceStore that wraps another,
 * so PostgreSQL, MongoDB and any store after them share one cache and none of
 * them changes. Its job is the per-call device check, which reads the
 * caller's device on every signed-in call: a registered device's copy answers
 * `get` for `ttl`; an unregistered one isn't kept. Listing and counting an
 * account's devices still read the database.
 *
 * Every change to a device through this store drops its copy, once the
 * database has answered, made or failed. Devices change only through the
 * API, so a copy is never older than the last change, except when the drop
 * fails: then it may stay for up to `ttl`.
 *
 * The cache is best effort: when it fails, the database answers as it would
 * without one, and the failure is logged. Each method is written out, so a
 * change added to DeviceStore must say here what it does to the cache.
 */

const NAME = 'device cache';

export interface CachedDeviceStore extends DeviceStore {
  /**
   * Drops the device's copy, so its next read goes to the database. Throws
   * when the cache fails, so the caller knows the copy may still be there.
   */
  invalidate(id: string): Promise<void>;
}

export function cachedDeviceStore(
  inner: DeviceStore,
  cache: DeviceCache,
  options: { readonly ttl: number },
): CachedDeviceStore {
  /** Runs a change to device `id`, then drops its copy, whatever the change did. */
  async function changing<T>(id: string, change: () => Promise<T>) {
    try {
      return await change();
    } finally {
      await bestEffort(NAME, 'delete', () => cache.delete(id));
    }
  }

  return {
    get: (id) => readThrough(NAME, cache, id, options.ttl, () => inner.get(id)),
    listByUser: (userId) => inner.listByUser(userId),
    countByUser: (userId) => inner.countByUser(userId),
    create: (record) => changing(record.id, () => inner.create(record)),
    refreshInfo: (id, info, at) =>
      changing(id, () => inner.refreshInfo(id, info, at)),
    rename: (userId, id, name, at) =>
      changing(id, () => inner.rename(userId, id, name, at)),
    remove: (userId, id) => changing(id, () => inner.remove(userId, id)),
    touchLastSeen: (id, at) => changing(id, () => inner.touchLastSeen(id, at)),
    invalidate: (id) => cache.delete(id),
  };
}
