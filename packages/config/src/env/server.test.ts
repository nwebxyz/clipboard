import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { ITEM_MAX_SIZE, ITEM_PART_SIZE } from '../items';
import { ConfigError, loadServerConfig, SERVER_ENV_NAMES } from './server';

/*
 * The API's env (docs/configuration.md and the domain docs' configuration
 * tables): defaults, formats, and the checks that fail startup.
 */

const GiB = 1024 ** 3;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

function problemsOf(env: Record<string, string>): string[] {
  try {
    loadServerConfig(env);
  } catch (err) {
    if (err instanceof ConfigError) {
      return err.problems;
    }
    throw err;
  }
  throw new Error('expected a ConfigError');
}

/** The KEY=value lines of a .env file, comments and VITE_* keys left out. */
function readEnvFile(path: URL): Record<string, string> {
  const env: Record<string, string> = {};
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    const match = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (match && !match[1]!.startsWith('VITE_')) {
      env[match[1]!] = match[2]!;
    }
  }
  return env;
}

describe('defaults (open-source)', () => {
  const { config, warnings } = loadServerConfig({});

  test('server, stores and login', () => {
    expect(config.port).toBe(8080);
    expect(config.requestMaxSize).toBe(1024 ** 2);
    expect(config.corsOrigins).toEqual(['http://localhost:5173']);
    expect(config.corsPreflightMaxAge).toBe(2 * HOUR);
    expect(config.redisUrl).toBe('redis://localhost:6379');
    expect(config.database).toEqual({
      driver: 'postgres',
      url: 'postgres://clipboard:clipboard@localhost:5432/clipboard',
    });
    expect(config.storage).toEqual({
      driver: 'disk',
      diskPath: './data/blobs',
      publicUrl: 'http://localhost:8080',
      signingSecret: undefined,
    });
    expect(config.auth).toEqual({ provider: 'none' });
    expect(config.trustedIpHeader).toBeUndefined();
    expect(config.trustedProxy).toBeUndefined();
    expect(config.blockedIps).toEqual([]);
    expect(config.anonymousCreateDisabled).toBe(false);
    expect(config.defaultTier).toBe('free');
    expect(warnings).toEqual([]);
  });

  test('no cache: users and devices read from the database on every call', () => {
    expect(config.cache).toEqual({
      redisUrl: undefined,
      users: { enabled: true, ttl: 5 * MINUTE },
      devices: { enabled: true, ttl: 5 * MINUTE },
    });
  });

  test('tiers: items of up to 10 GB, one clipboard for anonymous, 10 devices per free account, the rest unlimited', () => {
    expect(config.tiers).toEqual({
      anonymous: {
        maxItemSize: 10 * GiB,
        clipboardMaxDevices: null,
        maxClipboards: 1,
      },
      free: {
        maxItemSize: 10 * GiB,
        clipboardMaxDevices: null,
        maxClipboards: null,
      },
      paid: {
        maxItemSize: 10 * GiB,
        clipboardMaxDevices: null,
        maxClipboards: null,
      },
    });
    expect(config.maxDevices).toEqual({ free: 10, paid: null });
  });

  test('clipboards, items and presence', () => {
    expect(config.clipboards).toEqual({
      idleTtl: 10 * MINUTE,
      maxLifetime: 24 * HOUR,
      codeCooldown: 7 * 24 * HOUR,
      maxPending: 20,
      sweepInterval: 5000,
    });
    expect(config.streams).toEqual({
      eventInterval: 1000,
      pingInterval: MINUTE,
      cleanupWait: 5000,
    });
    expect(config.items).toEqual({
      storageGrace: 20 * MINUTE,
      maxItems: 100,
      maxUploadedItems: 300,
      headerMaxSize: 8 * 1024,
      partSize: 16 * 1024 ** 2,
      uploadUrlTtl: 15 * MINUTE,
      downloadUrlTtl: 5 * MINUTE,
      blobSweepInterval: MINUTE,
      blobListInterval: HOUR,
    });
    expect(config.items.partSize).toBe(ITEM_PART_SIZE);
    expect(config.presence).toEqual({
      ttl: MINUTE,
      streamMaxPerIp: 1000,
      maxNearby: 50,
    });
  });

  test('rate limits', () => {
    expect(config.rateLimits).toEqual({
      enabled: true,
      publicPerIp: { amount: 600, period: MINUTE },
      authPerUser: { amount: 600, period: MINUTE },
      codesPerIp: { amount: 100, period: HOUR },
      codesPerUser: { amount: 30, period: HOUR },
      lookupsPerIp: { amount: 30, period: MINUTE },
      joinsPerIp: { amount: 60, period: HOUR },
      uploadBytesPerIp: { amount: 10 * GiB, period: HOUR },
      uploadBytesPerUser: { amount: 100 * GiB, period: HOUR },
      downloadsPerIp: { amount: 6000, period: HOUR },
      downloadBytesPerIp: { amount: 100 * GiB, period: HOUR },
    });
  });
});

