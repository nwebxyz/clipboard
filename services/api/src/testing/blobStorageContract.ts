import { toBase32Lower } from '@clipboard/crypto';
import { randomBytes as nodeRandomBytes } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import {
  blobKey,
  blobPrefix,
  type BlobStorage,
  partCountOf,
  partSizeOf,
  type Upload,
} from '../stores/storage';

/*
 * What every BlobStorage does (docs/items.md, "Storage"), run on each driver.
 * `put` and `get` are the tab's side: plain requests to the signed URLs.
 */

export interface StorageUnderTest {
  readonly storage: BlobStorage;
  /** PUTs the bytes and returns the status. */
  put(url: string, body: Uint8Array): Promise<number>;
  get(
    url: string,
    range?: string,
  ): Promise<{ status: number; body: Uint8Array }>;
  close?(): Promise<void>;
}

/** The tab's side over HTTP. */
export const httpTab: Pick<StorageUnderTest, 'put' | 'get'> = {
  async put(url, body) {
    const res = await fetch(url, {
      method: 'PUT',
      body: body as Uint8Array<ArrayBuffer>,
    });
    await res.arrayBuffer();
    return res.status;
  },
  async get(url, range) {
    const res = await fetch(url, {
      headers: range === undefined ? {} : { range },
    });
    return {
      status: res.status,
      body: new Uint8Array(await res.arrayBuffer()),
    };
  },
};

/** Random bytes of any length: WebCrypto gives at most 64 KiB at once. */
export const randomBytes = (length: number): Uint8Array<ArrayBuffer> =>
  new Uint8Array(nodeRandomBytes(length));

