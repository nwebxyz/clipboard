import { runner } from 'node-pg-migrate';
import type pg from 'pg';
import { log } from '../../log';
import { POSTGRES_MIGRATIONS_DIR } from '../../paths';

/*
 * PostgreSQL schema migrations: plain SQL files in services/api/migrations/
 * postgres, one per change (`yarn workspace @clipboard/api migrate:create
 * <name>`), applied by node-pg-migrate in name order and recorded in
 * pgmigrations. The API applies what's pending when it starts. Several
 * instances may start at once: an advisory lock makes the others wait, then
 * find nothing to do. Each file runs in its own transaction. Never edit a file
 * that has shipped; add the next one.
 */

export interface MigrationOptions {
  /** Defaults to POSTGRES_MIGRATIONS_DIR. */
  readonly dir?: string;
  /** 'up' (default) applies every pending file; 'down' undoes the last. */
  readonly direction?: 'up' | 'down';
  /** How many to undo with 'down' (default 1). */
  readonly count?: number;
}

export async function runMigrations(
  pool: pg.Pool,
  options: MigrationOptions = {},
): Promise<void> {
  const client = await pool.connect();
  try {
    await runner({
      dbClient: client,
      dir: options.dir ?? POSTGRES_MIGRATIONS_DIR,
      direction: options.direction ?? 'up',
      ...(options.count === undefined ? {} : { count: options.count }),
      migrationsTable: 'pgmigrations',
      checkOrder: true,
      advisoryLockMode: 'wait',
      logger: {
        info: (message) => log.info('postgres migrations', { detail: message }),
        warn: (message) => log.warn('postgres migrations', { detail: message }),
        error: (message) =>
          log.error('postgres migrations', { detail: message }),
      },
    });
  } finally {
    client.release();
  }
}
