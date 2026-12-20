import { describe, expect, test } from 'vitest';
import { blobStorageContract } from '../testing/blobStorageContract';
import { blobKey, memoryBlobStorage, partCountOf, partSizeOf } from './storage';

blobStorageContract('memory', async () => {
  const storage = memoryBlobStorage();
  return {
    storage,
    put: async (url, body) => storage.put(url, body),
    get: async (url, range) => storage.get(url, range),
  };
});

describe('parts', () => {
  test('every part is the part size except the last', () => {
    expect(partCountOf(25, 10)).toBe(3);
    expect(partSizeOf({ size: 25, partSize: 10 }, 2)).toBe(10);
    expect(partSizeOf({ size: 25, partSize: 10 }, 3)).toBe(5);
    expect(partCountOf(20, 10)).toBe(2);
    expect(partSizeOf({ size: 20, partSize: 10 }, 2)).toBe(10);
    expect(partCountOf(1, 10)).toBe(1);
  });

  test("a blob's key names its clipboard and item", () => {
    expect(blobKey('c1', 'i1')).toBe('clipboards/c1/i1');
  });
});