describe('.env.sample', () => {
  test('loads as it is, empty values counting as unset', () => {
    const env = readEnvFile(
      new URL('../../../../.env.sample', import.meta.url),
    );
    expect(Object.keys(env).length).toBeGreaterThan(20);
    const { config } = loadServerConfig(env);
    expect(config.auth).toEqual({ provider: 'none' });
    expect(config.trustedIpHeader).toBeUndefined();
    expect(config.blockedIps).toEqual([]);
  });

  test('every variable the schema reads is in it', () => {
    const env = readEnvFile(
      new URL('../../../../.env.sample', import.meta.url),
    );
    const sample = readFileSync(
      new URL('../../../../.env.sample', import.meta.url),
      'utf8',
    );
    for (const name of SERVER_ENV_NAMES) {
      expect(name in env || sample.includes(`# ${name}=`), name).toBe(true);
    }
  });
});

describe('docs/configuration.md', () => {
  test('documents every variable the schema reads', () => {
    const docs = readFileSync(
      new URL('../../../../docs/configuration.md', import.meta.url),
      'utf8',
    );
    for (const name of SERVER_ENV_NAMES) {
      expect(docs.includes(`| \`${name}\``), name).toBe(true);
    }
  });
});

describe('values', () => {
  test('lists are trimmed and empty entries dropped', () => {
    const { config } = loadServerConfig({
      BLOCKED_IPS: ' 203.0.113.7 , 198.51.100.0/24 ,',
      CORS_ORIGINS: 'https://a.example, https://b.example',
    });
    expect(config.blockedIps).toEqual(['203.0.113.7', '198.51.100.0/24']);
    expect(config.corsOrigins).toEqual([
      'https://a.example',
      'https://b.example',
    ]);
  });

  test('LIMIT_<TIER>_MAX_ITEM_SIZE=unlimited is the largest item', () => {
    const { config } = loadServerConfig({
      LIMIT_FREE_MAX_ITEM_SIZE: 'unlimited',
      LIMIT_ANONYMOUS_MAX_ITEM_SIZE: '10MB',
      LIMIT_PAID_CLIPBOARD_MAX_DEVICES: '1000',
      LIMIT_FREE_MAX_DEVICES: '20',
    });
    expect(config.tiers.free.maxItemSize).toBe(ITEM_MAX_SIZE);
    expect(config.tiers.anonymous.maxItemSize).toBe(10 * 1024 ** 2);
    expect(config.tiers.paid.clipboardMaxDevices).toBe(1000);
    expect(config.maxDevices.free).toBe(20);
  });

  test('a storage driver brings its own settings', () => {
    expect(
      loadServerConfig({ STORAGE_DRIVER: 'gcs', GCS_BUCKET: 'b' }).config
        .storage,
    ).toEqual({ driver: 'gcs', bucket: 'b' });
    expect(
      loadServerConfig({
        STORAGE_DRIVER: 's3',
        S3_BUCKET: 'clipboard',
        S3_ENDPOINT: 'http://localhost:9000',
      }).config.storage,
    ).toEqual({
      driver: 's3',
      bucket: 'clipboard',
      endpoint: 'http://localhost:9000',
    });
  });

  test("API_PUBLIC_URL follows PORT, and keeps a proxy's path", () => {
    const publicUrl = (env: Record<string, string>) => {
      const { storage } = loadServerConfig(env).config;
      return storage.driver === 'disk' ? storage.publicUrl : undefined;
    };
    expect(publicUrl({ PORT: '9000' })).toBe('http://localhost:9000');
    expect(publicUrl({ API_PUBLIC_URL: 'https://x.example' })).toBe(
      'https://x.example',
    );
    expect(publicUrl({ API_PUBLIC_URL: 'https://x.example/api/' })).toBe(
      'https://x.example/api',
    );
  });

  test('STORAGE_DISK_SIGNING_SECRET: "<random>" is no secret but asks for a new one at each start', () => {
    const secret = (value: string) => {
      const { storage } = loadServerConfig({
        STORAGE_DISK_SIGNING_SECRET: value,
      }).config;
      return storage.driver === 'disk' ? storage.signingSecret : 'not disk';
    };
    expect(secret('')).toBeUndefined();
    expect(secret('<random>')).toBeUndefined();
    // Some tools that read .env files keep the quotes.
    expect(secret('"<random>"')).toBeUndefined();
    expect(secret('s'.repeat(32))).toBe('s'.repeat(32));
  });

  test('TRUSTED_PROXY_SECRET turns on the trusted proxy check, in X-Proxy-Secret unless another header is named', () => {
    const secret = 'p'.repeat(48);
    expect(
      loadServerConfig({ TRUSTED_PROXY_SECRET: secret }).config.trustedProxy,
    ).toEqual({ secret, header: 'X-Proxy-Secret' });
    expect(
      loadServerConfig({
        TRUSTED_PROXY_SECRET: ` ${secret} `,
        TRUSTED_PROXY_SECRET_HEADER: 'X-Edge-Secret',
      }).config.trustedProxy,
    ).toEqual({ secret, header: 'X-Edge-Secret' });
    // The header alone turns nothing on.
    expect(
      loadServerConfig({ TRUSTED_PROXY_SECRET_HEADER: 'X-Edge-Secret' }).config
        .trustedProxy,
    ).toBeUndefined();
  });

  test('disk without API_PUBLIC_URL warns when the web app is on another machine', () => {
    const warned = (env: Record<string, string>) =>
      loadServerConfig(env).warnings.filter((w) => w.includes('API_PUBLIC_URL'))
        .length;
    const CORS_ORIGINS = 'http://localhost:5173,https://app.example';
    expect(warned({ CORS_ORIGINS })).toBe(1);
    expect(
      warned({ CORS_ORIGINS, API_PUBLIC_URL: 'https://api.example' }),
    ).toBe(0);
    expect(
      warned({ CORS_ORIGINS, STORAGE_DRIVER: 'gcs', GCS_BUCKET: 'b' }),
    ).toBe(0);
    expect(
      warned({ CORS_ORIGINS: 'http://127.0.0.1:5173,http://[::1]:5173' }),
    ).toBe(0);
  });

  test('MONGODB_URI may list several hosts (a replica set)', () => {
    const uri =
      'mongodb://u:p@h1:27017,h2:27017,h3:27017/clipboard?replicaSet=rs0';
    expect(
      loadServerConfig({ DATABASE_DRIVER: 'mongodb', MONGODB_URI: uri }).config
        .database,
    ).toEqual({ driver: 'mongodb', uri });
    expect(problemsOf({ MONGODB_URI: 'http://h1' })[0]).toContain(
      'MONGODB_URI',
    );
  });

  test('DATABASE_DRIVER=mongodb uses MONGODB_URI', () => {
    expect(
      loadServerConfig({ DATABASE_DRIVER: 'mongodb' }).config.database,
    ).toEqual({
      driver: 'mongodb',
      uri: 'mongodb://localhost:27017/clipboard',
    });
  });

  test('the cache: its own Redis, and the user and device caches switched and timed', () => {
    expect(
      loadServerConfig({
        CACHE_REDIS_URL: 'rediss://cache.example:6380/2',
        CACHE_USERS_ENABLED: 'false',
        CACHE_USERS_TTL: '30s',
        CACHE_DEVICES_ENABLED: 'false',
        CACHE_DEVICES_TTL: '2m',
      }).config.cache,
    ).toEqual({
      redisUrl: 'rediss://cache.example:6380/2',
      users: { enabled: false, ttl: 30_000 },
      devices: { enabled: false, ttl: 2 * MINUTE },
    });
  });

  test('RATE_LIMIT_ENABLED=false', () => {
    expect(
      loadServerConfig({ RATE_LIMIT_ENABLED: 'false' }).config.rateLimits
        .enabled,
    ).toBe(false);
  });
});

