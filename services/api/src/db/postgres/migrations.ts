import type pg from 'pg';

/*
 * PostgreSQL schema migrations, run by the API when it starts. An advisory
 * lock lets several instances start at once: one applies what's pending, the
 * others wait and then find nothing to do. Each migration runs in its own
 * transaction. Never edit a migration that has shipped; add the next one.
 */

/** "clip" in ASCII: the advisory lock every instance takes. */
const MIGRATION_LOCK = 0x636c6970;

interface Migration {
  readonly id: number;
  readonly name: string;
  readonly sql: string;
}

/** Tables hold account.v1 and device.v1 records (packages/proto rule 8). */
const MIGRATIONS: readonly Migration[] = [
  {
    id: 1,
    name: 'users',
    sql: `CREATE TABLE users (
      id text PRIMARY KEY,
      tier text NOT NULL,
      created_at timestamptz NOT NULL,
      updated_at timestamptz NOT NULL
    )`,
  },
];

export async function runMigrations(pool: pg.Pool): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK]);
    try {
      await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
        id integer PRIMARY KEY,
        name text NOT NULL,
        applied_at timestamptz NOT NULL
      )`);
      const { rows } = await client.query<{ id: number }>(
        'SELECT id FROM schema_migrations',
      );
      const applied = new Set(rows.map((r) => r.id));
      for (const migration of MIGRATIONS) {
        if (applied.has(migration.id)) continue;
        await client.query('BEGIN');
        try {
          await client.query(migration.sql);
          await client.query(
            'INSERT INTO schema_migrations (id, name, applied_at) VALUES ($1, $2, now())',
            [migration.id, migration.name],
          );
          await client.query('COMMIT');
        } catch (err) {
          await client.query('ROLLBACK');
          throw err;
        }
      }
    } finally {
      await client.query('SELECT pg_advisory_unlock($1)', [MIGRATION_LOCK]);
    }
  } finally {
    client.release();
  }
}
