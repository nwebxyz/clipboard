import { GoogleAuth, type JWT } from 'google-auth-library';
import { generateKeyPairSync } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { blobKey, type Upload } from '../stores/storage';
import {
  blobStorageContract,
  httpTab,
  newId,
} from '../testing/blobStorageContract';
import {
  type BucketStub,
  startBucketStub,
  startSilentServer,
  STUB_BUCKET,
} from '../testing/bucketStub';
import { gcsStorage } from './gcs';
import { STORAGE_CALLS_AT_ONCE } from './limiter';

/*
 * STORAGE_DRIVER=gcs against a stand-in that checks every signed URL, with a
 * service account made up here: nothing calls Google.
 */

const { publicKey, privateKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
});
const soon = () => Date.now() + 60_000;

const openStub = () => startBucketStub({ service: 'gcs', publicKey });
async function testAuth(): Promise<GoogleAuth> {
  const auth = new GoogleAuth({
    projectId: 'test',
    scopes: 'https://www.googleapis.com/auth/cloud-platform',
    credentials: {
      client_email: 'api@test.example',
      private_key: privateKey.export({
        type: 'pkcs8',
        format: 'pem',
      }) as string,
    },
  });
  // It signs its own access tokens instead of asking Google for them.
  ((await auth.getClient()) as JWT).useJWTAccessWithScope = true;
  return auth;
}
const storageOn = async (stub: BucketStub, auth?: GoogleAuth) =>
  gcsStorage(
    { driver: 'gcs', bucket: STUB_BUCKET },
    { endpoint: stub.url, auth: auth ?? (await testAuth()) },
  );

blobStorageContract('gcs', async () => {
  const stub = await openStub();
  return {
    storage: await storageOn(stub),
    ...httpTab,
    close: () => stub.close(),
  };
});

describe('gcs', () => {
  let stub: BucketStub;
  beforeEach(async () => {
    stub = await openStub();
  });
  afterEach(() => stub.close());

  const upload = (size = 25): Upload => ({
    key: blobKey(newId(), newId()),
    uploadId: 'u1',
    size,
    partSize: 10,
  });

  test('a call storage never answers ends', async () => {
    const silent = await startSilentServer();
    const storage = gcsStorage(
      { driver: 'gcs', bucket: STUB_BUCKET },
      { endpoint: silent.url, auth: await testAuth(), callTimeout: 100 },
    );
    const key = blobKey(newId(), newId());
    await expect(
      storage.startUpload(key, { size: 1, partSize: 1, expiresAt: soon() }),
    ).rejects.toThrow();
    await silent.close();
  });

  test("an upload carries the blob's deadline as its Custom-Time", async () => {
    const storage = await storageOn(stub);
    await storage.startUpload(blobKey(newId(), newId()), {
      size: 1,
      partSize: 1,
      expiresAt: Date.UTC(2026, 11, 20, 1, 2, 3),
    });
    expect(stub.requests.at(-1)?.headers['x-goog-custom-time']).toBe(
      '2026-12-20T01:02:03.000Z',
    );
  });

  test("a part's URL signs its exact size", async () => {
    const storage = await storageOn(stub);
    const url = new URL(await storage.signPart(upload(), 3, soon()));
    expect(url.searchParams.get('X-Goog-SignedHeaders')).toBe(
      'content-length;host',
    );
  });

  test('only so many signatures run at once', async () => {
    const auth = await testAuth();
    let running = 0;
    let most = 0;
    vi.spyOn(auth, 'sign').mockImplementation(async () => {
      most = Math.max(most, ++running);
      await new Promise((resolve) => setTimeout(resolve, 5));
      running--;
      return 'c2ln';
    });
    const storage = await storageOn(stub, auth);
    const big = upload(1000);
    await Promise.all(
      Array.from({ length: 100 }, (_, i) =>
        storage.signPart(big, i + 1, soon()),
      ),
    );
    expect(most).toBe(STORAGE_CALLS_AT_ONCE);
  });

  test('a signature Google refuses fails the call', async () => {
    const auth = await testAuth();
    vi.spyOn(auth, 'sign').mockRejectedValue(new Error('no permission'));
    await expect(
      (await storageOn(stub, auth)).signDownload(upload().key, soon()),
    ).rejects.toThrow('no permission');
  });

  test("a delete storage refuses isn't taken for done", async () => {
    stub.failOnce((r) => r.method === 'DELETE', 403);
    await expect(
      (await storageOn(stub)).remove(blobKey(newId(), newId())),
    ).rejects.toThrow();
  });
});
