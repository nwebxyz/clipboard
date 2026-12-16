import { STREAM_CLEANUP_WAIT } from '@clipboard/config';
import { ConfigError, loadServerConfig } from '@clipboard/config/server';
import { verifierFor } from './auth/verifiers';
import { openDatabase } from './db/open';
import { redisEventBus } from './events/redis';
import { log } from './log';
import { createIpBlocklist } from './net/ip';
import { redisPresenceStore } from './presence/redis';
import { connectRedis } from './redis';
import { createApiServer } from './server/app';
import { createServices } from './services';
import { deviceCheck } from './services/device/check';
import { StreamRegistry } from './services/stream/registry';
import { flexibleRateLimiter } from './stores/rateLimiter';

/*
 * Startup: config, blocklist, Redis (and a second connection for pub/sub), the
 * database only when login is on, then the server. SIGTERM or SIGINT: stop
 * accepting, drop open connections (tabs reconnect to another instance), wait
 * up to STREAM_CLEANUP_WAIT for the streams to clean up, then close Redis and
 * the database.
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
  for (const warning of warnings) log.warn(warning);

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
  const streams = new StreamRegistry();

  const server = createApiServer({
    config,
    services: createServices({
      config,
      presence: redisPresenceStore(redis),
      events: redisEventBus(redis, subscriber),
      devices,
      streams,
    }),
    deps: {
      blocklist,
      verifier: verifierFor(config.auth),
      rateLimiter: flexibleRateLimiter(config.rateLimits, { redis }),
      users: database?.users ?? null,
      checks: devices === null ? [] : [deviceCheck(devices)],
    },
  });
  server.listen(config.port, () => {
    log.info('API listening', {
      port: config.port,
      login: loginOn ? config.auth.provider : 'off',
      database: loginOn ? config.database.driver : 'none',
    });
  });

  let stopping = false;
  const stop = async (signal: string) => {
    if (stopping) return;
    stopping = true;
    log.info('API stopping', { signal });
    const closed = new Promise<void>((resolve) =>
      server.close(() => resolve()),
    );
    // Ends every open stream: each removes its record and tells its network,
    // which needs Redis, so Redis closes only after they're done.
    server.closeAllConnections();
    await closed;
    await streams.drain(STREAM_CLEANUP_WAIT);
    await Promise.allSettled([
      subscriber.close(),
      redis.close(),
      database?.close(),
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
