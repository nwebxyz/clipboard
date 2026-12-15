import type { DatabaseConfig } from '@clipboard/config/server';
import type { Database } from './database';
import { connectMongo } from './mongo/client';
import { mongoUserStore } from './mongo/users';
import { createPool } from './postgres/client';
import { runMigrations } from './postgres/migrations';
import { postgresUserStore } from './postgres/users';

/** Opens DATABASE_DRIVER's database. PostgreSQL migrates first. */
export async function openDatabase(config: DatabaseConfig): Promise<Database> {
  if (config.driver === 'postgres') {
    const pool = createPool(config.url);
    try {
      await runMigrations(pool);
    } catch (err) {
      await pool.end();
      throw err;
    }
    return { users: postgresUserStore(pool), close: () => pool.end() };
  }
  const client = await connectMongo(config.uri);
  return { users: mongoUserStore(client.db()), close: () => client.close() };
}
