import { create } from '@bufbuild/protobuf';
import { timestampDate, timestampFromDate } from '@bufbuild/protobuf/wkt';
import {
  Device_KeyAlgorithm,
  DeviceInfo_Client,
  DeviceInfo_Os,
  DeviceInfo_Type,
  DeviceInfoSchema,
  type DeviceRecord,
  DeviceRecordSchema,
  Tier,
} from '@clipboard/proto-gen';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { DeviceStore } from '../stores/devices';
import type { UserStore } from '../stores/users';

/*
 * What every DeviceStore does, run against each implementation: memory in the
 * unit tests, PostgreSQL and MongoDB in the integration tests.
 */

export interface OpenDeviceStore {
  devices: DeviceStore;
  users: UserStore;
  close(): Promise<void>;
}

let sequence = 0;

/** A device record of `userId`, created `minutesAgo` before a fixed time. */
export function deviceRecord(
  userId: string,
  options: { id?: string; minutesAgo?: number; key?: number } = {},
): DeviceRecord {
  const created = new Date(
    Date.UTC(2026, 11, 1) - (options.minutesAgo ?? 0) * 60_000,
  );
  return create(DeviceRecordSchema, {
    id: options.id ?? `device${++sequence}`,
    userId,
    info: create(DeviceInfoSchema, {
      name: 'Mango',
      type: DeviceInfo_Type.DESKTOP,
      os: DeviceInfo_Os.MACOS,
      client: DeviceInfo_Client.CHROME,
    }),
    signingPublicKey: new Uint8Array(32).fill(options.key ?? 7),
    signingAlgorithm: Device_KeyAlgorithm.ED25519,
    createdAt: timestampFromDate(created),
    updatedAt: timestampFromDate(created),
  });
}

export function describeDeviceStore(
  name: string,
  open: () => Promise<OpenDeviceStore>,
): void {
  describe(`DeviceStore: ${name}`, () => {
    let store: OpenDeviceStore;
    let devices: DeviceStore;
    let userCount = 0;
    /** A fresh user, made first: PostgreSQL's devices reference users. */
    const newUser = async () => {
      const id = `user${++userCount}_${Math.random().toString(36).slice(2)}`;
      await store.users.getOrCreate(id, Tier.FREE);
      return id;
    };

    beforeAll(async () => {
      store = await open();
      devices = store.devices;
    });
    afterAll(async () => {
      await store.close();
    });

    test('create inserts and get reads it back', async () => {
      const record = deviceRecord(await newUser());
      expect(await devices.create(record)).toEqual({ created: true, record });
      expect(await devices.get(record.id)).toEqual(record);
      expect(await devices.get('nope')).toBeUndefined();
    });

    test('create on an existing id returns the stored record, created: false', async () => {
      const user = await newUser();
      const first = deviceRecord(user, { key: 1 });
      await devices.create(first);
      const second = deviceRecord(user, { id: first.id, key: 2 });
      const result = await devices.create(second);
      expect(result.created).toBe(false);
      expect(result.record.signingPublicKey).toEqual(first.signingPublicKey);
    });

    test("listByUser is oldest first and only that user's", async () => {
      const [user, other] = [await newUser(), await newUser()];
      const newer = deviceRecord(user, { minutesAgo: 1 });
      const older = deviceRecord(user, { minutesAgo: 5 });
      await devices.create(newer);
      await devices.create(older);
      await devices.create(deviceRecord(other));
      const listed = await devices.listByUser(user);
      expect(listed.map((d) => d.id)).toEqual([older.id, newer.id]);
    });

    test("countByUser counts only that user's", async () => {
      const [user, other] = [await newUser(), await newUser()];
      await devices.create(deviceRecord(user));
      await devices.create(deviceRecord(user));
      await devices.create(deviceRecord(other));
      expect(await devices.countByUser(user)).toBe(2);
      expect(await devices.countByUser(await newUser())).toBe(0);
    });

    test('refreshInfo changes type, os and client, keeps the name, bumps updated_at', async () => {
      const record = deviceRecord(await newUser());
      await devices.create(record);
      const at = new Date(Date.UTC(2026, 11, 2));
      const info = create(DeviceInfoSchema, {
        name: 'Kiwi',
        type: DeviceInfo_Type.MOBILE,
        os: DeviceInfo_Os.ANDROID,
        client: DeviceInfo_Client.FIREFOX,
      });
      const refreshed = await devices.refreshInfo(record.id, info, at);
      expect(refreshed?.info).toEqual({ ...info, name: 'Mango' });
      expect(timestampDate(refreshed!.updatedAt!)).toEqual(at);
      expect((await devices.get(record.id))?.info).toEqual(refreshed?.info);
    });

    test('refreshInfo with the same values leaves updated_at', async () => {
      const record = deviceRecord(await newUser());
      await devices.create(record);
      const info = create(DeviceInfoSchema, { ...record.info!, name: 'Other' });
      const refreshed = await devices.refreshInfo(record.id, info, new Date());
      expect(refreshed).toEqual(record);
    });

    test('refreshInfo on a missing id is undefined', async () => {
      const info = deviceRecord('x').info!;
      expect(
        await devices.refreshInfo('missing', info, new Date()),
      ).toBeUndefined();
    });

    test('rename only for the owner', async () => {
      const [user, other] = [await newUser(), await newUser()];
      const record = deviceRecord(user);
      await devices.create(record);
      const at = new Date(Date.UTC(2026, 11, 3));
      expect(
        await devices.rename(other, record.id, 'Kiwi', at),
      ).toBeUndefined();
      expect((await devices.get(record.id))?.info?.name).toBe('Mango');
      const renamed = await devices.rename(user, record.id, 'Kiwi', at);
      expect(renamed?.info?.name).toBe('Kiwi');
      expect(renamed?.info?.os).toBe(DeviceInfo_Os.MACOS);
      expect(timestampDate(renamed!.updatedAt!)).toEqual(at);
      expect(await devices.get(record.id)).toEqual(renamed);
    });

    test('remove only for the owner', async () => {
      const [user, other] = [await newUser(), await newUser()];
      const record = deviceRecord(user);
      await devices.create(record);
      expect(await devices.remove(other, record.id)).toBe(false);
      expect(await devices.get(record.id)).toBeDefined();
      expect(await devices.remove(user, record.id)).toBe(true);
      expect(await devices.get(record.id)).toBeUndefined();
      expect(await devices.remove(user, record.id)).toBe(false);
    });

    test('touchLastSeen sets last_seen_at, not updated_at', async () => {
      const record = deviceRecord(await newUser());
      await devices.create(record);
      const at = new Date(Date.UTC(2026, 11, 4));
      await devices.touchLastSeen(record.id, at);
      const seen = await devices.get(record.id);
      expect(timestampDate(seen!.lastSeenAt!)).toEqual(at);
      expect(seen?.updatedAt).toEqual(record.updatedAt);
    });
  });
}
