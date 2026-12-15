import { createClient, type RedisClientType } from 'redis';
import { log } from './log';

/**
 * Connects to Redis. Commands fail at once while the connection is down
 * (no offline queue), so a call gets `unavailable` instead of hanging; the
 * client reconnects by itself. Errors are logged without the URL, which can
 * hold a password.
 */
export async function connectRedis(url: string): Promise<RedisClientType> {
  const client = createClient({ url, disableOfflineQueue: true });
  client.on('error', (err: unknown) => {
    log.error('redis error', {
      error: err instanceof Error ? err.message : String(err),
    });
  });
  await client.connect();
  return client as RedisClientType;
}