export const newId = () => toBase32Lower(randomBytes(16));
const MINUTE = 60_000;
const soon = () => Date.now() + MINUTE;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export function blobStorageContract(
  name: string,
  open: () => Promise<StorageUnderTest>,
  /** Real services take no part under 5 MiB but the last. */
  partSize = 10,
): void {
  describe(`BlobStorage: ${name}`, () => {
    let t: StorageUnderTest;
    let clipboardId: string;
    beforeEach(async () => {
      t = await open();
      clipboardId = newId();
    });
    afterEach(async () => {
      await t.storage.removePrefix(blobPrefix(clipboardId));
      await t.close?.();
    });

    /** Bytes for two whole parts and one of 5 bytes. */
    const content = () => randomBytes(2 * partSize + 5);

    async function start(
      size: number,
      key = blobKey(clipboardId, newId()),
    ): Promise<Upload> {
      const uploadId = await t.storage.startUpload(key, {
        size,
        partSize,
        expiresAt: soon(),
      });
      return { key, uploadId, size, partSize };
    }

    const slice = (body: Uint8Array, part: number) =>
      body.slice((part - 1) * partSize, part * partSize);

    async function send(upload: Upload, body: Uint8Array): Promise<void> {
      const count = partCountOf(upload.size, partSize);
      for (let part = 1; part <= count; part++) {
        const url = await t.storage.signPart(upload, part, soon());
        expect(await t.put(url, slice(body, part))).toBe(200);
      }
    }

    async function stored(body = content()): Promise<string> {
      const upload = await start(body.length);
      await send(upload, body);
      const parts = await t.storage.listParts(upload);
      await t.storage.completeUpload(upload, parts!);
      return upload.key;
    }

    const keysOlderThan = async (before: number) => {
      const keys: string[] = [];
      for await (const page of t.storage.listOlder(before)) {
        keys.push(...page);
      }
      return keys.filter((k) => k.startsWith(blobPrefix(clipboardId))).sort();
    };

    test('parts go up one by one, are listed with their sizes, and join into one object', async () => {
      const body = content();
      const upload = await start(body.length);
      expect(await t.storage.listParts(upload)).toEqual([]);
      expect(await t.storage.objectSize(upload.key)).toBeUndefined();
      await send(upload, body);
      const parts = await t.storage.listParts(upload);
      expect(parts?.map((p) => [p.part, p.size])).toEqual([
        [1, partSize],
        [2, partSize],
        [3, 5],
      ]);
      await t.storage.completeUpload(upload, parts!);
      expect(await t.storage.objectSize(upload.key)).toBe(body.length);
      const url = await t.storage.signDownload(upload.key, soon());
      const got = await t.get(url);
      expect(got.status).toBe(200);
      expect(Buffer.compare(got.body, body)).toBe(0);
    });

    test('one small part is enough', async () => {
      const body = randomBytes(3);
      const url = await t.storage.signDownload(await stored(body), soon());
      expect((await t.get(url)).body).toEqual(body);
    });

    test('a part of any other size is refused, and not stored', async () => {
      const upload = await start(partSize + 5);
      const url = await t.storage.signPart(upload, 2, soon());
      expect(partSizeOf(upload, 2)).toBe(5);
      expect(await t.put(url, randomBytes(6))).toBeGreaterThanOrEqual(400);
      expect(await t.put(url, randomBytes(4))).toBeGreaterThanOrEqual(400);
      expect(await t.storage.listParts(upload)).toEqual([]);
    });

    test('sending a part again replaces it', async () => {
      const upload = await start(5);
      const url = await t.storage.signPart(upload, 1, soon());
      const body = randomBytes(5);
      expect(await t.put(url, randomBytes(5))).toBe(200);
      expect(await t.put(url, body)).toBe(200);
      const parts = await t.storage.listParts(upload);
      expect(parts).toHaveLength(1);
      await t.storage.completeUpload(upload, parts!);
      const got = await t.get(await t.storage.signDownload(upload.key, soon()));
      expect(got.body).toEqual(body);
    });

    test('a byte range gives those bytes', async () => {
      const body = content();
      const url = await t.storage.signDownload(await stored(body), soon());
      expect(await t.get(url, 'bytes=3-6')).toEqual({
        status: 206,
        body: body.slice(3, 7),
      });
    });

    test('a URL works only for its own blob, and only until it expires', async () => {
      const key = await stored();
      const other = await stored();
      const url = await t.storage.signDownload(key, soon());
      const altered = url.replace(key, other);
      expect(altered).not.toBe(url);
      expect((await t.get(altered)).status).toBe(403);

      const upload = await start(5);
      const short = Date.now() + 1000;
      const get = await t.storage.signDownload(key, short);
      const put = await t.storage.signPart(upload, 1, short);
      await sleep(2100);
      expect((await t.get(get)).status).toBe(403);
      expect(await t.put(put, randomBytes(5))).toBe(403);
    });

    test('a completed upload is gone, and takes no more parts', async () => {
      const upload = await start(5);
      const url = await t.storage.signPart(upload, 1, soon());
      await t.put(url, randomBytes(5));
      const parts = await t.storage.listParts(upload);
      await t.storage.completeUpload(upload, parts!);
      expect(await t.storage.listParts(upload)).toBeUndefined();
      expect(await t.put(url, randomBytes(5))).toBe(404);
      // Storage services differ on completing it again; the blob stays.
      await t.storage.completeUpload(upload, parts!).catch(() => {});
      expect(await t.storage.objectSize(upload.key)).toBe(5);
    });

    test('remove ends a running upload and deletes an object; nothing there is fine', async () => {
      const upload = await start(5);
      const url = await t.storage.signPart(upload, 1, soon());
      await t.put(url, randomBytes(5));
      await t.storage.remove(upload.key);
      expect(await t.storage.listParts(upload)).toBeUndefined();
      expect(await t.put(url, randomBytes(5))).toBe(404);

      const key = await stored();
      const get = await t.storage.signDownload(key, soon());
      await t.storage.remove(key);
      expect(await t.storage.objectSize(key)).toBeUndefined();
      expect((await t.get(get)).status).toBe(404);
      await t.storage.remove(key);
    });

    test("removePrefix takes a clipboard's objects and uploads, and no one else's", async () => {
      const keys = [await stored(), await stored(), await stored()];
      const upload = await start(5);
      const otherClipboard = newId();
      const other = await start(5, blobKey(otherClipboard, newId()));
      await t.storage.removePrefix(blobPrefix(clipboardId));
      for (const key of keys) {
        expect(await t.storage.objectSize(key)).toBeUndefined();
      }
      expect(await t.storage.listParts(upload)).toBeUndefined();
      expect(await t.storage.listParts(other)).toEqual([]);
      await t.storage.removePrefix(blobPrefix(otherClipboard));
      await t.storage.removePrefix(blobPrefix(otherClipboard));
    });

    test('listOlder gives objects and running uploads by when their upload started', async () => {
      const keys = [await stored(), await stored(), (await start(5)).key];
      expect(await keysOlderThan(Date.now() + MINUTE)).toEqual(keys.sort());
      expect(await keysOlderThan(Date.now() - MINUTE)).toEqual([]);
    });
  });
}
