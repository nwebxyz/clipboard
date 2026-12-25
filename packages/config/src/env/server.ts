import { z } from 'zod';
import {
  ITEM_MAX_SIZE,
  ITEM_PART_SIZE_MAX,
  ITEM_PART_SIZE_MIN,
} from '../items';
import type { TierName } from '../tiers';
import { type Bytes, HOUR, type Milliseconds } from '../units';
import { parseDuration, parseRate, parseSize, type RateLimit } from './formats';

/*
 * The API's environment: every variable in docs/configuration.md and the
 * domain docs' configuration tables, with the open-source defaults written as
 * the docs write them. The API passes its env in; nothing here reads
 * `process`.
 *
 * A message about a bad value names the variable and the expected form, never
 * the value: some variables hold credentials (S3_SECRET_ACCESS_KEY,
 * STORAGE_DISK_SIGNING_SECRET, TRUSTED_PROXY_SECRET, and the passwords that
 * POSTGRES_URL, MONGODB_URI, REDIS_URL and CACHE_REDIS_URL can carry).
 */

export type RateLimitName =
  | 'publicPerIp'
  | 'authPerUser'
  | 'codesPerIp'
  | 'codesPerUser'
  | 'lookupsPerIp'
  | 'joinsPerIp'
  | 'uploadBytesPerIp'
  | 'uploadBytesPerUser'
  | 'downloadsPerIp'
  | 'downloadBytesPerIp';

/** Every rate limit, in the order of ServerConfig['rateLimits']. */
export const RATE_LIMIT_NAMES: readonly RateLimitName[] = [
  'publicPerIp',
  'authPerUser',
  'codesPerIp',
  'codesPerUser',
  'lookupsPerIp',
  'joinsPerIp',
  'uploadBytesPerIp',
  'uploadBytesPerUser',
  'downloadsPerIp',
  'downloadBytesPerIp',
];

/** A tier's limits. `null` is unlimited. */
export interface ServerTierLimits {
  readonly maxItemSize: Bytes;
  readonly clipboardMaxDevices: number | null;
  readonly maxClipboards: number | null;
}

export type DatabaseConfig =
  | { readonly driver: 'postgres'; readonly url: string }
  | { readonly driver: 'mongodb'; readonly uri: string };

export type StorageConfig =
  | {
      readonly driver: 'disk';
      readonly diskPath: string;
      /** API_PUBLIC_URL: the API as browsers reach it, with no `/` at the end. */
      readonly publicUrl: string;
      /** Undefined: the API makes up a new one at each start. */
      readonly signingSecret?: string;
    }
  | {
      readonly driver: 's3';
      readonly bucket: string;
      readonly endpoint?: string;
      readonly region?: string;
      readonly accessKeyId?: string;
      readonly secretAccessKey?: string;
    }
  | { readonly driver: 'gcs'; readonly bucket: string };

export type AuthConfig =
  | { readonly provider: 'none' }
  | {
      readonly provider: 'firebase';
      readonly verifier: 'firebase';
      readonly firebaseProjectId: string;
    }
  | {
      readonly provider: 'firebase';
      readonly verifier: 'gateway';
      readonly gatewayHeader: string;
      readonly firebaseProjectId?: string;
    };

