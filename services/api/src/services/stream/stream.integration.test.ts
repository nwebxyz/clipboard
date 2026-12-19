import { create } from '@bufbuild/protobuf';
import { PRESENCE_TTL } from '@clipboard/config';
import {
  Clipboard_CloseReason,
  Clipboard_State,
  Clipboard_Viewer,
  DeviceInfoSchema,
  type Event,
  MemberState,
  PublicStreamService,
} from '@clipboard/proto-gen';
import type { RedisClientType } from 'redis';
import { afterAll, expect, test } from 'vitest';
import { redisCodeStore } from '../../clipboards/codes';
import { redisClipboardIndexStore } from '../../clipboards/indexes';
import { redisOpenInviteStore } from '../../clipboards/invites';
import { redisClipboardStore } from '../../clipboards/redis';
import { memoryDatabase } from '../../db/memory';
import { redisEventBus } from '../../events/redis';
import { redisPresenceStore } from '../../presence/redis';
import { connectRedis } from '../../redis';
import { callHeaders, newDevice, type TestDevice } from '../../testing/callers';
import { createFrom, openTab } from '../../testing/clipboardCalls';
import {
  memoryStores,
  startServicesApi,
  type ServicesApi,
} from '../../testing/harness';
import { TEST_REDIS_URL, uniqueName } from '../../testing/integration';

/*
 * Two API instances on one Redis, as behind a load balancer: presence,
 * clipboards and their events cross between them.
 */

const clients: RedisClientType[] = [];
const apis: ServicesApi[] = [];
afterAll(async () => {
  for (const api of apis) await api.close();
  for (const api of apis) await api.streams.drain(5000);
  await Promise.all(clients.map((c) => c.close()));
});

const presencePrefix = uniqueName('presence');
const eventPrefix = uniqueName('ev');
const clipboardPrefix = uniqueName('clip');

async function instance(): Promise<ServicesApi> {
  const redis = await connectRedis(TEST_REDIS_URL);
  const subscriber = await connectRedis(TEST_REDIS_URL);
  clients.push(redis, subscriber);
  const api = await startServicesApi({
    stores: {
      ...memoryStores(),
      presence: redisPresenceStore(redis, { prefix: presencePrefix }),
      events: redisEventBus(redis, subscriber, eventPrefix),
      database: memoryDatabase(),
      clipboards: redisClipboardStore(redis, {
        graceMs: PRESENCE_TTL,
        prefix: clipboardPrefix,
      }),
      codes: redisCodeStore(redis, { prefix: clipboardPrefix }),
      indexes: redisClipboardIndexStore(redis, { prefix: clipboardPrefix }),
      invites: redisOpenInviteStore(redis, { prefix: clipboardPrefix }),
    },
  });
  apis.push(api);
  return api;
}

function subscribe(api: ServicesApi, device: TestDevice) {
  const abort = new AbortController();
  const events = api
    .client(PublicStreamService, callHeaders(device))
    .subscribe(
      { info: create(DeviceInfoSchema, { name: 'Mango' }) },
      { signal: abort.signal },
    )
    [Symbol.asyncIterator]();
  return {
    /** The device IDs of the next presence event, skipping anything else. */
    async nearby(): Promise<string[]> {
      for (;;) {
        const { value, done } = await events.next();
        if (done) throw new Error('the stream ended');
        const event: Event = value;
        if (event.event.case === 'presence') {
          return event.event.value.nearby.map((d) => d.id);
        }
      }
    },
    close: () => abort.abort(),
  };
}

test("two instances see each other's devices, and a closed stream drops out", async () => {
  const [one, two] = [await instance(), await instance()];
  const [a, b] = [await newDevice(), await newDevice()];

  const onOne = subscribe(one, a);
  expect(await onOne.nearby()).toEqual([]);
  const onTwo = subscribe(two, b);
  expect(await onTwo.nearby()).toEqual([a.id]);
  expect(await onOne.nearby()).toEqual([b.id]);

  onTwo.close();
  expect(await onOne.nearby()).toEqual([]);
  onOne.close();
}, 10_000);

test('a clipboard started on one instance reaches the account’s tabs on the other', async () => {
  const [one, two] = [await instance(), await instance()];
  const owner = await openTab(one, await newDevice(), { user: 'u1' });
  const watcher = await openTab(two, await newDevice(), { user: 'u1' });
  try {
    const created = await createFrom(owner);
    const seen = await watcher.clipboard((c) => c.id === created.id);
    expect(seen.viewer).toBe(Clipboard_Viewer.NONE);
    expect(seen.ownerState).toBe(MemberState.ACTIVE);

    // Closed from the watcher's instance, on the account.
    await watcher
      .calls()
      .closeClipboard({ id: created.id, streamId: watcher.id });
    expect(
      await owner.clipboard((c) => c.state === Clipboard_State.CLOSED),
    ).toMatchObject({ closeReason: Clipboard_CloseReason.FROM_ACCOUNT });
  } finally {
    await owner.close();
    await watcher.close();
  }
}, 10_000);
