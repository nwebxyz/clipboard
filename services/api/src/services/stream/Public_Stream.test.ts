import { create, type MessageInitShape } from '@bufbuild/protobuf';
import { generateSigningKeyPair } from '@clipboard/crypto';
import {
  AuthDeviceService,
  Device_KeyAlgorithm,
  DeviceInfoSchema,
  type Event,
  PublicStreamService,
  StreamError_Reason,
  StreamErrorSchema,
  type SubscribeRequestSchema,
} from '@clipboard/proto-gen';
import { Code, ConnectError } from '@connectrpc/connect';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { topics } from '../../stores/events';
import { callHeaders, newDevice, type TestDevice } from '../../testing/callers';
import { startServicesApi, type ServicesApi } from '../../testing/harness';

let api: ServicesApi | undefined;
afterEach(async () => {
  await api?.close();
  api = undefined;
});

const IP = '203.0.113.7';
const info = (name = 'Mango') => create(DeviceInfoSchema, { name });

/** A stream from `device`, read one event at a time. */
function subscribe(
  device: TestDevice,
  options: {
    user?: string;
    ip?: string;
    request?: MessageInitShape<typeof SubscribeRequestSchema>;
  } = {},
) {
  const abort = new AbortController();
  const events = api!
    .client(
      PublicStreamService,
      callHeaders(device, {
        ip: options.ip ?? IP,
        ...(options.user === undefined ? {} : { user: options.user }),
      }),
    )
    .subscribe({ info: info(), ...options.request }, { signal: abort.signal })
    [Symbol.asyncIterator]();
  return {
    next: async (): Promise<Event> => {
      const { value, done } = await events.next();
      if (done) {
        throw new Error('the stream ended');
      }
      return value;
    },
    /** Connected, Limits and the first presence event. */
    async opened() {
      const [connected, limits, presence] = [
        await this.next(),
        await this.next(),
        await this.next(),
      ];
      return { connected, limits, presence };
    },
    close: async () => {
      abort.abort();
      await events.return?.().catch(() => undefined);
    },
  };
}

async function refusal(open: Promise<unknown>) {
  const err = await open.then(
    () => undefined,
    (e: unknown) => ConnectError.from(e),
  );
  return {
    code: err?.code,
    reason: err?.findDetails(StreamErrorSchema)[0]?.reason,
  };
}

const streamIdOf = (event: Event) =>
  event.event.case === 'connected' ? event.event.value.streamId : undefined;
const presenceOf = (event: Event) =>
  event.event.case === 'presence' ? event.event.value : undefined;

async function register(device: TestDevice, user: string, name: string) {
  await api!
    .client(AuthDeviceService, callHeaders(device, { user }))
    .createDevice({
      info: info(name),
      signingPublicKey: (await generateSigningKeyPair()).publicKey,
      signingAlgorithm: Device_KeyAlgorithm.ED25519,
    });
}

