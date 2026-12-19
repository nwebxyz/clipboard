import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { SeenIndex } from '../stores/seenIndex';

/*
 * What every SeenIndex (open invites, open uploads) does, run against each
 * implementation: memory in the unit tests, Redis in the integration tests.
 * The index is global, so each implementation gets a fresh one and times are
 * the test's own.
 */

export function describeSeenIndex<T>(
  name: string,
  /** A new entry; `n` goes up, and entries sort by it. */
  entry: (n: number) => T,
  open: () => Promise<{ index: SeenIndex<T>; close(): Promise<void> }>,
): void {
  describe(name, () => {
    let index: SeenIndex<T>;
    let close: () => Promise<void>;
    let n = 0;
    const next = () => entry(++n);

    beforeAll(async () => {
      ({ index, close } = await open());
    });
    afterAll(() => close());

    test('due lists the entries confirmed longest ago, up to a limit', async () => {
      const [a, b, c] = [next(), next(), next()];
      await index.add(b, 2000);
      await index.add(a, 1000);
      await index.add(c, 3000);
      expect(await index.due(999, 10)).toEqual([]);
      expect(await index.due(2000, 10)).toEqual([a, b]);
      expect(await index.due(3000, 1)).toEqual([a]);
      expect(await index.due(3000, 1, 1)).toEqual([b]);
      expect(await index.due(3000, 10, 1)).toEqual([b, c]);
      for (const x of [a, b, c]) {
        await index.remove(x);
      }
    });

    test('seen moves an entry later, and only one still in the index', async () => {
      const [a, b] = [next(), next()];
      await index.add(a, 1000);
      await index.seen(a, 5000);
      await index.seen(b, 1000);
      expect(await index.due(4999, 10)).toEqual([]);
      expect(await index.due(5000, 10)).toEqual([a]);
      await index.remove(a);
      expect(await index.due(10_000, 10)).toEqual([]);
    });
  });
}