describe("the API's own intervals and sizes", () => {
  test('each one can be set', () => {
    const { config } = loadServerConfig({
      REQUEST_MAX_SIZE: '2MB',
      CORS_PREFLIGHT_MAX_AGE: '10m',
      STREAM_EVENT_INTERVAL: '2s',
      STREAM_PING_INTERVAL: '5m',
      STREAM_CLEANUP_WAIT: '8s',
      CLIPBOARD_SWEEP_INTERVAL: '30s',
      BLOB_SWEEP_INTERVAL: '5m',
      BLOB_LIST_INTERVAL: '6h',
    });
    expect(config.requestMaxSize).toBe(2 * 1024 ** 2);
    expect(config.corsPreflightMaxAge).toBe(10 * MINUTE);
    expect(config.streams).toEqual({
      eventInterval: 2000,
      pingInterval: 5 * MINUTE,
      cleanupWait: 8000,
    });
    expect(config.clipboards.sweepInterval).toBe(30_000);
    expect(config.items.blobSweepInterval).toBe(5 * MINUTE);
    expect(config.items.blobListInterval).toBe(6 * HOUR);
  });
});

describe('login', () => {
  test('firebase without a project falls back to none, with a warning', () => {
    const { config, warnings } = loadServerConfig({
      AUTH_PROVIDER: 'firebase',
      FIREBASE_PROJECT_ID: '',
    });
    expect(config.auth).toEqual({ provider: 'none' });
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('FIREBASE_PROJECT_ID');
  });

  test('firebase with a project verifies tokens itself', () => {
    expect(
      loadServerConfig({ AUTH_PROVIDER: 'firebase', FIREBASE_PROJECT_ID: 'p' })
        .config.auth,
    ).toEqual({
      provider: 'firebase',
      verifier: 'firebase',
      firebaseProjectId: 'p',
    });
  });

  test('the gateway verifier needs no project', () => {
    expect(
      loadServerConfig({ AUTH_PROVIDER: 'firebase', AUTH_VERIFIER: 'gateway' })
        .config.auth,
    ).toEqual({
      provider: 'firebase',
      verifier: 'gateway',
      gatewayHeader: 'X-Endpoint-API-UserInfo',
    });
  });
});

