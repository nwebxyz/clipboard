import { Tier } from '@clipboard/proto-gen';
import { describe, expect, test } from 'vitest';
import { describeDeviceStore } from '../testing/deviceStoreContract';
import { memoryDatabase, memoryDeviceStore } from './memory';

describe('memoryDatabase', () => {
  test('getOrCreate makes a user once, with the default tier', async () => {
    const db = memoryDatabase();
    const first = await db.users.getOrCreate('u1', Tier.FREE);
    expect(first.id).toBe('u1');
    expect(first.tier).toBe(Tier.FREE);
    expect(first.createdAt).toBeDefined();
    const again = await db.users.getOrCreate('u1', Tier.PAID);
    expect(again.tier).toBe(Tier.FREE);
    expect(again.createdAt).toEqual(first.createdAt);
    await db.close();
  });
});

describeDeviceStore('memory', async () => ({
  devices: memoryDeviceStore(),
  users: memoryDatabase().users,
  close: async () => {},
}));
