import { timestampMs } from '@bufbuild/protobuf/wkt';
import { Item_State } from '@clipboard/proto-gen';
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from 'vitest';
import type { ItemCounts, ItemStore } from '../stores/items';
import type { Clock } from '../stores/presence';
import { itemRecord } from './itemFixtures';

/*
 * What every ItemStore does, run against each implementation: memory in the
 * unit tests, Redis in the integration tests.
 */

/** How long an ended item's record stays in these tests. */
export const ENDED_MS = 300;

const ROOMY: ItemCounts = { live: 100, ever: 300 };
const { UPLOADING, READY, CANCELLED, FAILED, DELETED } = Item_State;

export function describeItemStore(
  name: string,
  open: (clock: Clock) => Promise<{ items: ItemStore; close(): Promise<void> }>,
): void {
  describe(`ItemStore: ${name}`, () => {
    let items: ItemStore;
    let close: () => Promise<void>;
    let clipboardId = '';
    let n = 0;
    /** Added to the real time, so a test can move on without waiting. */
    let ahead = 0;
    const now = () => Date.now() + ahead;

    beforeAll(async () => {
      ({ items, close } = await open(now));
    });
    afterAll(() => close());
    beforeEach(() => {
      ahead = 0;
      clipboardId = `c${++n}`;
    });

    const add = async (id: string, memberId?: string, max = ROOMY) =>
      items.create(
        itemRecord({
          id: `${clipboardId}-${id}`,
          clipboardId,
          now: now(),
          ...(memberId === undefined ? {} : { memberId }),
        }),
        max,
        now() + 60_000,
      );
    const idOf = (id: string) => `${clipboardId}-${id}`;

    test('an item is read back as it was written, alone and in lists', async () => {
      const record = itemRecord({ id: idOf('a'), clipboardId, now: now() });
      expect(await items.create(record, ROOMY, now() + 60_000)).toBe(true);
      expect(await items.get(clipboardId, record.id)).toEqual(record);
      expect(await items.list(clipboardId)).toEqual([record]);
      expect(await items.getMany(clipboardId, [record.id, 'unknown'])).toEqual(
        new Map([[record.id, record]]),
      );
      expect(await items.clipboardOf(record.id)).toBe(clipboardId);
      expect(await items.get('another', record.id)).toBeUndefined();
      expect(await items.clipboardOf('unknown')).toBeUndefined();
      expect(await items.getMany(clipboardId, [])).toEqual(new Map());
    });

    test('items are listed oldest first', async () => {
      await add('b');
      ahead += 5;
      await add('a');
      ahead += 5;
      await add('c');
      expect((await items.list(clipboardId)).map((r) => r.id)).toEqual(
        ['b', 'a', 'c'].map(idOf),
      );
    });

    test('creates at the same time never go over a limit', async () => {
      const max = { live: 3, ever: 300 };
      const added = await Promise.all(
        Array.from({ length: 8 }, (_, i) => add(`i${i}`, undefined, max)),
      );
      expect(added.filter(Boolean)).toHaveLength(3);
      expect(await items.list(clipboardId)).toHaveLength(3);
      expect(await items.counts(clipboardId, undefined)).toEqual({
        live: 3,
        ever: 3,
      });
    });

    test('a refused item leaves nothing behind', async () => {
      const max = { live: 1, ever: 300 };
      await add('a', undefined, max);
      expect(await add('b', undefined, max)).toBe(false);
      expect(await items.get(clipboardId, idOf('b'))).toBeUndefined();
      expect(await items.clipboardOf(idOf('b'))).toBeUndefined();
    });

    test('the owner and each member count apart', async () => {
      const max = { live: 1, ever: 300 };
      expect(await add('a', undefined, max)).toBe(true);
      expect(await add('b', 'm1', max)).toBe(true);
      expect(await add('c', 'm2', max)).toBe(true);
      expect(await add('d', 'm1', max)).toBe(false);
    });

    test('an ended item frees its place now, once, and never the one it ever took', async () => {
      const max = { live: 1, ever: 2 };
      await add('a', undefined, max);
      const id = idOf('a');
      const ends = await Promise.all([
        items.end(clipboardId, id, UPLOADING, CANCELLED),
        items.end(clipboardId, id, UPLOADING, FAILED),
      ]);
      expect(ends.filter((e) => e !== undefined)).toHaveLength(1);
      expect(await items.counts(clipboardId, undefined)).toEqual({
        live: 0,
        ever: 1,
      });
      expect(await add('b', undefined, max)).toBe(true);
      await items.end(clipboardId, idOf('b'), UPLOADING, CANCELLED);
      expect(await add('c', undefined, max)).toBe(false);
    });

    test('an ended item is gone, and its record stays a while without header, keys and upload', async () => {
      await add('a');
      const id = idOf('a');
      const done = await items.end(clipboardId, id, UPLOADING, CANCELLED);
      expect(done!.before.readers).toHaveLength(1);
      expect(done!.ended.state).toBe(CANCELLED);
      expect(await items.get(clipboardId, id)).toBeUndefined();
      expect(await items.list(clipboardId)).toEqual([]);
      const kept = (await items.ended(clipboardId, [id, 'unknown'])).get(id)!;
      expect(kept).toEqual(done!.ended);
      expect(kept.encryptedHeader).toHaveLength(0);
      expect(kept.readers).toEqual([]);
      expect(kept.uploadId).toBe('');
      expect(kept.endedAt).toBeDefined();
      expect(await items.clipboardOf(id)).toBe(clipboardId);
      await expect
        .poll(async () => {
          ahead += 50;
          return (await items.ended(clipboardId, [id])).size;
        })
        .toBe(0);
    });

    test('ending an item in another state changes nothing', async () => {
      await add('a');
      const id = idOf('a');
      expect(await items.end(clipboardId, id, READY, DELETED)).toBeUndefined();
      expect((await items.get(clipboardId, id))?.state).toBe(UPLOADING);
      expect((await items.ended(clipboardId, [id])).size).toBe(0);
      expect(
        await items.end(clipboardId, 'unknown', READY, DELETED),
      ).toBeUndefined();
    });

    test('changes at the same time all land, and move updated_at forward', async () => {
      await add('a');
      const id = idOf('a');
      const before = timestampMs(
        (await items.get(clipboardId, id))!.updatedAt!,
      );
      await Promise.all(
        Array.from({ length: 5 }, () =>
          items.update(clipboardId, id, (r) => {
            r.uploadedSize += 10n;
          }),
        ),
      );
      const after = (await items.get(clipboardId, id))!;
      expect(after.uploadedSize).toBe(50n);
      expect(timestampMs(after.updatedAt!)).toBeGreaterThanOrEqual(before + 5);
    });

    test('a change that changes nothing writes nothing; a refused one neither', async () => {
      await add('a');
      const id = idOf('a');
      const before = await items.get(clipboardId, id);
      const same = await items.update(clipboardId, id, () => 'answer');
      expect(same).toEqual({ record: before, result: 'answer' });
      await expect(
        items.update(clipboardId, id, (r) => {
          r.uploadedSize = 1n;
          throw new Error('no');
        }),
      ).rejects.toThrow('no');
      expect(await items.get(clipboardId, id)).toEqual(before);
      expect(
        await items.update(clipboardId, 'unknown', () => 1),
      ).toBeUndefined();
    });

    test('drop forgets the items and counts, not where an item was', async () => {
      await add('a');
      await items.drop(clipboardId);
      expect(await items.list(clipboardId)).toEqual([]);
      expect(await items.counts(clipboardId, undefined)).toEqual({
        live: 0,
        ever: 0,
      });
      expect(await items.clipboardOf(idOf('a'))).toBe(clipboardId);
      await items.drop(clipboardId);
    });

    test('one call at a time joins an item, until it ends or its time runs out', async () => {
      const id = idOf('a');
      const token = (await items.takeJoin(id, 60_000))!;
      expect(token).toBeDefined();
      expect(await items.takeJoin(id, 60_000)).toBeUndefined();
      expect(await items.keepJoin(id, 'another', 60_000)).toBe(false);
      await items.endJoin(id, 'another');
      expect(await items.takeJoin(id, 60_000)).toBeUndefined();
      expect(await items.keepJoin(id, token, 100)).toBe(true);
      let next: string | undefined;
      await expect
        .poll(async () => {
          ahead += 50;
          return (next = await items.takeJoin(id, 60_000));
        })
        .toBeDefined();
      expect(await items.keepJoin(id, token, 60_000)).toBe(false);
      await items.endJoin(id, next!);
      expect(await items.takeJoin(id, 60_000)).toBeDefined();
    });
  });
}
