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
    default:
      throw new Error(`No storage inspector for ${storage.driver} yet`);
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
