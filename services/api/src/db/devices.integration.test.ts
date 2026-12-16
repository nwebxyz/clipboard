import { MongoClient } from 'mongodb';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  deviceRecord,
  describeDeviceStore,
} from '../testing/deviceStoreContract';
import { freshMongo, freshPostgres } from '../testing/integration';
import type { Database } from './database';
import { openDatabase } from './open';

/*
 * DeviceStore on PostgreSQL and MongoDB, against docker-compose. Records follow
 * proto rule 8: proto field names, enums by name, native dates.
 */

async function postgres() {
  const fresh = await freshPostgres();
  const db = await openDatabase({ driver: 'postgres', url: fresh.url });
  return { fresh, db };
}

async function mongo() {
  const fresh = await freshMongo();
  const db = await openDatabase({ driver: 'mongodb', uri: fresh.uri });
  return { fresh, db };
}

describeDeviceStore('PostgreSQL', async () => {
  const { fresh, db } = await postgres();
  return {
    devices: db.devices,
    users: db.users,
    close: async () => {
      await db.close();
      await fresh.drop();
    },
  };
});

describeDeviceStore('MongoDB', async () => {
  const { fresh, db } = await mongo();
  return {
    devices: db.devices,
    users: db.users,
    close: async () => {
      await db.close();
      await fresh.drop();
    },
  };
});

const storedInfo = {
  name: 'Mango',
  type: 'TYPE_DESKTOP',
  os: 'OS_MACOS',
  client: 'CLIENT_CHROME',
};

describe('PostgreSQL rows', () => {
  let fresh: Awaited<ReturnType<typeof freshPostgres>>;
  let db: Database;
  let pool: pg.Pool;

  beforeAll(async () => {
    ({ fresh, db } = await postgres());
    pool = new pg.Pool({ connectionString: fresh.url });
  });
  afterAll(async () => {
    await pool.end();
    await db.close();
    await fresh.drop();
  });

  test('the row: proto field names, enums by name, dates', async () => {
    await db.users.getOrCreate('u1', 1);
    await db.devices.create(deviceRecord('u1', { id: 'd1' }));
    const { rows } = await pool.query('SELECT * FROM devices WHERE id = $1', [
      'd1',
    ]);
    expect(rows[0]).toMatchObject({
      id: 'd1',
      user_id: 'u1',
      info: storedInfo,
      signing_algorithm: 'KEY_ALGORITHM_ED25519',
      last_seen_at: null,
    });
    expect(rows[0].created_at).toBeInstanceOf(Date);
    expect(rows[0].signing_public_key).toHaveLength(32);
  });
});

describe('MongoDB documents', () => {
  let fresh: Awaited<ReturnType<typeof freshMongo>>;
  let db: Database;
  let client: MongoClient;

  beforeAll(async () => {
    ({ fresh, db } = await mongo());
    client = await MongoClient.connect(fresh.uri);
  });
  afterAll(async () => {
    await client.close();
    await db.close();
    await fresh.drop();
  });

  test('the document: _id, enums by name, dates', async () => {
    await db.devices.create(deviceRecord('u1', { id: 'd1' }));
    const doc = await client
      .db()
      .collection('devices')
      .findOne({ _id: 'd1' as never });
    expect(doc).toMatchObject({
      _id: 'd1',
      user_id: 'u1',
      info: storedInfo,
      signing_algorithm: 'KEY_ALGORITHM_ED25519',
      created_at: expect.any(Date),
    });
    expect(doc).not.toHaveProperty('id');
  });

  test('devices are indexed by user and creation time', async () => {
    const indexes = await client.db().collection('devices').indexes();
    expect(indexes.map((i) => i.key)).toContainEqual({
      user_id: 1,
      created_at: 1,
    });
  });
});
