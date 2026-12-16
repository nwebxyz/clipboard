import { randomBytes } from 'node:crypto';
import { MongoClient } from 'mongodb';
import pg from 'pg';

/*
 * Stores for integration tests, from docker-compose:
 *   docker compose up -d --wait redis postgres mongo
 * Every test file gets its own PostgreSQL database and MongoDB database, and
 * Redis keys under a random subject prefix in database 15, so runs never
 * touch development data.
 */

export const TEST_REDIS_URL =
  process.env['TEST_REDIS_URL'] ?? 'redis://localhost:6379/15';
const TEST_POSTGRES_URL =
  process.env['TEST_POSTGRES_URL'] ??
  'postgres://clipboard:clipboard@localhost:5432/postgres';
const TEST_MONGODB_URI =
  process.env['TEST_MONGODB_URI'] ?? 'mongodb://localhost:27017';

export const uniqueName = (prefix: string) =>
  `${prefix}_${randomBytes(6).toString('hex')}`;

/** A new, empty PostgreSQL database: its URL and how to drop it. */
export async function freshPostgres(): Promise<{
  url: string;
  drop(): Promise<void>;
}> {
  const name = uniqueName('clipboard_test');
  const admin = new pg.Client({ connectionString: TEST_POSTGRES_URL });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${name}`);
  await admin.end();
  const url = new URL(TEST_POSTGRES_URL);
  url.pathname = `/${name}`;
  return {
    url: url.toString(),
    async drop() {
      const client = new pg.Client({ connectionString: TEST_POSTGRES_URL });
      await client.connect();
      await client.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      await client.end();
    },
  };
}

/** A new MongoDB database: its URI and how to drop it. */
export async function freshMongo(): Promise<{
  uri: string;
  drop(): Promise<void>;
}> {
  const name = uniqueName('clipboard_test');
  const url = new URL(TEST_MONGODB_URI);
  url.pathname = `/${name}`;
  return {
    uri: url.toString(),
    async drop() {
      const client = await MongoClient.connect(TEST_MONGODB_URI);
      await client.db(name).dropDatabase();
      await client.close();
    },
  };
}
