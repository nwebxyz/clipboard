import type { ServerConfig } from '@clipboard/config/server';
import type { Database } from '../db/database';
import { connectRedisInBackground } from '../redis';
import type { DeviceStore } from '../stores/devices';
import type { UserStore } from '../stores/users';
import { cachedDeviceStore } from './devices';
import { redisDeviceCache, redisUserCache } from './redis';
import { cachedUserStore } from './users';

/** The database's stores the API uses, each behind its cache when it's on. */
export interface CachedDatabase {
  readonly users: UserStore;
  readonly devices: DeviceStore;
  readonly caching: { readonly users: boolean; readonly devices: boolean };
  /** Closes the cache Redis, if there's one. Not the database. */
  close(): Promise<void>;
}

/**
 * Puts each cache switched on (CACHE_USERS_ENABLED, CACHE_DEVICES_ENABLED) in
 * front of its store, on the cache Redis (CACHE_REDIS_URL), connected in the
 * background: the API runs without it. Without a cache Redis, or with both
 * off, the database's own stores and no connection.
 */
export function withCaches(
  database: Database,
  config: ServerConfig['cache'],
  options: { prefix?: string } = {},
): CachedDatabase {
  const users = config.redisUrl !== undefined && config.users.enabled;
  const devices = config.redisUrl !== undefined && config.devices.enabled;
  if (!users && !devices) {
    return {
      users: database.users,
      devices: database.devices,
      caching: { users, devices },
      close: async () => {},
    };
  }
  const redis = connectRedisInBackground(config.redisUrl!);
  return {
    users: users
      ? cachedUserStore(database.users, redisUserCache(redis, options), {
          ttl: config.users.ttl,
        })
      : database.users,
    devices: devices
      ? cachedDeviceStore(database.devices, redisDeviceCache(redis, options), {
          ttl: config.devices.ttl,
        })
      : database.devices,
    caching: { users, devices },
    close: async () => {
      await redis.close();
    },
  };
}