describe('Subscribe', () => {
  test('first events are connected, limits, presence', async () => {
    api = await startServicesApi();
    const [other, me] = [await newDevice(), await newDevice()];
    const first = subscribe(other, { request: { info: info('Kiwi') } });
    await first.opened();
    const stream = subscribe(me);
    const { connected, limits, presence } = await stream.opened();
    expect(streamIdOf(connected)).toMatch(/^[a-z2-7]{26}$/);
    expect(limits.event.case).toBe('limits');
    expect(presenceOf(presence)).toMatchObject({
      nearby: [{ id: other.id, info: { name: 'Kiwi' } }],
      myDevices: [],
    });
    const record = await api.stores.presence.get(streamIdOf(connected)!);
    expect(record).toMatchObject({
      deviceId: me.id,
      publicIp: IP,
      info: { name: 'Mango' },
    });
    expect(record?.userId).toBeUndefined();
    await stream.close();
    await first.close();
  });

  test('STREAM_MAX_PER_IP=1: a second stream on the IP is STREAM_LIMIT, another IP opens', async () => {
    api = await startServicesApi({ env: { STREAM_MAX_PER_IP: '1' } });
    const first = subscribe(await newDevice());
    await first.opened();
    expect(await refusal(subscribe(await newDevice()).next())).toEqual({
      code: Code.ResourceExhausted,
      reason: StreamError_Reason.STREAM_LIMIT,
    });
    const elsewhere = subscribe(await newDevice(), { ip: '198.51.100.1' });
    await expect(elsewhere.opened()).resolves.toBeDefined();
    await first.close();
    await elsewhere.close();
  });

  test('a bad name or too many clipboard_ids is invalid_argument', async () => {
    api = await startServicesApi({
      env: { LIMIT_ANONYMOUS_MAX_CLIPBOARDS: '2' },
    });
    const device = await newDevice();
    for (const request of [
      { info: info('') },
      { info: undefined },
      { clipboardIds: ['a', 'b', 'c'] },
    ]) {
      expect((await refusal(subscribe(device, { request }).next())).code).toBe(
        Code.InvalidArgument,
      );
    }
    const ok = subscribe(device, { request: { clipboardIds: ['a', 'b'] } });
    await expect(ok.opened()).resolves.toBeDefined();
    await ok.close();
  });

  test("previous_stream_id of the caller's device is removed, another device's ignored", async () => {
    api = await startServicesApi();
    const [me, other] = [await newDevice(), await newDevice()];
    const mine = subscribe(me);
    const mineId = streamIdOf((await mine.opened()).connected)!;
    const theirs = subscribe(other);
    const theirsId = streamIdOf((await theirs.opened()).connected)!;

    const takeOver = subscribe(me, {
      request: { previousStreamId: theirsId },
    });
    await takeOver.opened();
    expect(await api.stores.presence.get(theirsId)).toBeDefined();

    const reconnect = subscribe(me, { request: { previousStreamId: mineId } });
    await reconnect.opened();
    expect(await api.stores.presence.get(mineId)).toBeUndefined();

    const malformed = subscribe(me, {
      request: { previousStreamId: 'x'.repeat(5000) },
    });
    await expect(malformed.opened()).resolves.toBeDefined();
    for (const s of [mine, theirs, takeOver, reconnect, malformed]) {
      await s.close();
    }
  });

  test('a registered device shows its database name; last_seen_at written on open and close', async () => {
    api = await startServicesApi();
    const device = await newDevice();
    await register(device, 'u1', 'Stored name');
    const touch = vi.spyOn(api.stores.database.devices, 'touchLastSeen');
    const stream = subscribe(device, {
      user: 'u1',
      request: { info: info('Sent name') },
    });
    const { connected, presence } = await stream.opened();
    const record = await api.stores.presence.get(streamIdOf(connected)!);
    expect(record?.info?.name).toBe('Stored name');
    expect(record?.userId).toBe('u1');
    expect(presenceOf(presence)?.myDevices).toMatchObject([
      { id: device.id, online: true, info: { name: 'Stored name' } },
    ]);
    expect(touch).toHaveBeenCalledTimes(1);
    await stream.close();
    await api.streams.drain(5000);
    expect(touch).toHaveBeenCalledTimes(2);
    expect(
      (await api.stores.database.devices.get(device.id))?.lastSeenAt,
    ).toBeDefined();
  });

  test('closing the stream removes the record, unsubscribes and publishes', async () => {
    api = await startServicesApi();
    const events = api.stores.events;
    const unsubscribed = vi.fn();
    const original = events.subscribe.bind(events);
    vi.spyOn(events, 'subscribe').mockImplementation(async (t, onEvent) => {
      const unsubscribe = await original(t, onEvent);
      return async () => {
        unsubscribed(t);
        await unsubscribe();
      };
    });
    const device = await newDevice();
    const stream = subscribe(device, { user: 'u1' });
    const streamId = streamIdOf((await stream.opened()).connected)!;
    const publish = vi.spyOn(events, 'publish');
    await stream.close();
    await api.streams.drain(5000);
    expect(await api.stores.presence.get(streamId)).toBeUndefined();
    expect(publish.mock.calls.map(([t]) => t).sort()).toEqual(
      [topics.ip(IP), topics.user('u1')].sort(),
    );
    expect(unsubscribed).toHaveBeenCalledWith([
      topics.ip(IP),
      topics.user('u1'),
      topics.clipboardDevice(device.id),
      topics.clipboardUser('u1'),
    ]);
    expect(api.streams.size).toBe(0);
  });

  test("my_devices is empty for anonymous, lists the account's devices signed in", async () => {
    api = await startServicesApi();
    const [a, b] = [await newDevice(), await newDevice()];
    await register(a, 'u1', 'Laptop');
    await register(b, 'u1', 'Phone');
    const anonymous = subscribe(await newDevice());
    expect(presenceOf((await anonymous.opened()).presence)?.myDevices).toEqual(
      [],
    );
    const signedIn = subscribe(await newDevice(), { user: 'u1' });
    const presence = presenceOf((await signedIn.opened()).presence);
    expect(presence?.myDevices.map((d) => [d.info?.name, d.online])).toEqual([
      ['Laptop', false],
      ['Phone', false],
    ]);
    await anonymous.close();
    await signedIn.close();
  });

  test("nearby leaves out this device and the account's registered devices only", async () => {
    api = await startServicesApi();
    const [laptop, unregistered, me] = [
      await newDevice(),
      await newDevice(),
      await newDevice(),
    ];
    await register(laptop, 'u1', 'Laptop');
    const others = [
      subscribe(laptop, { user: 'u1' }),
      subscribe(unregistered, { user: 'u1' }),
      subscribe(me, { user: 'u1' }),
    ];
    for (const s of others) {
      await s.opened();
    }
    const stream = subscribe(me, { user: 'u1' });
    const presence = presenceOf((await stream.opened()).presence);
    expect(presence?.nearby.map((d) => d.id)).toEqual([unregistered.id]);
    for (const s of [...others, stream]) {
      await s.close();
    }
  });

  test('a reconnect from another network tells the old one, but listens to the new one only', async () => {
    api = await startServicesApi();
    const device = await newDevice();
    const before = subscribe(device, { ip: '198.51.100.1' });
    const previousStreamId = streamIdOf((await before.opened()).connected)!;
    const listen = vi.spyOn(api.stores.events, 'subscribe');
    const publish = vi.spyOn(api.stores.events, 'publish');
    const after = subscribe(device, { request: { previousStreamId } });
    await after.opened();
    expect(listen.mock.calls.map(([t]) => t)).toEqual([
      [topics.ip(IP), topics.clipboardDevice(device.id)],
    ]);
    expect(publish.mock.calls.map(([t]) => t).sort()).toEqual(
      [topics.ip(IP), topics.ip('198.51.100.1')].sort(),
    );
    await before.close();
    await after.close();
  });

  test('a store failing while the stream is open ends it with unavailable; cleanup does not throw', async () => {
    api = await startServicesApi();
    const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    const stream = subscribe(await newDevice());
    await stream.opened();
    const failure = new Error('connect ECONNREFUSED redis.internal:6379');
    vi.spyOn(api.stores.presence, 'listIp').mockRejectedValue(failure);
    vi.spyOn(api.stores.presence, 'remove').mockRejectedValue(failure);
    await api.stores.events.publish(topics.ip(IP));
    const err = await stream.next().then(
      () => undefined,
      (e: unknown) => ConnectError.from(e),
    );
    expect(err?.code).toBe(Code.Unavailable);
    expect(err?.rawMessage).not.toContain('redis.internal');
    await api.streams.drain(5000);
    expect(api.streams.size).toBe(0);
    expect(
      stderr.mock.calls.some(([line]) =>
        String(line).includes('stream cleanup: remove presence failed'),
      ),
    ).toBe(true);
  });

  test('a reconnect keeps its place in "On this network"', async () => {
    api = await startServicesApi();
    const [a, b] = [await newDevice(), await newDevice()];
    const pause = () => new Promise((resolve) => setTimeout(resolve, 5));
    const first = subscribe(a);
    const previousStreamId = streamIdOf((await first.opened()).connected)!;
    const created = (await api.stores.presence.get(previousStreamId))
      ?.createdAt;
    await pause();
    const other = subscribe(b);
    await other.opened();
    await pause();
    const again = subscribe(a, { request: { previousStreamId } });
    const streamId = streamIdOf((await again.opened()).connected)!;
    expect((await api.stores.presence.get(streamId))?.createdAt).toEqual(
      created,
    );
    const { records } = await api.stores.presence.listIp(IP, 0, 10);
    expect(records.map((r) => r.deviceId)).toEqual([b.id, a.id]);
    for (const s of [first, other, again]) {
      await s.close();
    }
  });

  test('PRESENCE_MAX_NEARBY caps "On this network" at the newest devices', async () => {
    api = await startServicesApi({ env: { PRESENCE_MAX_NEARBY: '2' } });
    const devices = [await newDevice(), await newDevice(), await newDevice()];
    const streams = [];
    for (const device of devices) {
      const s = subscribe(device);
      await s.opened();
      streams.push(s);
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    const viewer = subscribe(await newDevice());
    const presence = presenceOf((await viewer.opened()).presence);
    expect(presence?.nearby.map((d) => d.id)).toEqual([
      devices[2]!.id,
      devices[1]!.id,
    ]);
    for (const s of [...streams, viewer]) {
      await s.close();
    }
  });
});
