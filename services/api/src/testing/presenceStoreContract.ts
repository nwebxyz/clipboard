import { create } from '@bufbuild/protobuf';
import { timestampFromMs, timestampMs } from '@bufbuild/protobuf/wkt';
import {
  DeviceInfoSchema,
  type PresenceRecord,
  PresenceRecordSchema,
} from '@clipboard/proto-gen';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { Clock, PresenceStore } from '../stores/presence';

/*
 * What every PresenceStore does, run against each implementation: memory in
 * the unit tests, Redis in the integration tests. The clock is the test's:
 * records expire when it passes their expires_at.
 */

/** Far from now, so Redis's own expiry never fires during a test. */
export const TTL = 60_000;
const T0 = Date.UTC(2026, 11, 1);

export function presenceRecord(options: {
  streamId: string;
  deviceId: string;
  ipGroup: string;
  createdAt: number;
  ttlMs?: number;
  userId?: string;
  name?: string;
}): PresenceRecord {
  return create(PresenceRecordSchema, {
    streamId: options.streamId,
    deviceId: options.deviceId,
    info: create(DeviceInfoSchema, { name: options.name ?? 'Mango' }),
    publicIp: options.ipGroup,
    ...(options.userId === undefined ? {} : { userId: options.userId }),
    createdAt: timestampFromMs(options.createdAt),
    updatedAt: timestampFromMs(options.createdAt),
    expiresAt: timestampFromMs(options.createdAt + (options.ttlMs ?? TTL)),
  });
}

