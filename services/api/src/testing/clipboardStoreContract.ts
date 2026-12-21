import { timestampFromMs, timestampMs } from '@bufbuild/protobuf/wkt';
import { Clipboard_State, Member_Status } from '@clipboard/proto-gen';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { ClipboardStore } from '../stores/clipboards';
import type { Clock } from '../stores/presence';
import { clipboardRecord, memberRecord } from './clipboardFixtures';

/*
 * What every ClipboardStore does, run against each implementation: memory in
 * the unit tests, Redis in the integration tests. The clock is the test's.
 */

/** The grace the stores under test keep a record past its close. */
export const GRACE = 60_000;
const T0 = Date.UTC(2026, 11, 1);

export function describeClipboardStore(
  name: string,
  open: (
    clock: Clock,
  ) => Promise<{ store: ClipboardStore; close(): Promise<void> }>,
): void {
  describe(`ClipboardStore: ${name}`, () => {
    let now = T0;
    let store: ClipboardStore;
    let close: () => Promise<void>;
    let n = 0;
    const fresh = (kind = 'c') =>
      `${kind}${++n}_${Math.random().toString(36).slice(2, 8)}`;

    beforeAll(async () => {
      ({ store, close } = await open(() => now));
    });
    afterAll(async () => {
      await close();
    });

    test('create writes a clipboard with no members, once', async () => {
      const record = clipboardRecord({ id: fresh(), now });
      expect(await store.create(record)).toBe(true);
      expect(await store.get(record.id)).toEqual({ record, members: [] });
      expect(await store.create(record)).toBe(false);
      expect(await store.get(fresh())).toBeUndefined();
    });

    test('update changes the record and its members, and returns its result', async () => {
      const record = clipboardRecord({ id: fresh(), now });
      await store.create(record);
      const [a, b] = [
        memberRecord({ id: 'm1', clipboardId: record.id, now }),
        memberRecord({ id: 'm2', clipboardId: record.id, now }),
      ];
      const added = await store.update(record.id, (c) => {
        c.members.push(a, b);
        c.record.code = 'ABCDEF';
        return 'added';
      });
      expect(added?.result).toBe('added');
      expect(added?.clipboard.record.code).toBe('ABCDEF');

      now += 10;
      await store.update(record.id, (c) => {
        c.members = c.members.filter((m) => m.id !== 'm1');
        c.members[0]!.status = Member_Status.JOINED;
      });
      const stored = await store.get(record.id);
      expect(stored?.record.code).toBe('ABCDEF');
      expect(stored?.members.map((m) => [m.id, m.status])).toEqual([
        ['m2', Member_Status.JOINED],
      ]);
    });

    test('every write moves updated_at forward, even within one millisecond', async () => {
      const record = clipboardRecord({ id: fresh(), now });
      await store.create(record);
      const times: number[] = [];
      for (let i = 0; i < 3; i++) {
        const done = await store.update(record.id, (c) => {
          c.record.code = `CODE0${i}`;
        });
        times.push(timestampMs(done!.clipboard.record.updatedAt!));
      }
      expect(times).toEqual([now + 1, now + 2, now + 3]);
    });

    test('an update that changes nothing writes nothing', async () => {
      const record = clipboardRecord({ id: fresh(), now });
      await store.create(record);
      now += 10;
      const done = await store.update(record.id, () => 42);
      expect(done?.result).toBe(42);
      expect(await store.get(record.id)).toEqual({ record, members: [] });
    });

    test('an update that throws leaves the clipboard as it was', async () => {
      const record = clipboardRecord({ id: fresh(), now });
      await store.create(record);
      await expect(
        store.update(record.id, (c) => {
          c.record.code = 'ZZZZZZ';
          throw new Error('refused');
        }),
      ).rejects.toThrow('refused');
      expect((await store.get(record.id))?.record.code).toBe(record.code);
    });

    test('updating a clipboard that is gone gives undefined', async () => {
      expect(await store.update(fresh(), () => 1)).toBeUndefined();
    });

    test('due lists open clipboards at the sooner of their two close times', async () => {
      const idle = clipboardRecord({ id: fresh(), now, idleMs: 1000 });
      const max = clipboardRecord({
        id: fresh(),
        now,
        idleMs: 5000,
        maxMs: 2000,
      });
      await store.create(idle);
      await store.create(max);
      const dueAt = async (at: number) =>
        (await store.due(at, 1000)).filter((id) =>
          [idle.id, max.id].includes(id),
        );
      expect(await dueAt(now + 999)).toEqual([]);
      expect(await dueAt(now + 1000)).toEqual([idle.id]);
      expect(await dueAt(now + 2000)).toEqual([idle.id, max.id]);
    });

    test('moving the idle close time moves the clipboard in the index; a closed one is due at its end, until unindexed', async () => {
      const record = clipboardRecord({ id: fresh(), now, idleMs: 1000 });
      await store.create(record);
      const isDue = async (at: number) =>
        (await store.due(at, 1000)).includes(record.id);
      await store.update(record.id, (c) => {
        c.record.idleExpiresAt = timestampFromMs(now + 3000);
      });
      expect(await isDue(now + 1000)).toBe(false);
      expect(await isDue(now + 3000)).toBe(true);
      await store.update(record.id, (c, at) => {
        c.record.state = Clipboard_State.CLOSED;
        c.record.closedAt = timestampFromMs(at);
      });
      expect(await isDue(now + 3000)).toBe(false);
      expect(await isDue(now + GRACE - 1)).toBe(false);
      expect(await isDue(now + GRACE)).toBe(true);
      // Still found once the record itself has expired.
      now += GRACE;
      expect(await store.get(record.id)).toBeUndefined();
      expect(await isDue(now)).toBe(true);
      await store.unindex(record.id);
      expect(await isDue(now)).toBe(false);
    });

    test('due respects its limit, soonest first', async () => {
      const ids = [3000, 1000, 2000].map((idleMs) => {
        const record = clipboardRecord({
          id: fresh(),
          now: now + 10_000_000,
          idleMs,
        });
        return { record, idleMs };
      });
      for (const { record } of ids) {
        await store.create(record);
      }
      const at = now + 10_000_000 + 3000;
      const all = await store.due(at, 10_000);
      const mine = all.filter((id) => ids.some((x) => x.record.id === id));
      expect(mine).toEqual([
        ids[1]!.record.id,
        ids[2]!.record.id,
        ids[0]!.record.id,
      ]);
      expect(await store.due(at, 1)).toHaveLength(1);
    });

    test('unindex takes a clipboard out of the index only', async () => {
      const record = clipboardRecord({ id: fresh(), now, idleMs: 10 });
      await store.create(record);
      await store.unindex(record.id);
      expect(await store.due(now + 10, 1000)).not.toContain(record.id);
      expect(await store.get(record.id)).toBeDefined();
    });

    test('an open clipboard lasts until its close time + grace; a closed one until closed_at + grace', async () => {
      const open = clipboardRecord({ id: fresh(), now, idleMs: 1000 });
      const closed = clipboardRecord({ id: fresh(), now, idleMs: 1000 });
      await store.create(open);
      await store.create(closed);
      await store.update(closed.id, (c, at) => {
        c.record.state = Clipboard_State.CLOSED;
        c.record.closedAt = timestampFromMs(at);
      });
      const start = now;
      now = start + GRACE - 1;
      expect(await store.get(closed.id)).toBeDefined();
      now = start + GRACE;
      expect(await store.get(closed.id)).toBeUndefined();
      expect(await store.update(closed.id, () => 1)).toBeUndefined();
      now = start + 1000 + GRACE - 1;
      expect(await store.get(open.id)).toBeDefined();
      now = start + 1000 + GRACE;
      expect(await store.get(open.id)).toBeUndefined();
    });

    test('getMany returns the ones that exist', async () => {
      const [a, b] = [
        clipboardRecord({ id: fresh(), now }),
        clipboardRecord({ id: fresh(), now }),
      ];
      await store.create(a);
      await store.create(b);
      await store.update(b.id, (c) => {
        c.members.push(memberRecord({ id: 'm1', clipboardId: b.id, now }));
      });
      const found = await store.getMany([a.id, fresh(), b.id, a.id]);
      expect([...found.keys()].sort()).toEqual([a.id, b.id].sort());
      expect(found.get(b.id)?.members.map((m) => m.id)).toEqual(['m1']);
      expect(await store.getMany([])).toEqual(new Map());
    });

    test('concurrent updates all land', async () => {
      const record = clipboardRecord({ id: fresh(), now });
      await store.create(record);
      await Promise.all(
        Array.from({ length: 10 }, (_, i) =>
          store.update(record.id, (c) => {
            c.members.push(
              memberRecord({ id: `m${i}`, clipboardId: record.id, now }),
            );
          }),
        ),
      );
      const stored = await store.get(record.id);
      expect(stored?.members.map((m) => m.id).sort()).toEqual(
        Array.from({ length: 10 }, (_, i) => `m${i}`).sort(),
      );
    });
  });
}
