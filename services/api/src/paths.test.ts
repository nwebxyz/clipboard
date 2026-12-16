import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { POSTGRES_MIGRATIONS_DIR } from './paths';

test('the PostgreSQL migrations folder holds the users migration, with a down section', async () => {
  const files = await readdir(POSTGRES_MIGRATIONS_DIR);
  const users = files.find((f) => /^\d+_create-users\.sql$/.test(f));
  expect(users).toBeDefined();
  const sql = await readFile(join(POSTGRES_MIGRATIONS_DIR, users!), 'utf8');
  expect(sql).toMatch(/-- Up Migration[\s\S]*CREATE TABLE users/);
  expect(sql).toMatch(/-- Down Migration[\s\S]*DROP TABLE users/);
});
