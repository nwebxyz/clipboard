import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { ClipboardIndexStore } from '../stores/clipboardIndexes';
import type { Clock } from '../stores/presence';

/*
 * What every ClipboardIndexStore does, run against each implementation:
 * memory in the unit tests, Redis in the integration tests. The clock is the
 * test's.
 */

const T0 = Date.UTC(2026, 11, 1);

export function describeClipboardIndexStore(
  name: string,
  open: (
    clock: Clock,
  ) => Promise<{ indexes: ClipboardIndexStore; close(): Promise<void> }>,
): void {
  describe(`ClipboardIndexStore: ${name}`, () => {
    let now = T0;
    let indexes: ClipboardIndexStore;
    let close: () => Promise<void>;
    let n = 0;
    const fresh = (kind: string) =>
      `${kind}${++n}_${Math.random().toString(36).slice(2, 8)}`;
    const sorted = async (ids: Promise<string[]>) => (await ids).sort();

    beforeAll(async () => {
      ({ indexes, close } = await open(() => now));
    });
    afterAll(async () => {
      await close();
    });

    test('the account index holds its clipboards until their time', async () => {
      const user = fresh('u');
      expect(await indexes.addToAccount(user, 'a', now + 1000, null)).toBe(
        true,
      );
      expect(await indexes.addToAccount(user, 'b', now + 2000, null)).toBe(
        true,
      );
      expect(await sorted(indexes.account(user))).toEqual(['a', 'b']);
      now += 1000;
      expect(await indexes.account(user)).toEqual(['b']);
      now += 1000;
      expect(await indexes.account(user)).toEqual([]);
      expect(await indexes.account(fresh('u'))).toEqual([]);
    });

    test('the account limit refuses another clipboard, never one already in it', async () => {
      const user = fresh('u');
      expect(await indexes.addToAccount(user, 'a', now + 1000, 2)).toBe(true);
      expect(await indexes.addToAccount(user, 'b', now + 5000, 2)).toBe(true);
      expect(await indexes.addToAccount(user, 'c', now + 5000, 2)).toBe(false);
      expect(await indexes.addToAccount(user, 'a', now + 5000, 2)).toBe(true);
      expect(await sorted(indexes.account(user))).toEqual(['a', 'b']);
      await indexes.removeFromAccount(user, 'a');
      expect(await indexes.addToAccount(user, 'c', now + 5000, 2)).toBe(true);
      expect(await sorted(indexes.account(user))).toEqual(['b', 'c']);
    });

    test('an entry past its time frees its place under the limit', async () => {
      const user = fresh('u');
      await indexes.addToAccount(user, 'a', now + 1000, 1);
      expect(await indexes.addToAccount(user, 'b', now + 1000, 1)).toBe(false);
      now += 1000;
      expect(await indexes.addToAccount(user, 'b', now + 1000, 1)).toBe(true);
    });

    test('adding again never shortens an entry', async () => {
      const user = fresh('u');
      await indexes.addToAccount(user, 'a', now + 2000, null);
      await indexes.addToAccount(user, 'a', now + 1000, null);
      now += 1500;
      expect(await indexes.account(user)).toEqual(['a']);
    });

    test('concurrent adds at the limit admit exactly the limit', async () => {
      const user = fresh('u');
      const results = await Promise.all(
        Array.from({ length: 10 }, (_, i) =>
          indexes.addToAccount(user, `c${i}`, now + 5000, 3),
        ),
      );
      expect(results.filter(Boolean)).toHaveLength(3);
      expect(await indexes.account(user)).toHaveLength(3);
    });

    test('the device index holds its clipboards until their time, with no limit', async () => {
      const device = fresh('d');
      await indexes.addToDevice(device, 'a', now + 1000);
      await indexes.addToDevice(device, 'b', now + 2000);
      expect(await sorted(indexes.device(device))).toEqual(['a', 'b']);
      await indexes.removeFromDevice(device, 'b');
      expect(await indexes.device(device)).toEqual(['a']);
      now += 1000;
      expect(await indexes.device(device)).toEqual([]);
    });

    test('a user and a device with the same ID have separate indexes', async () => {
      const id = fresh('x');
      await indexes.addToAccount(id, 'a', now + 1000, null);
      await indexes.addToDevice(id, 'b', now + 1000);
      expect(await indexes.account(id)).toEqual(['a']);
      expect(await indexes.device(id)).toEqual(['b']);
    });
  });
}
