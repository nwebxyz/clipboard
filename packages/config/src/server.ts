// The API's env schema: '@clipboard/config/server'. Kept out of the main
// entry, which the web and mobile apps bundle: the schema brings zod along.
export {
  parseDuration,
  parseRate,
  parseSize,
  type RateLimit,
} from './env/formats';
export {
  type AuthConfig,
  ConfigError,
  type DatabaseConfig,
  loadServerConfig,
  RATE_LIMIT_NAMES,
  type RateLimitName,
  SERVER_ENV_NAMES,
  type ServerConfig,
  type ServerTierLimits,
  type StorageConfig,
} from './env/server';
