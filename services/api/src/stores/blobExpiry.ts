import type { Clock } from './presence';

/*
 * The blob expiry index (docs/items.md, "Deleting blobs on time"): every
 * blob's storage key and when it's to be deleted. It doesn't expire with the
 * clipboard, and an entry goes only once storage confirmed the delete, so a
 * blob is still found when everything else about it is gone.
 */

/**
 * A blob whose upload ended has two entries: one to delete it now, and this one
 * to delete it again when no part or join on its way can land any more. Each
 * goes only once its own delete is confirmed, so the second one comes whatever
 * happened to the first.
 */
export const againEntry = (key: string): string => `${key}${AGAIN}`;
const AGAIN = '#again';

/** The storage key of an entry. */
export const blobOf = (entry: string): string =>
  entry.endsWith(AGAIN) ? entry.slice(0, -AGAIN.length) : entry;

export interface BlobExpiryStore {
  /** Sets when the blobs are to be deleted, whatever it was before. */
  set(keys: readonly string[], dueAt: number): Promise<void>;
  /** The same, but a blob that has an entry keeps it as it is. */
  add(keys: readonly string[], dueAt: number): Promise<void>;
  /** The blobs to delete by `now`, soonest first, at most `limit`. */
  due(now: number, limit: number): Promise<string[]>;
  /** Takes blobs off, except one whose time was moved past `by` meanwhile. */
  remove(keys: readonly string[], by: number): Promise<void>;
  /** Whether this instance does the next last pass by age: one does per `ttl`. */
  takeListing(ttl: number): Promise<boolean>;
}

/** An in-memory BlobExpiryStore for unit tests. Never used by a running API. */
export function memoryBlobExpiryStore(
  clock: Clock = Date.now,
): BlobExpiryStore {
  const blobs = new Map<string, number>();
  let listingUntil = 0;
  return {
    async set(keys, dueAt) {
      for (const key of keys) {
        blobs.set(key, dueAt);
      }
    },
    async add(keys, dueAt) {
      for (const key of keys) {
        blobs.set(key, blobs.get(key) ?? dueAt);
      }
    },
    async due(now, limit) {
      return [...blobs]
        .filter(([, at]) => at <= now)
        .sort((a, b) => a[1] - b[1] || (a[0] < b[0] ? -1 : 1))
        .slice(0, limit)
        .map(([key]) => key);
    },
    async remove(keys, by) {
      for (const key of keys) {
        if ((blobs.get(key) ?? Infinity) <= by) {
          blobs.delete(key);
        }
      }
    },
    async takeListing(ttl) {
      const now = clock();
      if (now < listingUntil) {
        return false;
      }
      listingUntil = now + ttl;
      return true;
    },
  };
}