export interface ServerConfig {
  readonly port: number;
  /** The largest request body the API reads, after decompression. */
  readonly requestMaxSize: Bytes;
  readonly corsOrigins: readonly string[];
  /** How long a browser may cache the answer to a CORS preflight. */
  readonly corsPreflightMaxAge: Milliseconds;
  readonly redisUrl: string;
  readonly database: DatabaseConfig;
  readonly storage: StorageConfig;
  readonly auth: AuthConfig;
  readonly trustedIpHeader?: string;
  /**
   * The proxy in front of the API sends `secret` in `header` on every
   * request, and the API refuses requests without it. Undefined: no check.
   */
  readonly trustedProxy?: {
    readonly secret: string;
    readonly header: string;
  };
  /** Addresses and CIDR ranges, as written. The API parses them. */
  readonly blockedIps: readonly string[];
  readonly anonymousCreateDisabled: boolean;
  readonly defaultTier: Exclude<TierName, 'anonymous'>;
  readonly tiers: Readonly<Record<TierName, ServerTierLimits>>;
  /** Registered devices per account. `null` is unlimited. */
  readonly maxDevices: Readonly<
    Record<Exclude<TierName, 'anonymous'>, number | null>
  >;
  readonly clipboards: {
    readonly idleTtl: Milliseconds;
    readonly maxLifetime: Milliseconds;
    readonly codeCooldown: Milliseconds;
    readonly maxPending: number;
    /** How often each instance's close sweep runs. */
    readonly sweepInterval: Milliseconds;
  };
  readonly streams: {
    /**
     * A stream sends at most one presence event, one event per clipboard and
     * one per item in this time, merging what changed in between.
     */
    readonly eventInterval: Milliseconds;
    /** How often a stream asks its tab whether it's still there. */
    readonly pingInterval: Milliseconds;
    /** At shutdown, how long the API waits for open streams to clean up. */
    readonly cleanupWait: Milliseconds;
  };
  readonly items: {
    readonly storageGrace: Milliseconds;
    readonly maxItems: number;
    readonly maxUploadedItems: number;
    readonly headerMaxSize: Bytes;
    readonly partSize: Bytes;
    readonly uploadUrlTtl: Milliseconds;
    readonly downloadUrlTtl: Milliseconds;
    /** How often each instance deletes the blobs that are due. */
    readonly blobSweepInterval: Milliseconds;
    /** How often one instance lists storage for blobs that are too old. */
    readonly blobListInterval: Milliseconds;
  };
  readonly presence: {
    readonly ttl: Milliseconds;
    readonly streamMaxPerIp: number;
    readonly maxNearby: number;
  };
  readonly rateLimits: { readonly enabled: boolean } & Readonly<
    Record<RateLimitName, RateLimit>
  >;
  /**
   * Copies of database records on a Redis of their own, to spare the
   * database a read on every signed-in call. Off without `redisUrl`.
   */
  readonly cache: {
    readonly redisUrl?: string;
    /** The caller's User, kept `ttl` after it's read. */
    readonly users: { readonly enabled: boolean; readonly ttl: Milliseconds };
    /**
     * Registered devices (the per-call device check), kept `ttl` after
     * they're read, and dropped when one changes.
     */
    readonly devices: {
      readonly enabled: boolean;
      readonly ttl: Milliseconds;
    };
  };
}

/** Every problem with the env, one per line. Never holds a value. */
export class ConfigError extends Error {
  readonly problems: string[];

  constructor(problems: string[]) {
    super(
      `Invalid configuration:\n${problems.map((p) => `  ${p}`).join('\n')}`,
    );
    this.name = 'ConfigError';
    this.problems = problems;
  }
}

// ── Field types ─────────────────────────────────────────────────────────────

type Field<T> = z.ZodType<T, string>;

/** A value parsed from its text; undefined from `parse` is a problem. */
function textField<T>(
  parse: (text: string) => T | undefined,
  expected: string,
): Field<T> {
  return z.string().transform((value, ctx): T => {
    const result = parse(value.trim());
    if (result === undefined) {
      ctx.addIssue({ code: 'custom', message: `expected ${expected}` });
      return z.NEVER;
    }
    return result;
  });
}

const emptyToUndefined = (value: unknown): unknown =>
  typeof value === 'string' && value.trim() === '' ? undefined : value;

/** Unset or empty → the default, written as the docs write it. */
function withDefault<T>(field: Field<T>, text: string) {
  return z.preprocess(emptyToUndefined, field.prefault(text));
}

