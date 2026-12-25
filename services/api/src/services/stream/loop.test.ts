import { create, type MessageInitShape } from '@bufbuild/protobuf';
import { timestampMs } from '@bufbuild/protobuf/wkt';
import { loadServerConfig } from '@clipboard/config/server';
import {
  AnswerPingRequestSchema,
  DeviceInfoSchema,
  type DeviceRecord,
  type Event,
  type PresenceEvent,
  SubscribeRequestSchema,
  Tier,
} from '@clipboard/proto-gen';
import { Code, ConnectError } from '@connectrpc/connect';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { PublicCaller } from '../../auth/caller';
import { memoryDatabase } from '../../db/memory';
import { memoryEventBus, topics } from '../../stores/events';
import { memoryPresenceStore } from '../../stores/presence';
import { clipboardRecord } from '../../testing/clipboardFixtures';
import { handlerContext } from '../../testing/context';
import { memoryStores } from '../../testing/harness';
import { deviceRecord } from '../../testing/deviceStoreContract';
import { itemRecord } from '../../testing/itemFixtures';
import { presenceRecord } from '../../testing/presenceStoreContract';
import { newId } from '../clipboard/rules';
import { Public_Stream } from './Public_Stream';
import { StreamRegistry } from './registry';

/*
 * The open stream's loop, on fake time: PRESENCE_TTL is 1 minute, so the
 * refresh tick and the heartbeat are 20 s, STREAM_EVENT_INTERVAL is 1 s and
 * STREAM_PING_INTERVAL is 1 minute.
 */

const IP = '203.0.113.7';
const T0 = Date.UTC(2026, 11, 1);
const { config } = loadServerConfig({});

beforeEach(() => {
  vi.useFakeTimers({
    toFake: [
      'setTimeout',
      'clearTimeout',
      'setInterval',
      'clearInterval',
      'Date',
    ],
  });
  vi.setSystemTime(T0);
});
afterEach(() => {
  vi.useRealTimers();
});

function setUp() {
  const presence = memoryPresenceStore();
  const events = memoryEventBus();
  const database = memoryDatabase();
  const streams = new StreamRegistry();
  const stores = memoryStores();
  const handler = new Public_Stream({
    ...stores,
    config,
    presence,
    events,
    devices: database.devices,
    streams,
  });
  /** Another device's stream on the IP, as another instance would write it. */
  const other = async (deviceId: string, name = deviceId) => {
    await presence.open(
      presenceRecord({
        streamId: `s-${deviceId}`,
        deviceId,
        ipGroup: IP,
        createdAt: Date.now(),
        name,
      }),
      100,
    );
  };
  return { stores, presence, events, database, streams, handler, other };
}

type Read = Event | 'ended' | undefined;

/** Reads a stream's events on fake time. */
function reader(generator: AsyncGenerator<Event>) {
  let pending: Promise<IteratorResult<Event>> | undefined;
  return {
    /**
     * The next event if one comes within `ms` of fake time (undefined if
     * not, still waiting), and when it came.
     */
    async within(ms: number): Promise<{ read: Read; at: number }> {
      pending ??= generator.next();
      let result: IteratorResult<Event> | undefined;
      let error: unknown;
      pending.then(
        (r) => (result = r),
        (e: unknown) => (error = e ?? new Error('rejected')),
      );
      const end = Date.now() + ms;
      while (result === undefined && error === undefined && Date.now() < end) {
        await vi.advanceTimersByTimeAsync(Math.min(50, end - Date.now()));
      }
      await vi.advanceTimersByTimeAsync(0);
      if (error !== undefined) {
        pending = undefined;
        throw error;
      }
      if (result === undefined) {
        return { read: undefined, at: Date.now() };
      }
      pending = undefined;
      return { read: result.done ? 'ended' : result.value, at: Date.now() };
    },
    /** Skips heartbeats until a presence event, within `ms`. */
    async presence(ms: number): Promise<PresenceEvent | undefined> {
      const end = Date.now() + ms;
      while (Date.now() < end) {
        const { read } = await this.within(end - Date.now());
        if (read === undefined || read === 'ended') {
          return undefined;
        }
        if (read.event.case === 'presence') {
          return read.event.value;
        }
      }
      return undefined;
    },
  };
}

const anonymous: PublicCaller = {
  tier: 'anonymous',
  clientIp: IP,
  ipGroup: IP,
  device: { id: 'me' },
};

async function open(
  handler: Public_Stream,
  caller: PublicCaller = anonymous,
  record?: DeviceRecord,
  request: MessageInitShape<typeof SubscribeRequestSchema> = {},
) {
  const abort = new AbortController();
  const stream = reader(
    handler.subscribe(
      create(SubscribeRequestSchema, {
        info: create(DeviceInfoSchema, { name: 'Mango' }),
        ...request,
      }),
      handlerContext(caller, {
        signal: abort.signal,
        ...(record === undefined ? {} : { record }),
      }),
    ),
  );
  const connected = (await stream.within(10)).read as Event;
  await stream.within(10); // Limits
  const first = (await stream.within(10)).read as Event;
  const streamId =
    connected.event.case === 'connected' ? connected.event.value.streamId : '';
  return {
    stream,
    streamId,
    first: first.event.case === 'presence' ? first.event.value : undefined,
    close: () => abort.abort(),
  };
}

