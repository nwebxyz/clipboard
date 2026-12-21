import { loadServerConfig } from '@clipboard/config/server';
import { chmod, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { blobKey } from '../stores/storage';
import { newId } from '../testing/blobStorageContract';
import { startTestApi } from '../testing/harness';
import { openStorage } from './open';

let folder: string;
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'clipboard-open-'));
});
afterEach(() => rm(folder, { recursive: true, force: true }));

const open = (env: Record<string, string>) =>
  openStorage(loadServerConfig(env).config.storage);

test('disk: makes its folder, for its own user only, and serves its own URLs at API_PUBLIC_URL', async () => {
  const path = join(folder, 'a/b');
  const { storage, blobRoutes } = await open({
    STORAGE_DISK_PATH: path,
    API_PUBLIC_URL: 'https://x.example/api',
  });
  for (const made of [join(folder, 'a'), path]) {
    const info = await stat(made);
    expect(info.isDirectory()).toBe(true);
    expect((info.mode & 0o777).toString(8)).toBe('700');
  }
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
  // Nowhere for the SDK to find one: not this machine's AWS settings, and not
  // the EC2 metadata service, which it asks last (a CI runner once answered).
  vi.stubEnv('AWS_REGION', undefined);
  vi.stubEnv('AWS_CONFIG_FILE', join(folder, 'none'));
  vi.stubEnv('AWS_SHARED_CREDENTIALS_FILE', join(folder, 'none'));
  vi.stubEnv('AWS_EC2_METADATA_DISABLED', 'true');
  try {
    await expect(open(s3Env)).rejects.toThrow(/region/i);
    await open({ ...s3Env, S3_ENDPOINT: 'https://s3.example' });
  } finally {
    vi.unstubAllEnvs();
  }
});

const APP = 'https://app.example';

/**
 * How the API answers a tab's PUT, GET and preflight under /blobs/, when it
 * runs with the storage STORAGE_DRIVER names, wired as main.ts wires it.
 */
async function blobAnswers(env: Record<string, string>) {
  const { blobRoutes } = await open(env);
  const api = await startTestApi({
    env: { CORS_ORIGINS: APP, ...env },
    ...(blobRoutes === undefined ? {} : { blobRoutes }),
  });
  try {
    const url = `${api.url}/blobs/${blobKey(newId(), newId())}?expires=1&sig=x`;
    const put = await fetch(url, { method: 'PUT', body: 'x' });
    const get = await fetch(url);
    const preflight = await fetch(url, {
      method: 'OPTIONS',
      headers: { origin: APP, 'access-control-request-method': 'PUT' },
    });
    return {
      put: put.status,
      get: get.status,
      methods: preflight.headers.get('access-control-allow-methods'),
    };
  } finally {
    await api.close();
  }
}

test('disk: the API serves its URLs under /blobs/', async () => {
  // A wrong signature, so refused, but by the disk routes.
  expect(await blobAnswers({ STORAGE_DISK_PATH: folder })).toEqual({
    put: 403,
    get: 403,
    methods: 'GET, PUT',
  });
});

test('s3 and gcs: the bucket serves the URLs, and the API nothing under /blobs/', async () => {
  const buckets: Record<string, string>[] = [
    { ...s3Env, S3_REGION: 'eu-west-1' },
    { STORAGE_DRIVER: 'gcs', GCS_BUCKET: 'b' },
  ];
  for (const env of buckets) {
    expect((await open(env)).blobRoutes, env.STORAGE_DRIVER).toBeUndefined();
    expect(await blobAnswers(env), env.STORAGE_DRIVER).toEqual({
      put: 404,
      get: 404,
      // The RPCs' preflight: a browser doesn't even send the PUT.
      methods: expect.not.stringContaining('PUT'),
    });
  }
});
