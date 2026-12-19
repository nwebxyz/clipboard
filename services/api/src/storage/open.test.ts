import { loadServerConfig } from '@clipboard/config/server';
import { chmod, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { blobKey } from '../stores/storage';
import { newId } from '../testing/blobStorageContract';
import { openStorage } from './open';

let folder: string;
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'clipboard-open-'));
});
afterEach(() => rm(folder, { recursive: true, force: true }));

const open = (env: Record<string, string>) =>
  openStorage(loadServerConfig(env).config.storage);

test('disk: makes its folder and serves its own URLs at API_PUBLIC_URL', async () => {
  const path = join(folder, 'a/b');
  const { storage, blobRoutes } = await open({
    STORAGE_DISK_PATH: path,
    API_PUBLIC_URL: 'https://x.example/api',
  });
  expect((await stat(path)).isDirectory()).toBe(true);
  expect(blobRoutes).toBeDefined();
  const key = blobKey(newId(), newId());
  expect(await storage.signDownload(key, 1)).toMatch(
    `https://x.example/api/blobs/${key}?`,
  );
});

test('disk: the same secret signs the same, "<random>" never does', async () => {
  const key = blobKey(newId(), newId());
  const sign = async (secret: string) =>
    (
      await open({
        STORAGE_DISK_PATH: folder,
        STORAGE_DISK_SIGNING_SECRET: secret,
      })
    ).storage.signDownload(key, 1);
  const secret = 's'.repeat(32);
  expect(await sign(secret)).toBe(await sign(secret));
  expect(await sign('<random>')).not.toBe(await sign('<random>'));
});

test("disk: a folder it can't make stops the start", async () => {
  await writeFile(join(folder, 'file'), '');
  await expect(
    open({ STORAGE_DISK_PATH: join(folder, 'file/blobs') }),
  ).rejects.toThrow();
});

// Root may write anywhere.
test.skipIf(process.getuid?.() === 0)(
  "disk: a folder it can't write to stops the start",
  async () => {
    await chmod(folder, 0o500);
    await expect(open({ STORAGE_DISK_PATH: folder })).rejects.toThrow();
  },
);

const s3Env = {
  STORAGE_DRIVER: 's3',
  S3_BUCKET: 'b',
  S3_ACCESS_KEY_ID: 'id',
  S3_SECRET_ACCESS_KEY: 'key',
};

test('s3: no region anywhere stops the start', async () => {
  // Nowhere for the SDK to find one: not this machine's AWS settings either.
  vi.stubEnv('AWS_REGION', undefined);
  vi.stubEnv('AWS_CONFIG_FILE', join(folder, 'none'));
  vi.stubEnv('AWS_SHARED_CREDENTIALS_FILE', join(folder, 'none'));
  try {
    await expect(open(s3Env)).rejects.toThrow(/region/i);
    await open({ ...s3Env, S3_ENDPOINT: 'https://s3.example' });
  } finally {
    vi.unstubAllEnvs();
  }
});

test('s3 and gcs: the bucket serves the URLs, not the API', async () => {
  const s3 = await open({ ...s3Env, S3_REGION: 'eu-west-1' });
  expect(s3.blobRoutes).toBeUndefined();
  const gcs = await open({ STORAGE_DRIVER: 'gcs', GCS_BUCKET: 'b' });
  expect(gcs.blobRoutes).toBeUndefined();
});