/** Unset or empty → undefined. */
function optional<T>(field: Field<T>) {
  return z.preprocess(emptyToUndefined, field.optional());
}

const oneOf = <const T extends string>(values: readonly T[]): Field<T> =>
  textField(
    (text) => values.find((v) => v === text),
    values.map((v) => `"${v}"`).join(' or '),
  );

const bool: Field<boolean> = textField(
  (text) => ({ true: true, false: false })[text.toLowerCase()],
  '"true" or "false"',
);

const count: Field<number> = textField(
  (text) =>
    /^\d+$/.test(text) && Number(text) >= 1 ? Number(text) : undefined,
  'a whole number of at least 1',
);

const countOrUnlimited: Field<number | null> = textField(
  (text) =>
    text.toLowerCase() === 'unlimited'
      ? null
      : /^\d+$/.test(text) && Number(text) >= 1
        ? Number(text)
        : undefined,
  'a whole number of at least 1, or "unlimited"',
);

const port: Field<number> = textField(
  (text) =>
    /^\d+$/.test(text) && Number(text) >= 1 && Number(text) <= 65535
      ? Number(text)
      : undefined,
  'a port from 1 to 65535',
);

function sizeBetween(min: Bytes, max: Bytes, expected: string): Field<Bytes> {
  return textField((text) => {
    const size = parseSize(text);
    return size !== undefined && size >= min && size <= max ? size : undefined;
  }, expected);
}

const size = sizeBetween(
  1,
  Number.MAX_SAFE_INTEGER,
  'a size such as 8KB or 10MB',
);

/** An item size: up to the largest item, which "unlimited" also means. */
const itemSize: Field<Bytes> = textField((text) => {
  if (text.toLowerCase() === 'unlimited') {
    return ITEM_MAX_SIZE;
  }
  const value = parseSize(text);
  return value !== undefined && value >= 1 && value <= ITEM_MAX_SIZE
    ? value
    : undefined;
}, 'a size of at most 10GB, or "unlimited" (10GB)');

const duration: Field<Milliseconds> = textField(
  parseDuration,
  'a duration such as 30s, 10m, 24h or 7d',
);

const durationUpTo = (max: Milliseconds, expected: string) =>
  textField((text) => {
    const value = parseDuration(text);
    return value !== undefined && value <= max ? value : undefined;
  }, expected);

/** What a timer waits for. Node's hold 24.8 days at most, and fire at once for more. */
const timerDuration: Field<Milliseconds> = durationUpTo(
  24 * 24 * HOUR,
  'a duration of at most 24d, such as 30s',
);

/** S3 and Google Cloud Storage sign a URL for 7 days at most. */
const urlDuration: Field<Milliseconds> = durationUpTo(
  7 * 24 * HOUR,
  'a duration of at most 7d, such as 15m',
);

const countRate: Field<RateLimit> = textField(
  (text) => parseRate(text, 'count'),
  'a count per period such as 600/1m',
);

const sizeRate: Field<RateLimit> = textField(
  (text) => parseRate(text, 'size'),
  'a size per period such as 10GB/1h',
);

function list(check: (entry: string) => boolean, expected: string) {
  return textField((text) => {
    const entries = text
      .split(',')
      .map((e) => e.trim())
      .filter((e) => e !== '');
    return entries.every(check) ? entries : undefined;
  }, expected);
}

const isOrigin = (entry: string): boolean => {
  try {
    const url = new URL(entry);
    return /^https?:$/.test(url.protocol) && url.origin === entry;
  } catch {
    return false;
  }
};

function url(schemes: readonly string[], expected: string): Field<string> {
  return textField((text) => {
    try {
      return schemes.includes(new URL(text).protocol) ? text : undefined;
    } catch {
      return undefined;
    }
  }, expected);
}

