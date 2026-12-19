import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { BlobExpiryStore } from '../stores/blobExpiry';

/* What every BlobExpiryStore does, on memory and on Redis; each gets a fresh one. */

export function describeBlobExpiryStore(
  name: string,
  open: () => Promise<{ blobs: BlobExpiryStore; close(): Promise<void> }>,
): void {
  describe(`BlobExpiryStore: ${name}`, () => {
    let blobs: BlobExpiryStore;
    let close: () => Promise<void>;
    beforeAll(async () => {
      ({ blobs, close } = await open());
    });
    afterAll(() => close());

    test('due lists blobs by their time, up to a limit, until they are removed', async () => {
      await blobs.set(['b'], 2000);
      await blobs.set(['a'], 1000);
      await blobs.set(['c', 'd'], 3000);
      expect(await blobs.due(999, 10)).toEqual([]);
      expect(await blobs.due(2000, 10)).toEqual(['a', 'b']);
      expect(await blobs.due(3000, 3)).toEqual(['a', 'b', 'c']);
      expect(await blobs.due(3000, 10)).toEqual(['a', 'b', 'c', 'd']);
      await blobs.remove(['a', 'b', 'c', 'd', 'unknown'], 3000);
      expect(await blobs.due(10_000, 10)).toEqual([]);
      await blobs.set([], 1);
      await blobs.remove([], 1);
    });

    test('a blob whose time moved later stays', async () => {
      await blobs.set(['a', 'b'], 1000);
      await blobs.set(['a'], 5000);
      await blobs.remove(['a', 'b'], 1000);
      expect(await blobs.due(10_000, 10)).toEqual(['a']);
      await blobs.remove(['a'], 5000);
    });

    test('add leaves a blob that has a time as it is', async () => {
      await blobs.set(['a'], 5000);
      await blobs.add(['a', 'b'], 1000);
      await blobs.add([], 1);
      expect(await blobs.due(1000, 10)).toEqual(['b']);
      expect(await blobs.due(5000, 10)).toEqual(['b', 'a']);
      await blobs.remove(['a', 'b'], 5000);
    });

    test('one instance at a time lists storage', async () => {
      const taken = await Promise.all([
        blobs.takeListing(200),
        blobs.takeListing(200),
      ]);
      expect(taken.filter(Boolean)).toHaveLength(1);
      await expect.poll(() => blobs.takeListing(200)).toBe(true);
    });
  });
}
