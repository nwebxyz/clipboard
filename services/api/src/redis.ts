import { createClient, type RedisClientType } from 'redis';
import { log } from './log';

/**
 * Connects to Redis. Commands fail at once while the connection is down
 * (no offline queue), so a call gets `unavailable` instead of hanging; the
 * client reconnects by itself. Errors are logged without the URL, which can
 * hold a password.
 */
export async function connectRedis(url: string): Promise<RedisClientType> {
  const client = redisClient(url);
  await client.connect();
  return client;
}

/**
 * The same client, connecting in the background, for a Redis the API can do
 * without (the cache): startup doesn't wait for it, which would be for ever
 * while the server can't be reached, and its commands fail at once until it's
 * connected.
 */
export function connectRedisInBackground(url: string): RedisClientType {
  const client = redisClient(url);
  // A failed first attempt is retried like a dropped connection, and each
  // failure is logged by the error handler.
  client.connect().catch(() => {});
  return client;
}

function redisClient(url: string): RedisClientType {
  const client = createClient({ url, disableOfflineQueue: true });
  client.on('error', (err: unknown) => {
    log.error('redis error', {
      error: err instanceof Error ? err.message : String(err),
    });
  });
  return client as RedisClientType;
}