/** The API's own address, perhaps under a proxy's path; no `/` at the end. */
const publicUrl: Field<string> = textField((text) => {
  try {
    const url = new URL(text);
    return /^https?:$/.test(url.protocol) &&
      url.username === '' &&
      url.password === '' &&
      !/[?#]/.test(text)
      ? `${url.origin}${url.pathname}`.replace(/\/+$/, '')
      : undefined;
  } catch {
    return undefined;
  }
}, 'an http:// or https:// URL such as https://api.example.com');

/** As long as the HMAC-SHA-256 key it becomes. */
const SIGNING_SECRET_MIN_LENGTH = 32;

/** Long enough that no one guesses it by trying, as a signing secret. */
const PROXY_SECRET_MIN_LENGTH = 32;

/**
 * "<random>" isn't a secret: it asks for a new random one at each start (null
 * here). Some tools that read .env files keep the quotes around it.
 */
const signingSecret: Field<string | null> = textField(
  (text) =>
    text === '<random>' || text === '"<random>"'
      ? null
      : text.length >= SIGNING_SECRET_MIN_LENGTH
        ? text
        : undefined,
  `at least ${SIGNING_SECRET_MIN_LENGTH} characters, or "<random>" for a new one at each start`,
);

/**
 * Visible ASCII only: a header carries those bytes as they are, while Node
 * reads any other byte as Latin-1, so a secret with one would never match.
 */
const proxySecret: Field<string> = textField(
  (text) =>
    text.length >= PROXY_SECRET_MIN_LENGTH && /^[\x21-\x7E]+$/.test(text)
      ? text
      : undefined,
  `at least ${PROXY_SECRET_MIN_LENGTH} visible ASCII characters (no spaces)`,
);

/** An HTTP header name (RFC 9110 token). */
const headerName: Field<string> = textField(
  (text) => (/^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/.test(text) ? text : undefined),
  'an HTTP header name',
);

const text: Field<string> = z.string().transform((value) => value.trim());

// ── The schema ──────────────────────────────────────────────────────────────

const schema = z.object({
  PORT: withDefault(port, '8080'),
  REQUEST_MAX_SIZE: withDefault(size, '1MB'),
  CORS_ORIGINS: withDefault(
    list(isOrigin, 'comma-separated origins such as https://app.example.com'),
    'http://localhost:5173',
  ),
  CORS_PREFLIGHT_MAX_AGE: withDefault(duration, '2h'),
  REDIS_URL: withDefault(
    url(['redis:', 'rediss:'], 'a redis:// or rediss:// URL'),
    'redis://localhost:6379',
  ),
  DATABASE_DRIVER: withDefault(oneOf(['postgres', 'mongodb']), 'postgres'),
  POSTGRES_URL: withDefault(
    url(['postgres:', 'postgresql:'], 'a postgres:// URL'),
    'postgres://clipboard:clipboard@localhost:5432/clipboard',
  ),
  // Not parsed as a URL: a replica set lists several hosts
  // (mongodb://h1,h2,h3/clipboard), which the driver reads and URL can't.
  MONGODB_URI: withDefault(
    textField(
      (text) => (/^mongodb(\+srv)?:\/\/\S+$/.test(text) ? text : undefined),
      'a mongodb:// or mongodb+srv:// URI',
    ),
    'mongodb://localhost:27017/clipboard',
  ),

  STORAGE_DRIVER: withDefault(oneOf(['disk', 's3', 'gcs']), 'disk'),
  STORAGE_DISK_PATH: withDefault(text, './data/blobs'),
  // Unset: http://localhost:<PORT>.
  API_PUBLIC_URL: optional(publicUrl),
  STORAGE_DISK_SIGNING_SECRET: withDefault(signingSecret, '<random>'),
  S3_ENDPOINT: optional(url(['http:', 'https:'], 'an http:// or https:// URL')),
  S3_REGION: optional(text),
  S3_BUCKET: optional(text),
  S3_ACCESS_KEY_ID: optional(text),
  S3_SECRET_ACCESS_KEY: optional(text),
  GCS_BUCKET: optional(text),

  AUTH_PROVIDER: withDefault(oneOf(['none', 'firebase']), 'none'),
  AUTH_VERIFIER: withDefault(oneOf(['firebase', 'gateway']), 'firebase'),
  AUTH_GATEWAY_HEADER: withDefault(headerName, 'X-Endpoint-API-UserInfo'),
  FIREBASE_PROJECT_ID: optional(text),

  TRUSTED_IP_HEADER: optional(headerName),
  // Unset: no check.
  TRUSTED_PROXY_SECRET: optional(proxySecret),
  TRUSTED_PROXY_SECRET_HEADER: withDefault(headerName, 'X-Proxy-Secret'),
  BLOCKED_IPS: optional(
    list(() => true, 'comma-separated IPs and CIDR ranges'),
  ),
  ANONYMOUS_CREATE_DISABLED: withDefault(bool, 'false'),

  DEFAULT_TIER: withDefault(oneOf(['free', 'paid']), 'free'),
  LIMIT_ANONYMOUS_MAX_ITEM_SIZE: withDefault(itemSize, '10GB'),
  LIMIT_FREE_MAX_ITEM_SIZE: withDefault(itemSize, '10GB'),
  LIMIT_PAID_MAX_ITEM_SIZE: withDefault(itemSize, '10GB'),
  LIMIT_ANONYMOUS_CLIPBOARD_MAX_DEVICES: withDefault(
    countOrUnlimited,
    'unlimited',
  ),
  LIMIT_FREE_CLIPBOARD_MAX_DEVICES: withDefault(countOrUnlimited, 'unlimited'),
  LIMIT_PAID_CLIPBOARD_MAX_DEVICES: withDefault(countOrUnlimited, 'unlimited'),
  LIMIT_ANONYMOUS_MAX_CLIPBOARDS: withDefault(countOrUnlimited, '1'),
  LIMIT_FREE_MAX_CLIPBOARDS: withDefault(countOrUnlimited, 'unlimited'),
  LIMIT_PAID_MAX_CLIPBOARDS: withDefault(countOrUnlimited, 'unlimited'),
  LIMIT_FREE_MAX_DEVICES: withDefault(countOrUnlimited, '10'),
  LIMIT_PAID_MAX_DEVICES: withDefault(countOrUnlimited, 'unlimited'),

  CLIPBOARD_IDLE_TTL: withDefault(duration, '10m'),
  CLIPBOARD_MAX_LIFETIME: withDefault(duration, '24h'),
  CLIPBOARD_CODE_COOLDOWN: withDefault(duration, '7d'),
  CLIPBOARD_MAX_PENDING: withDefault(count, '20'),
  CLIPBOARD_SWEEP_INTERVAL: withDefault(timerDuration, '5s'),

  ITEM_STORAGE_GRACE: withDefault(duration, '20m'),
  CLIPBOARD_MAX_ITEMS: withDefault(count, '100'),
  CLIPBOARD_MAX_UPLOADED_ITEMS: withDefault(count, '300'),
  ITEM_HEADER_MAX_SIZE: withDefault(size, '8KB'),
  ITEM_PART_SIZE: withDefault(
    sizeBetween(
      ITEM_PART_SIZE_MIN,
      ITEM_PART_SIZE_MAX,
      'a size from 5MB to 16MB',
    ),
    '16MB',
  ),
  ITEM_UPLOAD_URL_TTL: withDefault(urlDuration, '15m'),
  ITEM_DOWNLOAD_URL_TTL: withDefault(urlDuration, '5m'),
  BLOB_SWEEP_INTERVAL: withDefault(timerDuration, '1m'),
  BLOB_LIST_INTERVAL: withDefault(duration, '1h'),

  PRESENCE_TTL: withDefault(timerDuration, '1m'),
  STREAM_MAX_PER_IP: withDefault(count, '1000'),
  PRESENCE_MAX_NEARBY: withDefault(count, '50'),
  STREAM_EVENT_INTERVAL: withDefault(timerDuration, '1s'),
  STREAM_PING_INTERVAL: withDefault(timerDuration, '1m'),
  STREAM_CLEANUP_WAIT: withDefault(timerDuration, '5s'),

  RATE_LIMIT_ENABLED: withDefault(bool, 'true'),
  RATE_LIMIT_PUBLIC_PER_IP: withDefault(countRate, '600/1m'),
  RATE_LIMIT_AUTH_PER_USER: withDefault(countRate, '600/1m'),
  RATE_LIMIT_CODES_PER_IP: withDefault(countRate, '100/1h'),
  RATE_LIMIT_CODES_PER_USER: withDefault(countRate, '30/1h'),
  RATE_LIMIT_LOOKUPS_PER_IP: withDefault(countRate, '30/1m'),
  RATE_LIMIT_JOINS_PER_IP: withDefault(countRate, '60/1h'),
  RATE_LIMIT_UPLOAD_BYTES_PER_IP: withDefault(sizeRate, '10GB/1h'),
  RATE_LIMIT_UPLOAD_BYTES_PER_USER: withDefault(sizeRate, '100GB/1h'),
  RATE_LIMIT_DOWNLOADS_PER_IP: withDefault(countRate, '6000/1h'),
  RATE_LIMIT_DOWNLOAD_BYTES_PER_IP: withDefault(sizeRate, '100GB/1h'),

  // Unset: no cache.
  CACHE_REDIS_URL: optional(
    url(['redis:', 'rediss:'], 'a redis:// or rediss:// URL'),
  ),
  CACHE_USERS_ENABLED: withDefault(bool, 'true'),
  CACHE_USERS_TTL: withDefault(duration, '5m'),
  CACHE_DEVICES_ENABLED: withDefault(bool, 'true'),
  CACHE_DEVICES_TTL: withDefault(duration, '5m'),
});

type Env = z.output<typeof schema>;

/** Every variable the API reads, for .env.sample and docs checks. */
export const SERVER_ENV_NAMES: readonly string[] = Object.keys(schema.shape);

// ── Loading ─────────────────────────────────────────────────────────────────

/**
 * Validates the API's env and applies the defaults. Throws a ConfigError
 * listing every problem; `warnings` are for settings the API runs without
 * (Firebase login without a project falls back to no login, blobs on disk
 * without the API's public address).
 */
export function loadServerConfig(
  env: Readonly<Record<string, string | undefined>>,
): { config: ServerConfig; warnings: string[] } {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    throw new ConfigError(
      parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`),
    );
  }
  const e = parsed.data;
  const problems: string[] = [];
  const warnings: string[] = [];

  if (e.CLIPBOARD_MAX_LIFETIME < e.CLIPBOARD_IDLE_TTL) {
    problems.push(
      'CLIPBOARD_MAX_LIFETIME: must be at least CLIPBOARD_IDLE_TTL',
    );
  }
  if (e.REQUEST_MAX_SIZE <= e.ITEM_HEADER_MAX_SIZE) {
    problems.push('REQUEST_MAX_SIZE: must be more than ITEM_HEADER_MAX_SIZE');
  }
  const storage = storageConfig(e, problems, warnings);
  const auth = authConfig(e, warnings);
  if (problems.length > 0) {
    throw new ConfigError(problems);
  }

  const config: ServerConfig = {
    port: e.PORT,
    requestMaxSize: e.REQUEST_MAX_SIZE,
    corsOrigins: e.CORS_ORIGINS,
    corsPreflightMaxAge: e.CORS_PREFLIGHT_MAX_AGE,
    redisUrl: e.REDIS_URL,
    database:
      e.DATABASE_DRIVER === 'postgres'
        ? { driver: 'postgres', url: e.POSTGRES_URL }
        : { driver: 'mongodb', uri: e.MONGODB_URI },
    storage: storage!,
    auth,
    trustedIpHeader: e.TRUSTED_IP_HEADER,
    ...(e.TRUSTED_PROXY_SECRET === undefined
      ? {}
      : {
          trustedProxy: {
            secret: e.TRUSTED_PROXY_SECRET,
            header: e.TRUSTED_PROXY_SECRET_HEADER,
          },
        }),
    blockedIps: e.BLOCKED_IPS ?? [],
    anonymousCreateDisabled: e.ANONYMOUS_CREATE_DISABLED,
    defaultTier: e.DEFAULT_TIER,
    tiers: {
      anonymous: {
        maxItemSize: e.LIMIT_ANONYMOUS_MAX_ITEM_SIZE,
        clipboardMaxDevices: e.LIMIT_ANONYMOUS_CLIPBOARD_MAX_DEVICES,
        maxClipboards: e.LIMIT_ANONYMOUS_MAX_CLIPBOARDS,
      },
      free: {
        maxItemSize: e.LIMIT_FREE_MAX_ITEM_SIZE,
        clipboardMaxDevices: e.LIMIT_FREE_CLIPBOARD_MAX_DEVICES,
        maxClipboards: e.LIMIT_FREE_MAX_CLIPBOARDS,
      },
      paid: {
        maxItemSize: e.LIMIT_PAID_MAX_ITEM_SIZE,
        clipboardMaxDevices: e.LIMIT_PAID_CLIPBOARD_MAX_DEVICES,
        maxClipboards: e.LIMIT_PAID_MAX_CLIPBOARDS,
      },
    },
    maxDevices: {
      free: e.LIMIT_FREE_MAX_DEVICES,
      paid: e.LIMIT_PAID_MAX_DEVICES,
    },
    clipboards: {
      idleTtl: e.CLIPBOARD_IDLE_TTL,
      maxLifetime: e.CLIPBOARD_MAX_LIFETIME,
      codeCooldown: e.CLIPBOARD_CODE_COOLDOWN,
      maxPending: e.CLIPBOARD_MAX_PENDING,
      sweepInterval: e.CLIPBOARD_SWEEP_INTERVAL,
    },
    streams: {
      eventInterval: e.STREAM_EVENT_INTERVAL,
      pingInterval: e.STREAM_PING_INTERVAL,
      cleanupWait: e.STREAM_CLEANUP_WAIT,
    },
    items: {
      storageGrace: e.ITEM_STORAGE_GRACE,
      maxItems: e.CLIPBOARD_MAX_ITEMS,
      maxUploadedItems: e.CLIPBOARD_MAX_UPLOADED_ITEMS,
      headerMaxSize: e.ITEM_HEADER_MAX_SIZE,
      partSize: e.ITEM_PART_SIZE,
      uploadUrlTtl: e.ITEM_UPLOAD_URL_TTL,
      downloadUrlTtl: e.ITEM_DOWNLOAD_URL_TTL,
      blobSweepInterval: e.BLOB_SWEEP_INTERVAL,
      blobListInterval: e.BLOB_LIST_INTERVAL,
    },
    presence: {
      ttl: e.PRESENCE_TTL,
      streamMaxPerIp: e.STREAM_MAX_PER_IP,
      maxNearby: e.PRESENCE_MAX_NEARBY,
    },
    rateLimits: {
      enabled: e.RATE_LIMIT_ENABLED,
      publicPerIp: e.RATE_LIMIT_PUBLIC_PER_IP,
      authPerUser: e.RATE_LIMIT_AUTH_PER_USER,
      codesPerIp: e.RATE_LIMIT_CODES_PER_IP,
      codesPerUser: e.RATE_LIMIT_CODES_PER_USER,
      lookupsPerIp: e.RATE_LIMIT_LOOKUPS_PER_IP,
      joinsPerIp: e.RATE_LIMIT_JOINS_PER_IP,
      uploadBytesPerIp: e.RATE_LIMIT_UPLOAD_BYTES_PER_IP,
      uploadBytesPerUser: e.RATE_LIMIT_UPLOAD_BYTES_PER_USER,
      downloadsPerIp: e.RATE_LIMIT_DOWNLOADS_PER_IP,
      downloadBytesPerIp: e.RATE_LIMIT_DOWNLOAD_BYTES_PER_IP,
    },
    cache: {
      redisUrl: e.CACHE_REDIS_URL,
      users: { enabled: e.CACHE_USERS_ENABLED, ttl: e.CACHE_USERS_TTL },
      devices: { enabled: e.CACHE_DEVICES_ENABLED, ttl: e.CACHE_DEVICES_TTL },
    },
  };
  return { config, warnings };
}

const isLocal = (origin: string): boolean =>
  /^(localhost|127\.0\.0\.1|\[::1\])$/.test(new URL(origin).hostname);

function storageConfig(
  e: Env,
  problems: string[],
  warnings: string[],
): StorageConfig | undefined {
  switch (e.STORAGE_DRIVER) {
    case 'disk':
      if (e.API_PUBLIC_URL === undefined && !e.CORS_ORIGINS.every(isLocal)) {
        warnings.push(
          "API_PUBLIC_URL isn't set, so browsers on other devices can't upload or download: the URLs they get say localhost. Set it to the API's address as they reach it.",
        );
      }
      return {
        driver: 'disk',
        diskPath: e.STORAGE_DISK_PATH,
        publicUrl: e.API_PUBLIC_URL ?? `http://localhost:${e.PORT}`,
        signingSecret: e.STORAGE_DISK_SIGNING_SECRET ?? undefined,
      };
    case 's3':
      if (e.S3_BUCKET === undefined) {
        problems.push('S3_BUCKET: needed with STORAGE_DRIVER=s3');
        return undefined;
      }
      if (
        (e.S3_ACCESS_KEY_ID === undefined) !==
        (e.S3_SECRET_ACCESS_KEY === undefined)
      ) {
        problems.push(
          e.S3_ACCESS_KEY_ID === undefined
            ? 'S3_ACCESS_KEY_ID: needed with S3_SECRET_ACCESS_KEY'
            : 'S3_SECRET_ACCESS_KEY: needed with S3_ACCESS_KEY_ID',
        );
        return undefined;
      }
      return {
        driver: 's3',
        bucket: e.S3_BUCKET,
        endpoint: e.S3_ENDPOINT,
        region: e.S3_REGION,
        accessKeyId: e.S3_ACCESS_KEY_ID,
        secretAccessKey: e.S3_SECRET_ACCESS_KEY,
      };
    case 'gcs':
      if (e.GCS_BUCKET === undefined) {
        problems.push('GCS_BUCKET: needed with STORAGE_DRIVER=gcs');
        return undefined;
      }
      return { driver: 'gcs', bucket: e.GCS_BUCKET };
  }
}

function authConfig(e: Env, warnings: string[]): AuthConfig {
  if (e.AUTH_PROVIDER === 'none') {
    return { provider: 'none' };
  }
  if (e.AUTH_VERIFIER === 'gateway') {
    return {
      provider: 'firebase',
      verifier: 'gateway',
      gatewayHeader: e.AUTH_GATEWAY_HEADER,
      firebaseProjectId: e.FIREBASE_PROJECT_ID,
    };
  }
  if (e.FIREBASE_PROJECT_ID === undefined) {
    warnings.push(
      'AUTH_PROVIDER=firebase needs FIREBASE_PROJECT_ID (or AUTH_VERIFIER=gateway): running without login, as AUTH_PROVIDER=none.',
    );
    return { provider: 'none' };
  }
  return {
    provider: 'firebase',
    verifier: 'firebase',
    firebaseProjectId: e.FIREBASE_PROJECT_ID,
  };
}
