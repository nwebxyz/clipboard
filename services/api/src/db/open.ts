import type { DatabaseConfig } from '@clipboard/config/server';
import type { Database } from './database';
import { connectMongo } from './mongo/client';
import { mongoDeviceStore } from './mongo/devices';
import { mongoUserStore } from './mongo/users';
import { createPool } from './postgres/client';
import { postgresDeviceStore } from './postgres/devices';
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
    return {
      users: postgresUserStore(pool),
      devices: postgresDeviceStore(pool),
      close: () => pool.end(),
    };
  }
  if (config.driver === 'mongodb') {
    const client = await connectMongo(config.uri);
    try {
      return {
        users: mongoUserStore(client.db()),
        devices: await mongoDeviceStore(client.db()),
        close: () => client.close(),
      };
    } catch (err) {
      await client.close();
      throw err;
    }
  }
  // Config lets through only the drivers above; this catches one added there
  // but not here (and fails typechecking until it is).
  throw unsupported(config);
}

function unsupported(config: never): Error {
  const { driver } = config as { driver: unknown };
  return new Error(`DATABASE_DRIVER "${String(driver)}" is not supported`);
}