const ids = (event: PresenceEvent | undefined) =>
  event?.nearby.map((d) => d.id);

describe('the open stream', () => {
  test('a change on the IP sends a new snapshot', async () => {
    const { handler, events, other } = setUp();
    const { stream, close } = await open(handler);
    await other('kiwi');
    await events.publish(topics.ip(IP));
    expect(ids(await stream.presence(1500))).toEqual(['kiwi']);
    close();
  });

  test('changes within a second merge into one snapshot', async () => {
    const { handler, events, other } = setUp();
    const { stream, close } = await open(handler);
    await vi.advanceTimersByTimeAsync(100);
    await other('kiwi');
    await events.publish(topics.ip(IP));
    await vi.advanceTimersByTimeAsync(300);
    await other('plum');
    await events.publish(topics.ip(IP));
    const { read, at } = await stream.within(1500);
    expect(
      read !== undefined && read !== 'ended' && read.event.case === 'presence'
        ? ids(read.event.value)?.sort()
        : read,
    ).toEqual(['kiwi', 'plum']);
    expect(at - T0).toBeGreaterThanOrEqual(1000);
    expect((await stream.within(2000)).read).toBeUndefined();
    close();
  });

  test('stays online while a slow tab takes in many items', async () => {
    const { handler, stores, presence, events } = setUp();
    const { stream, streamId, close } = await open(handler);
    const now = Date.now();
    const clipboardId = newId();
    const record = clipboardRecord({
      id: clipboardId,
      now,
      ownerStreamId: streamId,
    });
    record.owner!.deviceId = 'me';
    await stores.clipboards.create(record);
    for (const id of ['i1', 'i2', 'i3', 'i4', 'i5']) {
      await stores.items.create(
        itemRecord({ id, clipboardId, now }),
        { live: 10, ever: 10 },
        now + 86_400_000,
      );
    }
    await events.publish(topics.clipboardDevice('me'), clipboardId);

    const cases: unknown[] = [];
    for (let i = 0; i < 6; i++) {
      const { read } = await stream.within(1500);
      cases.push(read === 'ended' ? read : read?.event.case);
      // PRESENCE_TTL passes before the last one is through.
      await vi.advanceTimersByTimeAsync(20_000);
    }
    expect(cases).toEqual(['clipboard', ...Array(5).fill('item')]);
    expect((await stream.within(1000)).read).not.toBe('ended');
    expect(await presence.get(streamId)).toBeDefined();
    close();
  });

  test('a change after a quiet second goes out at once', async () => {
    const { handler, events, other } = setUp();
    const { stream, close } = await open(handler);
    await vi.advanceTimersByTimeAsync(5000);
    await other('kiwi');
    await events.publish(topics.ip(IP));
    const { read, at } = await stream.within(1500);
    expect(read).not.toBeUndefined();
    expect(at - T0 - 5000).toBeLessThan(100);
    close();
  });

  test('an unchanged rebuild sends nothing', async () => {
    const { handler, events } = setUp();
    const { stream, close } = await open(handler);
    await events.publish(topics.ip(IP));
    expect((await stream.within(1500)).read).toBeUndefined();
    close();
  });

  test('a heartbeat follows 20 s of silence', async () => {
    const { handler } = setUp();
    const { stream, close } = await open(handler);
    const { read, at } = await stream.within(25_000);
    expect(read !== undefined && read !== 'ended' && read.event.case).toBe(
      'heartbeat',
    );
    expect(at - T0).toBeGreaterThanOrEqual(20_000);
    expect(at - T0).toBeLessThan(20_100);
    close();
  });

  test('the record is refreshed every 20 s', async () => {
    const { handler, presence } = setUp();
    const { stream, streamId, close } = await open(handler);
    await stream.within(20_050);
    const record = await presence.get(streamId);
    expect(timestampMs(record!.expiresAt!)).toBeGreaterThanOrEqual(
      T0 + 20_000 + config.presence.ttl,
    );
    for (let i = 0; i < 4; i++) {
      await stream.within(20_000);
    }
    expect(await presence.get(streamId)).toBeDefined();
    close();
  });

  test('the stream ends when its record is gone', async () => {
    const { handler, presence, streams } = setUp();
    const { stream, streamId } = await open(handler);
    await presence.remove(streamId);
    expect((await stream.within(21_000)).read).toBe('ended');
    expect(streams.size).toBe(0);
  });

  test('the client going away ends it and cleans up', async () => {
    const { handler, presence, streams } = setUp();
    const { stream, streamId, close } = await open(handler);
    close();
    expect((await stream.within(100)).read).toBe('ended');
    expect(await presence.get(streamId)).toBeUndefined();
    expect(streams.size).toBe(0);
  });

  test("a dead instance's device disappears after it expires", async () => {
    const { handler, other } = setUp();
    await other('ghost');
    const { stream, first, close } = await open(handler);
    expect(ids(first)).toEqual(['ghost']);
    // Nobody refreshes ghost's record: it expires at T0 + 60 s.
    const gone = await stream.presence(config.presence.ttl + 21_000);
    expect(ids(gone)).toEqual([]);
    close();
  });

  test('a user-topic event re-reads my_devices', async () => {
    const { handler, events, database } = setUp();
    await database.users.getOrCreate('u1', Tier.FREE);
    await database.devices.create(deviceRecord('u1', { id: 'laptop' }));
    const listByUser = vi.spyOn(database.devices, 'listByUser');
    const caller: PublicCaller = {
      ...anonymous,
      user: { id: 'u1' },
      tier: 'free',
    };
    const { stream, first, close } = await open(handler, caller);
    expect(first?.myDevices.map((d) => d.id)).toEqual(['laptop']);
    await vi.advanceTimersByTimeAsync(2000); // its own opening publish
    listByUser.mockClear();

    await events.publish(topics.ip(IP));
    await stream.within(1500);
    expect(listByUser).not.toHaveBeenCalled();

    await database.devices.create(
      deviceRecord('u1', { id: 'phone', minutesAgo: 0 }),
    );
    await events.publish(topics.user('u1'));
    const next = await stream.presence(1500);
    expect(next?.myDevices.map((d) => d.id)).toEqual(['laptop', 'phone']);
    expect(listByUser).toHaveBeenCalledTimes(1);
    close();
  });
});