export function describePresenceStore(
  name: string,
  open: (
    clock: Clock,
  ) => Promise<{ presence: PresenceStore; close(): Promise<void> }>,
): void {
  describe(`PresenceStore: ${name}`, () => {
    let now = T0;
    let presence: PresenceStore;
    let close: () => Promise<void>;
    let n = 0;
    /** A fresh IP group, device or stream ID, unique in this run. */
    const fresh = (kind: string) =>
      `${kind}${++n}_${Math.random().toString(36).slice(2, 8)}`;
    const record = (
      ipGroup: string,
      options: Partial<Parameters<typeof presenceRecord>[0]> = {},
    ) =>
      presenceRecord({
        streamId: fresh('s'),
        deviceId: fresh('d'),
        ipGroup,
        createdAt: now,
        ...options,
      });

    beforeAll(async () => {
      ({ presence, close } = await open(() => now));
    });
    afterAll(async () => {
      await close();
    });

    test('open admits up to maxPerIp per IP group, then limit', async () => {
      const ip = fresh('ip');
      expect(await presence.open(record(ip), 2)).toBe('opened');
      expect(await presence.open(record(ip), 2)).toBe('opened');
      expect(await presence.open(record(ip), 2)).toBe('limit');
      expect(await presence.open(record(fresh('ip')), 2)).toBe('opened');
    });

    test('a refused open writes nothing', async () => {
      const ip = fresh('ip');
      await presence.open(record(ip), 1);
      const refused = record(ip);
      expect(await presence.open(refused, 1)).toBe('limit');
      expect(await presence.get(refused.streamId)).toBeUndefined();
      expect(await presence.listDevice(refused.deviceId)).toEqual([]);
    });

    test('expired streams stop counting', async () => {
      const ip = fresh('ip');
      await presence.open(record(ip), 1);
      expect(await presence.open(record(ip), 1)).toBe('limit');
      now += TTL + 1;
      expect(await presence.open(record(ip), 1)).toBe('opened');
    });

    test('get reads a live record, not an expired one', async () => {
      const r = record(fresh('ip'));
      await presence.open(r, 10);
      expect(await presence.get(r.streamId)).toEqual(r);
      now += TTL + 1;
      expect(await presence.get(r.streamId)).toBeUndefined();
    });

    test('refresh extends expires_at; a removed record refreshes to undefined', async () => {
      const r = record(fresh('ip'));
      await presence.open(r, 10);
      now += 1000;
      const refreshed = await presence.refresh(r.streamId, TTL);
      expect(timestampMs(refreshed!.expiresAt!)).toBe(now + TTL);
      expect(timestampMs(refreshed!.updatedAt!)).toBe(now);
      expect(await presence.get(r.streamId)).toEqual(refreshed);
      now += TTL - 1; // past the first expiry, not the refreshed one
      expect(await presence.get(r.streamId)).toBeDefined();
      await presence.remove(r.streamId);
      expect(await presence.refresh(r.streamId, TTL)).toBeUndefined();
    });

    test('a refreshed stream keeps counting toward the cap', async () => {
      const ip = fresh('ip');
      const r = record(ip);
      await presence.open(r, 1);
      now += TTL - 1;
      await presence.refresh(r.streamId, TTL);
      now += 2; // past the first expiry
      expect(await presence.open(record(ip), 1)).toBe('limit');
    });

    test('update changes the record and keeps the expiry', async () => {
      const r = record(fresh('ip'));
      await presence.open(r, 10);
      const updated = await presence.update(r.streamId, (rec) => {
        rec.info!.name = 'Kiwi';
      });
      expect(updated?.info?.name).toBe('Kiwi');
      expect(updated?.expiresAt).toEqual(r.expiresAt);
      expect((await presence.get(r.streamId))?.info?.name).toBe('Kiwi');
      expect(await presence.update(fresh('s'), () => {})).toBeUndefined();
    });

    test('listIp is newest opened first, skips expired and removed records, pages with next', async () => {
      const ip = fresh('ip');
      const old = record(ip, { createdAt: now - 5000, ttlMs: TTL + 5000 });
      const expired = record(ip, { createdAt: now - 4000, ttlMs: 100 });
      const removed = record(ip, { createdAt: now - 3000 });
      const mid = record(ip, { createdAt: now - 2000 });
      const newest = record(ip, { createdAt: now - 1000 });
      for (const r of [old, removed, mid, newest]) {
        await presence.open(r, 10);
      }
      await presence.open(expired, 10);
      await presence.remove(removed.streamId);
      now += 200; // `expired` expires
      const first = await presence.listIp(ip, 0, 2);
      expect(first.records.map((r) => r.streamId)).toEqual([
        newest.streamId,
        mid.streamId,
      ]);
      expect(first.next).toBe(2);
      const rest = await presence.listIp(ip, first.next!, 10);
      expect(rest.records.map((r) => r.streamId)).toEqual([old.streamId]);
      expect(rest.next).toBeUndefined();
      expect((await presence.listIp(fresh('ip'), 0, 10)).records).toEqual([]);
    });

    test('listDevice and onlineDevices see live streams only', async () => {
      const [ip, device, other] = [fresh('ip'), fresh('d'), fresh('d')];
      const a = record(ip, { deviceId: device });
      const b = record(fresh('ip'), { deviceId: device, ttlMs: 100 });
      await presence.open(a, 10);
      await presence.open(b, 10);
      await presence.open(record(ip, { deviceId: other, ttlMs: 100 }), 10);
      expect(
        (await presence.listDevice(device)).map((r) => r.streamId).sort(),
      ).toEqual([a.streamId, b.streamId].sort());
      now += 200;
      expect(
        (await presence.listDevice(device)).map((r) => r.streamId),
      ).toEqual([a.streamId]);
      expect(await presence.onlineDevices([device, other, fresh('d')])).toEqual(
        new Set([device]),
      );
      expect(await presence.onlineDevices([])).toEqual(new Set());
    });

    test('liveStreams sees live, unremoved streams only', async () => {
      const ip = fresh('ip');
      const [a, b, c] = [record(ip), record(ip, { ttlMs: 100 }), record(ip)];
      for (const r of [a, b, c]) {
        await presence.open(r, 10);
      }
      await presence.remove(c.streamId);
      now += 200;
      expect(
        await presence.liveStreams([
          a.streamId,
          b.streamId,
          c.streamId,
          fresh('s'),
          a.streamId,
          '',
        ]),
      ).toEqual(new Set([a.streamId]));
      expect(await presence.liveStreams([])).toEqual(new Set());
    });

    test('remove returns the record and frees a place under the cap', async () => {
      const ip = fresh('ip');
      const r = record(ip);
      await presence.open(r, 1);
      expect(await presence.remove(r.streamId)).toEqual(r);
      expect(await presence.remove(r.streamId)).toBeUndefined();
      expect(await presence.listDevice(r.deviceId)).toEqual([]);
      expect(await presence.open(record(ip), 1)).toBe('opened');
    });

    test('concurrent opens at the cap admit exactly maxPerIp', async () => {
      const ip = fresh('ip');
      const results = await Promise.all(
        Array.from({ length: 20 }, () => presence.open(record(ip), 5)),
      );
      expect(results.filter((r) => r === 'opened')).toHaveLength(5);
      expect((await presence.listIp(ip, 0, 100)).records).toHaveLength(5);
    });
  });
}
