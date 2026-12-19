/*
 * An index of things that end once a device or tab is offline too long: open
 * invites (docs/joining.md) and open uploads (docs/items.md), each with when
 * its device or tab was last confirmed online. The close sweep reads the ones
 * confirmed longest ago, confirms them again while they're online, and ends
 * them otherwise. A plain index of IDs: what each one is lives in its record.
 */

export interface SeenIndex<T> {
  /** Adds an entry confirmed online at `seenAt`. */
  add(entry: T, seenAt: number): Promise<void>;
  /**
   * The entries last confirmed online at or before `before`, longest ago
   * first: at most `limit`, after the first `skip`.
   */
  due(before: number, limit: number, skip?: number): Promise<T[]>;
  /** Moves an entry's last confirmation to `seenAt`, if it's still in the index. */
  seen(entry: T, seenAt: number): Promise<void>;
  remove(entry: T): Promise<void>;
}

/** An entry as one string, and back; undefined when the string isn't one. */
export interface EntryKeys<T> {
  toKey(entry: T): string;
  fromKey(key: string): T | undefined;
}

/** An in-memory SeenIndex for unit tests. Never used by a running API. */
export function memorySeenIndex<T>(keys: EntryKeys<T>): SeenIndex<T> {
  const entries = new Map<string, number>();
  return {
    async add(entry, seenAt) {
      entries.set(keys.toKey(entry), seenAt);
    },
    async due(before, limit, skip = 0) {
      return [...entries]
        .filter(([, at]) => at <= before)
        .sort((a, b) => a[1] - b[1] || (a[0] < b[0] ? -1 : 1))
        .slice(skip, skip + limit)
        .flatMap(([key]) => keys.fromKey(key) ?? []);
    },
    async seen(entry, seenAt) {
      const key = keys.toKey(entry);
      if (entries.has(key)) {
        entries.set(key, seenAt);
      }
    },
    async remove(entry) {
      entries.delete(keys.toKey(entry));
    },
  };
}