describe('pings', () => {
  const MINUTE = 60_000;
  const openPinged = (handler: Public_Stream) =>
    open(handler, anonymous, undefined, { answersPings: true });

  /** The number of the next ping within `ms`, 'ended', or undefined. */
  async function nextPing(stream: ReturnType<typeof reader>, ms: number) {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      const { read } = await stream.within(end - Date.now());
      if (read === undefined || read === 'ended') {
        return read;
      }
      if (read.event.case === 'ping') {
        return read.event.value.number;
      }
    }
    return undefined;
  }

  const answer = (
    handler: Public_Stream,
    streamId: string,
    number: number,
    caller = anonymous,
  ) =>
    handler.answerPing(
      create(AnswerPingRequestSchema, { streamId, number }),
      handlerContext(caller),
    );

  test('a tab that answers is pinged every STREAM_PING_INTERVAL and stays online', async () => {
    const { handler, presence } = setUp();
    const { stream, streamId, close } = await openPinged(handler);
    for (const number of [1, 2, 3, 4]) {
      expect(await nextPing(stream, MINUTE + 100)).toBe(number);
      expect(Date.now() - T0).toBeGreaterThanOrEqual(number * MINUTE);
      await answer(handler, streamId, number);
    }
    expect(await presence.get(streamId)).toBeDefined();
    close();
  });

  test('a tab that doesn’t answer goes offline when the next ping is due', async () => {
    const { handler, presence, events, streams } = setUp();
    const { stream, streamId } = await openPinged(handler);
    expect(await nextPing(stream, MINUTE + 100)).toBe(1);
    const heard = vi.fn();
    await events.subscribe([topics.ip(IP)], heard);
    expect(await nextPing(stream, MINUTE - 1000)).toBeUndefined();
    expect(await presence.get(streamId)).toBeDefined();
    expect(await nextPing(stream, 2000)).toBe('ended');
    expect(await presence.get(streamId)).toBeUndefined();
    expect(heard).toHaveBeenCalled();
    expect(streams.size).toBe(0);
  });

  test('an answer to an earlier ping doesn’t count for a later one', async () => {
    const { handler } = setUp();
    const { stream, streamId } = await openPinged(handler);
    expect(await nextPing(stream, MINUTE + 100)).toBe(1);
    await answer(handler, streamId, 1);
    expect(await nextPing(stream, MINUTE + 100)).toBe(2);
    await answer(handler, streamId, 1);
    expect(await nextPing(stream, MINUTE + 100)).toBe('ended');
  });

  test('a client that doesn’t say it answers is never pinged, nor ended', async () => {
    const { handler, presence } = setUp();
    const { stream, streamId, close } = await open(handler);
    expect(await nextPing(stream, 5 * MINUTE)).toBeUndefined();
    expect(await presence.get(streamId)).toBeDefined();
    close();
  });

  test('another device can’t answer for the tab', async () => {
    const { handler, presence } = setUp();
    const { stream, streamId, close } = await openPinged(handler);
    await nextPing(stream, MINUTE + 100);
    const err = await answer(handler, streamId, 1, {
      ...anonymous,
      device: { id: 'someone' },
    }).catch((e: unknown) => ConnectError.from(e));
    expect(err).toMatchObject({ code: Code.NotFound });
    expect((await presence.get(streamId))?.answeredPing).toBe(0);
    close();
  });
});
