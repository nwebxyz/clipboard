// Undoes the last PostgreSQL migration (or the last N), for development:
//   yarn workspace @clipboard/api migrate:down [N]
// Reads POSTGRES_URL like the API does (the repo-root .env, then defaults).
import { ConfigError, loadServerConfig } from '@clipboard/config/server';
import { createPool } from './db/postgres/client';
import { runMigrations } from './db/postgres/migrations';

const count = Number(process.argv[2] ?? '1');
if (!Number.isInteger(count) || count < 1) {
  console.error('Usage: migrate:down [N], where N is a whole number ≥ 1');
  process.exit(1);
}

let url: string;
try {
  const { database } = loadServerConfig(process.env).config;
  if (database.driver !== 'postgres') {
    console.error('migrate:down needs DATABASE_DRIVER=postgres');
    process.exit(1);
  }
  url = database.url;
} catch (err) {
  if (!(err instanceof ConfigError)) {
    throw err;
  }
  console.error(err.message);
  process.exit(1);
}

const pool = createPool(url);
try {
  await runMigrations(pool, { direction: 'down', count });
} finally {
  await pool.end();
}
