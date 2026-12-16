import type { RedisClientType } from 'redis';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { connectRedis } from '../redis';
import { describeEventBus, eventually } from '../testing/eventBusContract';
import { TEST_REDIS_URL, uniqueName } from '../testing/integration';
import { redisEventBus } from './redis';

const clients: RedisClientType[] = [];
async function newBus(prefix: string) {
  const publisher = await connectRedis(TEST_REDIS_URL);
  const subscriber = await connectRedis(TEST_REDIS_URL);
  clients.push(publisher, subscriber);
  return { bus: redisEventBus(publisher, subscriber, prefix), subscriber };
}
let admin: RedisClientType;
beforeAll(async () => {
  admin = await connectRedis(TEST_REDIS_URL);
});
afterAll(async () => {
  await Promise.all([admin, ...clients].map((c) => c.close()));
});

describeEventBus('Redis', async () => ({
  bus: (await newBus(uniqueName('ev'))).bus,
  close: async () => {},
}));

test('a publish from another instance arrives', async () => {
  const prefix = uniqueName('ev');
  const [one, two] = [await newBus(prefix), await newBus(prefix)];
  const onEvent = vi.fn();
  await one.bus.subscribe(['t'], onEvent);
  await two.bus.publish('t');
  await eventually(() => expect(onEvent).toHaveBeenCalledWith('t', ''));
});

test('after the subscriber reconnects, every topic fires once and messages arrive again', async () => {
  const prefix = uniqueName('ev');
  const { bus, subscriber } = await newBus(prefix);
  const onEvent = vi.fn();
  await bus.subscribe(['a', 'b'], onEvent);
  const id = await subscriber.clientId();
  await admin.sendCommand(['CLIENT', 'KILL', 'ID', String(id)]);
  await eventually(() => {
    expect(onEvent).toHaveBeenCalledWith('a', '');
    expect(onEvent).toHaveBeenCalledWith('b', '');
  });
  onEvent.mockClear();
  await eventually(async () => {
    await bus.publish('a');
    expect(onEvent).toHaveBeenCalledWith('a', '');
  });
});
