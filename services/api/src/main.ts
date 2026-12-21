import { ConfigError, loadServerConfig } from '@clipboard/config/server';
import { verifierFor } from './auth/verifiers';
import { redisUserCache } from './cache/redis';
import { cachedUserStore } from './cache/users';
import { redisCodeStore } from './clipboards/codes';
import { redisClipboardIndexStore } from './clipboards/indexes';
import { redisOpenInviteStore } from './clipboards/invites';
import { redisClipboardStore } from './clipboards/redis';
import { openDatabase } from './db/open';
import { redisEventBus } from './events/redis';
import { redisBlobExpiryStore } from './items/expiry';
import { redisItemStore } from './items/redis';
import { redisOpenUploadStore } from './items/uploads';
import { log } from './log';
import { createIpBlocklist } from './net/ip';
import { redisPresenceStore } from './presence/redis';
import { connectRedis, connectRedisInBackground } from './redis';
import { createApiServer } from './server/app';
import { createServices, type ServiceDeps } from './services';
import { ClipboardDomain } from './services/clipboard/domain';
import { CloseSweep } from './services/clipboard/sweep';
import { deviceCheck } from './services/device/check';
import { BlobSweep } from './services/item/blobSweep';
import { StreamRegistry } from './services/stream/registry';
import { openStorage } from './storage/open';
import { flexibleRateLimiter } from './stores/rateLimiter';

/*
 * Startup: config, blocklist, Redis (and a second connection for pub/sub), the
 * database only when login is on, with the user cache in front of it when
 * there's a cache Redis (connected in the background: the API runs without
 * it), then the server and the sweeps.
 * SIGTERM or SIGINT: stop accepting, drop open connections (tabs reconnect to
 * another instance), wait up to STREAM_CLEANUP_WAIT for the streams to clean
 * up, stop the sweeps, then close Redis and the database.
 */

function loadConfig() {
  try {
    return loadServerConfig(process.env);
  } catch (err) {
    if (err instanceof ConfigError) {
      process.stderr.write(`${err.message}\n`);
      process.exit(1);
    }
    throw err;
  }
}

async function main(): Promise<void> {
  const { config, warnings } = loadConfig();
  for (const warning of warnings) {
    log.warn(warning);
  }

  let blocklist;
  try {
    blocklist = createIpBlocklist(config.blockedIps);
  } catch (err) {
    process.stderr.write(
      `Invalid configuration:\n  ${(err as Error).message}\n`,
    );
    process.exit(1);
  }

  const redis = await connectRedis(config.redisUrl);
  // A subscribed connection can't run other commands: events get their own.
  const subscriber = await connectRedis(config.redisUrl);
  const loginOn = config.auth.provider !== 'none';
  const database = loginOn ? await openDatabase(config.database) : null;
  const devices = database?.devices ?? null;
  const cacheRedis =
    database !== null &&
    config.cache.redisUrl !== undefined &&
    config.cache.users.enabled
      ? connectRedisInBackground(config.cache.redisUrl)
      : null;
  const users =
    database === null || cacheRedis === null
      ? (database?.users ?? null)
      : cachedUserStore(database.users, redisUserCache(cacheRedis), {
          ttl: config.cache.users.ttl,
        });
  const { storage, blobRoutes } = await openStorage(config.storage);
  const streams = new StreamRegistry();
  const rateLimiter = flexibleRateLimiter(config.rateLimits, { redis });
  const services: ServiceDeps = {
    config,
    presence: redisPresenceStore(redis),
    events: redisEventBus(redis, subscriber),
    clipboards: redisClipboardStore(redis, { graceMs: config.presence.ttl }),
    codes: redisCodeStore(redis),
    indexes: redisClipboardIndexStore(redis),
    invites: redisOpenInviteStore(redis),
    items: redisItemStore(redis, { endedMs: config.presence.ttl }),
    uploads: redisOpenUploadStore(redis),
    blobs: redisBlobExpiryStore(redis),
    storage,
    rateLimiter,
    devices,
    streams,
  };
  const sweeps = [
    new CloseSweep(new ClipboardDomain(services)),
    new BlobSweep(services),
  ];

  const server = createApiServer({
    config,
    services: createServices(services),
    deps: {
      blocklist,
      verifier: verifierFor(config.auth),
      rateLimiter,
      users,
      checks: devices === null ? [] : [deviceCheck(devices)],
    },
    ...(blobRoutes === undefined ? {} : { blobRoutes }),
  });
  sweeps.forEach((s) => s.start());
  server.listen(config.port, () => {
    log.info('API listening', {
      port: config.port,
      login: loginOn ? config.auth.provider : 'off',
      database: loginOn ? config.database.driver : 'none',
      userCache: cacheRedis !== null,
    });
  });

  let stopping = false;
  const stop = async (signal: string) => {
    if (stopping) {
      return;
    }
    stopping = true;
    log.info('API stopping', { signal });
    const closed = new Promise<void>((resolve) =>
      server.close(() => resolve()),
    );
    // Ends every open stream: each removes its record and tells its network,
    // which needs Redis, so Redis closes only after they're done.
    server.closeAllConnections();
    await closed;
    await streams.drain(config.streams.cleanupWait);
    await Promise.all(sweeps.map((s) => s.stop()));
    await Promise.allSettled([
      subscriber.close(),
      redis.close(),
      database?.close(),
      cacheRedis?.close(),
    ]);
    log.info('API stopped');
    process.exit(0);
  };
  process.on('SIGTERM', () => void stop('SIGTERM'));
  process.on('SIGINT', () => void stop('SIGINT'));
}

main().catch((err: unknown) => {
  log.error('API failed to start', {
    error: err instanceof Error ? `${err.name}: ${err.message}` : String(err),
  });
  process.exit(1);
});
