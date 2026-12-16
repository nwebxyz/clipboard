import { create } from '@bufbuild/protobuf';
import {
  DeviceInfoSchema,
  type Event,
  PublicStreamService,
} from '@clipboard/proto-gen';
import type { RedisClientType } from 'redis';
import { afterAll, expect, test } from 'vitest';
import { memoryDatabase } from '../../db/memory';
import { redisEventBus } from '../../events/redis';
import { redisPresenceStore } from '../../presence/redis';
import { connectRedis } from '../../redis';
import { callHeaders, newDevice, type TestDevice } from '../../testing/callers';
import { startServicesApi, type ServicesApi } from '../../testing/harness';
import { TEST_REDIS_URL, uniqueName } from '../../testing/integration';

/*
 * Two API instances on one Redis, as behind a load balancer: presence and
 * its events cross between them.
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

async function instance(): Promise<ServicesApi> {
  const redis = await connectRedis(TEST_REDIS_URL);
  const subscriber = await connectRedis(TEST_REDIS_URL);
  clients.push(redis, subscriber);
  const api = await startServicesApi({
    stores: {
      presence: redisPresenceStore(redis, { prefix: presencePrefix }),
      events: redisEventBus(redis, subscriber, eventPrefix),
      database: memoryDatabase(),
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