describe('startup fails', () => {
  test.each([
    ['LIMIT_FREE_MAX_ITEM_SIZE', '11GB'],
    ['STREAM_MAX_PER_IP', 'unlimited'],
    ['RATE_LIMIT_PUBLIC_PER_IP', 'unlimited'],
    ['ITEM_PART_SIZE', '4MB'],
    ['ITEM_PART_SIZE', '17MB'],
    ['DEFAULT_TIER', 'anonymous'],
    ['PORT', '70000'],
    ['CLIPBOARD_IDLE_TTL', '10'],
    ['RATE_LIMIT_ENABLED', 'yes'],
    ['AUTH_VERIFIER', 'jwt'],
    ['CACHE_REDIS_URL', 'http://cache.example'],
    ['CACHE_USERS_ENABLED', 'yes'],
    ['CACHE_USERS_TTL', '5'],
    ['CACHE_DEVICES_ENABLED', 'no'],
    ['CACHE_DEVICES_TTL', '0m'],
  ])('%s=%s', (name, value) => {
    const problems = problemsOf({ [name]: value });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain(name);
  });

  test('the lifetime is shorter than the idle TTL', () => {
    const problems = problemsOf({
      CLIPBOARD_IDLE_TTL: '2h',
      CLIPBOARD_MAX_LIFETIME: '1h',
    });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('CLIPBOARD_MAX_LIFETIME');
  });

  test('a request has no room for more than an item header', () => {
    const problems = problemsOf({ REQUEST_MAX_SIZE: '8KB' });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('REQUEST_MAX_SIZE');
    expect(problems[0]).toContain('ITEM_HEADER_MAX_SIZE');
  });

  test('a wait is longer than a timer holds', () => {
    for (const name of [
      'PRESENCE_TTL',
      'STREAM_EVENT_INTERVAL',
      'STREAM_PING_INTERVAL',
      'STREAM_CLEANUP_WAIT',
      'CLIPBOARD_SWEEP_INTERVAL',
      'BLOB_SWEEP_INTERVAL',
    ]) {
      expect(problemsOf({ [name]: '25d' })[0]).toContain(name);
      loadServerConfig({ [name]: '24d' });
    }
  });

  test('the selected storage driver misses its bucket', () => {
    expect(problemsOf({ STORAGE_DRIVER: 's3' })[0]).toContain('S3_BUCKET');
    expect(problemsOf({ STORAGE_DRIVER: 'gcs' })[0]).toContain('GCS_BUCKET');
  });

  test('only one of the two S3 keys is set', () => {
    const s3 = { STORAGE_DRIVER: 's3', S3_BUCKET: 'b' };
    expect(problemsOf({ ...s3, S3_ACCESS_KEY_ID: 'id' })).toEqual([
      'S3_SECRET_ACCESS_KEY: needed with S3_ACCESS_KEY_ID',
    ]);
    expect(problemsOf({ ...s3, S3_SECRET_ACCESS_KEY: 'hush' })).toEqual([
      'S3_ACCESS_KEY_ID: needed with S3_SECRET_ACCESS_KEY',
    ]);
  });

  test('a signed URL lasts longer than storage services allow', () => {
    for (const name of ['ITEM_UPLOAD_URL_TTL', 'ITEM_DOWNLOAD_URL_TTL']) {
      expect(problemsOf({ [name]: '8d' })[0]).toContain(name);
      loadServerConfig({ [name]: '7d' });
    }
  });

  test('API_PUBLIC_URL is more than an address', () => {
    for (const value of [
      'x.example',
      'ftp://x.example',
      'https://x.example/?a=1',
      'https://x.example/#a',
      'https://user:pass@x.example',
    ]) {
      const problems = problemsOf({ API_PUBLIC_URL: value });
      expect(problems, value).toHaveLength(1);
      expect(problems[0]).toContain('API_PUBLIC_URL');
    }
  });

  test('a signing secret is too short, and stays out of the message', () => {
    const value = 'k'.repeat(31);
    const problems = problemsOf({ STORAGE_DISK_SIGNING_SECRET: value });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('STORAGE_DISK_SIGNING_SECRET');
    expect(problems[0]).not.toContain(value);
  });

  test('a proxy secret is too short, and stays out of the message', () => {
    const value = 'p'.repeat(31);
    const problems = problemsOf({ TRUSTED_PROXY_SECRET: value });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('TRUSTED_PROXY_SECRET');
    expect(problems[0]).not.toContain(value);
  });

  test('a proxy secret is more than visible ASCII, which a header can carry as it is', () => {
    for (const value of [
      'ä'.repeat(32),
      `${'p'.repeat(16)} ${'p'.repeat(16)}`,
    ]) {
      const problems = problemsOf({ TRUSTED_PROXY_SECRET: value });
      expect(problems, value).toHaveLength(1);
      expect(problems[0]).toContain('TRUSTED_PROXY_SECRET');
      expect(problems[0]).not.toContain(value);
    }
  });

  test('TRUSTED_PROXY_SECRET_HEADER is not a header name', () => {
    const problems = problemsOf({
      TRUSTED_PROXY_SECRET: 'p'.repeat(32),
      TRUSTED_PROXY_SECRET_HEADER: 'X Proxy: Secret',
    });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('TRUSTED_PROXY_SECRET_HEADER');
  });

  test('every bad variable is reported at once', () => {
    const err = (() => {
      try {
        loadServerConfig({ PORT: 'x', DEFAULT_TIER: 'gold' });
      } catch (e) {
        return e;
      }
    })();
    expect(err).toBeInstanceOf(ConfigError);
    expect((err as ConfigError).problems).toHaveLength(2);
    expect((err as ConfigError).message).toContain('PORT');
    expect((err as ConfigError).message).toContain('DEFAULT_TIER');
  });

  test('no credential reaches a message', () => {
    const err = (() => {
      try {
        loadServerConfig({
          DATABASE_DRIVER: 'bogus',
          POSTGRES_URL: 'postgres://u:hunter2@db.example/clipboard',
          REDIS_URL: 'redis://:hunter3@cache.example',
          STORAGE_DRIVER: 's3',
          S3_SECRET_ACCESS_KEY: 'hunter4',
          LIMIT_FREE_MAX_ITEM_SIZE: 'hunter5',
          CACHE_REDIS_URL: 'http://:hunter6@cache.example',
        });
      } catch (e) {
        return e;
      }
    })() as ConfigError;
    expect(err).toBeInstanceOf(ConfigError);
    expect(err.message).toContain('CACHE_REDIS_URL');
    for (const secret of ['hunter2', 'hunter3', 'hunter4', 'hunter6']) {
      expect(err.message).not.toContain(secret);
    }
  });
});
