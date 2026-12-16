import { describe, expect, test, vi } from 'vitest';
import { memoryPresenceStore } from '../../stores/presence';
import { deviceRecord } from '../../testing/deviceStoreContract';
import { presenceRecord, TTL } from '../../testing/presenceStoreContract';
import { buildMyDevices, buildNearby } from './snapshot';

const IP = '203.0.113.7';
const T0 = Date.UTC(2026, 11, 1);

function setUp() {
  let now = T0;
  const presence = memoryPresenceStore(() => now);
  const open = (
    streamId: string,
    deviceId: string,
    options: { at?: number; name?: string; ttlMs?: number; ip?: string } = {},
  ) =>
    presence.open(
      presenceRecord({
        streamId,
        deviceId,
        ipGroup: options.ip ?? IP,
        createdAt: options.at ?? now,
        ...(options.name === undefined ? {} : { name: options.name }),
        ...(options.ttlMs === undefined ? {} : { ttlMs: options.ttlMs }),
      }),
      100,
    );
  return {
    presence,
    open,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

describe('buildNearby', () => {
  test('leaves out excluded devices and other networks', async () => {
    const { presence, open } = setUp();
    await open('s1', 'me');
    await open('s2', 'mine');
    await open('s3', 'other');
    await open('s4', 'far', { ip: '198.51.100.1' });
    const nearby = await buildNearby(presence, IP, new Set(['me', 'mine']), 50);
    expect(nearby.map((d) => d.id)).toEqual(['other']);
  });

  test("lists a device with two streams once, with its newest stream's info", async () => {
    const { presence, open } = setUp();
    await open('s1', 'd1', { at: T0 - 2000, name: 'Old tab' });
    await open('s2', 'd1', { at: T0 - 1000, name: 'New tab' });
    const nearby = await buildNearby(presence, IP, new Set(), 50);
    expect(nearby).toHaveLength(1);
    expect(nearby[0]).toMatchObject({ id: 'd1', info: { name: 'New tab' } });
  });

  test('at max, the newest opened, unchanged after an older one refreshes', async () => {
    const { presence, open, advance } = setUp();
    for (const [i, d] of ['d1', 'd2', 'd3', 'd4'].entries()) {
      await open(`s${i}`, d, { at: T0 + i * 1000 });
    }
    expect(
      (await buildNearby(presence, IP, new Set(), 2)).map((d) => d.id),
    ).toEqual(['d4', 'd3']);
    advance(5000);
    await presence.refresh('s0', TTL);
    expect(
      (await buildNearby(presence, IP, new Set(), 2)).map((d) => d.id),
    ).toEqual(['d4', 'd3']);
  });

  test('skips expired records', async () => {
    const { presence, open, advance } = setUp();
    await open('s1', 'gone', { ttlMs: 100 });
    await open('s2', 'here', { at: T0 - 1000 });
    advance(200);
    const nearby = await buildNearby(presence, IP, new Set(), 50);
    expect(nearby.map((d) => d.id)).toEqual(['here']);
  });

  test('reads later pages when the first is all excluded', async () => {
    const { presence, open } = setUp();
    const excluded = new Set<string>();
    for (let i = 0; i < 10; i++) {
      await open(`x${i}`, `x${i}`, { at: T0 + 100 + i });
      excluded.add(`x${i}`);
    }
    await open('s1', 'far-down', { at: T0 });
    const listIp = vi.spyOn(presence, 'listIp');
    const nearby = await buildNearby(presence, IP, excluded, 2);
    expect(nearby.map((d) => d.id)).toEqual(['far-down']);
    expect(listIp.mock.calls.length).toBeGreaterThan(1);
    expect(listIp.mock.calls[0]?.[2]).toBe(4);
  });
});

describe('buildMyDevices', () => {
  test("keeps the records' order, online only with a live record", async () => {
    const { presence, open, advance } = setUp();
    const records = [
      deviceRecord('u1', { id: 'a', minutesAgo: 30 }),
      deviceRecord('u1', { id: 'b', minutesAgo: 20 }),
      deviceRecord('u1', { id: 'c', minutesAgo: 10 }),
    ];
    await open('s1', 'b');
    await open('s2', 'c', { ttlMs: 100 });
    advance(200);
    const devices = await buildMyDevices(presence, records);
    expect(devices.map((d) => [d.id, d.online])).toEqual([
      ['a', false],
      ['b', true],
      ['c', false],
    ]);
    expect(devices[0]).not.toHaveProperty('userId');
  });
});
