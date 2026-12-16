import { Tier } from '@clipboard/proto-gen';
import { MongoClient } from 'mongodb';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { freshMongo, freshPostgres } from '../testing/integration';
import type { Database } from './database';
import { openDatabase } from './open';
import { runMigrations } from './postgres/migrations';

/*
 * UserStore on PostgreSQL and MongoDB, against docker-compose. Records follow
 * proto rule 8: proto field names, enums by name, native dates.
 */

describe('PostgreSQL', () => {
  let fresh: Awaited<ReturnType<typeof freshPostgres>>;
  let db: Database;
  let pool: pg.Pool;

  beforeAll(async () => {
    fresh = await freshPostgres();
    db = await openDatabase({ driver: 'postgres', url: fresh.url });
    pool = new pg.Pool({ connectionString: fresh.url });
  });
  afterAll(async () => {
    await pool.end();
    await db.close();
    await fresh.drop();
  });

  test('getOrCreate makes a user once, with the default tier', async () => {
    const first = await db.users.getOrCreate('u1', Tier.FREE);
    expect(first.id).toBe('u1');
    expect(first.tier).toBe(Tier.FREE);
    const again = await db.users.getOrCreate('u1', Tier.PAID);
    expect(again.tier).toBe(Tier.FREE);
    expect(again.createdAt).toEqual(first.createdAt);
  });

  test('the row: proto field names, the tier by name, timestamps', async () => {
    await db.users.getOrCreate('u2', Tier.FREE);
    const { rows } = await pool.query('SELECT * FROM users WHERE id = $1', [
      'u2',
    ]);
    expect(rows[0]).toMatchObject({ id: 'u2', tier: 'TIER_FREE' });
    expect(rows[0].created_at).toBeInstanceOf(Date);
    expect(rows[0].updated_at).toBeInstanceOf(Date);
  });

  test('a tier the payments system wrote reads back', async () => {
    await db.users.getOrCreate('u3', Tier.FREE);
    await pool.query("UPDATE users SET tier = 'TIER_PAID' WHERE id = $1", [
      'u3',
    ]);
    expect((await db.users.getOrCreate('u3', Tier.FREE)).tier).toBe(Tier.PAID);
  });

  test('concurrent first calls make one user', async () => {
    const users = await Promise.all(
      Array.from({ length: 8 }, () => db.users.getOrCreate('u4', Tier.FREE)),
    );
    expect(new Set(users.map((u) => u.createdAt?.seconds)).size).toBe(1);
    const { rows } = await pool.query(
      'SELECT count(*)::int AS n FROM users WHERE id = $1',
      ['u4'],
    );
    expect(rows[0].n).toBe(1);
  });

  test('migrations run once, even from instances starting together', async () => {
    const other = await freshPostgres();
    const pools = [1, 2, 3].map(
      () => new pg.Pool({ connectionString: other.url }),
    );
    try {
      await Promise.all(pools.map((p) => runMigrations(p)));
      const { rows } = await pools[0]!.query('SELECT name FROM pgmigrations');
      expect(rows.map((r) => r.name)).toEqual([
        expect.stringMatching(/^\d+_create-users$/),
        expect.stringMatching(/^\d+_create-devices$/),
      ]);
    } finally {
      await Promise.all(pools.map((p) => p.end()));
      await other.drop();
    }
  });
});

describe('MongoDB', () => {
  let fresh: Awaited<ReturnType<typeof freshMongo>>;
  let db: Database;
  let mongo: MongoClient;

  beforeAll(async () => {
    fresh = await freshMongo();
    db = await openDatabase({ driver: 'mongodb', uri: fresh.uri });
    mongo = await MongoClient.connect(fresh.uri);
  });
  afterAll(async () => {
    await mongo.close();
    await db.close();
    await fresh.drop();
  });

  test('getOrCreate makes a user once, with the default tier', async () => {
    const first = await db.users.getOrCreate('u1', Tier.FREE);
    expect(first.id).toBe('u1');
    expect(first.tier).toBe(Tier.FREE);
    const again = await db.users.getOrCreate('u1', Tier.PAID);
    expect(again.tier).toBe(Tier.FREE);
    expect(again.createdAt).toEqual(first.createdAt);
  });

  test('the document: _id, the tier by name, dates', async () => {
    await db.users.getOrCreate('u2', Tier.FREE);
    const doc = await mongo
      .db()
      .collection('users')
      .findOne({ _id: 'u2' as never });
    expect(doc).toEqual({
      _id: 'u2',
      tier: 'TIER_FREE',
      created_at: expect.any(Date),
      updated_at: expect.any(Date),
    });
  });

  test('a tier the payments system wrote reads back', async () => {
    await db.users.getOrCreate('u3', Tier.FREE);
    await mongo
      .db()
      .collection('users')
      .updateOne({ _id: 'u3' as never }, { $set: { tier: 'TIER_PAID' } });
    expect((await db.users.getOrCreate('u3', Tier.FREE)).tier).toBe(Tier.PAID);
  });

  test('concurrent first calls make one user', async () => {
    const users = await Promise.all(
      Array.from({ length: 8 }, () => db.users.getOrCreate('u4', Tier.FREE)),
    );
    expect(new Set(users.map((u) => u.createdAt?.seconds)).size).toBe(1);
    expect(
      await mongo
        .db()
        .collection('users')
        .countDocuments({ _id: 'u4' as never }),
    ).toBe(1);
  });
});

describe('PostgreSQL migrations', () => {
  let fresh: Awaited<ReturnType<typeof freshPostgres>>;
  let pool: pg.Pool;
  let dir: string;

  const tables = async () =>
    (
      await pool.query<{ tablename: string }>(
        `SELECT tablename FROM pg_tables WHERE schemaname = 'public'
         AND tablename <> 'pgmigrations' ORDER BY tablename`,
      )
    ).rows.map((r) => r.tablename);
  const applied = async () =>
    (
      await pool.query<{ name: string }>(
        'SELECT name FROM pgmigrations ORDER BY id',
      )
    ).rows.map((r) => r.name);
  const migration = (file: string, table: string) =>
    writeFile(
      join(dir, file),
      `-- Up Migration\nCREATE TABLE ${table} (id text PRIMARY KEY);\n\n` +
        `-- Down Migration\nDROP TABLE ${table};\n`,
    );

  beforeAll(async () => {
    fresh = await freshPostgres();
    pool = new pg.Pool({ connectionString: fresh.url });
    dir = await mkdtemp(join(tmpdir(), 'clipboard-migrations-'));
  });
  afterAll(async () => {
    await pool.end();
    await fresh.drop();
    await rm(dir, { recursive: true, force: true });
  });

  test('applies each SQL file once, in order; a file added later runs alone; down undoes the last', async () => {
    await migration('1_create-a.sql', 'a');
    await migration('2_create-b.sql', 'b');
    await runMigrations(pool, { dir });
    await runMigrations(pool, { dir });
    expect(await tables()).toEqual(['a', 'b']);
    expect(await applied()).toEqual(['1_create-a', '2_create-b']);

    await migration('3_create-c.sql', 'c');
    await runMigrations(pool, { dir });
    expect(await tables()).toEqual(['a', 'b', 'c']);

    await runMigrations(pool, { dir, direction: 'down' });
    expect(await tables()).toEqual(['a', 'b']);
    expect(await applied()).toEqual(['1_create-a', '2_create-b']);
  });
});
