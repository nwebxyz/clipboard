import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { blobKey, blobPrefix, type Upload } from '../stores/storage';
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
import { s3Storage } from './s3';

/* STORAGE_DRIVER=s3 against a stand-in that checks every signed URL. */

const secretAccessKey = 'test-secret-key';
const keys = { accessKeyId: 'test-key', secretAccessKey };
const soon = () => Date.now() + 60_000;

const openStub = () => startBucketStub({ service: 's3', secretAccessKey });
const storageOn = (stub: BucketStub) =>
  s3Storage({ driver: 's3', bucket: STUB_BUCKET, endpoint: stub.url, ...keys });

blobStorageContract('s3', async () => {
  const stub = await openStub();
  return { storage: storageOn(stub), ...httpTab, close: () => stub.close() };
});

describe('s3', () => {
  let stub: BucketStub;
  beforeEach(async () => {
    stub = await openStub();
  });
  afterEach(() => stub.close());

  const upload = (): Upload => ({
    key: blobKey(newId(), newId()),
    uploadId: 'u1',
    size: 25,
    partSize: 10,
  });

  test("a part's URL has the bucket in its path and signs the exact size, and no checksum", async () => {
    const u = upload();
    const url = new URL(await storageOn(stub).signPart(u, 3, soon()));
    expect(url.origin).toBe(stub.url);
    expect(url.pathname).toBe(`/${STUB_BUCKET}/${u.key}`);
    expect(url.searchParams.get('X-Amz-SignedHeaders')).toBe(
      'content-length;host',
    );
    expect(url.searchParams.get('X-Amz-Credential')).toContain('/us-east-1/');
    expect(url.search.toLowerCase()).not.toContain('checksum');
  });

  test('on AWS, the bucket is in the host name and the region is the one given', async () => {
    const aws = s3Storage({
      driver: 's3',
      bucket: 'my-bucket',
      region: 'eu-west-1',
      ...keys,
    });
    const url = new URL(await aws.signDownload('clipboards/a/b', soon()));
    expect(url.host).toBe('my-bucket.s3.eu-west-1.amazonaws.com');
    expect(url.searchParams.get('X-Amz-Credential')).toContain('/eu-west-1/');
  });

  test('another key signs nothing', async () => {
    const other = s3Storage({
      driver: 's3',
      bucket: STUB_BUCKET,
      endpoint: stub.url,
      accessKeyId: 'test-key',
      secretAccessKey: 'another',
    });
    const url = await other.signDownload(blobKey(newId(), newId()), soon());
    expect((await httpTab.get(url)).status).toBe(403);
  });

  test("a delete storage refuses isn't taken for done", async () => {
    const storage = storageOn(stub);
    const key = blobKey(newId(), newId());
    stub.failOnce((r) => r.method === 'DELETE', 403);
    await expect(storage.remove(key)).rejects.toThrow();
    await storage.startUpload(key, { size: 1, partSize: 1, expiresAt: soon() });
    stub.failOnce((r) => r.method === 'DELETE', 403);
    await expect(
      storage.removePrefix(key.slice(0, key.lastIndexOf('/') + 1)),
    ).rejects.toThrow();
  });

  test('a call storage never answers ends', async () => {
    const silent = await startSilentServer();
    const storage = s3Storage(
      { driver: 's3', bucket: STUB_BUCKET, endpoint: silent.url, ...keys },
      { callTimeout: 100 },
    );
    await expect(storage.remove(blobKey(newId(), newId()))).rejects.toThrow();
    await silent.close();
  });

  test('only a whole clipboard is a prefix to remove', async () => {
    const storage = storageOn(stub);
    for (const prefix of [
      '',
      'clipboards/',
      blobPrefix(newId()).slice(0, -1),
    ]) {
      await expect(storage.removePrefix(prefix)).rejects.toThrow();
    }
    expect(stub.requests).toEqual([]);
  });
});
