import {
  GetObjectCommand,
  paginateListObjectsV2,
  S3Client,
} from '@aws-sdk/client-s3';
import type { StorageConfig } from '@clipboard/config/server';
import { expect } from '@playwright/test';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { SmokeEnv } from './env';

/*
 * Reads what the API stored, straight from the storage, the way someone with
 * access to the disk or the bucket could. Only joined blobs count: an upload
 * still running isn't a blob yet.
 *
 * Blobs are named clipboards/<clipboard ID>/<item ID>, as the API names them
 * (blobPrefix in services/api/src/stores/storage.ts).
 */

export interface StorageInspector {
  /** The keys of the clipboard's blobs. */
  blobs(clipboardId: string): Promise<string[]>;
  read(key: string): Promise<Buffer>;
}

const prefixOf = (clipboardId: string) => `clipboards/${clipboardId}/`;

export function openStorage(env: SmokeEnv): StorageInspector {
  const storage = env.config.storage;
  switch (storage.driver) {
    case 'disk':
      return diskStorage(env.diskPath ?? storage.diskPath);
    case 's3':
      return s3Storage(storage);
    case 'gcs':
      throw new Error('There is no gcs smoke suite (e2e/CLAUDE.md)');
  }
}

/** STORAGE_DRIVER=disk: joined blobs are files under <path>/objects/. */
function diskStorage(path: string): StorageInspector {
  const objects = join(path, 'objects');
  return {
    async blobs(clipboardId) {
      const prefix = prefixOf(clipboardId);
      try {
        const names = await readdir(join(objects, prefix));
        return names.map((name) => `${prefix}${name}`);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
          return [];
        }
        throw err;
      }
    },
    read: (key) => readFile(join(objects, key)),
  };
}

type S3Config = Extract<StorageConfig, { driver: 's3' }>;

/** A client for the suite's bucket, with the API's own settings. */
export function s3Client(config: S3Config): S3Client {
  if (
    config.accessKeyId === undefined ||
    config.secretAccessKey === undefined
  ) {
    throw new Error(
      'The s3 suite needs S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY',
    );
  }
  return new S3Client({
    ...(config.endpoint === undefined
      ? {}
      : { endpoint: config.endpoint, forcePathStyle: true }),
    region: config.region ?? 'us-east-1',
    credentials: {
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
    },
  });
}

/** STORAGE_DRIVER=s3: the objects in the bucket. */
function s3Storage(config: S3Config): StorageInspector {
  const client = s3Client(config);
  const Bucket = config.bucket;
  return {
    async blobs(clipboardId) {
      const keys: string[] = [];
      const pages = paginateListObjectsV2(
        { client },
        { Bucket, Prefix: prefixOf(clipboardId) },
      );
      for await (const page of pages) {
        for (const object of page.Contents ?? []) {
          if (object.Key !== undefined) {
            keys.push(object.Key);
          }
        }
      }
      return keys;
    },
    async read(key) {
      const answer = await client.send(
        new GetObjectCommand({ Bucket, Key: key }),
      );
      if (answer.Body === undefined) {
        throw new Error(`${key} has no body`);
      }
      return Buffer.from(await answer.Body.transformToByteArray());
    },
  };
}

/**
 * Checks the clipboard's blobs: there are `count` of them and none holds any
 * of `markers`, the plaintext the test put in what it sent.
 */
export async function expectNoPlaintext(
  storage: StorageInspector,
  clipboardId: string,
  markers: readonly string[],
  count: number,
): Promise<void> {
  await expect.poll(() => storage.blobs(clipboardId)).toHaveLength(count);
  for (const key of await storage.blobs(clipboardId)) {
    const blob = await storage.read(key);
    expect(blob.length, `${key} is empty`).toBeGreaterThan(0);
    for (const marker of markers) {
      expect(blob.includes(marker), `${key} holds plaintext`).toBe(false);
    }
  }
}

/** Waits until the clipboard has nothing left in storage. */
export async function waitForNoBlobs(
  storage: StorageInspector,
  clipboardId: string,
  timeout = 30_000,
): Promise<void> {
  await expect
    .poll(() => storage.blobs(clipboardId), { timeout })
    .toHaveLength(0);
}
